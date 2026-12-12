import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  checkIn,
  checkOut,
  emptyWork,
  fetchWeek,
  fetchWork,
  fetchWorks,
  loadTodayCache,
  patchWork,
  type WorkPatch,
} from "../api/dashboard";
import { useBootStore } from "../stores/boot";
import type { DashboardState, DayType, TodayStatus, WeekDay, WeekReport, Work } from "../types/dashboard";
import { apiErrMsg, isNetworkError } from "../utils/apiError";
import { bootError, bootLog } from "../utils/bootLog";
import { isDayOff, isShortWork } from "../utils/dayType";
import { localDateKey } from "../utils/localDate";
import { avgPerDay, remainDays } from "../utils/main";
import { isOfflineSession, markOffline } from "../utils/offlineGate";
import { isWeekendDate, syncFromMainEnd, syncFromOtStart } from "../utils/ot";
import { copyText } from "../utils/reportClipboard";
import { compareHm, formatNowHm, hhmmToDateTime } from "../utils/time";
import { withCalc, withOtRecalc } from "../utils/timeCalculator";
import { currentDateKey, isSameWeek, shiftDateKey } from "../utils/weekNav";
import { WorkPolicy } from "../utils/workPolicy";
import { buildCachedWeek, putWork, rangeWindow, syncedAtLabel, workOf } from "../utils/workRangeCache";
import { enqueue, flushQueue, pendingCount, type WriteQueueEnqueue } from "../utils/writeQueue";
import type { DaySettings as DaySettingsFields } from "./useDaySettingsDraft";

function initTodayWork(userId: number): Work {
  const cached = loadTodayCache(userId);
  if (cached) {
    return cached;
  }
  return emptyWork(userId, localDateKey());
}

let loadGen = 0;

function emptyWeekReport(): WeekReport {
  return {
    weekStart: "",
    weekEnd: "",
    summary: {
      mainMin: 0,
      baseMin: 40 * 60,
      remMin: 40 * 60,
      avgPerDayMin: 8 * 60,
      daysAfter: 5,
    },
    days: [],
    weekendDays: [],
    header: {
      department: "",
      team: "",
      name: "",
      position: null,
      reportMonth: 1,
      weekNum: 1,
    },
  };
}

export interface DaySettings extends DaySettingsFields {
  workDate: string;
}

export function useDashboard(userId: number) {
  const bootStore = useBootStore();
  bootStore.resetReady();

  const state = ref<DashboardState>({
    todayStatus: "BEFORE_CHECK_IN",
    todayWork: initTodayWork(userId),
    weeklyReport: emptyWeekReport(),
    isOffline: false,
    pendingSyncCount: pendingCount(userId),
    lastSyncedLabel: syncedAtLabel(userId),
    isLoading: false,
    isActionLoading: false,
    errorMessage: null,
    toastMessage: null,
  });

  let toastTimerId: number | null = null;
  let refreshingToday = false;

  async function ensureTodayWork(force = false): Promise<void> {
    const today = localDateKey();
    if (refreshingToday) {
      return;
    }
    if (!force && state.value.todayWork.workDate === today) {
      return;
    }
    refreshingToday = true;
    try {
      const todayWork = await fetchWork(userId, today);
      state.value.todayWork = todayWork;
      state.value.todayStatus = statusOf(todayWork);
      isActTimeManual.value = false;
      isActTimeLocked.value = false;
      syncActTime(new Date());
      if (isCurrentWeek.value) {
        await loadWeekReport();
      }
    } catch {
      // 자정 rollover / wake 갱신 실패 시 기존 todayWork 유지
    } finally {
      refreshingToday = false;
    }
  }

  function onClockTick(date: Date) {
    void ensureTodayWork();
    syncActTime(date);
  }

  const canCheckIn = computed(
    () =>
      state.value.todayStatus === "BEFORE_CHECK_IN" &&
      !state.value.isActionLoading &&
      !isDayOff(state.value.todayWork.dayType),
  );

  const canCheckOut = computed(
    () =>
      state.value.todayStatus === "WORKING" &&
      !state.value.isActionLoading &&
      !isDayOff(state.value.todayWork.dayType) &&
      canCheckOutHalfDay(state.value.todayWork.dayType, toApiHm()),
  );

  const referenceDate = ref(currentDateKey());

  const isCurrentWeek = computed(() => isSameWeek(referenceDate.value, currentDateKey()));

  const actTime = ref("00:00");
  const isActTimeManual = ref(false);
  const isActTimeLocked = ref(false);

  function syncActTime(date: Date) {
    if (isActTimeLocked.value) {
      return;
    }
    if (isActTimeManual.value) {
      return;
    }
    const s = state.value.todayStatus;
    if (s !== "BEFORE_CHECK_IN" && s !== "WORKING" && s !== "DONE") {
      return;
    }
    actTime.value = formatNowHm(date);
  }

  const isActTimeEditable = computed(
    () =>
      (state.value.todayStatus === "BEFORE_CHECK_IN" ||
        state.value.todayStatus === "WORKING" ||
        state.value.todayStatus === "DONE") &&
      !isDayOff(state.value.todayWork.dayType),
  );

  function setWeekReport(weekly: WeekReport) {
    const merged = isCurrentWeek.value ? mergeWeekToday(weekly, state.value.todayWork) : weekly;
    state.value.weeklyReport = merged;
  }

  async function loadWeekReport() {
    try {
      const weeklyReport = await fetchWeek(userId, referenceDate.value);
      syncOfflineBanner();
      setWeekReport(weeklyReport);
    } catch (error) {
      if (isNetworkError(error) || isOfflineSession()) {
        const cached = buildCachedWeek(userId, referenceDate.value);
        if (cached) {
          markOffline();
          syncOfflineBanner();
          setWeekReport(cached);
          return;
        }
      }
      throw error;
    }
  }

  function applyPickedTime(hhmm: string) {
    isActTimeManual.value = true;
    actTime.value = hhmm;
    if (state.value.todayWork.isOt && !state.value.todayWork.rawEnd) {
      Object.assign(state.value.todayWork, clearAnchors(state.value.todayWork));
    }
  }

  function toApiHm(): string {
    return actTime.value.slice(0, 5);
  }

  function canCheckOutHalfDay(dayType: DayType, hhmm: string): boolean {
    if (dayType !== "PM") {
      return true;
    }
    return compareHm(hhmm, WorkPolicy.HALF_DAY_HHMM) >= 0;
  }

  function syncQueueState(): void {
    state.value.pendingSyncCount = pendingCount(userId);
    state.value.lastSyncedLabel = syncedAtLabel(userId);
  }

  function syncOfflineBanner(): void {
    state.value.isOffline = isOfflineSession();
    syncQueueState();
  }

  async function prefetchRange(): Promise<void> {
    if (isOfflineSession()) {
      return;
    }
    const { start, end } = rangeWindow();
    try {
      await fetchWorks(userId, start, end);
      syncOfflineBanner();
    } catch {
      // 화면은 이미 뜬 상태 — 범위 캐시 실패는 무시
    }
  }

  function hydrateFromCache(): boolean {
    const todayKey = localDateKey();
    const weeklyReport = buildCachedWeek(userId, referenceDate.value);
    const todayWork = workOf(userId, todayKey) ?? loadTodayCache(userId) ?? emptyWork(userId, todayKey);
    if (!weeklyReport) {
      return false;
    }
    state.value.todayWork = todayWork;
    setWeekReport(weeklyReport);
    state.value.todayStatus = statusOf(todayWork);
    markOffline();
    syncOfflineBanner();
    isActTimeLocked.value = false;
    isActTimeManual.value = false;
    syncActTime(new Date());
    return true;
  }

  function queueLocalWrite(localWork: Work, item: WriteQueueEnqueue): Work {
    if (item.op === "out" && !localWork.rawStart) {
      throw new Error("출근 기록이 없어 퇴근할 수 없습니다.");
    }
    enqueue(userId, item);
    const calc = withCalc(localWork, localWork.workDate === localDateKey() ? new Date() : undefined);
    putWork(userId, calc);
    markOffline();
    syncOfflineBanner();
    return calc;
  }

  async function applyWorkWrite(request: () => Promise<Work>, localWork: Work, item: WriteQueueEnqueue): Promise<Work> {
    if (isOfflineSession()) {
      return queueLocalWrite(localWork, item);
    }
    try {
      const updated = await request();
      syncOfflineBanner();
      return updated;
    } catch (error) {
      if (!isNetworkError(error)) {
        throw error;
      }
      markOffline();
      return queueLocalWrite(localWork, item);
    }
  }

  async function loadDashboard() {
    const generation = ++loadGen;
    state.value.isLoading = true;
    state.value.errorMessage = null;
    bootLog("dashboard.load.start", {
      userId,
      referenceDate: referenceDate.value,
    });
    try {
      const [todayWork, weeklyReport] = await Promise.all([
        fetchWork(userId, localDateKey()),
        fetchWeek(userId, referenceDate.value),
      ]);

      if (generation !== loadGen) {
        bootLog("dashboard.load.stale", { generation, loadGen });
        return;
      }

      state.value.todayWork = todayWork;
      setWeekReport(weeklyReport);
      state.value.todayStatus = statusOf(todayWork);
      syncOfflineBanner();
      isActTimeLocked.value = false;
      isActTimeManual.value = false;
      syncActTime(new Date());
      void prefetchRange();
      bootLog("dashboard.load.done", {
        weekStart: weeklyReport.weekStart,
        dayCount: weeklyReport.days.length,
      });
    } catch (error) {
      bootError("dashboard.load.error", error);
      if (generation === loadGen) {
        if ((isNetworkError(error) || isOfflineSession()) && hydrateFromCache()) {
          state.value.errorMessage = null;
        } else {
          state.value.errorMessage = apiErrMsg(error);
        }
      }
    } finally {
      if (generation === loadGen) {
        state.value.isLoading = false;
        bootStore.markReady();
        bootLog("dashboard.load.finally", { isLoading: false, isReady: true });
      }
    }
  }

  async function refreshWeek(updated: Work) {
    putWork(userId, updated);
    if (updated.workDate === localDateKey()) {
      state.value.todayWork = updated;
      state.value.todayStatus = statusOf(updated);
      isActTimeManual.value = false;
      isActTimeLocked.value = false;
      syncActTime(new Date());
    }
    const weeklyReport = await fetchWeek(userId, referenceDate.value);
    syncOfflineBanner();
    setWeekReport(weeklyReport);
  }

  async function resumeAfterReconnect(): Promise<void> {
    const { flushed, failed } = await flushQueue(userId);
    if (failed > 0) {
      state.value.errorMessage = "일부 변경을 서버에 반영하지 못했습니다.";
    }
    // markOnline은 API 성공 경로에서만. flushed>0이면 이미 온라인.
    if (isOfflineSession()) {
      try {
        const todayWork = await fetchWork(userId, localDateKey(), {
          forceNetwork: true,
        });
        state.value.todayWork = todayWork;
        state.value.todayStatus = statusOf(todayWork);
        const weeklyReport = await fetchWeek(userId, referenceDate.value, {
          forceNetwork: true,
        });
        setWeekReport(weeklyReport);
      } catch {
        markOffline();
      }
    } else if (flushed > 0) {
      try {
        const todayWork = await fetchWork(userId, localDateKey());
        state.value.todayWork = todayWork;
        state.value.todayStatus = statusOf(todayWork);
        await loadWeekReport();
      } catch {
        // 배너는 syncOfflineBanner에서 맞춤
      }
    } else {
      try {
        await ensureTodayWork(true);
      } catch {
        // 배너는 syncOfflineBanner에서 맞춤
      }
    }
    syncOfflineBanner();
  }

  async function handleCheckIn() {
    if (!canCheckIn.value) {
      return;
    }
    void copyText(`출근보고 ${toApiHm()}`);
    await runAction(async () => {
      const today = localDateKey();
      if (isWeekendDate(today)) {
        const otStart = hhmmToDateTime(today, toApiHm());
        const work: Work = {
          ...state.value.todayWork,
          workDate: today,
          dayType: "NOM",
          isOt: true,
          otStart,
        };
        const patch: WorkPatch = {
          workDate: today,
          dayType: "NOM",
          isOt: true,
          otStart,
          remark: remarkForApi(state.value.todayWork),
        };
        const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
          op: "patch",
          workDate: today,
          body: patch,
        });
        if (isCurrentWeek.value) {
          await refreshWeek(updated);
        } else {
          state.value.todayWork = updated;
          state.value.todayStatus = statusOf(updated);
        }
        isActTimeManual.value = false;
        isActTimeLocked.value = false;
        syncActTime(new Date());
        return;
      }
      const rawStart = hhmmToDateTime(today, toApiHm());
      let work: Work = {
        ...state.value.todayWork,
        rawStart,
      };
      if (work.isOt && work.rawEnd) {
        work = withOtRecalc(work, "raw_start");
      }
      const patch = toWorkPatch(work, { rawStart });
      const updated = await applyWorkWrite(() => checkIn(userId, patch), work, {
        op: "in",
        workDate: today,
        body: patch,
      });
      if (isCurrentWeek.value) {
        await refreshWeek(updated);
      } else {
        state.value.todayWork = updated;
        state.value.todayStatus = statusOf(updated);
      }
      isActTimeManual.value = false;
      isActTimeLocked.value = false;
      syncActTime(new Date());
    });
  }

  function showToast(message: string) {
    state.value.toastMessage = message;
    if (toastTimerId !== null) {
      window.clearTimeout(toastTimerId);
    }
    toastTimerId = window.setTimeout(() => {
      state.value.toastMessage = null;
      toastTimerId = null;
    }, 3000);
  }

  async function handleCheckOut() {
    if (!canCheckOut.value) {
      if (
        state.value.todayStatus === "WORKING" &&
        state.value.todayWork.dayType === "PM" &&
        !state.value.isActionLoading
      ) {
        state.value.errorMessage = `오후반차는 ${WorkPolicy.HALF_DAY_HHMM} 이후에만 퇴근할 수 있습니다.`;
      }
      return;
    }
    void copyText(`퇴근보고 ${toApiHm()}`);
    await runAction(async () => {
      const today = localDateKey();
      if (isWeekendDate(today)) {
        const otEnd = hhmmToDateTime(today, toApiHm());
        const work: Work = {
          ...state.value.todayWork,
          workDate: today,
          dayType: "NOM",
          isOt: true,
          otEnd,
        };
        const patch: WorkPatch = {
          workDate: today,
          dayType: "NOM",
          isOt: true,
          otEnd,
          remark: remarkForApi(state.value.todayWork),
        };
        const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
          op: "patch",
          workDate: today,
          body: patch,
        });
        if (isCurrentWeek.value) {
          await refreshWeek(updated);
        } else {
          state.value.todayWork = updated;
          state.value.todayStatus = statusOf(updated);
        }
        isActTimeManual.value = false;
        isActTimeLocked.value = false;
        syncActTime(new Date());
        return;
      }
      const rawEnd = hhmmToDateTime(today, toApiHm());
      const { work, cancelled } = otOnCheckout({ ...state.value.todayWork, rawEnd }, rawEnd!);

      const patch = toWorkPatch(work, { rawEnd });
      const updated = await applyWorkWrite(() => checkOut(userId, patch), work, {
        op: "out",
        workDate: today,
        body: patch,
      });
      if (cancelled) {
        showToast(OT_MAIN_SHORT_TOAST);
      }
      if (isCurrentWeek.value) {
        await refreshWeek(updated);
      } else {
        state.value.todayWork = updated;
        state.value.todayStatus = statusOf(updated);
      }
      isActTimeManual.value = false;
      isActTimeLocked.value = false;
      syncActTime(new Date());
    });
  }

  function setDayType(dayType: DayType) {
    state.value.todayWork.dayType = dayType;
    if (dayType !== "HOL" && !state.value.todayWork.isOt) {
      state.value.todayWork.remark = null;
    }
    if (isDayOff(dayType)) {
      state.value.todayWork.isOt = false;
      Object.assign(state.value.todayWork, clearAnchors(state.value.todayWork));
    }
  }

  function setRemark(remark: string) {
    state.value.todayWork.remark = remark.trim() || null;
  }

  function toggleOt() {
    const next = !state.value.todayWork.isOt;
    const work: Work = { ...state.value.todayWork, isOt: next };
    if (!next) {
      if (work.dayType !== "HOL") {
        work.remark = null;
      }
      Object.assign(work, clearAnchors(work));
    }
    state.value.todayWork = work;
  }

  function setMainEnd(hhmm: string) {
    if (!hhmm) {
      return;
    }
    const work = state.value.todayWork;
    const mainEnd = hhmmToDateTime(work.workDate, hhmm);
    if (!work.rawEnd) {
      const anchors = syncFromMainEnd(work.workDate, mainEnd);
      state.value.todayWork = { ...work, ...anchors };
      return;
    }
    state.value.todayWork = withOtRecalc(work, "main_end", { mainEnd });
  }

  function setOtStart(hhmm: string) {
    if (!hhmm) {
      return;
    }
    const work = state.value.todayWork;
    const otStart = hhmmToDateTime(work.workDate, hhmm);
    if (!work.rawEnd) {
      const anchors = syncFromOtStart(work.workDate, otStart);
      state.value.todayWork = { ...work, ...anchors };
      return;
    }
    state.value.todayWork = withOtRecalc(work, "ot_start", { otStart });
  }

  function setWorkSettings(payload: DaySettingsFields) {
    const finalIsOt = isDayOff(payload.dayType) ? false : payload.isOt;
    const work: Work = {
      ...state.value.todayWork,
      dayType: payload.dayType,
      isOt: finalIsOt,
      lateIn: payload.lateIn,
      earlyOut: payload.earlyOut,
      remark: payload.remark,
    };

    if (!finalIsOt) {
      Object.assign(work, clearAnchors(work));
    }

    state.value.todayWork = work;
  }

  async function saveWorkSettings() {
    await runAction(async () => {
      const work = state.value.todayWork;
      if (!work.rawEnd) {
        Object.assign(work, clearAnchors(work));
      }
      const patch = toSettingsPatch(work);
      const updated = await applyWorkWrite(() => patchWork(userId, patch), recalcAnchors(work), {
        op: "patch",
        workDate: work.workDate,
        body: patch,
      });
      await afterWeekEdit(recalcAnchors(updated));
    });
  }

  async function setWeekIn(workDate: string, hhmm: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const rawStart = hhmmToDateTime(workDate, hhmm);
      let work: Work = { ...existing, rawStart };
      if (work.isOt && work.rawEnd) {
        work = withOtRecalc(work, "raw_start");
      }
      const patch = toWorkPatch(work, { rawStart, workDate });
      const updated = await applyWorkWrite(() => checkIn(userId, patch), work, {
        op: "in",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function setWeekOut(workDate: string, hhmm: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      if (!canCheckOutHalfDay(existing.dayType, hhmm)) {
        throw new Error(`오후반차는 ${WorkPolicy.HALF_DAY_HHMM} 이후에만 퇴근할 수 있습니다.`);
      }
      const rawEnd = hhmmToDateTime(workDate, hhmm);
      const { work, cancelled } = otOnCheckout({ ...existing, rawEnd }, rawEnd!);
      const patch = toWorkPatch(work, { rawEnd, workDate });
      const updated = await applyWorkWrite(() => checkOut(userId, patch), work, { op: "out", workDate, body: patch });
      if (cancelled) {
        showToast(OT_MAIN_SHORT_TOAST);
      }
      await afterWeekEdit(updated);
    });
  }

  async function setWeekMainEnd(workDate: string, hhmm: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const mainEnd = hhmmToDateTime(workDate, hhmm);
      let work: Work;
      if (existing.rawEnd) {
        work = withOtRecalc({ ...existing, mainEnd }, "main_end", { mainEnd });
      } else {
        const anchors = syncFromMainEnd(workDate, mainEnd);
        work = { ...existing, ...anchors };
      }
      const patch = toWorkPatch(work, { workDate });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function addWeekendOt(workDate: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const work: Work = {
        ...existing,
        workDate,
        dayType: "NOM",
        isOt: true,
      };
      const patch: WorkPatch = {
        workDate,
        dayType: "NOM",
        isOt: true,
      };
      const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function deleteWeekendOt(workDate: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const work: Work = {
        ...existing,
        isOt: false,
        otStart: null,
        otEnd: null,
        remark: null,
      };
      const patch: WorkPatch = {
        workDate,
        dayType: "NOM",
        isOt: false,
        remark: null,
        clearOtStart: true,
        clearOtEnd: true,
      };
      const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function setWeekOtStart(workDate: string, hhmm: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const otStart = hhmmToDateTime(workDate, hhmm);
      if (isWeekendDate(workDate)) {
        const work: Work = { ...existing, workDate, dayType: "NOM", isOt: true, otStart };
        const patch: WorkPatch = {
          workDate,
          dayType: "NOM",
          isOt: true,
          otStart,
          remark: remarkForApi(existing),
        };
        const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
          op: "patch",
          workDate,
          body: patch,
        });
        await afterWeekEdit(updated);
        return;
      }
      const work = withOtRecalc({ ...existing, otStart }, "ot_start", {
        otStart,
      });
      const patch = toWorkPatch(work, { workDate });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function setWeekOtEnd(workDate: string, hhmm: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const otEnd = hhmmToDateTime(workDate, hhmm);
      if (isWeekendDate(workDate)) {
        const work: Work = { ...existing, workDate, dayType: "NOM", isOt: true, otEnd };
        const patch: WorkPatch = {
          workDate,
          dayType: "NOM",
          isOt: true,
          otEnd,
          remark: remarkForApi(existing),
        };
        const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
          op: "patch",
          workDate,
          body: patch,
        });
        await afterWeekEdit(updated);
        return;
      }
      const work = withOtRecalc({ ...existing, otEnd }, "ot_end", { otEnd });
      const patch = toWorkPatch(work, { workDate });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), work, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function clearWeekIn(workDate: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const patch: WorkPatch = {
        workDate,
        dayType: existing.dayType,
        isOt: existing.isOt,
        remark: remarkForApi(existing),
        clearRawStart: true,
        clearMainEnd: true,
        clearOtStart: true,
        clearOtEnd: true,
      };
      const local = clearAnchors({ ...existing, rawStart: null });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), local, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function clearWeekOut(workDate: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const patch: WorkPatch = {
        workDate,
        dayType: existing.dayType,
        isOt: existing.isOt,
        remark: remarkForApi(existing),
        clearRawEnd: true,
        clearMainEnd: true,
        clearOtStart: true,
        clearOtEnd: true,
      };
      const local = clearAnchors({ ...existing, rawEnd: null });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), local, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(updated);
    });
  }

  async function clearWeekOtStart(workDate: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const patch = toSettingsPatch(existing, {
        workDate,
        clearMainEnd: true,
        clearOtStart: true,
      });
      const local = recalcAnchors({
        ...existing,
        mainEnd: null,
        otStart: null,
      });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), local, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(recalcAnchors(updated));
    });
  }

  async function clearWeekOtEnd(workDate: string) {
    await runAction(async () => {
      const existing = await fetchWork(userId, workDate);
      const patch = toSettingsPatch(existing, {
        workDate,
        clearOtEnd: true,
      });
      // 주말·퇴근확정: otEnd만 비움. 평일 근무중만 앵커 재계산(clearAnchors 포함).
      const keepStart = isWeekendDate(workDate) || Boolean(existing.rawEnd);
      const local = keepStart ? { ...existing, otEnd: null } : recalcAnchors({ ...existing, otEnd: null });
      const updated = await applyWorkWrite(() => patchWork(userId, patch), local, {
        op: "patch",
        workDate,
        body: patch,
      });
      await afterWeekEdit(keepStart || updated.rawEnd ? updated : recalcAnchors(updated));
    });
  }

  async function saveWeekSettings(payload: DaySettings) {
    await runAction(async () => {
      const existing = await fetchWork(userId, payload.workDate);
      const finalIsOt = isDayOff(payload.dayType) ? false : payload.isOt;

      let work: Work = {
        ...existing,
        dayType: payload.dayType,
        isOt: finalIsOt,
        lateIn: payload.lateIn,
        earlyOut: payload.earlyOut,
        remark: payload.remark,
      };

      if (!finalIsOt) {
        Object.assign(work, clearAnchors(work));
      }

      const settingsOverride: WorkPatch = {
        workDate: payload.workDate,
        dayType: payload.dayType,
        isOt: finalIsOt,
        remark: payload.remark,
        lateIn: payload.lateIn,
        earlyOut: payload.earlyOut,
        clearLateIn: !payload.lateIn,
        clearEarlyOut: !payload.earlyOut,
      };

      let patch: WorkPatch;
      if (!finalIsOt) {
        patch = toSettingsPatch(work, settingsOverride);
      } else if (!existing.isOt && finalIsOt && work.rawStart && work.rawEnd) {
        work = withOtRecalc(work, "auto");
        patch = toWorkPatch(work, settingsOverride);
      } else {
        patch = toSettingsPatch(work, settingsOverride);
      }
      const updated = await applyWorkWrite(() => patchWork(userId, patch), recalcAnchors(work), {
        op: "patch",
        workDate: payload.workDate,
        body: patch,
      });
      await afterWeekEdit(recalcAnchors(updated));
    });
  }

  async function afterWeekEdit(updated: Work) {
    await refreshWeek(updated);
  }

  async function shiftWeek(delta: number) {
    if (state.value.isLoading || state.value.isActionLoading) {
      return;
    }
    state.value.isLoading = true;
    state.value.errorMessage = null;
    try {
      referenceDate.value = shiftDateKey(referenceDate.value, delta * 7);
      await loadWeekReport();
    } catch (error) {
      state.value.errorMessage = apiErrMsg(error);
    } finally {
      state.value.isLoading = false;
    }
  }

  async function goToThisWeek() {
    if (isCurrentWeek.value || state.value.isLoading || state.value.isActionLoading) {
      return;
    }
    referenceDate.value = currentDateKey();
    state.value.isLoading = true;
    state.value.errorMessage = null;
    try {
      await loadWeekReport();
    } catch (error) {
      state.value.errorMessage = apiErrMsg(error);
    } finally {
      state.value.isLoading = false;
    }
  }

  async function retry() {
    await loadDashboard();
  }

  async function runAction(callback: () => Promise<void>) {
    loadGen += 1;
    state.value.isActionLoading = true;
    state.value.errorMessage = null;
    try {
      await callback();
    } catch (error) {
      state.value.errorMessage = apiErrMsg(error);
    } finally {
      state.value.isActionLoading = false;
    }
  }

  onMounted(() => {
    void loadDashboard();
    void resumeAfterReconnect();
  });

  onUnmounted(() => {
    if (toastTimerId !== null) {
      window.clearTimeout(toastTimerId);
    }
  });

  return {
    state,
    referenceDate,
    isCurrentWeek,
    actTime,
    isActTimeEditable,
    isActTimeLocked,
    applyPickedTime,
    syncActTime,
    onClockTick,
    ensureTodayWork,
    resumeAfterReconnect,
    canCheckIn,
    canCheckOut,
    loadDashboard,
    shiftWeek,
    goToThisWeek,
    retry,
    handleCheckIn,
    handleCheckOut,
    setDayType,
    setRemark,
    toggleOt,
    setWorkSettings,
    setMainEnd,
    setOtStart,
    saveWorkSettings,
    setWeekIn,
    setWeekOut,
    setWeekMainEnd,
    setWeekOtStart,
    setWeekOtEnd,
    clearWeekIn,
    clearWeekOut,
    clearWeekOtStart,
    clearWeekOtEnd,
    saveWeekSettings,
    addWeekendOt,
    deleteWeekendOt,
  };
}

const OT_MAIN_SHORT_TOAST = "일반근무가 8시간 미만이라 야근이 취소되었습니다.";

function otOnCheckout(work: Work, rawEnd: string): { work: Work; cancelled: boolean } {
  if (!work.isOt) {
    return { work: { ...work, rawEnd }, cancelled: false };
  }

  const next = withOtRecalc({ ...work, rawEnd }, "raw_end");
  const calc = withCalc({ ...next, rawEnd });
  if (calc.main < WorkPolicy.STD_WORK) {
    return { work: clearAnchors({ ...next, rawEnd, isOt: false }), cancelled: true };
  }
  return { work: next, cancelled: false };
}

/** 근무 설정 저장: isOt·remark·dayType·lateIn·earlyOut 전송. 퇴근 전에는 앵커 필드도 DB에서 비움. */
function toSettingsPatch(work: Work, override: WorkPatch = {}): WorkPatch {
  const { mainEnd: _mainEnd, otStart: _otStart, otEnd: _otEnd, ...safeOverride } = override;
  const hasCheckout = Boolean(safeOverride.rawEnd ?? work.rawEnd);
  const isWeekend = isWeekendDate(safeOverride.workDate ?? work.workDate);
  const lateIn = safeOverride.lateIn !== undefined ? safeOverride.lateIn : (work.lateIn ?? null);
  const earlyOut = safeOverride.earlyOut !== undefined ? safeOverride.earlyOut : (work.earlyOut ?? null);
  return {
    workDate: work.workDate,
    dayType: safeOverride.dayType ?? work.dayType,
    isOt: safeOverride.isOt ?? work.isOt,
    remark: safeOverride.remark !== undefined ? safeOverride.remark : remarkForApi(work),
    lateIn,
    earlyOut,
    clearLateIn: !lateIn,
    clearEarlyOut: !earlyOut,
    ...(hasCheckout || isWeekend
      ? {}
      : {
          clearMainEnd: true,
          clearOtStart: true,
          clearOtEnd: true,
        }),
    ...safeOverride,
  };
}

function clearAnchors(work: Work): Work {
  return { ...work, mainEnd: null, otStart: null, otEnd: null };
}

function recalcAnchors(work: Work): Work {
  if (work.rawEnd) {
    return work;
  }
  return withCalc(clearAnchors(work));
}

function toWorkPatch(work: Work, override: WorkPatch = {}): WorkPatch {
  const hasCheckout = Boolean(override.rawEnd ?? work.rawEnd);
  const merged = { ...work, ...override };
  const mainStart = merged.rawStart ?? null;

  if (!hasCheckout) {
    return {
      ...toSettingsPatch(work, override),
      mainStart,
    };
  }

  const calc = withCalc(merged);
  return {
    workDate: work.workDate,
    dayType: merged.dayType,
    isOt: merged.isOt,
    remark: remarkForApi(merged),
    mainEnd: calc.mainEnd,
    mainStart,
    otStart: calc.otStart,
    otEnd: calc.otEnd,
    clearMainEnd: calc.mainEnd == null,
    clearOtStart: !merged.isOt || !calc.otStart,
    clearOtEnd: !merged.isOt,
    ...override,
  };
}

function remarkForApi(work: Work): string | null {
  if (work.dayType === "HOL" || work.isOt || isShortWork(work.dayType, work.earlyOut, work.lateIn)) {
    return work.remark?.trim() || null;
  }
  return null;
}

function statusOf(work: Work): TodayStatus {
  if (isWeekendDate(work.workDate)) {
    if (work.otEnd) {
      return "DONE";
    }
    if (work.otStart) {
      return "WORKING";
    }
    return "BEFORE_CHECK_IN";
  }
  if (work.rawEnd) {
    return "DONE";
  }
  if (work.rawStart) {
    return "WORKING";
  }
  return "BEFORE_CHECK_IN";
}

function mergeWeekToday(weekly: WeekReport, today: Work, asOf = new Date()): WeekReport {
  const todayDate = localDateKey(asOf);
  const calculatedToday = withCalc(today, asOf);
  const days = weekly.days.map((day) => mergeDayToday(day, calculatedToday, todayDate));
  const mainMin = days.reduce((sum, day) => sum + day.main, 0);
  const baseMin = weekly.summary.baseMin;
  const remMin = Math.max(baseMin - mainMin, 0);
  const daysAfterCount = remainDays(todayDate, weekly.weekEnd, today.rawEnd, today.dayType);
  const avgPerDayMin = avgPerDay(remMin, daysAfterCount);

  return {
    ...weekly,
    summary: {
      mainMin,
      baseMin,
      remMin,
      avgPerDayMin,
      daysAfter: daysAfterCount,
    },
    days,
  };
}

function mergeDayToday(day: WeekDay, today: Work, todayDate: string): WeekDay {
  if (day.workDate !== todayDate) {
    return day;
  }

  const dayOff = isDayOff(today.dayType);

  return {
    ...day,
    rawStart: dayOff ? null : today.rawStart,
    rawEnd: dayOff ? null : today.rawEnd,
    main: today.main,
    extra1: today.extra1,
    extra2: today.extra2,
    isOt: today.isOt,
    mainEnd: today.mainEnd ?? null,
    otStart: today.otStart ?? null,
    otEnd: today.otEnd ?? null,
    dayType: today.dayType,
    lateIn: dayOff ? null : (today.lateIn ?? null),
    earlyOut: dayOff ? null : (today.earlyOut ?? null),
    remark: today.remark,
  };
}

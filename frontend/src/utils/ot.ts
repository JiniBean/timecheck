import type { DayType, WeekDay, WeekReport, Work } from "../types/dashboard";
import { formatDateTime, formatHm, parseDateTime } from "./time";
import { WorkPolicy } from "./workPolicy";

// --- Recalc ---

export type OtRecalcTrigger = "auto" | "raw_start" | "raw_end" | "checkout_repeat" | "main_end" | "ot_start" | "ot_end";

export interface OtAnchorPatch {
  mainEnd?: string | null;
  otStart?: string | null;
  otEnd?: string | null;
  clearMainEnd?: boolean;
  clearOtStart?: boolean;
  clearOtEnd?: boolean;
}

/** 야근 앵커(mainEnd·otStart·otEnd)를 트리거에 맞게 갱신합니다. */
export function recalcOtAnchors(
  work: Pick<Work, "workDate" | "rawStart" | "rawEnd" | "dayType" | "isOt" | "mainEnd" | "otStart" | "otEnd">,
  trigger: OtRecalcTrigger,
  patch?: OtAnchorPatch,
): OtAnchorPatch {
  if (!work.isOt) {
    return {
      clearMainEnd: true,
      clearOtStart: true,
      clearOtEnd: true,
    };
  }

  const rawStart = parseDateTime(work.rawStart);
  const rawEnd = parseDateTime(work.rawEnd);
  if (!rawStart || !rawEnd) {
    return {};
  }

  const workDate = work.workDate;
  const truncatedEnd = truncateToTenMinutes(rawEnd);

  switch (trigger) {
    case "checkout_repeat":
      return {
        mainEnd: work.mainEnd ?? undefined,
        otStart: work.otStart ?? undefined,
        otEnd: formatDateTime(workDate, truncatedEnd),
      };
    case "ot_end": {
      const otEnd = parseDateTime(patch?.otEnd ?? work.otEnd) ?? truncatedEnd;
      return {
        mainEnd: work.mainEnd ?? undefined,
        otStart: work.otStart ?? undefined,
        otEnd: formatDateTime(workDate, truncateToTenMinutes(otEnd)),
      };
    }
    case "main_end": {
      const mainEnd = enforceMainEnd(workDate, parseDateTime(patch?.mainEnd ?? work.mainEnd) ?? coreEndAt(workDate));
      const otStart = addMinutes(mainEnd, WorkPolicy.BREAK_OVER);
      return {
        mainEnd: formatDateTime(workDate, mainEnd),
        otStart: formatDateTime(workDate, otStart),
        otEnd: formatDateTime(workDate, truncatedEnd),
      };
    }
    case "ot_start": {
      const otStart =
        parseDateTime(patch?.otStart ?? work.otStart) ?? addMinutes(coreEndAt(workDate), WorkPolicy.BREAK_OVER);
      const mainEnd = enforceMainEnd(workDate, addMinutes(otStart, -WorkPolicy.BREAK_OVER));
      return {
        mainEnd: formatDateTime(workDate, mainEnd),
        otStart: formatDateTime(workDate, otStart),
        otEnd: formatDateTime(workDate, truncatedEnd),
      };
    }
    case "raw_start":
    case "raw_end":
    case "auto":
    default:
      return autoOtAnchors(work);
  }
}

/** 출퇴근 기준 자동 야근 앵커 (기본 main 8시간 분할) */
export function autoOtAnchors(work: Pick<Work, "workDate" | "rawStart" | "rawEnd" | "dayType">): OtAnchorPatch {
  const rawStart = parseDateTime(work.rawStart);
  const rawEnd = parseDateTime(work.rawEnd);
  if (!rawStart || !rawEnd) {
    return {};
  }

  const workDate = work.workDate;
  const otEnd = truncateToTenMinutes(rawEnd);
  const mainEndStd = mainEndAtStd(workDate, rawStart, work.dayType);
  const otStartRaw = addMinutes(mainEndStd, WorkPolicy.BREAK_OVER);
  const extraTotal = Math.floor(Math.max(0, minutesBetween(otStartRaw, otEnd)) / 10) * 10;

  if (extraTotal === 0) {
    const mainEnd = enforceMainEnd(workDate, otEnd);
    return {
      mainEnd: formatDateTime(workDate, mainEnd),
      otStart: null,
      otEnd: formatDateTime(workDate, otEnd),
      clearOtStart: true,
    };
  }

  const otStart = addMinutes(otEnd, -extraTotal);
  const mainEnd = enforceMainEnd(workDate, addMinutes(otStart, -WorkPolicy.BREAK_OVER));

  return {
    mainEnd: formatDateTime(workDate, mainEnd),
    otStart: formatDateTime(workDate, otStart),
    otEnd: formatDateTime(workDate, otEnd),
  };
}

export function mainMin(workDate: string, rawStart: Date, mainEnd: Date, dayType: DayType): number {
  const start = amStart(workDate, rawStart, dayType);
  let total = minutesBetween(start, mainEnd);

  const skipBreak = dayType === "PM" && rawStart.getTime() > atTime(workDate, WorkPolicy.LUNCH_END).getTime();
  if (!skipBreak) {
    total -= resolveBreakMinutes(workDate, rawStart, mainEnd);
  }

  if (dayType === "AM" || dayType === "PM") {
    total += WorkPolicy.STD_HALF;
  }

  return Math.max(0, total);
}

export function isWeekendDate(workDate: string): boolean {
  const day = new Date(`${workDate}T12:00:00`).getDay();
  return day === 0 || day === 6;
}

/**
 * 주말 체류시간 기준 휴게시간 (근로기준법 제54조).
 * 4시간 이상 30분, 8시간 이상 1시간, 이후 4시간마다 30분 추가.
 */
export function weekendBreakMinutes(stayMin: number): number {
  return Math.floor(Math.max(0, stayMin) / WorkPolicy.WEEKEND_BREAK_BLOCK_MIN) * WorkPolicy.WEEKEND_BREAK_PER_BLOCK;
}

export function weekendExtraSplit(
  workDate: string,
  otStart: Date,
  otEnd: Date,
): { extra1: number; extra2: number; extraTotal: number } {
  const rawMin = Math.max(0, minutesBetween(otStart, otEnd));
  const netMin = Math.max(0, rawMin - weekendBreakMinutes(rawMin));
  const extraTotal = Math.floor(netMin / 10) * 10;
  if (extraTotal === 0) {
    return { extra1: 0, extra2: 0, extraTotal: 0 };
  }

  const split = atTime(workDate, WorkPolicy.OT_SPLIT);
  let extra1 = 0;
  let extra2 = 0;

  if (otEnd.getTime() > split.getTime()) {
    const extra2Start = otStart.getTime() > split.getTime() ? otStart : split;
    extra2 = Math.min(extraTotal, Math.floor(minutesBetween(extra2Start, otEnd) / 10) * 10);
    extra1 = extraTotal - extra2;
  } else {
    extra1 = extraTotal;
  }

  return { extra1, extra2, extraTotal };
}

export function extraSplit(
  workDate: string,
  otStart: Date,
  otEnd: Date,
): { extra1: number; extra2: number; extraTotal: number } {
  const extraRaw = Math.max(0, minutesBetween(otStart, otEnd));
  const extraTotal = Math.floor(extraRaw / 10) * 10;
  if (extraTotal === 0) {
    return { extra1: 0, extra2: 0, extraTotal: 0 };
  }

  const split = atTime(workDate, WorkPolicy.OT_SPLIT);
  let extra1 = 0;
  let extra2 = 0;

  if (otEnd.getTime() > split.getTime()) {
    const extra2Start = otStart.getTime() > split.getTime() ? otStart : split;
    extra2 = minutesBetween(extra2Start, otEnd);
    extra1 = extraTotal - extra2;
  } else {
    extra1 = extraTotal;
  }

  return { extra1, extra2, extraTotal };
}

export function setAnchorPatch(work: Work, patch: OtAnchorPatch): Work {
  const next: Work = { ...work };
  if (patch.clearMainEnd) {
    next.mainEnd = null;
  } else if (patch.mainEnd !== undefined) {
    next.mainEnd = patch.mainEnd;
  }
  if (patch.clearOtStart) {
    next.otStart = null;
  } else if (patch.otStart !== undefined) {
    next.otStart = patch.otStart;
  }
  if (patch.clearOtEnd) {
    next.otEnd = null;
  } else if (patch.otEnd !== undefined) {
    next.otEnd = patch.otEnd;
  }
  return next;
}

export interface OtPreviewDisplay {
  mainEnd: string | null;
  otStart: string | null;
  otCoreEligible: boolean;
}

export function coreEndAt(workDate: string): Date {
  return atTime(workDate, WorkPolicy.CORE_END);
}

export function isBeforeCore(mainEnd: Date, workDate: string): boolean {
  return mainEnd.getTime() < coreEndAt(workDate).getTime();
}

export function syncFromMainEnd(workDate: string, mainEnd: string): { mainEnd: string; otStart: string } {
  const mainEndDt = enforceMainEnd(workDate, parseDateTime(mainEnd)!);
  return {
    mainEnd: formatDateTime(workDate, mainEndDt),
    otStart: formatDateTime(workDate, addMinutes(mainEndDt, WorkPolicy.BREAK_OVER)),
  };
}

export function syncFromOtStart(workDate: string, otStart: string): { mainEnd: string; otStart: string } {
  const otStartDt = parseDateTime(otStart)!;
  const mainEndDt = enforceMainEnd(workDate, addMinutes(otStartDt, -WorkPolicy.BREAK_OVER));
  return {
    mainEnd: formatDateTime(workDate, mainEndDt),
    otStart: formatDateTime(workDate, otStartDt),
  };
}

/**
 * 일반근무 8시간(480분)이 채워지는 시각을 산출합니다.
 */
export function mainEndAtStd(workDate: string, rawStart: Date, dayType: DayType): Date {
  let cursor = addMinutes(rawStart, 60);
  const maxEnd = addMinutes(rawStart, 16 * 60);

  while (cursor.getTime() <= maxEnd.getTime()) {
    if (mainMin(workDate, rawStart, cursor, dayType) >= WorkPolicy.STD_WORK) {
      return cursor;
    }
    cursor = addMinutes(cursor, 1);
  }

  return maxEnd;
}

/**
 * 야근 표시용 mainEnd·otStart (미저장).
 * 퇴근 전 3단계: 코어미준수 / 코어준수·main8h미만 / main8h충족
 */
export function otPreview(
  work: Pick<Work, "workDate" | "rawStart" | "rawEnd" | "dayType" | "isOt" | "mainEnd" | "otStart" | "otEnd">,
  asOf?: Date,
): OtPreviewDisplay {
  if (!work.isOt || !work.rawStart) {
    return { mainEnd: null, otStart: null, otCoreEligible: true };
  }

  if (work.rawEnd) {
    const auto = autoOtAnchors(work);
    const mainEndStr = work.mainEnd ?? auto.mainEnd ?? null;
    const otStartStr = work.otStart ?? auto.otStart ?? null;
    const mainEndDt = parseDateTime(mainEndStr);
    const eligible = Boolean(mainEndDt && !isBeforeCore(mainEndDt, work.workDate));
    return {
      mainEnd: mainEndStr,
      otStart: eligible ? otStartStr : null,
      otCoreEligible: eligible,
    };
  }

  if (!work.rawEnd && work.mainEnd) {
    const mainEndDt = parseDateTime(work.mainEnd);
    if (!mainEndDt) {
      return { mainEnd: null, otStart: null, otCoreEligible: true };
    }
    const eligible = !isBeforeCore(mainEndDt, work.workDate);
    const otStartStr = work.otStart ?? formatDateTime(work.workDate, addMinutes(mainEndDt, WorkPolicy.BREAK_OVER));
    return {
      mainEnd: work.mainEnd,
      otStart: eligible ? otStartStr : null,
      otCoreEligible: eligible,
    };
  }

  if (!asOf) {
    return { mainEnd: null, otStart: null, otCoreEligible: true };
  }

  const workDate = work.workDate;
  const rawStart = parseDateTime(work.rawStart);
  if (!rawStart) {
    return { mainEnd: null, otStart: null, otCoreEligible: true };
  }

  // 야근 on + 근무중: 출근+8h 기준 mainEnd/otStart를 즉시 투영 (방식 B, 현재시각 무관)
  const mainEndStd = mainEndAtStd(workDate, rawStart, work.dayType);
  const otStartRaw = addMinutes(mainEndStd, WorkPolicy.BREAK_OVER);
  let otStartDt = truncateToTenMinutes(otStartRaw);
  if (otStartDt.getTime() < otStartRaw.getTime()) {
    otStartDt = addMinutes(otStartDt, 10);
  }
  const mainEndDt = enforceMainEnd(workDate, addMinutes(otStartDt, -WorkPolicy.BREAK_OVER));

  return {
    mainEnd: formatDateTime(workDate, mainEndDt),
    otStart: formatDateTime(workDate, otStartDt),
    otCoreEligible: true,
  };
}

export function elapsedMainMin(workDate: string, rawStart: Date, asOf: Date, dayType: DayType): number {
  const end = truncateToMinute(asOf);
  const start = amStart(workDate, rawStart, dayType);
  let total = minutesBetween(start, end);

  const skipBreak = dayType === "PM" && rawStart.getTime() > atTime(workDate, WorkPolicy.LUNCH_END).getTime();
  if (!skipBreak) {
    total -= resolveBreakMinutes(workDate, rawStart, end);
  }

  if (dayType === "AM" || dayType === "PM") {
    total += WorkPolicy.STD_HALF;
  }

  const capped = total > WorkPolicy.STD_WORK ? total - WorkPolicy.BREAK_MAIN : total;
  return Math.max(0, capped);
}

function enforceMainEnd(workDate: string, candidate: Date): Date {
  const coreEnd = coreEndAt(workDate);
  return candidate.getTime() < coreEnd.getTime() ? coreEnd : candidate;
}

function amStart(workDate: string, rawStart: Date, dayType: DayType): Date {
  if (dayType !== "AM") {
    return rawStart;
  }
  const boundary = atTime(workDate, WorkPolicy.HALF_DAY_BOUNDARY);
  return rawStart.getTime() < boundary.getTime() ? boundary : rawStart;
}

function atTime(workDate: string, time: { hour: number; minute: number }): Date {
  return new Date(`${workDate}T${pad2(time.hour)}:${pad2(time.minute)}:00`);
}

export function truncateToMinute(date: Date): Date {
  const copy = new Date(date);
  copy.setSeconds(0, 0);
  return copy;
}

function truncateToTenMinutes(date: Date): Date {
  const copy = new Date(date);
  copy.setSeconds(0, 0);
  copy.setMinutes(Math.floor(copy.getMinutes() / 10) * 10);
  return copy;
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function minutesBetween(start: Date, end: Date): number {
  return Math.floor((end.getTime() - start.getTime()) / 60_000);
}

function resolveBreakMinutes(workDate: string, rawStart: Date, rawEnd: Date): number {
  const lunchStart = atTime(workDate, WorkPolicy.LUNCH_START);
  const lunchEnd = atTime(workDate, WorkPolicy.LUNCH_END);
  const overlap = overlapMinutes(rawStart, rawEnd, lunchStart, lunchEnd);
  return Math.min(overlap, WorkPolicy.BREAK_BASE);
}

function overlapMinutes(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): number {
  const start = Math.max(aStart.getTime(), bStart.getTime());
  const end = Math.min(aEnd.getTime(), bEnd.getTime());
  if (end <= start) {
    return 0;
  }
  return Math.floor((end - start) / 60_000);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

// --- Week extra aggregation ---

export interface DayExtra {
  extra1: number;
  extra2: number;
}

export function sumExtra1(days: WeekDay[], todayWorkDate: string, todayExtra?: DayExtra): number {
  return days.reduce((sum, day) => {
    const extra1 = day.workDate === todayWorkDate ? (todayExtra?.extra1 ?? day.extra1) : day.extra1;
    return sum + extra1;
  }, 0);
}

export function sumExtra2(days: WeekDay[], todayWorkDate: string, todayExtra?: DayExtra): number {
  return days.reduce((sum, day) => {
    const extra2 = day.workDate === todayWorkDate ? (todayExtra?.extra2 ?? day.extra2) : day.extra2;
    return sum + extra2;
  }, 0);
}

export function dayExtra(day: WeekDay, todayWorkDate: string, todayExtra?: DayExtra): DayExtra {
  if (day.workDate === todayWorkDate && todayExtra) {
    return todayExtra;
  }
  return {
    extra1: day.extra1,
    extra2: day.extra2,
  };
}

export function dayExtraTotal(extra: DayExtra): number {
  return extra.extra1 + extra.extra2;
}

// --- Report ---

export const OT_REPORT_NOTE = "선택적 근로시간제도 참가";

export interface OtReportRow {
  weekLabel: string;
  performDate: string;
  startTime: string;
  endTime: string;
  durationLabel: string;
  workType: "1형" | "2형";
  workDetail: string;
  note: string;
}

export interface BuiltOtReport {
  titleLine: string;
  rows: OtReportRow[];
}

interface OtDayContext {
  extra1: number;
  extra2: number;
  otStart: string | null;
  otEnd: string | null;
  remark: string | null;
}

export function buildOtReport(
  report: WeekReport,
  options: {
    todayWorkDate: string;
    otCtx?: OtDayContext;
    isLiveToday: boolean;
  },
): BuiltOtReport {
  const weekLabel = `${report.header.reportMonth}월 ${report.header.weekNum}주차`;
  const titleLine = "아래와 같이 시간외근무 실적을 보고드립니다.";

  const allDays = [...report.days, ...(report.weekendDays ?? [])];
  const rows = allDays.flatMap((day) => {
    const context = resolveOtDayContext(day, options);
    return buildRowsForDay(day.workDate, weekLabel, context);
  });

  return { titleLine, rows };
}

function resolveOtDayContext(
  day: WeekDay,
  options: {
    todayWorkDate: string;
    otCtx?: OtDayContext;
    isLiveToday: boolean;
  },
): OtDayContext {
  if (options.isLiveToday && day.workDate === options.todayWorkDate && options.otCtx) {
    return options.otCtx;
  }

  return {
    extra1: day.extra1,
    extra2: day.extra2,
    otStart: day.otStart,
    otEnd: day.otEnd,
    remark: day.remark,
  };
}

function buildRowsForDay(workDate: string, weekLabel: string, context: OtDayContext): OtReportRow[] {
  const rows: OtReportRow[] = [];
  const workDetail = context.remark?.trim() || "\u3000";

  if (context.extra1 > 0) {
    const segment = resolveSegmentTimes(workDate, context, "1형");
    rows.push(createRow(weekLabel, workDate, segment, "1형", context.extra1, workDetail));
  }

  if (context.extra2 > 0) {
    const segment = resolveSegmentTimes(workDate, context, "2형");
    rows.push(createRow(weekLabel, workDate, segment, "2형", context.extra2, workDetail));
  }

  return rows;
}

function resolveSegmentTimes(
  workDate: string,
  context: OtDayContext,
  workType: "1형" | "2형",
): { start: string; end: string } {
  if (context.otStart && context.otEnd) {
    const split = `${workDate} ${pad2(WorkPolicy.OT_SPLIT.hour)}:${pad2(WorkPolicy.OT_SPLIT.minute)}`;
    if (workType === "2형") {
      return {
        start: formatHm(split) === "-" ? "22:00" : formatHm(split),
        end: formatHm(context.otEnd),
      };
    }

    return {
      start: formatHm(context.otStart),
      end: context.extra2 > 0 ? (formatHm(split) === "-" ? "22:00" : formatHm(split)) : formatHm(context.otEnd),
    };
  }

  return { start: "-", end: "-" };
}

function createRow(
  weekLabel: string,
  workDate: string,
  segment: { start: string; end: string },
  workType: "1형" | "2형",
  minutes: number,
  workDetail: string,
): OtReportRow {
  return {
    weekLabel,
    performDate: workDate,
    startTime: segment.start,
    endTime: segment.end,
    durationLabel: formatOtDur(minutes),
    workType,
    workDetail,
    note: OT_REPORT_NOTE,
  };
}

export function formatOtDur(minutes: number): string {
  const safe = Math.max(0, minutes);
  const hour = Math.floor(safe / 60);
  const minute = safe % 60;
  return `${hour}:${String(minute).padStart(2, "0")}`;
}

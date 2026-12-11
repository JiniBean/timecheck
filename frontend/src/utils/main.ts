import type { DayType, WeekDay, WeekReport, ReportHeader, Work } from "../types/dashboard";
import { dayTypeLabel, isDayOff, isShortWork, workCellLabel } from "./dayType";
import { localDateKey } from "./localDate";
import { sumExtra1, sumExtra2, weekendExtraSplit, type DayExtra } from "./ot";
import { EMPTY_CELL } from "./reportClipboard";
import { withCalc } from "./timeCalculator";
import { formatHm, formatMinutes, parseDateTime } from "./time";
import { mondayOfDateKey, reportMonthOfWeek, shiftDateKey, weekNumberInMonth } from "./weekNav";
import { WorkPolicy } from "./workPolicy";

// --- Builder ---

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];

export interface WeekApiRsp {
  weekStart: string;
  weekEnd: string;
  records: Work[];
  department: string;
  team: string;
  name: string;
  position: string | null;
}

export function buildWeekReport(
  payload: WeekApiRsp,
  referenceDate: string,
  userId: number,
  asOf: Date = new Date(),
): WeekReport {
  const weekStart = payload.weekStart || mondayOfDateKey(referenceDate);
  const weekEnd = payload.weekEnd || shiftDateKey(weekStart, 4);
  const today = localDateKey(asOf);
  const recordMap = new Map(payload.records.map((record) => [record.workDate, record]));

  const days: WeekDay[] = [];
  const weekendDays: WeekDay[] = [];
  let mainMin = 0;
  let baseMin = 0;

  for (let offset = 0; offset < 5; offset++) {
    const workDate = shiftDateKey(weekStart, offset);
    const raw = recordMap.get(workDate) ?? emptyWork(userId, workDate);
    const calculated = withCalc(raw, workDate === today ? asOf : undefined);
    days.push(toDayRow(workDate, calculated));
    mainMin += calculated.main;
    baseMin += calculated.base ?? WorkPolicy.STD_WORK;
  }

  for (let offset = 5; offset < 7; offset++) {
    const workDate = shiftDateKey(weekStart, offset);
    const raw = recordMap.get(workDate);
    if (!raw || !raw.isOt) {
      continue;
    }
    const otStartDt = parseDateTime(raw.otStart);
    const otEndDt = parseDateTime(raw.otEnd);
    const split =
      otStartDt && otEndDt ? weekendExtraSplit(workDate, otStartDt, otEndDt) : { extra1: 0, extra2: 0, extraTotal: 0 };
    weekendDays.push(
      toDayRow(workDate, {
        ...raw,
        base: 0,
        main: 0,
        extra1: split.extra1,
        extra2: split.extra2,
      }),
    );
  }

  const remMin = Math.max(baseMin - mainMin, 0);
  const refRecord = recordMap.get(referenceDate) ?? emptyWork(userId, referenceDate);
  const daysAfterCount = remainDays(referenceDate, weekEnd, refRecord.rawEnd, refRecord.dayType);

  return {
    weekStart,
    weekEnd,
    summary: {
      mainMin,
      baseMin: baseMin || WEEK_TARGET_MIN,
      remMin,
      avgPerDayMin: avgPerDay(remMin, daysAfterCount),
      daysAfter: daysAfterCount,
    },
    days,
    weekendDays,
    header: buildHeader(payload, weekStart),
  };
}

function emptyWork(userId: number, workDate: string): Work {
  return {
    userId,
    workDate,
    rawStart: null,
    rawEnd: null,
    main: 0,
    extra1: 0,
    extra2: 0,
    dayType: "NOM",
    isOt: false,
    remark: null,
  };
}

function buildHeader(payload: WeekApiRsp, weekStart: string): ReportHeader {
  return {
    department: payload.department ?? "",
    team: payload.team ?? "",
    name: payload.name ?? "",
    position: payload.position ?? null,
    reportMonth: reportMonthOfWeek(weekStart),
    weekNum: weekNumberInMonth(weekStart),
  };
}

function toDayRow(workDate: string, work: Work): WeekDay {
  const weekday = new Date(`${workDate}T12:00:00`).getDay();
  const dayOff = isDayOff(work.dayType);
  const weekdayLabel = WEEKDAY_LABELS[weekday] ?? "";

  return {
    workDate,
    weekdayLabel,
    dayLabel: formatDashboardDayLabel(workDate, weekdayLabel),
    rawStart: dayOff ? null : work.rawStart,
    rawEnd: dayOff ? null : work.rawEnd,
    main: work.main,
    extra1: work.extra1,
    extra2: work.extra2,
    isOt: work.isOt,
    mainEnd: dayOff ? null : (work.mainEnd ?? null),
    otStart: dayOff ? null : (work.otStart ?? null),
    otEnd: dayOff ? null : (work.otEnd ?? null),
    dayType: work.dayType,
    lateIn: dayOff ? null : (work.lateIn ?? null),
    earlyOut: dayOff ? null : (work.earlyOut ?? null),
    remark: work.remark,
  };
}

// --- Summary ---

export const WEEK_TARGET_MIN = 40 * 60;

export interface WeekSummary {
  main: number;
  base: number;
  goalMet: boolean;
}

export function weekSummary(
  records: Work[],
  weekStart: string,
  weekEnd: string,
  userId: number,
  asOf: Date = new Date(),
): WeekSummary {
  const report = buildWeekReport(
    {
      weekStart,
      weekEnd,
      records,
      department: "",
      team: "",
      name: "",
      position: null,
    },
    localDateKey(asOf),
    userId,
    asOf,
  );

  const main = report.summary.mainMin;
  const base = report.summary.baseMin;

  return {
    main,
    base,
    goalMet: base > 0 && main >= base,
  };
}

export interface SummaryIn {
  weeklyReport: WeekReport;
  todayWork: Work;
  todayMainMin: number;
  todayExtra?: DayExtra;
  /** 오늘 일자(yyyy-MM-dd). 미지정 시 todayWork.workDate */
  todayDateKey?: string;
  /** false이면 서버 주간 데이터만 사용(과거/미래 주 조회) */
  isLiveToday?: boolean;
}

export interface SummaryOut {
  todayMainMin: number;
  weekMainMin: number;
  weekTargetMin: number;
  weekRemMin: number;
  weekOverMin: number;
  daysAfter: number;
  avgPerDayMin: number;
  weekExtra1: number;
  weekExtra2: number;
  weekExtraTotal: number;
}

export function sumWeekMain(days: WeekDay[], todayDate: string, todayWork: Work): number {
  const includeToday = isDayOff(todayWork.dayType) || Boolean(todayWork.rawEnd);
  return days.reduce((sum, day) => {
    if (day.workDate === todayDate) {
      return sum + (includeToday ? day.main : 0);
    }
    return sum + day.main;
  }, 0);
}

/** 오늘(포함) ~ 이번 주 금요일까지 남은 평일 수. weekEnd 이후면 0 */
export function daysInclToday(todayWorkDate: string, weekEnd: string): number {
  const today = parseDateKey(todayWorkDate);
  const end = parseDateKey(weekEnd);
  if (today > end) {
    return 0;
  }

  let count = 0;
  const cursor = new Date(today);
  while (cursor <= end) {
    const dayOfWeek = cursor.getDay();
    if (dayOfWeek >= 1 && dayOfWeek <= 5) {
      count++;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  return Math.max(count, 1);
}

/** 내일 ~ 이번 주 금요일까지 남은 평일 수 (오늘 제외) */
export function daysAfter(todayWorkDate: string, weekEnd: string): number {
  const end = parseDateKey(weekEnd);
  const tomorrow = parseDateKey(shiftDateKey(todayWorkDate, 1));
  if (tomorrow > end) {
    return 0;
  }
  return daysInclToday(shiftDateKey(todayWorkDate, 1), weekEnd);
}

/** rawEnd·휴무일이면 오늘 제외, 그 외 오늘 포함 */
export function remainDays(date: string, weekEnd: string, rawEnd?: string | null, dayType?: DayType): number {
  const includeToday = !rawEnd && !isDayOff(dayType ?? "NOM");
  return includeToday ? daysInclToday(date, weekEnd) : daysAfter(date, weekEnd);
}

/** 주간 남은 분을 남은 평일 수로 나눈 값(올림) */
export function avgPerDay(weekRemMin: number, daysAfter: number): number {
  return Math.ceil(weekRemMin / Math.max(daysAfter, 1));
}

export function mainSummary(input: SummaryIn): SummaryOut {
  const { weeklyReport, todayWork, todayMainMin } = input;
  const isLiveToday = input.isLiveToday ?? true;
  const todayDate = input.todayDateKey ?? todayWork.workDate;
  const weekTargetMin = weeklyReport.summary.baseMin || WEEK_TARGET_MIN;
  const weekMainMin = isLiveToday ? sumWeekMain(weeklyReport.days, todayDate, todayWork) : weeklyReport.summary.mainMin;
  const weekRemMin = Math.max(0, weekTargetMin - weekMainMin);
  const weekOverMin = Math.max(0, weekMainMin - weekTargetMin);

  const daysAfterCount = isLiveToday
    ? remainDays(todayDate, weeklyReport.weekEnd, todayWork.rawEnd, todayWork.dayType)
    : weeklyReport.summary.daysAfter;
  const avgPerDayMin = isLiveToday ? avgPerDay(weekRemMin, daysAfterCount) : weeklyReport.summary.avgPerDayMin;

  const todayExtra = isLiveToday ? input.todayExtra : undefined;
  const allOtDays = [...weeklyReport.days, ...(weeklyReport.weekendDays ?? [])];
  const weekExtra1 = sumExtra1(allOtDays, todayDate, todayExtra);
  const weekExtra2 = sumExtra2(allOtDays, todayDate, todayExtra);

  return {
    todayMainMin,
    weekMainMin,
    weekTargetMin,
    weekRemMin,
    weekOverMin,
    daysAfter: daysAfterCount,
    avgPerDayMin,
    weekExtra1,
    weekExtra2,
    weekExtraTotal: weekExtra1 + weekExtra2,
  };
}

function parseDateKey(dateKey: string): Date {
  return new Date(`${dateKey}T12:00:00`);
}

// --- Report ---

export interface ReportTableRow {
  dateLabel: string;
  checkIn: string;
  checkOut: string;
  workLabel: string;
}

export interface ReportRemarkLine {
  index: number;
  text: string;
}

export interface WeekClip {
  titleLine: string;
  workerLine: string;
  rows: ReportTableRow[];
  totalWorkLabel: string;
  remarks: ReportRemarkLine[];
  remarksFooter: string;
}

const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];

export interface WeekClipOptions {
  todayWorkDate: string;
  todayMainMin: number;
  todayWork: Work;
  isLiveToday: boolean;
}

export function buildWeekClip(report: WeekReport, options: WeekClipOptions): WeekClip {
  const header = report.header;
  const titleLine = buildTitleLine(header);
  const workerLine = `근무자 : ${header.name || "-"}`;
  const rows = report.days.map((day) => toReportRow(day, options));
  const totalMin = sumClipMainMin(report.days, options);
  const remarks = buildRemarks(report.days);

  return {
    titleLine,
    workerLine,
    rows,
    totalWorkLabel: formatMinutes(totalMin),
    remarks,
    remarksFooter: formatRemarksFooter(remarks),
  };
}

function buildTitleLine(header: ReportHeader): string {
  const dept = header.department?.trim() ?? "";
  const team = header.team?.trim() ?? "";
  const name = header.name?.trim() ?? "";
  const rank = header.position?.trim() || "사원";
  const prefix = [dept, team, name].filter(Boolean).join(" ");
  const suffix = prefix ? `${prefix} ${rank}` : rank;
  return `${suffix} ${header.reportMonth}월 ${header.weekNum}주차 근무 결과 보고서입니다.`;
}

function toReportRow(day: WeekDay, options: WeekClipOptions): ReportTableRow {
  const main = options.isLiveToday && day.workDate === options.todayWorkDate ? options.todayMainMin : day.main;

  if (isDayOff(day.dayType)) {
    return {
      dateLabel: formatReportDate(day.workDate),
      checkIn: EMPTY_CELL,
      checkOut: EMPTY_CELL,
      workLabel: workCellLabel(day.dayType, main),
    };
  }

  return {
    dateLabel: formatReportDate(day.workDate),
    checkIn: formatHm(day.rawStart) === "-" ? EMPTY_CELL : formatHm(day.rawStart),
    checkOut: formatHm(day.mainEnd) === "-" ? EMPTY_CELL : formatHm(day.mainEnd),
    workLabel: workCellLabel(day.dayType, main),
  };
}

/** 월/일 (선행 0 없음). 예: "8/18" */
export function formatMonthDay(workDate: string): string {
  const date = new Date(`${workDate}T12:00:00`);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${month}/${day}`;
}

/** 대시보드 표 요일 셀: "월(8/18)" */
export function formatDashboardDayLabel(workDate: string, weekdayLabel: string): string {
  return `${weekdayLabel}(${formatMonthDay(workDate)})`;
}

export function formatReportDate(workDate: string): string {
  const date = new Date(`${workDate}T12:00:00`);
  const weekday = WEEKDAY_KO[date.getDay()];
  return `${formatMonthDay(workDate)}(${weekday})`;
}

function clipDayMainMin(day: WeekDay): number {
  if (isDayOff(day.dayType)) {
    return WorkPolicy.STD_WORK;
  }
  return day.main;
}

function sumClipMainMin(days: WeekDay[], options: WeekClipOptions): number {
  if (options.isLiveToday) {
    return sumWeekMain(days, options.todayWorkDate, options.todayWork);
  }
  return days.reduce((sum, day) => sum + clipDayMainMin(day), 0);
}

function buildRemarks(days: WeekDay[]): ReportRemarkLine[] {
  return days
    .filter((day) => day.dayType !== "NOM" || isShortWork(day.dayType, day.earlyOut, day.lateIn))
    .sort((a, b) => a.workDate.localeCompare(b.workDate))
    .map((day, index) => ({
      index: index + 1,
      text: `${day.workDate}(${day.weekdayLabel}) ${formatRemarkLine(day)}`,
    }));
}

function formatRemarkLine(day: WeekDay): string {
  const typeLabel = isShortWork(day.dayType, day.earlyOut, day.lateIn) ? "단축근무" : dayTypeLabel(day.dayType);
  const remark = day.remark?.trim();
  if (remark) {
    if (day.dayType === "HOL") {
      return remark;
    }
    return `${remark} ${typeLabel}`;
  }
  return typeLabel;
}

function formatRemarksFooter(remarks: ReportRemarkLine[]): string {
  if (remarks.length === 0) {
    return "";
  }
  const lines = remarks.map((line) => `${line.index}. ${line.text}`);
  return `비고:\n${lines.join("\n")}`;
}

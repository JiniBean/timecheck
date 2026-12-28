import type { DayType, WeekDay, Work } from "../types/dashboard";
import { localDateKey } from "./localDate";
import { isDayOff } from "./dayType";
import {
  setAnchorPatch,
  autoOtAnchors,
  elapsedMainMin,
  extraSplit,
  isWeekendDate,
  mainMin,
  recalcOtAnchors,
  otPreview,
  truncateToMinute,
  weekendExtraSplit,
  type OtRecalcTrigger,
} from "./ot";

export { otPreview, type OtPreviewDisplay } from "./ot";
import { formatDateTime, parseDateTime } from "./time";
import { WorkPolicy } from "./workPolicy";

export type { OtRecalcTrigger };

export interface CalcInput {
  workDate: string;
  rawStart: string | null;
  rawEnd: string | null;
  dayType: DayType;
  isOt: boolean;
  lateIn?: string | null;
  earlyOut?: string | null;
  mainEnd?: string | null;
  otStart?: string | null;
  otEnd?: string | null;
}

export interface CalcResult {
  base: number;
  main: number;
  extra1: number;
  extra2: number;
  otStart: string | null;
  otEnd: string | null;
  mainEnd: string | null;
}

export function toCalcInput(work: Work): CalcInput {
  return {
    workDate: work.workDate,
    rawStart: work.rawStart,
    rawEnd: work.rawEnd,
    dayType: work.dayType,
    isOt: work.isOt,
    lateIn: work.lateIn ?? null,
    earlyOut: work.earlyOut ?? null,
    mainEnd: work.mainEnd ?? null,
    otStart: work.otStart ?? null,
    otEnd: work.otEnd ?? null,
  };
}

/** 출근만 있고 퇴근이 없는 진행 중 근무 */
export function isWorking(
  work: Pick<Work, "rawStart" | "rawEnd" | "dayType" | "workDate" | "otStart" | "otEnd">,
): boolean {
  if (isDayOff(work.dayType)) {
    return false;
  }
  if (isWeekendDate(work.workDate)) {
    return Boolean(work.otStart && !work.otEnd);
  }
  return Boolean(work.rawStart && !work.rawEnd);
}

export interface WeekDayCtx {
  isToday: boolean;
  rawStart: string | null;
  rawEnd: string | null;
  mainEnd: string | null;
  mainMin: number;
  dayType: DayType;
  isOt: boolean;
  isOff: boolean;
  isWorking: boolean;
  lateIn: string | null;
  earlyOut: string | null;
}

/** 주간 행 + 오늘 병합본 기준 당일 근무 컨텍스트 */
export function weekDayCtx(day: WeekDay, todayDateKey: string, mergedToday: Work): WeekDayCtx {
  const isToday = day.workDate === todayDateKey;
  const rawStart = isToday ? mergedToday.rawStart : day.rawStart;
  const rawEnd = isToday ? mergedToday.rawEnd : day.rawEnd;
  const mainEnd = isToday ? (mergedToday.mainEnd ?? null) : day.mainEnd;
  const mainMin = isToday ? mergedToday.main : day.main;
  const dayType = isToday ? mergedToday.dayType : day.dayType;
  const isOt = isToday ? mergedToday.isOt : day.isOt;
  const lateIn = isToday ? (mergedToday.lateIn ?? null) : day.lateIn;
  const earlyOut = isToday ? (mergedToday.earlyOut ?? null) : day.earlyOut;
  const otStart = isToday ? (mergedToday.otStart ?? null) : day.otStart;
  const otEnd = isToday ? (mergedToday.otEnd ?? null) : day.otEnd;
  const slice = { rawStart, rawEnd, dayType, workDate: day.workDate, otStart, otEnd };
  return {
    isToday,
    rawStart,
    rawEnd,
    mainEnd,
    mainMin,
    dayType,
    isOt,
    isOff: isDayOff(dayType),
    isWorking: isWorking(slice),
    lateIn,
    earlyOut,
  };
}

/**
 * 실시간 계산에 쓸 오늘 Work.
 * todayWork(출근 버튼·API)를 우선하고, 주간 테이블 row는 빈 값 보조로 병합합니다.
 * 전제: todayWork.workDate === todayDate (불일치 시 호출 전 ensureTodayWork로 갱신).
 */
export function mergeToday(todayWork: Work, weekDays: WeekDay[], todayDate: string = localDateKey()): Work {
  const row = weekDays.find((day) => day.workDate === todayDate);

  return {
    ...todayWork,
    workDate: todayDate,
    rawStart: pickTimeValue(todayWork.rawStart, row?.rawStart),
    rawEnd: pickTimeValue(todayWork.rawEnd, row?.rawEnd),
    dayType: todayWork.dayType,
    isOt: todayWork.isOt,
    remark: todayWork.remark,
    mainEnd: todayWork.mainEnd ?? row?.mainEnd ?? null,
    otStart: todayWork.otStart ?? row?.otStart ?? null,
    otEnd: todayWork.otEnd ?? row?.otEnd ?? null,
  };
}

function pickTimeValue(primary: string | null | undefined, fallback: string | null | undefined): string | null {
  if (primary != null && primary !== "") {
    return primary;
  }
  if (fallback != null && fallback !== "") {
    return fallback;
  }
  return null;
}

/** DB 원시값 + 계산 필드를 합친 Work (표시·집계용) */
export function withCalc(work: Work, asOf?: Date): Work {
  const calc = calcResult(work, asOf);
  // 근무중 live 투영(otEnd=now 등)은 Work 앵커에 쓰지 않음. 미리보기는 calcResult/otCtx만 사용.
  const live = asOf != null && isWorking(work);
  return {
    ...work,
    base: calc.base,
    main: calc.main,
    extra1: calc.extra1,
    extra2: calc.extra2,
    otStart: live ? work.otStart : calc.otStart,
    otEnd: live ? work.otEnd : calc.otEnd,
    mainEnd: live ? work.mainEnd : calc.mainEnd,
  };
}

/** 야근 앵커를 트리거에 맞게 갱신한 Work를 반환합니다. */
export function withOtRecalc(
  work: Work,
  trigger: OtRecalcTrigger,
  patch?: Parameters<typeof recalcOtAnchors>[2],
): Work {
  const anchorPatch = recalcOtAnchors(work, trigger, patch);
  const merged = setAnchorPatch(work, anchorPatch);
  return withCalc(merged);
}

export function calcResult(work: Work, asOf?: Date): CalcResult {
  const input = toCalcInput(work);
  if (isWeekendDate(input.workDate)) {
    if (!input.isOt) {
      return {
        base: 0,
        main: 0,
        extra1: 0,
        extra2: 0,
        otStart: null,
        otEnd: null,
        mainEnd: null,
      };
    }
    const otStartDt = parseDateTime(input.otStart ?? null);
    const storedEnd = parseDateTime(input.otEnd ?? null);
    // MainTable todayMainMin과 동일: live면 분 계산만 asOf로, 앵커(otEnd)는 저장값 유지
    const endForExtra = storedEnd ?? (asOf != null && otStartDt ? truncateToMinute(asOf) : null);
    const split =
      otStartDt && endForExtra
        ? weekendExtraSplit(input.workDate, otStartDt, endForExtra)
        : { extra1: 0, extra2: 0, extraTotal: 0 };
    return {
      base: 0,
      main: 0,
      extra1: split.extra1,
      extra2: split.extra2,
      otStart: input.otStart ?? null,
      otEnd: input.otEnd ?? null,
      mainEnd: null,
    };
  }
  if (isDayOff(input.dayType)) {
    return {
      base: WorkPolicy.STD_WORK,
      main: WorkPolicy.STD_WORK,
      extra1: 0,
      extra2: 0,
      otStart: null,
      otEnd: null,
      mainEnd: null,
    };
  }

  const base = calculateBase(input);
  const useLive = asOf != null && isWorking(work);
  const worked = useLive ? liveWorkMin(input, asOf) : calculateWork(input, input.dayType);

  return {
    base,
    main: clampMain(worked.main),
    extra1: worked.extra1,
    extra2: worked.extra2,
    otStart: worked.otStart,
    otEnd: worked.otEnd,
    mainEnd: worked.mainEnd,
  };
}

export function workMin(input: CalcInput): CalcResult {
  const dayType = input.dayType;

  if (isDayOff(dayType)) {
    return {
      base: WorkPolicy.STD_WORK,
      main: WorkPolicy.STD_WORK,
      extra1: 0,
      extra2: 0,
      otStart: null,
      otEnd: null,
      mainEnd: null,
    };
  }

  const base = calculateBase(input);
  const worked = calculateWork(input, dayType);
  return { base, ...worked };
}

export function liveMainMin(input: CalcInput, asOf: Date = new Date()): number {
  return liveWorkMin(input, asOf).main;
}

export function liveWorkMin(
  input: CalcInput,
  asOf: Date = new Date(),
): Pick<CalcResult, "main" | "extra1" | "extra2" | "otStart" | "otEnd" | "mainEnd"> {
  if (!input.rawStart) {
    return {
      main: 0,
      extra1: 0,
      extra2: 0,
      otStart: null,
      otEnd: null,
      mainEnd: null,
    };
  }

  const rawStart = parseDateTime(input.rawStart);
  if (!rawStart) {
    return {
      main: 0,
      extra1: 0,
      extra2: 0,
      otStart: null,
      otEnd: null,
      mainEnd: null,
    };
  }

  if (input.isOt && !input.rawEnd) {
    const preview = otPreview(
      {
        workDate: input.workDate,
        rawStart: input.rawStart,
        rawEnd: input.rawEnd,
        dayType: input.dayType,
        isOt: input.isOt,
        mainEnd: input.mainEnd ?? null,
        otStart: input.otStart ?? null,
        otEnd: input.otEnd ?? null,
      },
      asOf,
    );
    // 야근 지정 근무중: 일반근무 분은 투영 mainEnd 기준으로 고정 (펀치카드 일반 퇴근과 동일)
    const projectedMainEnd = parseDateTime(preview.mainEnd);
    const main = projectedMainEnd
      ? mainMin(input.workDate, rawStart, projectedMainEnd, input.dayType)
      : elapsedMainMin(input.workDate, rawStart, asOf, input.dayType);

    const otStartDt = parseDateTime(preview.otStart);
    const otEndDt = truncateToMinute(asOf);
    const hasExtra = otStartDt != null && otEndDt.getTime() > otStartDt.getTime();
    const { extra1, extra2 } = hasExtra ? extraSplit(input.workDate, otStartDt, otEndDt) : { extra1: 0, extra2: 0 };

    return {
      main,
      extra1,
      extra2,
      otStart: preview.otStart,
      otEnd: hasExtra ? formatDateTime(input.workDate, otEndDt) : null,
      mainEnd: preview.mainEnd,
    };
  }

  const rawEnd = input.rawEnd ?? formatDateTime(input.workDate, truncateToMinute(asOf));
  const result = workMin({ ...input, rawEnd });
  return {
    main: result.main,
    extra1: result.extra1,
    extra2: result.extra2,
    otStart: result.otStart,
    otEnd: result.otEnd,
    mainEnd: result.mainEnd,
  };
}

function calculateBase(input: CalcInput): number {
  let offMin = 0;

  if (input.lateIn) {
    offMin += minutesBetween(
      atTime(input.workDate, WorkPolicy.STD_START),
      atTime(input.workDate, parseHm(input.lateIn)),
    );
  }

  if (input.earlyOut) {
    offMin += minutesBetween(
      atTime(input.workDate, parseHm(input.earlyOut)),
      atTime(input.workDate, WorkPolicy.STD_END),
    );
  }

  offMin = Math.min(offMin, WorkPolicy.STD_WORK);
  return Math.max(WorkPolicy.STD_WORK - offMin, 0);
}

function calculateWork(
  input: CalcInput,
  dayType: DayType,
): Pick<CalcResult, "main" | "extra1" | "extra2" | "otStart" | "otEnd" | "mainEnd"> {
  const rawStart = parseDateTime(input.rawStart);
  const rawEnd = parseDateTime(input.rawEnd);

  if (!rawStart || !rawEnd) {
    return {
      main: 0,
      extra1: 0,
      extra2: 0,
      otStart: null,
      otEnd: null,
      mainEnd: null,
    };
  }

  if (input.isOt) {
    return calculateOtWork(input, dayType, rawStart, rawEnd);
  }

  const end = creditedEnd(input.workDate, rawEnd, input.earlyOut);
  const total = mainMin(input.workDate, rawStart, end, dayType);
  const main = clampMain(total > WorkPolicy.STD_WORK ? total - WorkPolicy.BREAK_MAIN : total);
  return {
    main,
    extra1: 0,
    extra2: 0,
    otStart: null,
    otEnd: null,
    mainEnd: formatDateTime(input.workDate, end),
  };
}

/** 조기퇴근 공지 시각이 실제 종료보다 이를 때만 공지 시각을 씀. lateIn도 같은 자리에서 출근 인정 시각을 바꿀 수 있음 */
function creditedEnd(workDate: string, rawEnd: Date, earlyOut: string | null | undefined): Date {
  if (!earlyOut) {
    return rawEnd;
  }
  const noticeEnd = atTime(workDate, parseHm(earlyOut));
  return noticeEnd.getTime() < rawEnd.getTime() ? noticeEnd : rawEnd;
}

function calculateOtWork(
  input: CalcInput,
  dayType: DayType,
  rawStart: Date,
  rawEnd: Date,
): Pick<CalcResult, "main" | "extra1" | "extra2" | "otStart" | "otEnd" | "mainEnd"> {
  const workDate = input.workDate;
  const auto = autoOtAnchors({
    workDate,
    rawStart: input.rawStart,
    rawEnd: input.rawEnd,
    dayType,
  });

  const mainEndDt =
    parseDateTime(input.mainEnd) ?? parseDateTime(auto.mainEnd ?? null) ?? atTime(workDate, WorkPolicy.CORE_END);
  const otStartDt =
    parseDateTime(input.otStart) ?? parseDateTime(auto.otStart ?? null) ?? addMinutes(mainEndDt, WorkPolicy.BREAK_OVER);
  const otEndDt = parseDateTime(input.otEnd) ?? parseDateTime(auto.otEnd ?? null) ?? truncateToMinute(rawEnd);

  const main = mainMin(workDate, rawStart, mainEndDt, dayType);
  const hasExtra = otStartDt.getTime() < otEndDt.getTime();
  const { extra1, extra2 } = hasExtra ? extraSplit(workDate, otStartDt, otEndDt) : { extra1: 0, extra2: 0 };

  return {
    main,
    extra1,
    extra2,
    otStart: hasExtra ? formatDateTime(workDate, otStartDt) : null,
    otEnd: formatDateTime(workDate, otEndDt),
    mainEnd: formatDateTime(workDate, mainEndDt),
  };
}

function parseHm(value: string): { hour: number; minute: number } {
  const [h, m] = value.slice(0, 5).split(":");
  return {
    hour: Math.min(23, Math.max(0, parseInt(h ?? "0", 10) || 0)),
    minute: Math.min(59, Math.max(0, parseInt(m ?? "0", 10) || 0)),
  };
}

function atTime(workDate: string, time: { hour: number; minute: number }): Date {
  return new Date(`${workDate}T${pad2(time.hour)}:${pad2(time.minute)}:00`);
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function minutesBetween(start: Date, end: Date): number {
  return Math.floor((end.getTime() - start.getTime()) / 60_000);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function clampMain(minutes: number): number {
  return Math.max(0, minutes);
}

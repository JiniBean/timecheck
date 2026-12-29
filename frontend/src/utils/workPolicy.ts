import type { DayType } from "../types/dashboard";
import { atTime, minutesBetween } from "./time";

/** Java {@link com.timecheck.policy.WorkPolicy} 와 동일 */
export const WorkPolicy = {
  STD_WORK: 480,
  STD_HALF: 240,
  HALF_DAY_BOUNDARY: { hour: 14, minute: 0 },
  HALF_DAY_HHMM: "14:00",
  BREAK_BASE: 60,
  BREAK_MAIN: 0,
  BREAK_OVER: 60,
  WEEKEND_BREAK_BLOCK_MIN: 240,
  WEEKEND_BREAK_PER_BLOCK: 30,
  STD_START: { hour: 9, minute: 0 },
  STD_END: { hour: 18, minute: 0 },
  CORE_START: { hour: 10, minute: 0 },
  CORE_END: { hour: 16, minute: 0 },
  LUNCH_START: { hour: 11, minute: 30 },
  LUNCH_END: { hour: 12, minute: 30 },
  OT_SPLIT: { hour: 22, minute: 0 },
} as const;

export function hmOf(time: { hour: number; minute: number }): string {
  return `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
}

/** 휴게 차감·반차 반영 후 일반근무 분 */
export function mainMin(workDate: string, rawStart: Date, mainEnd: Date, dayType: DayType): number {
  const isHalf = dayType === "AM" || dayType === "PM";
  const boundary = atTime(workDate, WorkPolicy.HALF_DAY_BOUNDARY).getTime();
  const start = dayType === "AM" ? new Date(Math.max(rawStart.getTime(), boundary)) : rawStart;
  const end = dayType === "PM" ? new Date(Math.min(mainEnd.getTime(), boundary)) : mainEnd;
  let total = minutesBetween(start, end);

  const lunchStart = atTime(workDate, WorkPolicy.LUNCH_START).getTime();
  const lunchEnd = atTime(workDate, WorkPolicy.LUNCH_END).getTime();
  const breakStart = Math.max(rawStart.getTime(), lunchStart);
  const breakEnd = Math.min(mainEnd.getTime(), lunchEnd);
  if (breakEnd > breakStart) {
    total -= Math.min(Math.floor((breakEnd - breakStart) / 60_000), WorkPolicy.BREAK_BASE);
  }

  if (isHalf) {
    total += WorkPolicy.STD_HALF;
  }

  return Math.max(0, total);
}

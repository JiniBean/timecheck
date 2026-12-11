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

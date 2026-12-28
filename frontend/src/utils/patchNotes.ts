import type { PatchNote, SeenPatch } from "../types/patchNotes";
import { readUserJson, writeUserJson } from "./clientStorage";

export const SEEN_PATCH_SCOPE = "seen-patch";

/** 최신 항목이 배열 첫 번째. version은 앱 버전 단일 소스. */
export const PATCH_NOTES: PatchNote[] = [
  {
    version: "0.0.7",
    date: "2026-12-28",
    title: "조기퇴근 퇴근 시각",
    items: [
      "조기퇴근 공지 시각이 실제 퇴근보다 이를 때만 공지 시각으로 퇴근과 근무시간을 계산해요.",
      "공지가 16:00이고 실제 퇴근이 17:00이면 퇴근 16:00, 근무 6시간으로 보여요.",
      "실제 퇴근이 공지보다 이르면 실제 퇴근 시각으로 계산해요.",
    ],
  },
  {
    version: "0.0.6",
    date: "2026-12-11",
    title: "주말 시간외근무",
    items: [
      "시간외근무 요약카드를 누르면 토·일 근무를 추가할 수 있어요.",
      "주말에 출근·퇴근 버튼을 누르면 시간외근무로 기록돼요.",
      "주말 휴게시간은 4시간마다 30분씩 차감돼요.",
    ],
  },
  {
    version: "0.0.5",
    date: "2026-10-22",
    title: "오프라인 근무 기록",
    items: [
      "서버·네트워크가 없어도 오늘 기준 앞뒤 3주 기록을 볼 수 있어요.",
      "오프라인에서도 출퇴근을 기록할 수 있어요.",
      "연결되면 대기 중이던 기록이 서버에 반영돼요.",
    ],
  },
  {
    version: "0.0.4",
    date: "2026-09-22",
    title: "오늘 날짜 자동 갱신",
    items: [
      "절전모드에서 다시 켰을 때 날짜가 전날로 멈춰있던 문제를 고쳤어요.",
      "이제 다른 기기에서 찍은 출퇴근도 바로 반영돼요.",
    ],
  },
  {
    version: "0.0.3",
    date: "2026-09-21",
    title: "단축근무 설정",
    items: [
      "근무 설정에 조기퇴근·늦은출근 기능이 추가되었어요.",
      "목표 근무시간이 줄고 보고서 비고에 단축근무로 표시돼요.",
    ],
  },
  {
    version: "0.0.2",
    date: "2026-08-20",
    title: "계정찾기 기능 추가",
    items: [
      "로그인 화면에서 계정찾기로 아이디를 확인할 수 있어요.",
      "이름·부서로 아이디 찾기, 아이디·이름으로 비밀번호 재설정이 가능해요.",
      "일반근무표·주간 미리보기 요일 옆에 일자를 함께 표시해요.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-08-10",
    title: "업데이트 안내",
    items: [
      "앞으로 업데이트가 있을 때마다 이렇게 알려드릴게요.\n확인 후에는 다시 뜨지 않아요.",
      "미리보기에서 야근이 있는 날 퇴근·근무 시간이 정확해졌어요.",
      "모바일에서 마지막으로 본 일반/시간외 탭을 다음에 열어도 유지해요.",
    ],
  },
];

export function latestPatchNote(): PatchNote {
  const latest = PATCH_NOTES[0];
  if (!latest) {
    throw new Error("PATCH_NOTES가 비어 있습니다.");
  }
  return latest;
}

export function markPatchSeen(userId: number, version: string): void {
  writeUserJson(SEEN_PATCH_SCOPE, userId, { version } satisfies SeenPatch);
}

/**
 * 표시할 패치노트. null이면 표시하지 않음.
 * seen이 없거나 최신과 다르면 최신 노트를 반환함. 읽음 저장은 닫기 시에만 함.
 */
export function resolvePatchNote(userId: number): PatchNote | null {
  const latest = latestPatchNote();
  const seen = readUserJson<SeenPatch>(SEEN_PATCH_SCOPE, userId);
  if (seen?.version === latest.version) {
    return null;
  }
  return latest;
}

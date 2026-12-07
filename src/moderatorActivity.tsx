import type { ModeratorNote } from "../agents/protocol";

const paths = {
  angle: "M9 17h6m-5 3h4M8.5 14.5a6 6 0 1 1 7 0c-.9.6-1 1.3-1 2.5h-5c0-1.2-.1-1.9-1-2.5Z",
  consult: "M3 10h5l4-5h8m-3-3 3 3-3 3M8 10l5 8h7m-3-3 3 3-3 3",
  check: "M8 5H5v16h14V5h-3M9 3h6v4H9zM8.5 13l2.5 2.5 4.5-5",
  discuss: "M4 4h16v12H9l-5 4V4Zm4 5h8m-8 3h5",
  agreed: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6",
  revisit: "M4 5v5h5M4.5 10a8 8 0 1 1 0 5",
  table: "M3 3h12v9H7l-4 3V3Zm15 5h3v13l-4-3h-6v-3",
  update: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.1",
};

export type ActivityKind = keyof typeof paths;
export type ModeratorActivity = { kind: ActivityKind; title: string };

/** Public event metadata selects the presentation, independently of the generated message text. */
export function moderatorActivity(note?: ModeratorNote, text = ""): ModeratorActivity {
  // The Moderator writes in the team chat's language, and the bubble's title follows it.
  const ko = /[\uac00-\ud7a3]/.test(text);
  const t = (en: string, kr: string) => (ko ? kr : en);
  if (!note) return { kind: "update", title: t("Moderator update", "모더레이터 알림") };
  switch (note.type) {
    case "angle_prompt": return { kind: "angle", title: note.angle ? `${t("Missing angle", "빠진 관점")} · ${note.angle}` : t("Missing angle", "빠진 관점") };
    case "angle_requested": return { kind: "consult", title: t("Asking Personal Agents", "Personal Agent에게 묻는 중") };
    case "check_opened": return { kind: "check", title: note.version > 1 ? t(`Agreement check · Version ${note.version}`, `합의 확인 · 버전 ${note.version}`) : t("Agreement check", "합의 확인") };
    case "check_queued": return { kind: "check", title: t("Agreement check queued", "합의 확인 대기") };
    case "check_deleted": return { kind: "check", title: t("Check deleted", "확인 삭제됨") };
    case "decision_recorded": return { kind: "update", title: t("Decision recorded without a check", "확인 없이 기록된 결정") };
    case "check_closed": return { kind: "check", title: t("Agreement check closed", "합의 확인 닫힘") };
    case "no_proposal": return { kind: "check", title: t("Proposal needed for a check", "확인하려면 제안이 필요해요") };
    case "agreement_count": return { kind: "discuss", title: t("Agreement not reached", "아직 합의되지 않음") };
    case "concern": return { kind: "discuss", title: t("Concern for discussion", "논의할 우려") };
    case "agreed": return { kind: "agreed", title: t("Decision agreed", "합의된 결정") };
    case "reopen_prompt": return { kind: "revisit", title: t("Revisit this decision?", "이 결정을 다시 논의할까요?") };
    case "reopen_result": return { kind: "revisit", title: note.reopened ? t("Decision reopened for discussion", "결정을 다시 논의해요") : t("Decision kept", "결정 유지") };
    case "agents_table": {
      const titles = ko
        ? { started: "에이전트 테이블 시작", compromise: "에이전트 테이블 · 절충안 제안", no_compromise: "에이전트 테이블 · 절충안 없음" }
        : {
          started: "Agents’ table opened",
          compromise: "Agents’ table · Proposed compromise",
          no_compromise: "Agents’ table · No compromise reached",
        };
      return { kind: "table", title: titles[note.phase] };
    }
  }
}

export function ActivityIcon({ kind, size = 18 }: { kind: ActivityKind; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[kind]} />
    </svg>
  );
}

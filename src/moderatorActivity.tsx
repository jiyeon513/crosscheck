import type { ModeratorNote } from "../agents/protocol";

/**
 * Four pictures, one per "what this means for you":
 * idea = something to think about, check = answer the check, discuss = more talk needed,
 * agreed = settled. Plain notices (update) have no icon.
 */
const paths = {
  angle: "M9 17h6m-5 3h4M8.5 14.5a6 6 0 1 1 7 0c-.9.6-1 1.3-1 2.5h-5c0-1.2-.1-1.9-1-2.5Z",
  check: "M3 13h18v8H3zM7 13V3h10v10M9.5 8l2 2 3.5-3.5",
  discuss: "M12 3 2 20h20L12 3ZM12 10v4m0 3v.1",
  agreed: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6",
  update: "",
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
    case "angle_requested": return { kind: "angle", title: t("Asking Personal Agents", "Personal Agent에게 묻는 중") };
    case "check_opened": return { kind: "check", title: note.version > 1 ? t(`Agreement check · Version ${note.version}`, `합의 확인 · 버전 ${note.version}`) : t("Agreement check", "합의 확인") };
    case "check_queued": return { kind: "update", title: t("Agreement check queued", "합의 확인 대기") };
    case "check_deleted": return { kind: "update", title: t("Check deleted", "확인 삭제됨") };
    case "decision_recorded": return { kind: "agreed", title: t("Decision recorded without a check", "확인 없이 기록된 결정") };
    case "check_closed": return { kind: "update", title: t("Agreement check closed", "합의 확인 닫힘") };
    case "no_proposal": return { kind: "check", title: t("Proposal needed for a check", "확인하려면 제안이 필요해요") };
    case "agreement_count": return { kind: "discuss", title: t("Agreement not reached", "아직 합의되지 않음") };
    case "concern": return { kind: "discuss", title: t("Concern for discussion", "논의할 우려") };
    case "agreed": return { kind: "agreed", title: t("Decision agreed", "합의된 결정") };
    case "reopen_prompt": return { kind: "discuss", title: t("Revisit this decision?", "이 결정을 다시 논의할까요?") };
    case "reopen_result": return { kind: note.reopened ? "discuss" : "agreed", title: note.reopened ? t("Decision reopened for discussion", "결정을 다시 논의해요") : t("Decision kept", "결정 유지") };
    case "agents_table": return note.phase === "started"
      ? { kind: "discuss", title: t("Agents are looking for a compromise", "에이전트가 절충안을 찾는 중") }
      : note.phase === "compromise" ? { kind: "check", title: t("The agents' compromise", "에이전트 절충안") }
      : note.phase === "fallback" ? { kind: "check", title: t("The Moderator's proposal", "모더레이터 제안") }
      : { kind: "discuss", title: t("No compromise yet", "아직 절충안 없음") };
  }
}

export function ActivityIcon({ kind, size = 18 }: { kind: ActivityKind; size?: number }) {
  if (kind === "update") return null; // plain notices carry no picture
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[kind]} />
    </svg>
  );
}

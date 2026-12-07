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
export function moderatorActivity(note?: ModeratorNote): ModeratorActivity {
  if (!note) return { kind: "update", title: "Moderator update" };
  switch (note.type) {
    case "angle_prompt": return { kind: "angle", title: note.angle ? `Missing angle · ${note.angle}` : "Missing angle" };
    case "angle_requested": return { kind: "consult", title: "Asking Personal Agents" };
    case "check_opened": return { kind: "check", title: note.version > 1 ? `Agreement check · Version ${note.version}` : "Agreement check" };
    case "check_queued": return { kind: "check", title: "Agreement check queued" };
    case "check_deleted": return { kind: "check", title: "Check deleted" };
    case "decision_recorded": return { kind: "update", title: "Decision recorded without a check" };
    case "check_closed": return { kind: "check", title: "Agreement check closed" };
    case "no_proposal": return { kind: "check", title: "Proposal needed for a check" };
    case "agreement_count": return { kind: "discuss", title: "Agreement not reached" };
    case "concern": return { kind: "discuss", title: "Concern for discussion" };
    case "agreed": return { kind: "agreed", title: "Decision agreed" };
    case "reopen_prompt": return { kind: "revisit", title: "Revisit this decision?" };
    case "reopen_result": return { kind: "revisit", title: note.reopened ? "Decision reopened for discussion" : "Decision kept" };
    case "agents_table": {
      const titles = {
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

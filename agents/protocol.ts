// The contract between the moderator, the personal agents, and the web UI.
// If you change a type here, tell the other team first (docs/api.md mirrors this file).

import type { ThreadView } from "./table-protocol";

export type Stage = "ideation" | "agreement" | "done";

// ---------- group chat ----------

export const TEAM_QUESTION_NOTICE =
  "What are we missing? I’m asking your Personal Agents for ideas you haven’t shared yet.";
export const TEAM_QUESTION_NOTICE_KO =
  "놓친 게 있을까요? 아직 공유하지 않은 아이디어가 있는지 각자의 Personal Agent에게 물어볼게요.";

/** One line of the group chat, as the agents read it. */
export type ChatLine = { id?: string; author: string; text: string; kind?: "user" | "moderator" };

/** Extra structured info on a moderator message, so the UI can render it without parsing text. */
/** Answers per option, without names. */
export type Tally = { label: string; count: number; unsure: boolean };
/** How the agents' table went, without names: the one compromise tried, the agents' answers, and the result. */
export type TableSummary = {
  wording?: string; accepted: number; changed: number; rejected: number;
  bridge?: string; bridgedBy?: "moderator" | "agents" | "majority" | "pick";
};

export type ModeratorNote =
  | { type: "angle_prompt"; angle: string }
  | { type: "angle_requested" }
  | { type: "check_opened"; version: number; checkId?: string }
  /** threadId: the agents' table whose result a member turned down. */
  | { type: "check_closed"; threadId?: string }
  | { type: "check_deleted" }
  | { type: "no_proposal" }
  | { type: "check_queued" }
  /** The Moderator asks whether to revisit an agreed decision. Members answer with buttons. */
  | { type: "reopen_prompt"; recordId: string; decision: string }
  | { type: "reopen_result"; reopened: boolean }
  // The result is kept in the note (counts only, no names), so the chat can show it after the server restarts.
  | { type: "agreement_count"; agreed: number; total: number; checkId?: string; tally?: Tally[] }
  | { type: "agreed"; agreed: number; total: number; statement: string; checkId?: string; tally?: Tally[]; threadId?: string }
  | { type: "agents_table"; phase: "started" | "compromise" | "fallback" | "no_compromise"; threadId?: string; summary?: TableSummary }
  /** Every word of the decision has one reading, so it was recorded without a check. */
  | { type: "decision_recorded"; statement: string }
  | { type: "concern" };

export type GroupMessage = {
  id: string;
  /** Correlates a composer's optimistic bubble with its server-assigned id. */
  clientId?: string;
  author: string; // participant name, or "Moderator"
  kind: "user" | "moderator";
  text: string;
  at: number;
  note?: ModeratorNote;
  anonymous?: boolean;
  /** The message this one replies to. The agents read it as part of the message. */
  quote?: Quote;
  attachments?: Attachment[];
};

export type Quote = { author: string; text: string };

/** A file or picture attached to a message. Agents only see its name and kind, never its contents. */
export type Attachment = { id: string; name: string; type: string; size: number; url: string };

// ---------- private window (one per participant) ----------

export type PrivateTurn = { id?: string; role: "user" | "agent"; text: string };

/** The agent offers a message the user could post in the group chat. Nothing is posted until the user shares it. */
type DraftReview = {
  reviewLanguage?: "English" | "Korean";
  shared?: { text: string; mode: "named" | "anonymous" };
};

export type ShareSuggestionCard = DraftReview & {
  kind: "share_suggestion";
  id: string;
  source: "chat" | "missing_angle" | "react" | "group_question";
  relayedQuestion?: Quote;
  nudge: string;
  draft: string;
  evidenceIds?: string[];
  checkId?: string;
  status: "open" | "shared" | "dismissed" | "superseded";
};

/** The moderator's agreement check, shown privately to each member. */
export type UnderstandingCheckCard = {
  kind: "understanding_check";
  id: string;
  checkId: string;
  decision: string;
  question: string;
  options: string[];
  suggested?: string; // the personal agent's guess, from this user's own words
  why?: string;
  /** The Moderator's one line on why it asks this question (names the words that can be read two ways). */
  whyAsked?: string;
  version: number;
  evidenceIds?: string[];
  approved?: boolean;
  status: "open" | "answered" | "closed";
  answer?: string;
};

/** The agent helped the user pin down a concern. The user chooses how to raise it. */
export type ConcernCard = DraftReview & {
  kind: "concern";
  id: string;
  label: string;
  draft: string;
  checkId?: string;
  status: "open" | "raised_named" | "raised_anonymous" | "dismissed" | "superseded";
};

export type Card = ShareSuggestionCard | UnderstandingCheckCard | ConcernCard;

export type PrivateMessage = {
  id: string; clientId?: string; at: number; type: "user" | "agent"; text: string; attachments?: Attachment[];
  /** A message the member dragged into their window to ask about; shown above their own words. */
  quote?: Quote;
};
export type PrivateItem =
  | PrivateMessage
  | { id: string; at: number; type: "card"; card: Card };

// ---------- messages between the moderator and the personal agents ----------
// These are the ONLY things that cross the privacy boundary. Labels only, never private text.

export type ModeratorToAgent =
  | { type: "angle_query"; angle: string; intent?: "find_contribution" | "invite_brainstorm" }
  | { type: "check_request"; checkId: string; decision: string; question: string; options: string[] };

export type AgentToModerator =
  | { type: "angle_reply"; hasView: boolean; label: string }
  | { type: "check_reply"; checkId: string; label: string }
  | { type: "concern"; label: string };

// ---------- LLM outputs (field names match the JSON each prompt asks for) ----------

export type MissingAngle = { action: "none" | "ask_angle"; angle: string; group_prompt: string; reason: string };

export type DecisionDetection = {
  /** The exact clause in the new public message asking teammates to contribute ideas. */
  invitation_quote?: string;
  /** Words in the newest post adopting a concrete change to the open proposal. */
  revision_quote?: string;
  is_decision: boolean;
  /** Words of the member who proposed the decision, copied from the chat. */
  proposal_quote?: string;
  /** Words of a different member who took the proposal up (or closed it), copied from the chat. */
  uptake_quote?: string;
  /** Set by code when the model saw a decision but the uptake check failed (kept for logs and evals). */
  held_back?: string;
  decision: string;
  ambiguity: string;
  /** The words in the chat that can be read two ways, copied verbatim. Empty when nothing can. */
  ambiguity_quote?: string;
  /** One line for the members on why the Moderator asks (names the words). */
  why_asked?: string;
  /** Set by code when ambiguity_quote is not in the chat (the check still opens; the critic reviews it). */
  ambiguity_unverified?: boolean;
  /** Nothing in the decision can be read two ways: record it without a check (no question or options). */
  record_only?: boolean;
  question: string;
  options: string[];
  reason: string;
  /** 1-based number of an already agreed decision that the newest message questions or wants to change; 0 if none. */
  challenged?: number;
  /** The newest message questions or wants to change the proposal that is being checked now, without settling a new version. */
  open_challenged?: boolean;
  /** While a check is open: this decision is about the same question as the open proposal (not something separate). */
  replaces_open?: boolean;
};

export type Comparison = {
  groups: number[][]; // answer numbers (1-based) grouped by meaning
  aligned: boolean;
  final_statement: string;
  anonymous_question: string;
  reason: string;
};

export type ChatResult = {
  reply: string;
  share_draft: string | null;
  revises_current_draft?: true;
  concern: { label: string; draft: string } | null;
};

export type AngleReply = { has_view: boolean; label: string; nudge: string; draft: string; evidenceIds?: string[] };

export type ReactResult = { suggest: boolean; nudge: string; draft: string; evidenceIds?: string[] };

export type CheckSuggestion = { suggested_option: string | null; why: string; evidenceIds?: string[] };

// ---------- meeting state ----------

export type Check = {
  id: string;
  version: number;
  approvals: Record<string, boolean>;
  decision: string;
  question: string;
  options: string[];
  /** Why the Moderator asks this question, shown with the check. */
  whyAsked?: string;
  status: "collecting" | "aligned" | "mismatch" | "cancelled";
  askedOf: string[]; // participants when the check started
  answers: Record<string, string>; // participant -> label. Names never reach the moderator LLM.
  concerns: string[]; // anonymous labels
  createdAt: number;
  agreed?: number;
  total?: number;
  statement?: string;
  /** Id of the agreed decision this check would replace if it is agreed. */
  replaces?: string;
};

export type DecisionRecord = {
  id: string;
  /** The check the members agreed in. Absent when the decision was recorded without a check. */
  checkId?: string;
  version: number;
  /** Recorded without a check, because nothing in it could be read two ways. Not counted as agreed n/n. */
  unchecked?: boolean;
  supersededBy?: number;
  statement: string;
  /** The wording that was checked, when the logged statement was made more concrete from the members' shared answer. */
  proposal?: string;
  at: number;
  /** Id of the earlier agreed decision this one replaces (after the team revisited it). */
  replaces?: string;
  /** Id of the later decision that replaced this one. */
  replacedBy?: string;
};

/** A decision the team is talking about again: after a split check, or an agreed one someone questioned. */
export type Discussion = {
  decision: string;
  /** "asking": the Moderator asked whether to revisit it. "open": the team is revisiting it. */
  status: "asking" | "open";
  /** The agreed decision being revisited, if any. */
  recordId?: string;
};

/** Everything one participant is allowed to see. This is what GET /rooms/:id/view returns. */
export type UserView = {
  roomId: string;
  me: string;
  isHost: boolean;
  goal: string;
  stage: Stage;
  participants: string[];
  group: GroupMessage[];
  private: PrivateItem[];
  agentTyping: boolean;
  agreement: null | {
    checkId: string;
    version: number;
    approvedCount: number;
    status: Check["status"];
    decision: string;
    question: string;
    whyAsked?: string;
    answered: number;
    askedOf: number;
    agreed?: number;
    total?: number;
    statement?: string;
    /** Once compared: how many picked each option, without names. Answers in a member's own words are only counted. */
    tally?: { label: string; count: number; unsure: boolean }[];
  };
  decisions: DecisionRecord[];
  /** A decision the team is talking about again, if any. */
  discussing: Discussion | null;
  /** The agents' table, under code names (agents/table-protocol.ts). */
  table: ThreadView[];
  llm: { mode: "mock" | "live" | "unconfigured"; model: string };
};

// ---------- trace (for debugging, the privacy check, and the report) ----------

export type TraceEvent = {
  at: number;
  type: "llm_call" | "mod_to_agents" | "agent_to_mod" | "mod_to_group" | "user_to_group" | "user_to_agent";
  from: string; // "moderator" | "agent:<name>" | "user:<name>"
  to: string;
  data: Record<string, unknown>;
};

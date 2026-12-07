// The Moderator agent. Owner: Jeehye.
//
// The moderator reads ONLY the group chat and the anonymous labels that personal agents send back.
// Nothing in this file takes private text as input. Keep it that way.
//
// One function = one prompt in prompts/moderator/. Timing (when each is called) lives in meeting.ts.

import { callJSON, type LLMRecord } from "./llm";
import { formatChat, formatList, isUnsure, norm, str, strList } from "./format";
import type { ChatLine, Comparison, DecisionDetection, MissingAngle } from "./protocol";

type Log = (record: LLMRecord) => void;

// ---------- 1. Is the brainstorm missing an angle? (called after the chat goes quiet) ----------

export type MissingAngleInput = {
  goal: string; group: ChatLine[]; anglesAsked: string[];
  /** Topic labels the personal agents reported for thoughts nobody has shared yet. No names, no private text. */
  heldTopics?: string[];
};

export async function findMissingAngle(input: MissingAngleInput, log?: Log): Promise<MissingAngle> {
  const data = await callJSON<MissingAngle>(
    "moderator/find_missing_angle",
    {
      goal: input.goal,
      anglesAsked: formatList(input.anglesAsked),
      heldTopics: formatList(input.heldTopics ?? []),
      groupChat: formatChat(input.group),
    },
    input, log,
  );
  const angle = str(data.angle);
  const ask = data.action === "ask_angle" && angle.length > 0;
  return {
    action: ask ? "ask_angle" : "none",
    angle: ask ? angle : "",
    group_prompt: ask ? str(data.group_prompt) : "",
    reason: str(data.reason),
  };
}

// ---------- 2. Does this post settle a decision or invite contributions from the team? ----------

export type DetectDecisionInput = {
  goal: string;
  group: ChatLine[];
  trigger: "new_message" | "host_request";
  /** The proposal of the agreement check that is collecting answers now, if any. */
  openProposal?: string | null;
  /** Decisions this meeting already agreed on. Re-confirming one of them is not a new decision. */
  agreed?: string[];
  /** A decision the team is talking about again (after a split check, or a revisited agreed decision). */
  underDiscussion?: string | null;
  /** A proposal needs an uptake by a different member before it counts (default true; see agents/rules.ts). */
  requireUptake?: boolean;
};

export async function detectDecision(input: DetectDecisionInput, log?: Log): Promise<DecisionDetection> {
  const newest = input.group[input.group.length - 1];
  const data = await callJSON<DecisionDetection>(
    "moderator/detect_decision",
    {
      goal: input.goal,
      trigger: input.trigger,
      earlierChat: formatChat(input.group.slice(0, -1)),
      newestMessage: newest ? `[${newest.author}] ${newest.text}` : "(none)",
      openProposal: input.openProposal?.trim() || "(none)",
      agreedDecisions: formatList(input.agreed ?? []),
      underDiscussion: input.underDiscussion?.trim() || "(none)",
    },
    input, log,
  );
  const invitation = typeof data.invitation_quote === "string" ? data.invitation_quote.trim() : "";
  // If the post contains a written question, the cited clause must include the question itself.
  // This keeps a declarative lead-in from turning a member's own pitch into a team invitation.
  const questionMark = /[?？؟]/u;
  const groundedInvitation = invitation && newest?.text.includes(invitation) &&
    (!questionMark.test(newest.text) || questionMark.test(invitation)) ? invitation : "";
  const revisionCandidate = Boolean(input.openProposal) && input.trigger === "new_message" &&
    typeof data.revision_quote === "string" && data.revision_quote.trim().length > 0;
  // A proposal opens a check only once a different member has taken it up (docs/moderator-refine-plan.md 1-1).
  // A host request and a revision of the open check are handled by their own rules.
  const heldBack = Boolean(data.is_decision) && input.requireUptake !== false && input.trigger === "new_message" && !revisionCandidate
    ? uptakeProblem(input.group, data.proposal_quote, data.uptake_quote) : "";
  const ok = Boolean(data.is_decision) && str(data.decision).length > 0 && !heldBack;
  const revision = ok && input.openProposal && input.trigger === "new_message" && typeof data.revision_quote === "string"
    ? data.revision_quote.trim() : "";

  // What the check asks comes from its own prompt, so wording changes there cannot move the decision judgement above.
  // If that call fails, the detection's own question and options are used.
  if (ok) {
    const framed = await frameCheck(input, str(data.decision), log).catch(() => null);
    if (framed) Object.assign(data, framed);
  }

  // What the check asks (docs/moderator-refine-plan.md 2-0): two readings of words said in the chat, plus "not sure";
  // a third reading only when the chat gave three. With nothing to ask, the decision is recorded without a check,
  // unless the members asked for one (host request, a revision of the open check, a new version of it).
  const readings = strList(data.options).filter((o) => !isUnsure(o)).slice(0, MAX_READINGS);
  const korean = /[\uac00-\ud7a3]/.test(readings.length ? readings.join(" ") : input.group.map((m) => m.text).join(" "));
  const unsure = korean ? "아직 잘 모르겠어요" : "Not sure yet";
  // The members asked for a check: the host's request, a revision or new version of the open check, or a new version
  // of a decision the team is talking about again (its earlier check split, or it was questioned).
  const asked = input.trigger === "host_request" || Boolean(revision) || (Boolean(input.openProposal?.trim()) && data.replaces_open === true) ||
    Boolean(input.underDiscussion?.trim());
  const quote = str(data.ambiguity_quote);
  // The generic "as stated / understood it differently" answers are not readings: they mean nothing specific to ask.
  const genericAnswers = readings.some((o) => GENERIC_ANSWER.test(o));
  const recordOnly = ok && !asked && !quote && (genericAnswers || (readings.length < 2 && !str(data.question)));
  // Readings the model could not supply: fall back to the generic question rather than skip a check it meant to open.
  const generic = ok && !recordOnly && (readings.length < 2 || genericAnswers);
  const genericCheck = korean
    ? { question: "이렇게 이해하셨나요?", options: ["네, 적힌 대로요", "다르게 이해했어요", unsure] }
    : { question: "Is this how you understood the decision?", options: ["Yes, as stated", "I understood it differently", unsure] };
  const specific = ok && !recordOnly && !generic;
  return {
    is_decision: ok,
    // Kept when held back too, so evals and logs show which words the model pointed to.
    proposal_quote: ok || heldBack ? str(data.proposal_quote) : "",
    uptake_quote: ok || heldBack ? str(data.uptake_quote) : "",
    ...(heldBack ? { held_back: heldBack } : {}),
    invitation_quote: !ok && input.trigger === "new_message" && !input.openProposal ? groundedInvitation : "",
    revision_quote: revision,
    decision: ok ? str(data.decision) : "",
    ambiguity: specific ? str(data.ambiguity) : "",
    ambiguity_quote: specific ? quote : "",
    // The check still opens; the critic is asked to ground or replace it (agents/critic.ts).
    ...(specific && !saidInChat(input.group, quote) ? { ambiguity_unverified: true } : {}),
    why_asked: specific ? str(data.why_asked) : "",
    record_only: recordOnly,
    question: specific ? str(data.question) || genericCheck.question : generic ? genericCheck.question : "",
    options: specific ? [...readings, unsure] : generic ? genericCheck.options : [],
    reason: str(data.reason),
    // Only a real number from the agreed list counts, and only when this is not itself a new decision.
    challenged: !ok && Number.isInteger(data.challenged) && data.challenged! >= 1 && data.challenged! <= (input.agreed?.length ?? 0)
      ? data.challenged : 0,
    // A one-member alternative to the open proposal is held back above; it still asks to change the open check.
    open_challenged: !ok && Boolean(input.openProposal?.trim()) && (data.open_challenged === true || (Boolean(heldBack) && data.replaces_open === true)),
    replaces_open: ok && Boolean(input.openProposal?.trim()) && (data.replaces_open === true || Boolean(revision)),
  };
}

type CheckFraming = Pick<DecisionDetection, "ambiguity" | "ambiguity_quote" | "question" | "options" | "why_asked">;

/** What the private check about a decision asks: words from the chat that can be read two ways, or nothing. */
export async function frameCheck(input: DetectDecisionInput, decision: string, log?: Log): Promise<CheckFraming> {
  const data = await callJSON<CheckFraming>(
    "moderator/frame_check",
    { goal: input.goal, groupChat: formatChat(input.group), decision },
    { ...input, decision }, log,
  );
  return {
    ambiguity_quote: str(data.ambiguity_quote), ambiguity: str(data.ambiguity),
    question: str(data.question), options: strList(data.options), why_asked: str(data.why_asked),
  };
}

/** Readings a check offers at most (two by default, see the prompt), besides "not sure". */
const MAX_READINGS = 3;
const GENERIC_ANSWER = /as stated|understood it differently|적힌 대로|다르게 이해/i;

/** The words are in a member's own message (spacing and punctuation may differ). */
export function saidInChat(group: ChatLine[], words: string): boolean {
  const q = squash(words);
  return Boolean(q) && group.some((m) => m.kind !== "moderator" && squash(ownWords(m.text)).includes(q));
}

/** How many of the newest member messages may hold the uptake: an older uptake is about an earlier moment. */
const UPTAKE_WINDOW = 4;

/**
 * Checks, in code, that the model's decision has a proposal and an uptake by a different member,
 * both copied from the chat. Returns why the decision is held back, or "" when it may open a check.
 */
export function uptakeProblem(group: ChatLine[], proposalQuote: unknown, uptakeQuote: unknown): string {
  const members = group.filter((m) => m.kind !== "moderator");
  const find = (quote: unknown, from = 0): number => {
    const q = squash(typeof quote === "string" ? quote : "");
    if (!q) return -1;
    for (let i = members.length - 1; i >= from; i--) if (squash(ownWords(members[i].text)).includes(q)) return i;
    return -1;
  };
  const p = find(proposalQuote);
  if (p < 0) return "no proposal quote found in the chat";
  // The uptake is the latest matching message after the proposal (a later message can quote the same words).
  const u = find(uptakeQuote, p + 1);
  if (u < 0) return "no uptake by a later message";
  if (members.length - u > UPTAKE_WINDOW) return "the uptake is too far back";
  const proposer = members[p].author, taker = members[u].author;
  // An anonymous post could be anyone, so it cannot count as a second member.
  if (proposer === taker || taker === "Anonymous") return "proposal and uptake are by the same member";
  return "";
}

/** Letters and digits only: a copied quote may differ in spacing, punctuation or emoji ("투표합시다." vs "투표합시다"). */
const squash = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** A reply carries the quoted message in front (agents/meeting.ts groupContext); only the writer's own words count. */
const ownWords = (text: string): string => text.replace(/^\(replying to [^:]*: "[\s\S]*?"\) /, "");

// ---------- 3. Did everyone understand the decision the same way? (called when the answers are in) ----------

export type CompareInput = {
  decision: string;
  question: string;
  /** The choices the members were offered; an answer such as "both" refers to them. */
  options?: string[];
  /** Anonymous, already shuffled. The moderator never learns who said what. */
  labels: string[];
  concerns: string[];
};

export async function compareUnderstanding(input: CompareInput, log?: Log): Promise<Comparison> {
  const data = await callJSON<Comparison>(
    "moderator/compare_understanding",
    {
      decision: input.decision,
      question: input.question,
      options: formatList((input.options ?? []).filter((o) => !isUnsure(o))),
      answers: formatList(input.labels),
      concerns: formatList(input.concerns),
    },
    input, log,
  );

  // Counting is done here, not by the model. The model only groups answers by meaning.
  const groups = validPartition(data.groups, input.labels.length) ? data.groups : groupByText(input.labels);
  const aligned = groups.length === 1 && Boolean(data.aligned) && !input.labels.every(isUnsure);
  const readings = groups.map((g) => input.labels[g[0] - 1]);
  return {
    groups,
    aligned,
    final_statement: aligned ? str(data.final_statement) || input.decision : "",
    anonymous_question: aligned
      ? ""
      : str(data.anonymous_question) || `Quick check before we move on. ${input.question} (${readings.join(" / ")})`,
    reason: str(data.reason),
  };
}

function validPartition(groups: unknown, n: number): groups is number[][] {
  if (!Array.isArray(groups) || groups.length === 0) return false;
  const seen = new Set<number>();
  for (const g of groups) {
    if (!Array.isArray(g) || g.length === 0) return false;
    for (const i of g) {
      if (!Number.isInteger(i) || i < 1 || i > n || seen.has(i)) return false;
      seen.add(i);
    }
  }
  return seen.size === n;
}

export function groupByText(labels: string[]): number[][] {
  const byKey = new Map<string, number[]>();
  labels.forEach((label, i) => {
    const key = isUnsure(label) ? "__unsure__" : norm(label);
    byKey.set(key, [...(byKey.get(key) ?? []), i + 1]);
  });
  return [...byKey.values()];
}

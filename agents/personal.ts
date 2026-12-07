// Personal-agent decisions. Meeting supplies the complete public room plus only this member's window.
// These functions return private UI data and have no capability to post, vote or edit room state.
import { callPersonalJSON, type LLMRecord } from "./llm";
import { norm } from "./format";
import type { AngleReply, Card, ChatLine, ChatResult, CheckSuggestion, GroupMessage, PrivateTurn, ReactResult, Stage } from "./protocol";

type Log = (record: LLMRecord) => void;
export type Generate = (prompt: string, context: object, schema: object, log?: Log) => Promise<unknown>;
type Evidence = { id: string; quote: string };
type RecentSuggestion = { nudge: string; draft: string; status?: string; evidenceIds?: string[] };
type Base = {
  user: string; goal: string; group: ChatLine[]; privateHistory: PrivateTurn[];
  proposal?: { id: string; version: number; decision: string } | null;
  recentSuggestions?: RecentSuggestion[];
};
export type ChatInput = Base & { stage: Stage; message: string; messageId?: string; currentDraft?: string; reference?: Card | GroupMessage | null; intent?: "invite_brainstorm" };
export type ReactInput = Base & { newMessage: ChatLine };
export type AngleReplyInput = Base & { angle: string; intent?: "find_contribution" | "invite_brainstorm"; requirePrivateIdea?: boolean };
export type CheckSuggestInput = Base & { decision: string; question: string; options: string[] };

const string = { type: "string" };
const nullableString = { type: ["string", "null"] };
function record(properties: Record<string, unknown>) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}
const evidenceSchema = { type: "array", items: record({ id: string, quote: string }) };
const chatSchema = record({
  reply_mode: { type: "string", enum: ["conversation", "verbatim_draft", "translation", "translation_draft"] },
  revises_current_draft: { type: "boolean" },
  reply: string, share_draft: nullableString, draft_evidence: evidenceSchema,
  concern: { anyOf: [record({ label: string, draft: string }), { type: "null" }] },
});
const suggestionSchema = record({
  kind: { type: "string", enum: ["none", "grounded", "brainstorm"] },
  nudge: string, draft: string, evidence: evidenceSchema,
});
const checkSchema = record({ suggested_option: nullableString, why: string, evidence: evidenceSchema });

/** The language the owner last wrote in. The model is told to use it, because it often drifts otherwise. */
export function replyLanguage(input: Base, latest?: string): "Korean" | "English" {
  const own = latest ?? [...input.privateHistory].reverse().find((m) => m.role === "user")?.text
    ?? [...input.group].reverse().find((m) => m.author === input.user && m.kind !== "moderator")?.text ?? "";
  return /[\uac00-\ud7a3]/.test(own) ? "Korean" : "English";
}

type Language = "Korean" | "English";

/** Share of letters that are Hangul; a few Korean names in an English sentence stay well below a third. */
function hangulShare(text: string): number {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!letters.length) return 0;
  return letters.filter((c) => /[\uac00-\ud7a3\u3131-\u318e]/.test(c)).length / letters.length;
}

/** True if the text is written in the given language (Korean or English). */
export function isInLanguage(text: string, language: Language): boolean {
  if (!/\p{L}/u.test(text)) return true;
  return language === "Korean" ? hangulShare(text) >= 0.3 : hangulShare(text) < 0.3;
}

/**
 * The language the team uses in the group chat: the majority of the recent member messages, the newest
 * one breaking a tie. Drafts are posted there, so they are written in it. With no messages yet, the owner's.
 */
export function draftLanguage(input: Base, fallback: Language): Language {
  return chatLanguage(input.group, fallback);
}

/** The language most recent member messages in the group chat are written in (the newest breaks a tie). */
export function chatLanguage(group: { kind?: string; text: string }[], fallback: Language): Language {
  const recent = group.filter((m) => m.kind !== "moderator" && m.text.trim()).slice(-10);
  if (!recent.length) return fallback;
  const korean = recent.filter((m) => isInLanguage(m.text, "Korean")).length;
  if (korean * 2 !== recent.length) return korean * 2 > recent.length ? "Korean" : "English";
  return isInLanguage(recent.at(-1)!.text, "Korean") ? "Korean" : "English";
}

function languages(input: Base, latest?: string) {
  const reply = replyLanguage(input, latest);
  return { reply, draft: draftLanguage(input, reply) };
}

function context(input: Base, latest?: string) {
  const language = languages(input, latest);
  return {
    reply_language: language.reply,
    draft_language: language.draft,
    user: input.user, goal: input.goal,
    group: input.group.map(({ id, author, kind, text }) => ({ id, author, kind, text })),
    privateHistory: input.privateHistory.map(({ id, role, text }) => ({ id, role, text })),
    proposal: input.proposal ?? null,
    recentSuggestions: input.recentSuggestions?.map(({ nudge, draft, status }) => ({ nudge, draft, status })) ?? [],
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
class InvalidAgentOutput extends Error {}
/** The model answered, but twice in a form we cannot use. */
class AgentGaveUp extends Error {}

function requireFormat(valid: unknown, reason = "invalid response"): asserts valid {
  if (!valid) throw new InvalidAgentOutput(reason);
}

/** Run a model call and its validation; on invalid output, log why and ask the model once more. */
async function withRetry<T>(label: string, attempt: (validationError?: string) => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof InvalidAgentOutput)) throw error;
    console.warn(`[personal/${label}] rejected model output (${error.message}); retrying once`);
    try {
      return await attempt(error.message);
    } catch (again) {
      if (again instanceof InvalidAgentOutput) {
        console.warn(`[personal/${label}] rejected model output again (${again.message})`);
        throw new AgentGaveUp("The personal agent returned an invalid response. Please retry.");
      }
      throw again;
    }
  }
}
function ownMessages(input: Base): Map<string, string> {
  const notes = new Map<string, string>();
  for (const m of input.group) {
    if (m.id && m.kind !== "moderator" && m.author === input.user) notes.set(m.id, m.text);
  }
  for (const m of input.privateHistory) {
    if (m.id && m.role === "user") notes.set(m.id, m.text);
  }
  return notes;
}

// Never use a draft, an earlier assistant turn, or a peer's message as evidence of the owner's view.
function verifyEvidence(raw: unknown, notes: Map<string, string>): Evidence[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const verified: Evidence[] = [];
  for (const item of raw) {
    if (!isObject(item) || !nonblank(item.id) || !nonblank(item.quote) || seen.has(item.id)) return null;
    const quote = item.quote.trim();
    if (!/[\p{L}\p{N}]/u.test(quote) || !notes.get(item.id)?.includes(quote)) return null;
    seen.add(item.id);
    verified.push({ id: item.id, quote });
  }
  return verified;
}

function cardContext(reference: ChatInput["reference"]) {
  if (!reference) return null;
  if ("text" in reference) {
    const angle = reference.note?.type === "angle_prompt" ? reference.note.angle : undefined;
    return { kind: reference.kind, author: reference.author, text: reference.text, angle };
  }
  switch (reference.kind) {
    case "share_suggestion": return { kind: reference.kind, nudge: reference.nudge, draft: reference.shared?.text ?? reference.draft, ...(reference.relayedQuestion && { relayedQuestion: reference.relayedQuestion }) };
    case "concern": return { kind: reference.kind, label: reference.label, draft: reference.shared?.text ?? reference.draft };
    case "understanding_check": return {
      kind: reference.kind, version: reference.version, decision: reference.decision, question: reference.question, options: reference.options,
      suggested: reference.suggested, why: reference.why, answer: reference.answer,
    };
  }
}

function containsInternalId(input: Base & { messageId?: string }, text: string, reference?: ChatInput["reference"]): boolean {
  const ids = new Set([...input.privateHistory, ...input.group].map(m => m.id).filter(Boolean));
  if (input.messageId) ids.add(input.messageId);
  for (const id of input.recentSuggestions?.flatMap(s => s.evidenceIds ?? []) ?? []) ids.add(id);
  if (input.proposal) ids.add(input.proposal.id);
  if (reference) {
    ids.add(reference.id);
    if ("checkId" in reference && reference.checkId) ids.add(reference.checkId);
    if ("evidenceIds" in reference && Array.isArray(reference.evidenceIds)) {
      for (const id of reference.evidenceIds) ids.add(id);
    }
  }
  return [...ids].some(id => id && text.includes(id));
}

const sentences = new Intl.Segmenter(["en", "ko"], { granularity: "sentence" });
function requestedDraftLanguage(message: string): Language | undefined {
  const targets = message.match(/(?:[가-힣]+어|영문|한글)(?:로|으로|\s*(?:초안|번역|메시지))|\b(?:into [a-z]+|in (?:English|Korean)|(?:English|Korean) (?:draft|version|translation))\b/gi);
  const target = targets?.at(-1);
  if (target && /영어|영문|English/i.test(target)) return "English";
  if (target && /한국어|한글|Korean/i.test(target)) return "Korean";
  return undefined;
}

/** Check individual sentences and introductions as well, so a long English line cannot mask a private Korean preamble. */
function draftInLanguage(text: string, language: Language): boolean {
  return text.split(/[:：\n]/u).every(part =>
    [...sentences.segment(part)].every(({ segment }) => isInLanguage(segment, language)));
}

function shortDraft(text: string): boolean {
  return text.length <= 300 && text.trim().split(/\s+/u).length <= 50 &&
    [...sentences.segment(text)].length <= 2 && !/^\s*(?:[-*•]|\d+[.)])\s+/mu.test(text);
}
const draftFeedback = "Use one or two short, directly postable sentences for the draft (at most 50 words), without a list.";

export async function chat(input: ChatInput, log?: Log, generate: Generate = callPersonalJSON): Promise<ChatResult & { evidence: Evidence[] }> {
  return withRetry("chat", async (feedback) => {
    const data = await generate("personal/chat", {
      ...context(input, input.message), stage: input.stage, message: input.message, reference: cardContext(input.reference), intent: input.intent ?? null,
      message_id: input.messageId ?? null, current_draft: input.currentDraft ?? null, ...(feedback && { validation_error: feedback }),
    }, chatSchema, log);
    requireFormat(isObject(data) && nonblank(data.reply), "empty reply");
    const reply = data.reply.trim();
    const notes = ownMessages(input);
    if (input.messageId) notes.set(input.messageId, input.message);
    const evidence = verifyEvidence(data.draft_evidence ?? [], notes);
    requireFormat(evidence, "Cite exact passages only from the owner's own messages, or use an empty evidence array.");
    const revision = input.currentDraft && data.revises_current_draft === true ? { revises_current_draft: true as const } : {};
    if (data.reply_mode === "verbatim_draft") {
      const ref = input.reference;
      const referencedText = ref && ("text" in ref ? ref.text : "draft" in ref ? ref.shared?.text ?? ref.draft : ref.decision);
      const sources = [input.message, referencedText, input.currentDraft, ...input.privateHistory.map(m => m.text), ...input.group.map(m => m.text)];
      requireFormat(sources.some(s => s?.includes(reply)), "copy the requested source passage exactly into reply");
      requireFormat(!containsInternalId(input, reply, input.reference), "internal id in text");
      return { reply, share_draft: reply, concern: null, evidence, ...revision };
    }
    const requested = requestedDraftLanguage(input.message);
    // A translation follows the requested target language, which can differ from both chat languages.
    if (data.reply_mode === "translation" || data.reply_mode === "translation_draft") {
      requireFormat(!containsInternalId(input, reply, input.reference), "internal id in translation");
      if (data.reply_mode === "translation") return { reply, share_draft: null, concern: null, evidence };
      const needsSeparateDraft = !shortDraft(reply) || (requested && !draftInLanguage(reply, requested));
      const draft = needsSeparateDraft && nonblank(data.share_draft) ? data.share_draft.trim() : reply;
      requireFormat(shortDraft(draft), draftFeedback);
      requireFormat(!requested || draftInLanguage(draft, requested), `Write only the postable message in ${requested}.`);
      requireFormat(!containsInternalId(input, draft, input.reference), "internal id in draft");
      return { reply, share_draft: draft, concern: null, evidence, ...revision };
    }
    requireFormat(data.reply_mode === undefined || data.reply_mode === "conversation", "unknown reply mode");
    requireFormat(data.share_draft === null || nonblank(data.share_draft), "blank share_draft");
    let concern: ChatResult["concern"] = null;
    if (data.concern !== null) {
      requireFormat(isObject(data.concern) && nonblank(data.concern.label) && nonblank(data.concern.draft), "incomplete concern");
      concern = { label: data.concern.label.trim(), draft: data.concern.draft.trim() };
    }
    // At most one draft: when the model offers both, the concern is the one that matters to the decision.
    const draft = concern ? null : data.share_draft?.trim() ?? null;
    requireFormat((!draft || shortDraft(draft)) && (!concern || shortDraft(concern.draft)), draftFeedback);
    // The reply is for the owner, the draft is for the group chat. A reply in the wrong language is asked again.
    const language = languages(input, input.message);
    requireFormat(isInLanguage(data.reply, language.reply), `reply not in ${language.reply}`);
    // A draft the agent composes is posted in the team chat, so it is always in the chat's language.
    const target = language.draft;
    requireFormat(!draft || draftInLanguage(draft, target), `Write only the postable message in ${target}.`);
    requireFormat(!concern || draftInLanguage(concern.draft, target), `concern draft not in ${target}`);
    requireFormat(
      !containsInternalId(input, [data.reply, draft, concern?.draft, concern?.label].join(" "), input.reference),
      "internal id in text",
    );
    return { reply, share_draft: draft, concern, evidence, ...revision };
  });
}

export type Suggestion = { nudge: string; draft: string; evidenceIds: string[]; evidence: Evidence[] };
function comparable(text: string) {
  return norm(text.normalize("NFKC"));
}
async function suggest(input: Base, prompt: string, trigger: object, brainstorm: boolean, generate: Generate, log?: Log): Promise<Suggestion | null> {
  const notes = ownMessages(input);
  if (!brainstorm && !notes.size) return null;
  const language = languages(input);
  let data: Record<string, unknown>;
  try {
    data = await withRetry(prompt.replace("personal/", ""), async (feedback) => {
      const reply = await generate(prompt, { ...context(input), ...trigger, ...(feedback && { correction: feedback }) }, suggestionSchema, log);
      requireFormat(isObject(reply) && ["none", "grounded", "brainstorm"].includes(String(reply.kind)), "unknown kind");
      if (reply.kind !== "none") {
        requireFormat(nonblank(reply.nudge) && nonblank(reply.draft), "empty suggestion");
        requireFormat(shortDraft(reply.draft), draftFeedback);
        requireFormat(isInLanguage(reply.nudge, language.reply), `nudge not in ${language.reply}`);
        requireFormat(draftInLanguage(reply.draft, language.draft), `Write only the postable message in ${language.draft}.`);
      }
      return reply;
    });
  } catch (error) {
    // No card is better than a card in the wrong language or form. Other failures still surface.
    if (error instanceof AgentGaveUp) return null;
    throw error;
  }
  if (data.kind === "none" || !nonblank(data.nudge) || !nonblank(data.draft)) return null;
  const evidence = verifyEvidence(data.evidence, notes);
  if (!evidence || (data.kind === "grounded" ? !evidence.length : !brainstorm || evidence.length > 0)) return null;
  if (containsInternalId(input, data.nudge + " " + data.draft)) return null;

  // The prompt checks semantic novelty; these comparisons also catch verbatim public or previously shown text.
  const nudge = comparable(data.nudge), draft = comparable(data.draft);
  const publicTexts = new Set(input.group.map(m => comparable(m.text)));
  if (!draft || publicTexts.has(draft)) return null;
  // If every cited private contribution is already a public post, rephrasing it is not a new contribution.
  const privateIds = new Set(input.privateHistory.filter(m => m.role === "user").map(m => m.id));
  if (evidence.length && evidence.every(e => privateIds.has(e.id) && publicTexts.has(comparable(e.quote)))) return null;
  if (input.recentSuggestions?.some(s => comparable(s.draft) === draft ||
    (data.kind === "brainstorm" && comparable(s.nudge) === nudge))) return null;
  return { nudge: data.nudge.trim(), draft: data.draft.trim(), evidenceIds: evidence.map(e => e.id), evidence };
}

export async function react(input: ReactInput, log?: Log, generate: Generate = callPersonalJSON): Promise<ReactResult & Suggestion> {
  const item = input.newMessage.author === input.user ? null
    : await suggest(input, "personal/react", { newMessage: input.newMessage }, false, generate, log);
  return item ? { suggest: true, ...item } : { suggest: false, nudge: "", draft: "", evidenceIds: [], evidence: [] };
}

export async function angleReply(input: AngleReplyInput, log?: Log, generate: Generate = callPersonalJSON): Promise<AngleReply & Suggestion> {
  const intent = input.intent ?? "find_contribution";
  const none = { has_view: false, label: "", nudge: "", draft: "", evidenceIds: [], evidence: [] };
  const privateIds = new Set(input.privateHistory.filter(turn => turn.role === "user").map(turn => turn.id));
  if (input.requirePrivateIdea && !privateIds.size) return none;

  const item = await suggest(input, "personal/angle_reply", {
    intent, angle: input.angle, require_private_idea: Boolean(input.requirePrivateIdea),
  }, intent === "invite_brainstorm", generate, log);
  if (!item || (input.requirePrivateIdea && !item.evidenceIds.some(id => privateIds.has(id)))) return none;
  // The only label eligible to travel back to the Moderator is the Moderator's own public angle.
  return { has_view: true, label: input.angle, ...item };
}

export async function suggestCheckAnswer(input: CheckSuggestInput, log?: Log, generate: Generate = callPersonalJSON): Promise<CheckSuggestion & { evidenceIds: string[] }> {
  return withRetry("suggest_check_answer", async () => {
    const data = await generate("personal/suggest_check_answer", {
      ...context(input), decision: input.decision, question: input.question, options: input.options,
    }, checkSchema, log);
    requireFormat(isObject(data) && nonblank(data.why), "empty why");
    requireFormat(isInLanguage(data.why, replyLanguage(input)), "why not in the owner's language");
    const evidence = verifyEvidence(data.evidence, ownMessages(input));
    requireFormat(evidence !== null && !containsInternalId(input, data.why), "unverifiable evidence");
    // An unsupported guess is dropped, not fatal: the member still gets the question.
    const choice = data.suggested_option;
    const supported = nonblank(choice) && input.options.includes(choice) && evidence.length > 0;
    return { suggested_option: supported ? choice : null, why: data.why.trim(), evidenceIds: supported ? evidence.map(e => e.id) : [] };
  });
}

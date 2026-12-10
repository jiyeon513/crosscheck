// One meeting room: its state, and the rules for when each agent runs and what it may see.
//
// The prompts decide WHAT an agent says. This file decides WHEN an agent is called, WHO receives the
// result, and WHAT crosses the privacy boundary. Those three things are never left to a prompt.
//
//   group message ──► moderator: a decision opens a check; a request for ideas is relayed privately;
//                     other discussion can trigger personal suggestions tied to the new post.
//   silence 60 s  ──► moderator: "is an angle missing?" ──► every personal agent ──► private nudge  (ideation)
//   private message ► that user's personal agent only
//   all answers in ─► moderator compares anonymous labels ──► "Agreed n/n" or one anonymous question

import { randomUUID } from "node:crypto";
import { llmInfo, type LLMRecord } from "./llm";
import * as moderator from "./moderator";
import * as personal from "./personal";
import { topicLabels } from "./topics";
import { DEFAULT_RULES, type Rules } from "./rules";
import { AgentsTable, type TableHost } from "./table";
// A stronger model reviews a check before it opens and the follow-up after a split (off unless CRITIC_LLM_MODEL is set).
import { compareUnderstandingReviewed, detectDecisionReviewed, reviewCheck } from "./critic";
import { isUnsure, norm } from "./format";
import { TEAM_QUESTION_NOTICE, TEAM_QUESTION_NOTICE_KO } from "./protocol";
import type {
  AgentToModerator,
  Attachment,
  Card,
  ChatLine,
  Check,
  ConcernCard,
  DecisionDetection,
  DecisionRecord,
  Discussion,
  GroupMessage,
  ModeratorNote,
  ModeratorToAgent,
  Quote,
  PrivateItem,
  PrivateMessage,
  PrivateTurn,
  ShareSuggestionCard,
  Stage,
  TraceEvent,
  UnderstandingCheckCard,
  UserView,
} from "./protocol";

export type MeetingOptions = {
  id?: string;
  goal: string;
  host: string;
  rules?: Partial<Rules>;
  /** Injectable clock, so tests can fast-forward the silence timer. */
  now?: () => number;
  /** Opt in only for local diagnostic fixtures that explicitly inspect prompt isolation. */
  tracePrompts?: boolean;
  onDecision?: (record: DecisionRecord, agreed: string) => void;
  /** Members without a Personal Agent (demo teammates that follow a script, server/demo.ts). No agent is called for them. */
  scripted?: string[];
  privateChat?: {
    load(user: string): PrivateMessage[];
    append(user: string, exchange: PrivateMessage[]): void;
  };
};

/** What an agreement check shows: the decision, one question with its readings, and why it is asked. */
type CheckDraft = Pick<DecisionDetection, "decision" | "question" | "options"> & { ambiguity?: string; why_asked?: string };

export class PersonalAgentUnavailable extends Error {}

/** Models can quote different windows around the same words. Compare their positions in the
 * verified source, so two separate ideas in one turn can still produce separate cards. */
function samePassage(source: string, first: string, second: string): boolean {
  const a = first.trim().replace(/[.!?。！？]+$/u, "");
  const b = second.trim().replace(/[.!?。！？]+$/u, "");
  if (a === b) return true;
  const startA = source.indexOf(a), startB = source.indexOf(b);
  if (startA < 0 || startB < 0) return false;
  const start = Math.max(startA, startB);
  const end = Math.min(startA + a.length, startB + b.length);
  if (end <= start) return false;
  const outer = source.slice(Math.min(startA, startB), Math.max(startA + a.length, startB + b.length));
  if (/[.!?。！？;\n]/u.test(outer)) return false;
  const overlap = source.slice(start, end).trim();
  return overlap.length >= Math.min(a.length, b.length) * 0.5 &&
    overlap.length >= Math.max(a.length, b.length) * 0.35 && /[\p{L}\p{N}]/u.test(overlap);
}

export class Meeting {
  readonly id: string;
  readonly goal: string;
  readonly host: string;
  readonly rules: Rules;

  stage: Stage = "ideation";
  participants: string[] = [];
  group: GroupMessage[] = [];
  check: Check | null = null;
  decisions: DecisionRecord[] = [];
  trace: TraceEvent[] = [];
  /** After a split check, the Moderator talks it over with the agents under code names (agents/table.ts). */
  readonly table = new AgentsTable(() => this.tableHost());
  /** The agents' table runs once per topic; it can run again only after a decision is recorded. */
  private tableUsed = false;

  private windows = new Map<string, PrivateItem[]>();
  private typing = new Map<string, number>();
  private chatJobs = new Map<string, Promise<void>>();
  private lastProactiveAt = new Map<string, number>();
  /** Verified source passages already used in this meeting. Kept out of cards and room views. */
  private readonly suggestedPassages = new Map<string, personal.Suggestion["evidence"]>();
  /** Every automatic angle of the meeting, so none is asked twice. */
  private anglesAsked: string[] = [];
  /** Automatic angles asked since the last recorded decision, and the user message count when the last one was asked. */
  private anglesThisRound = 0;
  private userMsgsAtLastAngle = 0;
  private userMsgsAtLastAngleRun = 0;
  private angleBusy = false;
  /** A decision the team is talking about again (after a split check, or a questioned agreed decision). */
  private discussing: Discussion | null = null;
  /** Agreed decisions the team chose to keep when asked, and the group length at that moment. */
  private kept = new Map<string, number>();
  private comparison?: { check: Check; inputs: string };
  private nextChecks: { d: CheckDraft; replaces?: string }[] = [];
  private lastCompared = "";
  private seq = 0;
  private readonly instanceId = randomUUID().slice(-12);
  private now: () => number;
  private tracePrompts: boolean;
  private readonly privateChat: MeetingOptions["privateChat"];
  private readonly onDecision: MeetingOptions["onDecision"];
  private readonly scripted: ReadonlySet<string>;

  constructor(opts: MeetingOptions) {
    this.id = opts.id ?? randomUUID().slice(0, 8);
    this.goal = opts.goal.trim() || "Untitled meeting";
    this.host = opts.host.trim();
    this.rules = { ...DEFAULT_RULES, ...opts.rules };
    this.now = opts.now ?? Date.now;
    this.tracePrompts = opts.tracePrompts === true;
    this.privateChat = opts.privateChat;
    this.onDecision = opts.onDecision;
    this.scripted = new Set(opts.scripted ?? []);
    this.join(this.host);
  }

  // =====================================================================
  // Actions. The web server calls these. Each one returns when all the agent work it triggered is done;
  // the server does not wait for that (the UI polls), the tests do.
  // =====================================================================

  join(name: string): void {
    const user = name.trim();
    if (!user) throw new Error("Name is required");
    if (["moderator", "anonymous"].includes(user.toLowerCase())) throw new Error("That display name is reserved");
    if (this.participants.includes(user)) return;
    this.participants.push(user);
    this.windows.set(user, [...(this.privateChat?.load(user) ?? [])]);
    if (this.check?.status === "collecting") {
      this.check.askedOf.push(user);
      this.addCheckCard(user, this.check);
      if (this.hasAgent(user)) void this.reviewCheck(user, this.check).catch(() => console.error("[CrossCheck] private proposal review failed"));
    }
  }

  /** A participant posts in the group chat, optionally replying to (quoting) an earlier message. */
  async postGroupMessage(
    user: string, text: string, options: { quote?: Quote; attachments?: Attachment[]; clientId?: string } = {},
  ): Promise<void> {
    this.requireUser(user);
    if (!text.trim() && !options.attachments?.length) throw new Error("Empty message");
    await this.publish(user, text, false, options.quote, options.attachments, options.clientId);
  }

  /** A scripted demo teammate's small talk (server/demo.ts): it appears in the chat, and no agent reads it as a new post. */
  postScriptedLine(user: string, text: string): void {
    this.requireUser(user);
    if (this.hasAgent(user)) throw new Error("Only scripted members post scripted lines");
    this.addGroup(user, "user", text);
    // The silence timer should wait for real posts, not the script.
    this.userMsgsAtLastAngleRun++;
  }

  private async publish(
    user: string, body: string, anonymous: boolean, quote?: Quote, attachments?: Attachment[], clientId?: string,
  ): Promise<void> {
    const msg = this.addGroup(anonymous ? "Anonymous" : user, "user", body);
    if (clientId) msg.clientId = clientId;
    if (anonymous) msg.anonymous = true;
    if (quote?.text?.trim()) msg.quote = { author: quote.author || "Someone", text: quote.text.trim() };
    if (attachments?.length) msg.attachments = attachments;
    this.log("user_to_group", anonymous ? "anonymous" : `user:${user}`, "group", {});

    await this.runDetect("new_message", { message: msg, sender: user });
  }

  /** A participant talks to their own agent (Task 1). Only that agent is called. */
  async sendPrivateMessage(user: string, text: string, options: {
    cardId?: string; groupMessageId?: string; intent?: "invite_brainstorm"; attachments?: Attachment[]; clientId?: string;
    /** What the member dragged in, shown above their message. Text with no card or team message behind it is read by the agent too. */
    quote?: Quote;
  } = {}): Promise<void> {
    this.requireUser(user);
    const body = text.trim();
    const attachments = options.attachments?.length ? options.attachments : undefined;
    if (!body && !attachments) throw new Error("Empty message");
    if (options.cardId && options.groupMessageId) throw new Error("Choose one reference");
    const card = options.cardId ? this.findCard(user, options.cardId) : undefined;
    const groupMessage = options.groupMessageId ? this.group.find(m => m.id === options.groupMessageId) : undefined;
    if (options.groupMessageId && !groupMessage) throw new Error("Referenced group message not found");
    if (options.intent && groupMessage?.note?.type !== "angle_prompt") throw new Error("Choose a public moderator angle");
    const reference = card ?? groupMessage;
    const quote = options.quote;
    // A dragged private message has no id: the agent reads it as quoted text before the member's words.
    const asked = quote && !reference ? `"${quote.text}"\n\n${body}` : body;
    // Serialize only direct turns from the same member. Passive model calls use independent promises.
    const previous = this.chatJobs.get(user);
    const sentAt = this.now();
    this.typing.set(user, (this.typing.get(user) ?? 0) + 1);
    const job = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
      const check = this.checkOpen() ? this.check : null;
      const proposal = check ? { id: check.id, version: check.version, decision: check.decision } : undefined;
      const messageId = this.nextId("p");
      const owner = this.ownerContext(user);
      const candidate = reference ?? owner.recentSuggestions.slice().reverse().find(c => c.source === "chat" && c.status === "open");
      const currentDraft = candidate?.kind === "share_suggestion" && candidate.status === "open" ? candidate : undefined;
      const res = await personal.chat({
        ...owner, stage: this.stage, messageId, message: (asked + describeAttachments(attachments)).trim(),
        reference, currentDraft: currentDraft?.draft, proposal, intent: options.intent,
      }, this.llmLog(`agent:${user}`)).catch((error: unknown) => {
        console.warn(`[CrossCheck] personal agent for ${user} failed:`, error instanceof Error ? error.message : error);
        throw new PersonalAgentUnavailable("Your agent could not answer just now. Please try again.");
      });
      // Keep the exchange even if a new version opened meanwhile; a concern then belongs to the current check.
      const current = this.checkOpen() ? this.check!.id : undefined;
      const exchange: PrivateMessage[] = [
        { id: messageId, at: sentAt, type: "user", text: body, ...(attachments ? { attachments } : {}), ...(quote ? { quote } : {}),
          ...(options.clientId ? { clientId: options.clientId } : {}) },
        { id: this.nextId("p"), at: this.now(), type: "agent", text: res.reply },
      ];
      this.privateChat?.append(user, exchange);
      this.windows.get(user)!.push(...exchange);
      this.log("user_to_agent", `user:${user}`, `agent:${user}`, {});
      if (res.share_draft) {
        const added = this.addSuggestion(user, "chat", "Draft for the team.", res.share_draft, res.evidence,
          { checkId: current }, res.revises_current_draft ? currentDraft?.id : options.cardId);
        if (added && res.revises_current_draft && currentDraft?.status === "open") currentDraft.status = "superseded";
      }
      if (res.concern) this.addCard(user, { kind: "concern", id: this.nextId("card"), label: res.concern.label,
        draft: res.concern.draft, status: "open", checkId: current, reviewLanguage: personal.replyLanguage(owner, body) });
    });
    this.chatJobs.set(user, job);
    try {
      await job;
    } finally {
      if (this.chatJobs.get(user) === job) this.chatJobs.delete(user);
      this.typing.set(user, Math.max(0, (this.typing.get(user) ?? 1) - 1));
    }
  }

  /** The user presses [Share to chat] on a suggestion. This is the only way private content reaches the group. */
  async shareCard(user: string, cardId: string, finalText: string, mode: "named" | "anonymous" = "named"): Promise<void> {
    const card = this.findCard(user, cardId);
    if (card.kind === "share_suggestion" && card.status === "shared" &&
        card.shared?.text === finalText && card.shared.mode === mode) return;
    if (card.kind !== "share_suggestion" || card.status !== "open") throw new Error("This suggestion is not open");
    this.validateShare(card, finalText);
    card.shared = { text: finalText, mode };
    card.status = "shared";
    await this.publish(user, finalText, mode === "anonymous");
  }

  dismissCard(user: string, cardId: string): void {
    const card = this.findCard(user, cardId);
    if (card.kind === "understanding_check") throw new Error("A check cannot be dismissed");
    if (card.status === "open") card.status = "dismissed";
  }

  /** The user raises a concern their agent helped them pin down (Task 3). */
  async raiseConcern(user: string, cardId: string, mode: "named" | "anonymous", finalText: string): Promise<void> {
    const card = this.findCard(user, cardId);
    if (card.kind === "concern" && card.shared?.text === finalText && card.shared.mode === mode) return;
    if (card.kind !== "concern" || card.status !== "open") throw new Error("This concern is not open");
    this.validateShare(card, finalText);
    card.status = mode === "named" ? "raised_named" : "raised_anonymous";
    card.shared = { text: finalText, mode };
    if (this.checkOpen()) this.check!.concerns.push(finalText);
    await this.publish(user, finalText, mode === "anonymous");
  }

  private validateShare(card: ShareSuggestionCard | ConcernCard, finalText: string): void {
    if (!finalText?.trim()) throw new Error("Confirm the final text to share");
    if (card.kind === "concern" && card.checkId && card.checkId !== this.check?.id && this.checkOpen()) {
      throw new Error("The proposal changed; review the current check");
    }
  }

  /** The user answers the agreement check in their private window. */
  async answerCheck(user: string, checkId: string, label: string, approve: boolean): Promise<void> {
    this.requireUser(user);
    const check = this.check;
    if (!check || check.id !== checkId || check.status !== "collecting") throw new Error("This check is closed");
    const answer = label.trim();
    if (!answer) throw new Error("Answer is required");
    if (typeof approve !== "boolean") throw new Error("Choose whether to approve this proposal");
    if (!check.askedOf.includes(user)) throw new Error("This participant was not asked");
    check.answers[user] = answer;
    check.approvals[user] = approve;
    const card = this.checkCard(user, checkId);
    if (card) {
      card.status = "answered";
      card.answer = answer;
      card.approved = approve;
    }
    this.toModerator(user, { type: "check_reply", checkId, label: answer });
    if (check.askedOf.every((p) => check.answers[p])) await this.runCompare();
  }

  /** Any member: check agreement now, without waiting for the moderator to spot a decision. */
  async startCheck(user: string): Promise<void> {
    this.requireUser(user);
    if (this.checkOpen()) throw new Error("A check is already open");
    await this.runDetect("host_request");
  }

  /** Any member: replace the open proposal with a revised wording and ask everyone again. */
  async reviseCheck(user: string, checkId: string, decision: string): Promise<void> {
    this.requireUser(user);
    if (!this.check || this.check.id !== checkId) throw new Error("The proposal changed; refresh before revising");
    const revised = decision.trim();
    if (!revised || revised === this.check.decision) throw new Error("Enter a revised proposal");
    const previous = this.decisions.find(record => record.checkId === checkId);
    if (previous) previous.supersededBy = this.check.version + 1;
    await this.openCheck({ decision: revised, ...(await this.frame(user, revised)) }, previous?.id ?? this.check.replaces);
  }

  /**
   * Any member: delete the open check for everyone. Its cards leave every private window, no answers are compared,
   * and no agents' table or compromise check follows. The Moderator says so in the group chat.
   */
  deleteCheck(user: string, checkId: string): void {
    this.requireUser(user);
    const check = this.check;
    if (!check || check.id !== checkId || check.status !== "collecting") throw new Error("This check is not open");
    check.status = "cancelled";
    for (const member of this.participants) {
      const items = this.windows.get(member);
      if (items) this.windows.set(member, items.filter((i) => !(i.type === "card" && i.card.kind === "understanding_check" && i.card.checkId === checkId)));
    }
    this.check = null;
    this.stage = "ideation";
    this.discussing = null;
    this.moderatorSays(this.say("The agreement check was deleted.", "투표가 삭제되었습니다."), { type: "check_deleted" });
    void this.openNextCheck().catch((error) => console.error("[CrossCheck] could not open the next check:", error));
  }

  /** Any member: close the open check without a result (for example a false alarm). Its cards stay, marked closed. */
  cancelCheck(user: string, checkId: string): void {
    this.requireUser(user);
    const check = this.check;
    if (!check || check.id !== checkId || check.status !== "collecting") throw new Error("This check is not open");
    check.status = "cancelled";
    this.closeCheckCards(check);
    this.stage = "ideation";
    this.discussing = null;
    this.moderatorSays(this.say("Check closed. Carry on.", "확인을 닫았어요. 계속 이야기하세요."), { type: "check_closed" });
    void this.openNextCheck().catch((error) => console.error("[CrossCheck] could not open the next check:", error));
  }

  /** Ask the Moderator how members might read a given proposal (question + options). */
  private async frame(author: string, proposal: string): Promise<{ question: string; options: string[] }> {
    const fallback = {
      question: "Is this how you understood the proposal?",
      options: ["Yes, as stated", "I understood it differently", "Not sure yet"],
    };
    try {
      const d = await detectDecisionReviewed({
        goal: this.goal,
        group: [...this.groupContext(), { author, text: proposal, kind: "user" }],
        trigger: "host_request",
        openProposal: null,
        agreed: this.agreedStatements(),
        underDiscussion: this.discussing?.decision ?? null,
      }, this.llmLog("moderator"));
      return d.is_decision && d.options.length >= 2 ? { question: d.question, options: d.options } : fallback;
    } catch (error) {
      console.warn("[CrossCheck] could not frame the proposal:", error instanceof Error ? error.message : error);
      return fallback;
    }
  }

  /**
   * Any member, with one click: the Moderator picks a missing angle itself, as it does after a silence, and asks
   * every personal agent about it. Not counted toward the automatic angles, and no wait for silence.
   */
  async findAngleNow(user: string): Promise<void> {
    this.requireUser(user);
    if (this.angleBusy) throw new Error("The Moderator is already looking for an angle.");
    const found = await this.runMissingAngle(this.group.filter((m) => m.kind === "user").length, { manual: true })
      .catch(() => { throw new PersonalAgentUnavailable("Unable to look for an angle just now. Please retry."); });
    if (!found) throw new Error("No missing angle right now: the ideas already look varied, or there are fewer than two yet.");
  }

  /** Any member: ask every personal agent, privately, about an angle the team has not covered. */
  async requestAngle(user: string, angle: string, intent: "find_contribution" | "invite_brainstorm"): Promise<void> {
    this.requireUser(user);
    const question = angle.trim();
    if (!question) throw new Error("An angle is required");
    this.moderatorSays(this.say(`I asked everyone’s Personal Agent about “${question}”`, `모두의 Personal Agent에게 “${question}”에 대해 물어봤어요.`),
      { type: "angle_requested" });
    await this.askAboutAngle(question, intent).catch(() => { throw new PersonalAgentUnavailable("Unable to complete the private angle checks. Please retry."); });
  }

  /** Any member: stop waiting and compare the answers so far. */
  async compareNow(user: string): Promise<void> {
    this.requireUser(user);
    if (!this.checkOpen()) throw new Error("No open check");
    if (Object.keys(this.check!.answers).length < 2) throw new Error("Need at least two answers");
    await this.runCompare();
  }

  /** Call every few seconds. Handles the rules that depend on time. */
  async tick(): Promise<void> {
    const t = this.now();
    await this.table.tick(t);
    const check = this.check;
    if (check?.status === "collecting" && t - check.createdAt >= this.rules.checkTimeoutMs && Object.keys(check.answers).length >= 2) {
      await this.runCompare();
    }
    if (this.stage !== "ideation" || this.angleBusy || this.anglesThisRound >= this.rules.maxAnglesPerRound) return;
    const userMsgs = this.group.filter((m) => m.kind === "user").length;
    const last = this.group[this.group.length - 1];
    const quiet = last !== undefined && t - last.at >= this.rules.silenceMs;
    // A second angle in the same round waits until the team has talked a little after the first.
    const talkedSince = this.anglesThisRound === 0 || userMsgs - this.userMsgsAtLastAngle >= this.rules.minMessagesBetweenAngles;
    if (quiet && talkedSince && userMsgs >= this.rules.minIdeasBeforeAngle && userMsgs > this.userMsgsAtLastAngleRun) {
      await this.runMissingAngle(userMsgs);
    }
  }

  // =====================================================================
  // Views. What one participant is allowed to see.
  // =====================================================================

  view(user: string): UserView {
    this.requireUser(user);
    const c = this.check;
    return {
      roomId: this.id,
      me: user,
      isHost: user === this.host,
      goal: this.goal,
      stage: this.stage,
      participants: [...this.participants],
      group: this.group,
      private: this.windows.get(user) ?? [],
      agentTyping: (this.typing.get(user) ?? 0) > 0,
      agreement: c
        ? {
            checkId: c.id,
            version: c.version,
            approvedCount: Object.values(c.approvals).filter(Boolean).length,
            status: c.status,
            decision: c.decision,
            question: c.question,
            ...(c.whyAsked ? { whyAsked: c.whyAsked } : {}),
            answered: Object.keys(c.answers).length,
            askedOf: c.askedOf.length,
            agreed: c.agreed,
            total: c.total,
            statement: c.statement,
            ...(c.status === "aligned" || c.status === "mismatch" ? { tally: tallyAnswers(c) } : {}),
          }
        : null,
      decisions: this.decisions,
      discussing: this.discussing ? { ...this.discussing } : null,
      table: this.table.view(user),
      llm: llmInfo(),
    };
  }

  /** What each user typed in private. Used by the privacy check in tests. */
  privateUserTexts(user: string): string[] {
    return (this.windows.get(user) ?? []).flatMap((i) => (i.type === "user" ? [i.text] : []));
  }

  // =====================================================================
  // Pipelines
  // =====================================================================

  /** A teammate posted. Each other member’s agent checks that member’s own statements for a connection. */
  private async runReactions(msg: GroupMessage, author: string): Promise<void> {
    const others = this.participants.filter(
      (p) => p !== author && this.hasAgent(p) && this.hasOwnerMessages(p) && this.cooledDown(p) && !this.hasOpenProactiveCard(p),
    );
    await Promise.all(others.map(p => this.offerCurrent(p, "react", true, async context => {
      const res = await personal.react({ ...context, newMessage: msg }, this.llmLog(`agent:${p}`));
      return res.suggest ? res : null;
    })));
  }

  /** Ideation: the chat went quiet. The moderator looks for a missing angle and asks the personal agents. */
  private async runMissingAngle(userMsgs: number, options: { manual?: boolean } = {}): Promise<boolean> {
    this.angleBusy = true;
    if (!options.manual) this.userMsgsAtLastAngleRun = userMsgs;
    try {
      const heldTopics = await this.collectHeldTopics();
      const res = await moderator.findMissingAngle(
        { goal: this.goal, group: this.groupContext(), anglesAsked: this.anglesAsked, heldTopics },
        this.llmLog("moderator"),
      );
      if (res.action !== "ask_angle" || (!options.manual && this.stage !== "ideation")) return false;
      this.anglesAsked.push(res.angle);
      if (!options.manual) {
        this.anglesThisRound++;
        this.userMsgsAtLastAngle = userMsgs;
      }
      const found = await this.askAboutAngle(res.angle, "find_contribution");
      // Nobody has a private thought on it: the moderator offers the angle to the whole group instead.
      // Not when topic labels were used: the angle may come from a private note, so it must not be posted in public.
      if (!found && !heldTopics.length && res.group_prompt && (options.manual || this.stage === "ideation")) {
        this.moderatorSays(res.group_prompt, { type: "angle_prompt", angle: res.angle });
      } else if (options.manual) {
        // A member asked: say that it was done, without the angle (it may come from someone's private notes).
        this.moderatorSays(this.say("I looked for an angle the team has not covered and asked everyone’s Personal Agent privately.",
          "팀이 아직 다루지 않은 관점을 찾아서, 모두의 Personal Agent에게 따로 물어봤어요."),
          { type: "angle_requested" });
      }
      return true;
    } finally {
      this.angleBusy = false;
    }
  }

  /**
   * Task 2: each personal agent reports short topic labels for its member's unshared thoughts.
   * The Moderator gets them merged and shuffled: no names, no private sentences.
   */
  private async collectHeldTopics(): Promise<string[]> {
    this.log("mod_to_agents", "moderator", "agents", { type: "topic_query" });
    const reports = await Promise.all(this.participants.filter((p) => this.hasAgent(p)).map((p) =>
      topicLabels(this.ownerContext(p), this.llmLog(`agent:${p}`)).catch(() => [] as string[])));
    const seen = new Set<string>();
    const labels = shuffle(reports.flat()).filter((label) => !seen.has(norm(label)) && Boolean(seen.add(norm(label))));
    // Logged only after merging, so nothing records which agent sent which label.
    if (labels.length) this.log("agent_to_mod", "agents", "moderator", { type: "topic_labels", labels });
    return labels;
  }

  private async askAboutAngle(angle: string, intent: "find_contribution" | "invite_brainstorm", relayedPost?: GroupMessage): Promise<boolean> {
    this.toAgents({ type: "angle_query", angle, intent });
    const found = await Promise.all(this.participants.map(async (p) => {
      if (!this.hasAgent(p)) return false;
      if (intent === "find_contribution" && !this.hasOwnerMessages(p)) return false;
      const shown = await this.offerCurrent(p, relayedPost ? "group_question" : "missing_angle", intent === "find_contribution", async context => {
        const reply = await personal.angleReply({ ...context, angle, intent, requirePrivateIdea: Boolean(relayedPost) }, this.llmLog(`agent:${p}`));
        return reply.has_view ? reply : null;
      }, relayedPost);
      // An automatic relay needs no report about which members received private cards.
      if (!relayedPost) this.toModerator(p, { type: "angle_reply", hasView: shown, label: shown ? angle : "" });
      return shown;
    }));
    return found.some(Boolean);
  }

  private async offerCurrent(user: string, source: Exclude<ShareSuggestionCard["source"], "chat">, evidenceRequired: boolean,
    decide: (context: ReturnType<Meeting["ownerContext"]>) => Promise<personal.Suggestion | null>,
    relayedPost?: GroupMessage): Promise<boolean> {
    const initialCheck = this.check;
    const initial = this.ownerContext(user);
    const eligible = new Set([
      ...initial.privateHistory.filter(m => m.role === "user").map(m => m.id),
      ...initial.group.filter(m => m.kind === "user" && m.author === user).map(m => m.id),
    ]);
    if (relayedPost) eligible.delete(relayedPost.id); // Asking the question is not evidence of an answer.
    let context = initial;
    // Recheck a positive result once if the room moved on during inference. Use the newer
    // public discussion for novelty, but keep the owner's evidence anchored to the original event.
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await decide(context);
      if (!result || (evidenceRequired && !result.evidenceIds.length) ||
          result.evidenceIds.some(id => !eligible.has(id))) return false;
      if (source === "group_question" && (this.stage !== "ideation" || this.check !== initialCheck)) return false;
      if (source === "react" && !this.cooledDown(user)) return false;
      if (this.group.length === context.group.length) {
        return this.addSuggestion(user, source, result.nudge, result.draft, result.evidence, {
          relayedQuestion: relayedPost && { author: relayedPost.author, text: relayedPost.text },
        });
      }
      context = { ...this.ownerContext(user), privateHistory: initial.privateHistory };
    }
    return false;
  }

  /** Classify each post once so a team question is not also handled as an ordinary reaction. */
  private async runDetect(trigger: "new_message" | "host_request", post?: { message: GroupMessage; sender: string }, again = false): Promise<void> {
    const previous = this.check;
    const open = this.checkOpen() ? this.check : null;
    const historyLength = this.group.length;
    const group = this.groupContext(this.group.filter(isDecisionContext));
    const agreed = this.agreedRecords();
    const input = {
      goal: this.goal, group, trigger, openProposal: open?.decision ?? null,
      agreed: agreed.map(record => record.statement), underDiscussion: this.discussing?.decision ?? null,
      requireUptake: this.rules.requireUptake,
    };
    let d: DecisionDetection;
    try {
      d = await moderator.detectDecision(input, this.llmLog("moderator"));
    } catch (error) {
      // Personal Agents can still react to ordinary discussion if the Moderator is unavailable.
      if (post && !open && this.check === previous) await this.runReactions(post.message, post.sender);
      throw error;
    }
    // A check opened while this message was being read: read it again against that check.
    if (this.check !== previous && post && !again && this.checkOpen()) return this.runDetect(trigger, post, true);
    if (this.check !== previous || (open && open.status !== "collecting")) return;

    // A request to change the open proposal, or one member's alternative, leaves the check open: members who disagree
    // say so in their answer (or change it), and anyone can close the check. Once another member takes up the
    // alternative, it is a decision and replaces the check below.
    if (!d.is_decision && !d.challenged) {
      if (!post || open) {
        if (trigger === "host_request" && !open) {
          this.moderatorSays(this.say("No clear proposal yet. Say it in one sentence, then ask again.",
            "아직 분명한 제안이 없어요. 한 문장으로 말한 뒤 다시 요청해 주세요."), { type: "no_proposal" });
        }
        return;
      }
      const { message, sender } = post;
      if (this.stage === "ideation" && d.invitation_quote && message.text.includes(d.invitation_quote)) {
        // Use the actual public wording and display name, including for anonymous posts.
        this.moderatorSays(this.say(TEAM_QUESTION_NOTICE, TEAM_QUESTION_NOTICE_KO), { type: "angle_requested" },
          { author: message.author, text: message.text });
        await this.askAboutAngle(message.text, "find_contribution", message);
      } else {
        await this.runReactions(message, sender);
      }
      return;
    }

    // Later discussion can supersede a decision. A receipt for a manual Ask cannot.
    if (this.group.slice(historyLength).some(isDecisionContext)) return;
    if (!d.is_decision) {
      if (d.challenged && !open) this.askToRevisit(agreed[d.challenged - 1]);
      return;
    }
    if (open && d.revision_quote) {
      // The model also sees quoted replies. Only the author's own words may adopt an edit.
      if (!post?.message.text.includes(d.revision_quote)) return;
      // One extra qualifier can change the proposal even when the new text contains the old text.
      const wording = norm(d.decision);
      if (wording === norm(open.decision) || agreed.some(record => norm(record.statement) === wording)) return;
      const revised = await this.reviewBeforeOpening(input, d, previous);
      if (revised) await this.openCheck(revised, open.replaces);
      return;
    }
    if (this.alreadyAgreed(d.decision)) {
      if (this.discussing?.recordId) this.discussing = null;
      return;
    }
    if (open && sameText(open.decision, d.decision)) return;
    // A different version of the open proposal replaces it. A decision about something else is checked next,
    // unless few have answered (the open check may have been a false alarm).
    if (open && !d.replaces_open && Object.keys(open.answers).length / open.askedOf.length >= this.rules.supersedeBelowAnswered) {
      const next = await this.reviewBeforeOpening(input, d, previous);
      // Nothing in it can be read two ways: record it now, the open check keeps collecting answers.
      if (next?.record_only) this.recordWithoutCheck(next);
      else if (next) this.queueCheck(next);
      return;
    }
    const reviewed = await this.reviewBeforeOpening(input, d, previous);
    if (reviewed?.record_only) this.recordWithoutCheck(reviewed, this.discussing?.recordId);
    else if (reviewed) await this.openCheck(reviewed, this.discussing?.recordId);
  }

  private queueCheck(d: CheckDraft, replaces?: string): void {
    if (this.nextChecks.some((q) => sameText(q.d.decision, d.decision))) return;
    this.nextChecks.push({ d, ...(replaces ? { replaces } : {}) });
    this.moderatorSays(this.say(`Next up: "${d.decision}". I'll check it after this one.`, `다음 차례: "${d.decision}". 지금 확인이 끝나면 확인할게요.`),
      { type: "check_queued" });
  }

  /**
   * Every word of the decision has one reading, so there is nothing to ask (docs/moderator-refine-plan.md 2-0).
   * It goes into the decision log marked as recorded without a check; it is never shown as agreed n/n.
   * A member who reads it differently says so in the chat (the revisit flow) or edits it in the log.
   */
  private recordWithoutCheck(d: Pick<DecisionDetection, "decision">, replaces?: string): void {
    if (this.alreadyAgreed(d.decision)) return;
    const record: DecisionRecord = {
      id: this.nextId("decision"), version: 0, statement: d.decision, at: this.now(), unchecked: true,
      ...(replaces ? { replaces } : {}),
    };
    this.onDecision?.(record, "");
    const earlier = replaces ? this.decisions.find((item) => item.id === replaces) : undefined;
    if (earlier) earlier.replacedBy = record.id;
    this.decisions.push(record);
    this.anglesThisRound = 0; // a new round of ideas starts after each recorded decision
    this.tableUsed = false;
    if (this.discussing && (!this.discussing.recordId || this.discussing.recordId === replaces)) this.discussing = null;
    this.moderatorSays(
      this.say(`Logged: "${d.decision}" It reads one way, so no check. Read it differently? Say so here.`,
        `기록했어요: "${d.decision}" 한 가지로만 읽혀서 확인 없이 기록했어요. 다르게 이해했다면 여기서 말해 주세요.`),
      { type: "decision_recorded", statement: d.decision },
    );
  }

  /** After a check ends, the next waiting decision is checked. An agents' table on the earlier topic keeps going. */
  private async openNextCheck(): Promise<void> {
    while (!this.checkOpen() && this.nextChecks.length) {
      const next = this.nextChecks.shift()!;
      if (this.alreadyAgreed(next.d.decision)) continue;
      await this.openCheck(next.d, next.replaces, { keepTable: true });
    }
  }

  /** The critic (when enabled) reviews a check only once it is about to open, so it never delays detection. */
  private async reviewBeforeOpening(input: Parameters<typeof reviewCheck>[0], d: DecisionDetection, previous: Check | null) {
    const reviewed = await reviewCheck(input, d, this.llmLog("moderator"));
    return reviewed.is_decision && this.check === previous ? reviewed : null;
  }

  /** The Moderator asks, without naming anyone, whether the team wants to revisit an agreed decision. */
  private askToRevisit(record: DecisionRecord | undefined): void {
    if (!record || this.discussing?.recordId === record.id) return;
    const keptAt = this.kept.get(record.id);
    if (keptAt !== undefined && this.group.length - keptAt < 5) return; // just chose to keep it
    this.discussing = { decision: record.statement, status: "asking", recordId: record.id };
    this.moderatorSays(
      this.say(`Revisit "${record.statement}"?`, `"${record.statement}"을(를) 다시 논의할까요?`),
      { type: "reopen_prompt", recordId: record.id, decision: record.statement },
    );
  }

  /** Any member answers the Moderator's "revisit this decision?" question. */
  answerRevisit(user: string, recordId: string, reopen: boolean): void {
    this.requireUser(user);
    const asking = this.discussing;
    if (!asking || asking.status !== "asking" || asking.recordId !== recordId) {
      throw new Error("This question was already answered");
    }
    if (reopen) {
      asking.status = "open";
      this.moderatorSays(
        this.say(`OK, revisiting "${asking.decision}". Say the new version here and I'll check it. Until then, it stands.`,
          `좋아요, "${asking.decision}"을(를) 다시 논의해요. 새 안을 여기서 말해 주면 확인할게요. 그때까지는 기존 결정이 유지돼요.`),
        { type: "reopen_result", reopened: true },
      );
    } else {
      this.kept.set(recordId, this.group.length);
      this.discussing = null;
      this.moderatorSays(this.say(`OK, "${asking.decision}" stays as agreed.`, `좋아요, "${asking.decision}"은(는) 합의한 대로 유지해요.`),
        { type: "reopen_result", reopened: false });
    }
  }

  private async openCheck(d: CheckDraft, replaces?: string,
    options: { keepTable?: boolean } = {}): Promise<void> {
    const previous = this.check;
    const replacing = previous?.status === "collecting";
    if (previous && replacing) previous.status = "cancelled";
    // Old private cards remain readable, but cannot share or approve an obsolete proposal.
    if (previous) for (const user of this.participants) {
      for (const card of this.cards(user)) {
        if (card.checkId !== previous.id) continue;
        if (card.kind === "understanding_check") card.status = "closed";
        else if (card.status === "open") card.status = "superseded";
      }
    }
    const check: Check = {
      id: this.nextId("check"),
      version: (previous?.version ?? this.decisions.at(-1)?.version ?? 0) + 1,
      approvals: Object.create(null),
      decision: d.decision,
      question: d.question,
      options: d.options,
      ...(d.why_asked ? { whyAsked: d.why_asked } : {}),
      status: "collecting",
      askedOf: [...this.participants],
      answers: Object.create(null),
      concerns: [],
      createdAt: this.now(),
      ...(replaces ? { replaces } : {}),
    };
    if (!options.keepTable) this.table.closeOpen();
    this.check = check;
    this.discussing = null;
    this.lastCompared = "";
    this.stage = "agreement";
    this.toAgents({ type: "check_request", checkId: check.id, decision: d.decision, question: d.question, options: d.options });
    this.moderatorSays(
      // "Agreement check:" stays in the text: the Moderator's own prompts read the chat as plain text.
      this.teamKorean()
        ? `${replacing ? "이전 확인을 대신해요. " : ""}${replaces ? "합의한 결정의 새 버전이에요. " : ""}` +
          `합의 확인${check.version > 1 ? ` (버전 ${check.version})` : ""}: ` +
          `"${d.decision}" ${d.why_asked ? `${d.why_asked} ` : ""}각자 창에서 답해 주세요.`
        : `${replacing ? "Replaces the earlier check. " : ""}${replaces ? "New version of an agreed decision. " : ""}` +
          `Agreement check${check.version > 1 ? ` (version ${check.version})` : ""}: ` +
          `"${d.decision}" ${d.why_asked ? `${d.why_asked} ` : ""}Answer in your own window.`,
      { type: "check_opened", version: check.version, checkId: check.id },
    );

    for (const p of check.askedOf) this.addCheckCard(p, check);
    // Each agent pre-selects the option its own user most likely means. It arrives a moment after the card.
    await Promise.all(check.askedOf.filter(p => this.hasAgent(p)).map(p => this.reviewCheck(p, check)));
  }

  private async reviewCheck(user: string, check: Check): Promise<void> {
    const response = await personal.suggestCheckAnswer(
      { ...this.ownerContext(user), decision: check.decision, question: check.question, options: check.options,
        proposal: { id: check.id, version: check.version, decision: check.decision } }, this.llmLog(`agent:${user}`),
    );
    const card = this.checkCard(user, check.id);
    if (card && card.status === "open" && this.check === check) {
      if (response.suggested_option) card.suggested = response.suggested_option;
      card.why = response.why;
      card.evidenceIds = response.evidenceIds;
    }
  }

  private addCheckCard(user: string, check: Check): void {
    this.addCard(user, { kind: "understanding_check", id: this.nextId("card"), checkId: check.id,
      version: check.version, decision: check.decision, question: check.question, options: check.options, status: "open",
      ...(check.whyAsked ? { whyAsked: check.whyAsked } : {}) });
  }

  /** The answers are in. The moderator sees shuffled labels without names. */
  private async runCompare(): Promise<void> {
    const check = this.check;
    if (!check || check.status !== "collecting") return;
    const signature = () => JSON.stringify([check.answers, check.approvals, check.askedOf, check.concerns]);
    const inputs = signature();
    if (inputs === this.lastCompared ||
        (this.comparison?.check === check && this.comparison.inputs === inputs)) return;
    const job = { check, inputs };
    this.comparison = job;
    let split = false;
    try {
      const labels = shuffle(Object.values(check.answers));
      const res = await compareUnderstandingReviewed(
        { decision: check.decision, question: check.question, options: check.options, labels, concerns: [...check.concerns] },
        this.llmLog("moderator"),
      );
      // Check revisions and follow-up answers can arrive while the comparison runs.
      if (this.check !== check || this.comparison !== job || check.status !== "collecting" || signature() !== inputs) return;
      const total = check.askedOf.length;
      const approved = Object.values(check.approvals).filter(Boolean).length;
      check.agreed = approved;
      check.total = total;
      if (approved === total && res.aligned) {
        // The log keeps what the team agreed on, made concrete by their shared answer ("after both fixes" → whose fixes).
        const statement = res.final_statement.trim() || check.decision;
        const record: DecisionRecord = {
          id: this.nextId("decision"), checkId: check.id, version: check.version, statement, at: this.now(),
          ...(statement !== check.decision ? { proposal: check.decision } : {}),
          ...(check.replaces ? { replaces: check.replaces } : {}),
        };
        this.onDecision?.(record, `${approved}/${total}`);
        check.status = "aligned";
        check.statement = statement;
        const earlier = check.replaces ? this.decisions.find((item) => item.id === check.replaces) : undefined;
        if (earlier) {
          earlier.replacedBy = record.id;
          earlier.supersededBy ??= check.version;
        }
        this.decisions.push(record);
        this.anglesThisRound = 0;
        this.tableUsed = false;
        this.closeCheckCards(check); // answers can no longer change once it is agreed
        this.discussing = null;
        // Back to ideas: the next topic can be brainstormed and decided in the same meeting.
        this.stage = "ideation";
        this.moderatorSays(this.say(`All ${total} agreed. ${statement}${earlier ? " This replaces the earlier decision." : ""}`,
          `${total}명 모두 합의했어요. ${statement}${earlier ? " 이전 결정을 대신해요." : ""}`), {
          type: "agreed", agreed: approved, total, statement: check.decision, checkId: check.id, tally: tallyAnswers(check),
        });
      } else {
        // Not agreed: close this version and say what happens next.
        // The count is the largest group of members who read it the same way (never who they are).
        const sameReading = Math.max(0, ...res.groups
          .filter((group) => !isUnsure(labels[group[0] - 1] ?? ""))
          .map((group) => group.filter((i) => labels[i - 1] !== undefined).length));
        check.status = "mismatch";
        check.agreed = Math.min(sameReading, approved);
        this.closeCheckCards(check);
        // Keep the proposal in mind: the next messages are about it, even when they do not repeat it.
        this.discussing = { decision: check.decision, status: "open", ...(check.replaces ? { recordId: check.replaces } : {}) };
        // The agents' table tries once per topic; a check after it that splits again goes back to the team.
        split = !this.tableUsed && Object.keys(check.answers).length >= 2;
        const message = [
          this.say(`${check.agreed} of ${total} read it the same way.`, `${total}명 중 ${check.agreed}명이 같은 뜻으로 이해했어요.`),
          res.anonymous_question,
          split
            ? this.say("Keep talking, or let your Personal Agents try one compromise without names.",
              "더 이야기하거나, Personal Agent들에게 이름 없이 절충안을 한 번 맡겨 보세요.")
            : this.say("Keep talking, then say the settled version and I'll check again.", "더 이야기한 뒤 정해진 안을 말해 주면 다시 확인할게요."),
        ].filter(Boolean).join(" ");
        this.moderatorSays(message, { type: "agreement_count", agreed: check.agreed, total, checkId: check.id, tally: tallyAnswers(check) });
      }
      this.lastCompared = inputs;
    } finally {
      if (this.comparison === job) this.comparison = undefined;
    }
    if (split) this.table.offer(check);
    await this.openNextCheck();
  }

  // =====================================================================
  // Helpers
  // =====================================================================

  private checkOpen(): boolean {
    return this.check?.status === "collecting";
  }


  /** Decisions the team agreed on in this meeting and that were not replaced or revised later. */
  private agreedRecords(): DecisionRecord[] {
    return this.decisions.filter((record) => record.supersededBy === undefined && record.replacedBy === undefined);
  }

  private agreedStatements(): string[] {
    // The checked wording counts too: the team may repeat it after it was logged in more concrete words.
    return this.agreedRecords().flatMap((record) => record.proposal ? [record.statement, record.proposal] : [record.statement]);
  }

  private alreadyAgreed(text: string): boolean {
    return this.agreedStatements().some((statement) => sameText(statement, text));
  }

  private closeCheckCards(check: Check): void {
    for (const user of this.participants) {
      const card = this.checkCard(user, check.id);
      if (card) card.status = "closed";
    }
  }

  /** A share suggestion the member has not acted on yet. One is enough; more only add noise. */
  private hasOpenProactiveCard(user: string): boolean {
    return this.cards(user).some((c) => c.kind === "share_suggestion" && c.source !== "chat" && c.status === "open");
  }

  private requireUser(user: string): void {
    if (!this.participants.includes(user)) throw new Error(`${user} has not joined this meeting`);
  }

  private nextId(prefix: string): string {
    return `${prefix}_${this.instanceId}_${++this.seq}`;
  }

  /** The group chat as the agents read it. This is ALL the moderator ever gets, plus labels. */
  private groupContext(messages = this.group): ChatLine[] {
    return messages.map(({ id, author, text, kind, quote, attachments }) => ({
      id, author, kind,
      text: ((quote ? `(replying to ${quote.author}: "${clip(quote.text)}") ` : "") + text + describeAttachments(attachments)).trim(),
    }));
  }

  private privateTurns(user: string): PrivateTurn[] {
    const turns: PrivateTurn[] = [];
    for (const item of this.windows.get(user) ?? []) {
      if (item.type !== "card") {
        turns.push({ id: item.id, role: item.type, text: (item.text + describeAttachments(item.attachments)).trim() });
      }
    }
    return turns;
  }

  private ownerContext(user: string) {
    return {
      user, goal: this.goal, group: this.groupContext(), privateHistory: this.privateTurns(user),
      recentSuggestions: this.cards(user).filter((c): c is ShareSuggestionCard => c.kind === "share_suggestion"),
    };
  }

  /** False for scripted demo teammates: they have no Personal Agent. */
  private hasAgent(user: string): boolean {
    return !this.scripted.has(user);
  }

  private hasOwnerMessages(user: string): boolean {
    return this.windows.get(user)!.some(i => i.type === "user") ||
      this.group.some(m => m.kind === "user" && m.author === user && !m.anonymous);
  }

  private cooledDown(user: string): boolean {
    const last = this.lastProactiveAt.get(user);
    return last === undefined || this.now() - last >= this.rules.suggestionCooldownMs;
  }

  private addGroup(author: string, kind: "user" | "moderator", text: string, note?: ModeratorNote): GroupMessage {
    const msg: GroupMessage = { id: this.nextId("msg"), author, kind, text, at: this.now(), ...(note ? { note } : {}) };
    this.group.push(msg);
    return msg;
  }

  private moderatorSays(text: string, note: ModeratorNote, quote?: Quote): string {
    const line = this.addGroup("Moderator", "moderator", text, note);
    if (quote) line.quote = quote;
    this.log("mod_to_group", "moderator", "group", { text, note });
    return line.id;
  }

  private addCard(user: string, card: Card): void {
    this.windows.get(user)!.push({ id: this.nextId("p"), at: this.now(), type: "card", card });
  }

  /** Commit a private draft after checking the latest group and private history for concurrent duplicates. */
  private addSuggestion(user: string, source: ShareSuggestionCard["source"], nudge: string, draft: string,
                        evidence: personal.Suggestion["evidence"], context: Pick<ShareSuggestionCard, "checkId" | "relayedQuestion"> = {},
                        referenceId?: string): boolean {
    const wording = norm(draft.normalize("NFKC"));
    const equivalent = (s: string) => norm(s.normalize("NFKC")) === wording;
    if (source !== "chat" && this.group.some(m => equivalent(m.text))) return false;
    const owner = this.ownerContext(user);
    for (const card of owner.recentSuggestions) {
      if (source === "chat" && card.status !== "open") continue;
      const previous = this.suggestedPassages.get(card.id) ?? [];
      const covered = evidence.length > 0 && evidence.every(e => previous.some(p => {
        if (e.id !== p.id) return false;
        const note = owner.privateHistory.find(m => m.id === e.id)?.text ?? owner.group.find(m => m.id === e.id)?.text;
        return note && samePassage(note, e.quote, p.quote);
      }));
      if (!equivalent(card.draft) && !covered) continue;
      // Reuse the open card for a requested rewrite or a switch between Korean and English.
      if (source === "chat" && (card.id === referenceId ||
          personal.isInLanguage(card.draft, "Korean") !== personal.isInLanguage(draft, "Korean"))) card.draft = draft;
      return false;
    }
    if (source !== "chat") this.lastProactiveAt.set(user, this.now());
    const id = this.nextId("card");
    this.suggestedPassages.set(id, evidence);
    this.addCard(user, { kind: "share_suggestion", id, source, nudge, draft, status: "open", reviewLanguage: personal.replyLanguage(owner),
      evidenceIds: evidence.map(e => e.id), ...context });
    return true;
  }

  private cards(user: string): Card[] {
    return (this.windows.get(user) ?? []).flatMap((i) => (i.type === "card" ? [i.card] : []));
  }

  private findCard(user: string, cardId: string): ShareSuggestionCard | ConcernCard | UnderstandingCheckCard {
    this.requireUser(user);
    const card = this.cards(user).find((c) => c.id === cardId);
    if (!card) throw new Error("Card not found");
    return card;
  }

  private checkCard(user: string, checkId: string): UnderstandingCheckCard | undefined {
    return this.cards(user).find((c): c is UnderstandingCheckCard => c.kind === "understanding_check" && c.checkId === checkId);
  }

  // ---------- hooks for the agents' table ----------

  /** The team chat is in Korean: most recent member messages are (the Moderator's fixed lines follow the chat's language). */
  private teamKorean(): boolean {
    return personal.chatLanguage(this.group, "English") === "Korean";
  }

  /** A fixed Moderator line in the team chat's language. */
  private say(english: string, korean: string): string {
    return this.teamKorean() ? korean : english;
  }

  /** The split check the table came from is settled: stop showing it as "not agreed yet". */
  private settleSplitCheck(checkId: string): void {
    const check = this.check;
    if (check && check.id === checkId && check.status === "mismatch") check.status = "cancelled";
  }

  private tableHost(): TableHost {
    return {
      goal: this.goal,
      participants: () => this.participants,
      now: () => this.now(),
      nextId: (prefix) => this.nextId(prefix),
      ownerContext: (user) => this.ownerContext(user),
      privateNotes: (user) => this.privateTurns(user).flatMap((t) => (t.role === "user" && t.id ? [{ id: t.id, text: t.text }] : [])),
      publicTexts: () => this.group.map((m) => m.text),
      say: (text, phase, extra) => this.moderatorSays(text, { type: "agents_table", phase, ...extra }),
      onStart: () => { this.tableUsed = true; },
      addPrivateExchange: (user, question, answer) => {
        const exchange: PrivateMessage[] = [
          { id: this.nextId("p"), at: this.now(), type: "agent", text: question },
          { id: this.nextId("p"), at: this.now(), type: "user", text: answer },
        ];
        this.privateChat?.append(user, exchange);
        this.windows.get(user)?.push(...exchange);
        return exchange[1].id;
      },
      korean: () => this.teamKorean(),
      scripted: (user) => !this.hasAgent(user),
      checkOpen: () => this.checkOpen(),
      recordBridge: (thread, agreed, total) => {
        const statement = thread.bridge!;
        const record: DecisionRecord = {
          id: this.nextId("decision"), checkId: thread.checkId, version: 0, statement, at: this.now(),
          ...(thread.replaces ? { replaces: thread.replaces } : {}),
        };
        this.onDecision?.(record, `${agreed}/${total}`);
        const earlier = thread.replaces ? this.decisions.find((item) => item.id === thread.replaces) : undefined;
        if (earlier) earlier.replacedBy = record.id;
        this.decisions.push(record);
        this.settleSplitCheck(thread.checkId);
        this.anglesThisRound = 0;
        this.tableUsed = false;
        this.discussing = null;
        this.stage = "ideation";
        this.moderatorSays(this.say(`All ${total} were OK. ${statement}`, `${total}명 모두 좋아요. ${statement}`), {
          type: "agreed", agreed, total, statement, threadId: thread.id,
        });
      },
      bridgeDeclined: (thread, ok, total) => {
        this.settleSplitCheck(thread.checkId);
        this.moderatorSays(this.say(
          `Not everyone was OK with it (${ok} of ${total} so far). Keep talking, then say the settled version and I'll check again.`,
          `모두 좋아하진 않았어요 (${total}명 중 ${ok}명 좋아요). 더 이야기한 뒤 정해진 안을 말해 주면 다시 확인할게요.`,
        ), { type: "check_closed", threadId: thread.id });
      },
      log: (type, from, to, data) => this.log(type, from, to, data),
      llmLog: (who) => this.llmLog(who),
    };
  }

  // ---------- trace ----------

  private log(type: TraceEvent["type"], from: string, to: string, data: Record<string, unknown>): void {
    this.trace.push({ at: this.now(), type, from, to, data });
  }

  private toAgents(message: ModeratorToAgent): void {
    this.log("mod_to_agents", "moderator", "agents", message);
  }

  private toModerator(user: string, message: AgentToModerator): void {
    this.log("agent_to_mod", `agent:${user}`, "moderator", message);
  }

  private llmLog(who: string): (record: LLMRecord) => void {
    return (r) => this.log("llm_call", who, "llm", this.tracePrompts
      ? { prompt: r.prompt, input: r.user, output: r.raw, mocked: r.mocked, ms: r.ms }
      : { prompt: r.prompt, mocked: r.mocked, ms: r.ms });
  }
}

// Public delivery receipts are not new decision evidence.
function isDecisionContext(message: GroupMessage): boolean {
  return message.note?.type !== "angle_requested" && message.note?.type !== "no_proposal";
}

/** How agents see attachments: names and kinds only, never the file contents. */
function describeAttachments(list?: Attachment[]): string {
  if (!list?.length) return "";
  const kind = (a: Attachment) => (a.type.startsWith("image/") ? "image" : a.type === "application/pdf" ? "PDF" : "file");
  return ` [attached: ${list.map((a) => `${a.name} (${kind(a)})`).join(", ")}]`;
}

function sameText(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  return x === y || (x.length > 12 && y.length > 12 && (x.includes(y) || y.includes(x)));
}

function clip(text: string, max = 160): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Privacy check used by the tests: no agent other than a user's own may ever receive that user's private text.
 * Returns a list of problems. Empty list = the boundary held.
 */
export function findPrivacyLeaks(meeting: Meeting): string[] {
  const leaks: string[] = [];
  const groupTexts = meeting.group.map((m) => m.text);
  for (const user of meeting.participants) {
    const secrets = meeting
      .privateUserTexts(user)
      .filter((t) => t.length >= 15 && !groupTexts.some((g) => g.includes(t)));
    for (const ev of meeting.trace) {
      if (ev.type !== "llm_call" || ev.from === `agent:${user}`) continue;
      const input = String(ev.data.input ?? "");
      // On the agents' table a member may approve a text for one reader: a reason for the Moderator, a change for everyone.
      const consented = meeting.table.consented(user, ev.from);
      for (const s of secrets) {
        if (input.includes(s) && !consented.some((t) => t.includes(s))) leaks.push(`${ev.from} (${String(ev.data.prompt)}) received ${user}'s private text: "${s.slice(0, 50)}"`);
      }
    }
  }
  return leaks;
}

/** Counts per option, in the order the options were offered; answers in a member's own words are grouped and never quoted. */
function tallyAnswers(check: Check): { label: string; count: number; unsure: boolean }[] {
  const given = Object.values(check.answers);
  const rows = check.options.map((label) => ({ label, count: given.filter((a) => a === label).length, unsure: isUnsure(label) }));
  const own = given.filter((a) => !check.options.includes(a)).length;
  if (own) rows.push({ label: "In their own words", count: own, unsure: false });
  return rows.filter((row) => row.count > 0);
}

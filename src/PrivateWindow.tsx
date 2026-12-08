// The private window: this person's chat with their personal agent, and the cards the agent offers.
// Nothing here reaches the group unless the person presses Share / Raise themselves.
import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  Attachment,
  Card,
  ConcernCard,
  PrivateItem,
  Quote,
  ShareSuggestionCard,
  UnderstandingCheckCard,
} from "../agents/protocol";
import type { RoomView } from "./api";
import type { TableDraft, ThreadView } from "../agents/table-protocol";
import { isUnsure } from "./model";
import { ReplyText } from "./PrivateReply";
import { AttachmentList, Composer, QuoteCard, Typing, messageDrag, joinDraft, pasteToDraft, useAttachments, type Source, type Zone } from "./chatParts";
import { AgentIcon, FileIcon } from "./icons";
import { ChatTimeline, MessageTime } from "./ChatTimeline";
import { Avatar } from "./ui";
import { useChatTextSize } from "./useChatTextSize";
import { bubbleKey, newSendId, useOutgoingChat } from "./useOutgoingChat";

/** What the next private message refers to. */
export type AgentReference =
  | { kind: "group"; id: string; author: string; text: string }
  | { kind: "card"; id: string; author: string; text: string }
  | { kind: "text"; author: string; text: string };

type Act = (action: string, body: object) => Promise<void>;
type FailedSend = { id: string; at: number; type: "failed"; text: string };
const emptyThread: PrivateItem[] = [];

export default function PrivateWindow({
  me,
  sending,
  setSending,
  view,
  act,
  reference,
  onReference,
  zone,
  active,
  over,
  onDragState,
}: {
  me: string;
  sending: boolean;
  setSending: (sending: boolean) => void;
  view: RoomView | null;
  act: Act;
  reference: AgentReference | null;
  onReference: (reference: AgentReference | null) => void;
  zone: Zone;
  active: boolean;
  over: boolean;
  onDragState: (from: Source | null) => void;
}) {
  const textSize = useChatTextSize("agent");
  const [draft, setDraft] = useState("");
  const files = useAttachments();
  const [failure, setFailure] = useState<FailedSend | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  const chat = useOutgoingChat(view?.roomId ?? "", view?.private ?? emptyThread, "private");
  const items = failure ? [...chat.messages, failure] : chat.messages;
  const typing = sending || Boolean(view?.agentTyping);
  const [thinkingReady, setThinkingReady] = useState(false);
  const showThinking = typing && thinkingReady;

  // Let the outgoing thought settle. Fast replies can take this spot immediately.
  useEffect(() => {
    setThinkingReady(false);
    if (!typing) return;
    const timer = window.setTimeout(() => setThinkingReady(true), 280);
    return () => window.clearTimeout(timer);
  }, [typing, view?.roomId]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items.length, showThinking]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const typed = draft.trim();
    const attached = files.items;
    if (!view || (!typed && !reference && attached.length === 0) || sending || files.uploading > 0) return;
    const clientId = newSendId();
    const body = {
      clientId,
      ...messageFor(typed, reference),
      ...(attached.length ? { attachments: attached.map((file) => file.id) } : {}),
    };
    setFailure(null);
    chat.enqueue({ id: clientId, clientId, at: Date.now(), type: "user", text: body.text, attachments: attached, quote: body.quote });
    setDraft("");
    files.clear();
    onReference(null);
    setSending(true);
    try {
      await act("private", body);
    } catch (caught) {
      chat.reject(clientId);
      setDraft(typed);
      files.set(attached);
      onReference(reference);
      setFailure({ id: newSendId(), at: Date.now(), type: "failed",
        text: caught instanceof Error ? caught.message : "The personal agent did not answer." });
    } finally {
      setSending(false);
    }
  }

  return (
    <section id="personal-chat-panel" className="chat-panel agent-panel" style={textSize.style}>
      <header className="panel-head agent-head">
        <div className="agent-title">
          <span className="agent-mark" aria-hidden="true">
            <AgentIcon size={18} />
          </span>
          <div>
            <h2>Personal agent</h2>
            <p>Only you can see this</p>
          </div>
        </div>
        {textSize.controls}
      </header>
      <div
        className="panel-stream"
        tabIndex={-1}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("textarea, input, button, a, summary, .quote-card")) return;
          event.currentTarget.focus({ preventScroll: true });
        }}
        onPaste={(event) => pasteToDraft(event, (text) => setDraft((current) => joinDraft(current, text)))}
      >
        <div className="thread" ref={chat.thread}>
          {items.length === 0 ? (
            <div className="empty">
              <p>Ask a question, develop an idea, or paste a message to translate.</p>
            </div>
          ) : null}
          <ChatTimeline items={items}>{item => (
            <PrivateEntry
              key={bubbleKey(item)}
              item={item}
              me={me}
              act={act}
              onAsk={(card) => onReference(card)}
              onDragState={onDragState}
            />
          )}</ChatTimeline>
          {showThinking && (
            <div className="private-note thinking" role="status" aria-label="Personal Agent is thinking">
              <PrivateByline type="agent" author="Personal Agent" />
              <div className="private-bubble"><Typing label="Personal Agent is thinking" /></div>
            </div>
          )}
          <TableDrafts table={view?.table ?? []} act={act} />
          <div ref={end} />
        </div>
        <Composer
          tone="agent"
          textSize={textSize.percent}
          zone={zone}
          active={active}
          over={over}
          quote={reference ? { author: reference.author, text: reference.text } : null}
          quoteLabel={reference?.kind === "card" ? "About" : "↪"}
          onClearQuote={() => onReference(null)}
          value={draft}
          onChange={setDraft}
          onSubmit={send}
          placeholder="Ask your personal agent..."
          quotePlaceholder="Ask about it (optional)"
          canSend={Boolean(view) && files.uploading === 0 && (draft.trim().length > 0 || reference !== null || files.items.length > 0)}
          files={files}
          busy={sending}
          dropLabel="Drop to quote privately"
        />
      </div>
    </section>
  );
}

function messageFor(typed: string, reference: AgentReference | null): { text: string; quote?: Quote; groupMessageId?: string; cardId?: string } {
  if (!reference) return { text: typed };
  // The dragged message stays visible above the member's words in their window.
  const quote = { author: reference.author, text: reference.text };
  if (reference.kind === "group") {
    return { text: typed || "What do you make of this message?", groupMessageId: reference.id, quote };
  }
  if (reference.kind === "card") return { text: typed || "Tell me more about this.", cardId: reference.id, quote };
  return { text: typed || "What do you make of this?", quote };
}

function PrivateEntry({
  item,
  me,
  act,
  onAsk,
  onDragState,
}: {
  item: PrivateItem | FailedSend;
  me: string;
  act: Act;
  onAsk: (reference: AgentReference) => void;
  onDragState: (from: Source | null) => void;
}) {
  if (item.type !== "card") {
    return <PrivateNote type={item.type} author={item.type === "user" ? me : "Personal Agent"} at={item.at}
      clientId={item.type === "user" ? item.clientId : undefined} quote={item.type === "user" ? item.quote : undefined}
      text={item.text} attachments={item.type === "failed" ? undefined : item.attachments} onDragState={onDragState} />;
  }
  const { card } = item;
  const ask = (text: string) => onAsk({ kind: "card", id: card.id, author: cardTitle(card), text });
  return (
    <div className="timed-private-card">
      {card.kind === "understanding_check"
        ? <CheckCard card={card} act={act} onAsk={ask} />
        : <ShareCard card={card} act={act} onAsk={ask} />}
      <MessageTime at={item.at} />
    </div>
  );
}

function PrivateNote({ type, author, at, text, clientId, attachments, quote, onDragState }: {
  type: "user" | "agent" | "failed";
  author: string;
  at: number;
  text: string;
  clientId?: string;
  attachments?: Attachment[];
  quote?: Quote;
  onDragState: (from: Source | null) => void;
}) {
  const mine = type === "user";
  return (
    <article className={`private-note ${type}`} data-send-id={clientId}>
      <PrivateByline type={type} author={author} at={at} />
      <div className="private-bubble" {...messageDrag(mine ? "user" : "agent", author, text, onDragState)}>
        {quote ? <QuoteCard author={quote.author} text={quote.text} /> : null}
        {type === "agent" ? <ReplyText text={text} /> : text && <p className="private-text">{text}</p>}
        {attachments?.length ? <AttachmentList items={attachments} /> : null}
      </div>
    </article>
  );
}

/** The member's own answer, shown only in their window (the team chat never shows it). */
function MyAnswer({ answer, children }: { answer: string; children?: React.ReactNode }) {
  return (
    <div className="pcard-answered">
      <span className="pcard-answered-check" aria-hidden="true">✓</span>
      <div className="pcard-answered-body">
        <span className="pcard-answered-label">Your answer · sent without your name</span>
        <strong className="pcard-answered-text">{answer}</strong>
      </div>
      {children}
    </div>
  );
}

/** The agents' table in the member's own window: a quick question from their agent, or a line that waits for their OK. */
function TableDrafts({ table, act }: { table: ThreadView[]; act: Act }) {
  const open = table.filter((t) => t.status === "talking")
    .flatMap((t) => t.drafts.filter((d) => d.status === "asking" || d.status === "waiting").map((d) => ({ d, ko: t.lang === "ko" })));
  if (!open.length) return null;
  return (
    <>
      {open.map(({ d, ko }) => d.status === "asking"
        ? <QuickQuestion key={d.id} draft={d} ko={ko} act={act} />
        : <SpeakApproval key={d.id} draft={d} ko={ko} act={act} />)}
    </>
  );
}

/** Looks like an ordinary agent message with tap-able answers, so it does not feel like another check. */
function QuickQuestion({ draft, ko, act }: { draft: TableDraft; ko: boolean; act: Act }) {
  const [text, setText] = useState("");
  const { busy, error, run } = useCardAction(act);
  const t = (en: string, kr: string) => (ko ? kr : en);
  const reply = (value: string | null) => run("table/reply", { draftId: draft.id, text: value });
  return (
    <article className="private-note agent quick-ask">
      <PrivateByline type="agent" author="Personal Agent" />
      <div className="private-bubble">
        <p className="private-text">{draft.ask?.question}</p>
        <div className="quick-choices">
          {draft.ask?.choices.map((choice) => (
            <button key={choice} className="quick-chip" type="button" disabled={busy} onClick={() => void reply(choice)}>{choice}</button>
          ))}
        </div>
        <form className="quick-own" onSubmit={(event) => { event.preventDefault(); if (text.trim()) void reply(text); }}>
          <input value={text} onChange={(event) => setText(event.target.value)} placeholder={t("Or in a few words…", "직접 짧게 써도 돼요…")}
            aria-label={t("Your answer", "내 답")} maxLength={200} disabled={busy} />
          <button className="btn ghost small" type="submit" disabled={busy || !text.trim()}>{t("Send", "보내기")}</button>
        </form>
        <p className="quick-foot">
          {t("For the agents' table, without your name.", "에이전트 테이블에 이름 없이 쓰여요.")}{" "}
          <button className="link-button" type="button" disabled={busy} onClick={() => void reply(null)}>{t("Skip", "건너뛰기")}</button>
        </p>
        {error ? <p className="error small-note">{error}</p> : null}
      </div>
    </article>
  );
}

/** Text drawn from private notes waits for the member before it reaches the Moderator or the table. */
function SpeakApproval({ draft, ko, act }: { draft: TableDraft; ko: boolean; act: Act }) {
  const [text, setText] = useState(draft.text);
  const { busy, error, run } = useCardAction(act);
  const t = (en: string, kr: string) => (ko ? kr : en);
  const position = draft.step === "position";
  return (
    <article className="pcard speak open">
      <p className="pcard-kicker">{position
        ? t("Your agent would tell the Moderator this", "에이전트가 모더레이터에게 이렇게 말하려 해요")
        : t("Your agent would propose this change", "에이전트가 이렇게 고치자고 하려 해요")}</p>
      <textarea className="reason-text" value={text} onChange={(event) => setText(event.target.value)} rows={2}
        aria-label={t("What your agent would say", "에이전트가 할 말")} />
      <div className="pcard-actions">
        <button className="btn primary small" type="button" disabled={busy || !text.trim()}
          onClick={() => run("table/speak", { draftId: draft.id, send: true, text })}>{t("Send", "보내기")}</button>
        <button className="btn ghost small" type="button" disabled={busy}
          onClick={() => run("table/speak", { draftId: draft.id, send: false })}>{t("Don't send", "보내지 않기")}</button>
      </div>
      <p className="fine-left">{position
        ? t("It uses your private notes, so it waits for you. Only the Moderator sees it, without your name.", "개인 대화를 써서 내 확인을 기다려요. 모더레이터만 이름 없이 봐요.")
        : t("Shown to everyone without your name.", "이름 없이 모두에게 보여요.")}</p>
      {error ? <p className="error small-note">{error}</p> : null}
    </article>
  );
}

function PrivateByline({ type, author, at }: { type: "user" | "agent" | "failed"; author: string; at?: number }) {
  const mine = type === "user";
  return (
    <header className="private-byline">
      {mine ? <Avatar name={author} size="sm" /> : <span className="private-speaker"><AgentIcon size={15} /></span>}
      <strong>{mine ? "You" : type === "failed" ? "Agent unavailable" : author}</strong>
      {at !== undefined && <MessageTime at={at} />}
    </header>
  );
}

function cardTitle(card: Card) {
  if (card.kind === "share_suggestion") return "Suggestion";
  if (card.kind === "understanding_check") return "Agreement check";
  return "Concern";
}

/** Shared busy/error handling for card buttons. */
function useCardAction(act: Act) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: string, body: object) {
    setBusy(true);
    setError("");
    try {
      await act(action, body);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

const SOURCE_LABEL: Record<ShareSuggestionCard["source"], string> = {
  group_question: "Team question relayed by the Moderator",
  react: "Connects to what was just said",
  missing_angle: "An angle the team has not covered",
  chat: "Draft for the team",
};

function ShareCard({ card, act, onAsk }: { card: ShareSuggestionCard | ConcernCard; act: Act; onAsk: (text: string) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [anonymous, setAnonymous] = useState(false);
  const { busy, error, run } = useCardAction(act);
  const concern = card.kind === "concern";
  const compact = !concern && card.source === "chat";
  const open = card.status === "open";
  const korean = card.reviewLanguage === "Korean";
  const text = edit ?? card.draft;
  const title = concern ? (korean ? "우려 사항" : "Concern") : SOURCE_LABEL[card.source];
  const status = card.shared && korean ? (card.shared.mode === "anonymous" ? "팀에 익명으로 공유됨" : "팀에 공유됨") : statusLabel(card.status);
  return (
    <article className={`pcard private-draft ${concern ? "concern" : "share"} ${card.status}`}>
      {!compact && <>
        <p className="private-byline"><AgentIcon size={15} /><strong>{title}</strong></p>
        <ReplyText text={concern ? card.label : card.nudge} />
      </>}
      <details className="draft-disclosure">
        <summary>
          <FileIcon size={15} />
          {korean ? "팀에 보낼 초안" : "Draft for the team"}
          {!open && <span className="pcard-row-state">{status}</span>}
        </summary>
        <div className="draft-review">
          {!concern && card.relayedQuestion && <blockquote className="pcard-decision">{card.relayedQuestion.author} · {card.relayedQuestion.text}</blockquote>}
          {open ? (
            <>
              <label className="draft-field">
                {korean ? "팀에 표시할 문장" : "Message to share with the team"}
                <textarea value={text} onChange={(event) => setEdit(event.target.value)} rows={2} disabled={busy} />
              </label>
              <label className="draft-anonymous">
                <input type="checkbox" checked={anonymous} disabled={busy} onChange={(event) => setAnonymous(event.target.checked)} />
                {korean ? "익명으로 공유" : "Share anonymously"}
              </label>
              <div className="pcard-actions">
                <button className="btn primary small" type="button" disabled={busy || !text.trim()}
                  onClick={() => run(concern ? "concern" : "share", { cardId: card.id, text, mode: anonymous ? "anonymous" : "named" })}>
                  {korean ? "팀에 공유" : "Share to team"}
                </button>
                <button className="btn ghost small" type="button" disabled={busy} onClick={() => run("dismiss", { cardId: card.id })}>
                  {korean ? "지금은 안 할래" : "Not now"}
                </button>
              </div>
            </>
          ) : (
            <p className="pcard-draft">{card.shared?.text ?? card.draft}</p>
          )}
          {error && <p className="error small-note" role="alert">{error}</p>}
          <button className="pcard-ask" type="button" onClick={() => onAsk(card.shared?.text ?? (concern ? card.label : compact ? card.draft : card.nudge))}>
            {korean ? "이 초안을 에이전트와 상의하기" : "Ask my agent about this"}
          </button>
        </div>
      </details>
    </article>
  );
}

function CheckCard({ card, act, onAsk }: { card: UnderstandingCheckCard; act: Act; onAsk: (text: string) => void }) {
  const [choice, setChoice] = useState(card.answer ?? "");
  const [own, setOwn] = useState("");
  const [editing, setEditing] = useState(card.status === "open");
  const { busy, error, run } = useCardAction(act);
  const closed = card.status === "closed";
  const label = choice === "__own__" ? own.trim() : choice;
  // Once answered (or closed), show only the proposal, the question, the answer and Change.
  const compact = closed || !editing;
  const hint = card.why || card.whyAsked;

  async function submit() {
    // Picking a reading means "I agree, as I read it"; "Not sure yet" does not count as agreeing.
    await run("check/answer", { checkId: card.checkId, label, approve: !isUnsure(label) });
    setEditing(false);
  }

  return (
    <article className={`pcard check ${card.status}`}>
      <p className="pcard-kicker">
        Agreement check{card.version > 1 ? ` · version ${card.version}` : ""}
      </p>
      <blockquote className="pcard-decision">{card.decision}</blockquote>
      <p className="pcard-question">{card.question}</p>
      {/* One short reason at most: your agent's, else the Moderator's; never a repeat of the question. */}
      {!compact && hint && hint.trim() !== card.question.trim() ? (
        <p className={card.why ? "pcard-why" : "pcard-asked"}>
          {card.why ? <><AgentIcon size={13} className="inline-icon" />{" "}</> : null}
          {hint}
        </p>
      ) : null}

      {closed ? (
        <>
          {card.answer ? <MyAnswer answer={card.answer} /> : null}
          <p className="pcard-status">This version is closed.</p>
        </>
      ) : editing ? (
        <>
          <div className="pcard-options" role="radiogroup" aria-label={card.question}>
            {card.options.map((option) => (
              <label key={option} className={choice === option ? "option on" : "option"}>
                <input type="radio" name={card.id} checked={choice === option} onChange={() => setChoice(option)} />
                <span>{option}</span>
                {card.suggested === option ? <em className="guess">agent's guess</em> : null}
              </label>
            ))}
            <label className={choice === "__own__" ? "option on" : "option"}>
              <input type="radio" name={card.id} checked={choice === "__own__"} onChange={() => setChoice("__own__")} />
              <input
                className="own"
                value={own}
                placeholder="In my own words"
                onFocus={() => setChoice("__own__")}
                onChange={(event) => setOwn(event.target.value)}
              />
            </label>
          </div>
          <div className="pcard-actions">
            <button className="btn primary small" type="button" disabled={busy || !label} onClick={submit}>
              {card.status === "answered" ? "Update answer" : "Send answer"}
            </button>
          </div>
          <p className="fine-left">Sent without your name.</p>
        </>
      ) : (
        <MyAnswer answer={card.answer ?? ""}>
          <button className="btn ghost small" type="button" onClick={() => setEditing(true)}>
            Change
          </button>
        </MyAnswer>
      )}
      {error ? <p className="error small-note">{error}</p> : null}
      {compact ? null : (
        <button className="pcard-ask" type="button" onClick={() => onAsk(card.question)}>
          Talk it through with my agent
        </button>
      )}
    </article>
  );
}

function statusLabel(status: string) {
  switch (status) {
    case "shared":
      return "Shared with the team";
    case "raised_named":
      return "Raised with your name";
    case "raised_anonymous":
      return "Raised anonymously";
    case "dismissed":
      return "Dismissed";
    case "superseded":
      return "Out of date";
    default:
      return status;
  }
}

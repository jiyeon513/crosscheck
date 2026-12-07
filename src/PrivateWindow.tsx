// The private window: this person's chat with their personal agent, and the cards the agent offers.
// Nothing here reaches the group unless the person presses Share / Raise themselves.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type {
  Attachment,
  Card,
  ConcernCard,
  PrivateItem,
  ShareSuggestionCard,
  UnderstandingCheckCard,
} from "../agents/protocol";
import type { RoomView } from "./api";
import { TableDrafts } from "./AgentsTable";
import { isUnsure } from "./model";
import { ReplyText } from "./PrivateReply";
import { useChatTextSize } from "./useChatTextSize";
import { AttachmentList, Composer, Typing, messageDrag, joinDraft, pasteToDraft, useAttachments, type Source, type Zone } from "./chatParts";
import { AgentIcon, FileIcon } from "./icons";
import { ChatTimeline, MessageTime } from "./ChatTimeline";
import { ChatThread } from "./ChatThread";
import { Avatar } from "./ui";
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
  const chat = useOutgoingChat(view?.roomId ?? "", view?.private ?? emptyThread, "private");
  const incomingIds = useMemo(() => (view?.private ?? emptyThread)
    .filter(item => item.type !== "user").map(item => item.id), [view?.private]);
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
    chat.enqueue({ id: clientId, clientId, at: Date.now(), type: "user", text: body.text, attachments: attached });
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
        <ChatThread thread={chat.thread} incomingIds={incomingIds}>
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
        </ChatThread>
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

function messageFor(typed: string, reference: AgentReference | null) {
  if (!reference) return { text: typed };
  if (reference.kind === "group") {
    return { text: typed || "What do you make of this message?", groupMessageId: reference.id };
  }
  if (reference.kind === "card") return { text: typed || "Tell me more about this.", cardId: reference.id };
  const quoted = `"${reference.text}"`;
  return { text: typed ? `${quoted}\n\n${typed}` : `${quoted}\n\nWhat do you make of this?` };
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
      clientId={item.type === "user" ? item.clientId : undefined}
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

function PrivateNote({ type, author, at, text, clientId, attachments, onDragState }: {
  type: "user" | "agent" | "failed";
  author: string;
  at: number;
  text: string;
  clientId?: string;
  attachments?: Attachment[];
  onDragState: (from: Source | null) => void;
}) {
  const mine = type === "user";
  return (
    <article className={`private-note ${type}`} data-send-id={clientId}>
      <PrivateByline type={type} author={author} at={at} />
      <div className="private-bubble" {...messageDrag(mine ? "user" : "agent", author, text, onDragState)}>
        {type === "agent" ? <ReplyText text={text} /> : text && <p className="private-text">{text}</p>}
        {attachments?.length ? <AttachmentList items={attachments} /> : null}
      </div>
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
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work. Try again.");
      return false;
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
  const [choice, setChoice] = useState("");
  const [own, setOwn] = useState("");
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useCardAction(act);
  const closed = card.status === "closed";
  const answering = card.status === "open" || (!closed && editing);
  const label = choice === "__own__" ? own.trim() : choice;
  const approve = Boolean(label) && !isUnsure(label);

  function changeAnswer() {
    const answer = card.answer ?? "";
    const custom = Boolean(answer) && !card.options.includes(answer);
    setChoice(custom ? "__own__" : answer);
    setOwn(custom ? answer : "");
    setEditing(true);
  }

  async function remove() {
    if (!window.confirm("Delete this agreement check for everyone?")) return;
    await run("check/delete", { checkId: card.checkId });
  }

  async function submit() {
    if (await run("check/answer", { checkId: card.checkId, label, approve })) setEditing(false);
  }

  return (
    <article className={`pcard check ${card.status}`}>
      <p className="pcard-kicker">
        Agreement check{card.version > 1 ? ` · version ${card.version}` : ""}
      </p>
      <h3 className="pcard-question">{card.question}</h3>
      <details className="check-details">
        <summary>View proposal &amp; details</summary>
        <dl>
          <dt>Proposal</dt>
          <dd>{card.decision}</dd>
          {card.whyAsked && <><dt>Why the Moderator asked</dt><dd>{card.whyAsked}</dd></>}
          {(card.suggested || card.why) && <>
            <dt>Your Personal Agent</dt>
            {card.suggested && <dd>Suggested answer: {card.suggested}</dd>}
            {card.why && <dd>{card.why}</dd>}
          </>}
        </dl>
        {!closed && <button className="pcard-delete" type="button" disabled={busy} onClick={remove}>
          Delete this check for everyone
        </button>}
      </details>

      {closed ? (
        <p className="pcard-status">
          {card.answer ? `You answered: ${card.answer}. ` : ""}This version is closed.
        </p>
      ) : answering ? (
        <>
          <div className="pcard-options" role="radiogroup" aria-label={card.question}>
            {card.options.map((option) => (
              <label key={option} className={choice === option ? "option on" : "option"}>
                <input type="radio" name={card.id} checked={choice === option} onChange={() => setChoice(option)} />
                <span>{option}</span>
              </label>
            ))}
            <div className={choice === "__own__" ? "option on" : "option"}>
              <input type="radio" name={card.id} aria-label="In my own words" checked={choice === "__own__"} onChange={() => setChoice("__own__")} />
              <input
                className="own"
                aria-label="Your answer in your own words"
                value={own}
                placeholder="In my own words"
                onFocus={() => setChoice("__own__")}
                onChange={(event) => setOwn(event.target.value)}
              />
            </div>
          </div>
          {label && !approve && <p className="check-answer-note">This won’t count as agreement.</p>}
        </>
      ) : (
        <div className="pcard-answered">
          <p>
            You answered <strong>{card.answer}</strong>
          </p>
          <button className="btn ghost small" type="button" onClick={changeAnswer}>
            Change
          </button>
        </div>
      )}
      {error && <p className="error small-note" role="alert">{error}</p>}
      <div className="pcard-actions check-actions">
        {answering &&
          <button className="btn primary small" type="button" disabled={busy || !label} onClick={submit}>
            {approve ? "Agree anonymously" : "Reply anonymously"}
          </button>}
        <button className="pcard-ask" type="button" onClick={() => onAsk(card.question)}>
          Ask my agent
        </button>
      </div>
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

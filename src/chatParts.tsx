// Pieces shared by the team chat and the private window: bubbles, composer, drag and drop.
import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Attachment } from "../agents/protocol";
import { api } from "./api";
import { FileIcon, ModeratorIcon, PlusIcon } from "./icons";
import { ActivityIcon, type ModeratorActivity } from "./moderatorActivity";
import { Avatar } from "./ui";
import { MessageTime } from "./ChatTimeline";

export type Source = "team" | "agent" | "user";
export type Quote = { author: string; text: string };
/** What is being dragged. `messageId` is the room's id for a team message, so the agent can refer to it. */
export type Carried = { from: Source; author: string; text: string; messageId?: string };
export type Zone = {
  onDragOver: (event: DragEvent) => void;
  onDragLeave: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
};

const messageType = "application/x-crosscheck";
export function isMessageDrag(event: DragEvent) {
  return event.dataTransfer.types.includes(messageType);
}

export function readDrop(event: DragEvent): Carried | null {
  try {
    const data: Partial<Carried> = JSON.parse(event.dataTransfer.getData(messageType));
    if ((data.from === "team" || data.from === "user" || data.from === "agent")
      && typeof data.author === "string" && typeof data.text === "string" && data.text.trim()) {
      return { from: data.from, author: data.author, text: data.text,
        messageId: typeof data.messageId === "string" ? data.messageId : undefined };
    }
  } catch { /* Ignore incomplete drag data. */ }
  return null;
}

/** Both timelines carry the full original message, even when its detail is folded. */
export function messageDrag(from: Source, author: string, text: string, onDragState: (from: Source | null) => void, messageId?: string) {
  return {
    draggable: Boolean(text.trim()),
    onDragStart(event: DragEvent) {
      if ((event.target as Element).closest(".quote-card, summary, button, input, textarea, a")) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData(messageType, JSON.stringify({ from, author, text, messageId }));
      event.dataTransfer.setData("text/plain", text);
      event.dataTransfer.effectAllowed = "copy";
      setDragGhost(event, author, text, from);
      onDragState(from);
    },
    onDragEnd() {
      onDragState(null);
    },
  };
}

/** A long team message is folded to a few lines, with a "See more" toggle. */
function LongText({ text, lines = 6 }: { text: string; lines?: number }) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      if (!open) setLong(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={ref} className={open ? "bubble-text" : "bubble-text folded"}
        style={open ? undefined : ({ WebkitLineClamp: lines, lineClamp: lines } as CSSProperties)}>{text}</p>
      {long || open ? (
        <button className="bubble-more" type="button" aria-expanded={open}
          onClick={(event) => { event.stopPropagation(); setOpen((value) => !value); }}>
          {open ? "See less" : "See more"}
          <svg className={open ? "chev up" : "chev"} width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}
    </>
  );
}

export function Bubble({
  mine = false, author, at, activity, text, quote, variant, messageId, clientId, footer, attachments, onDragState,
}: {
  mine?: boolean;
  author: string;
  at: number;
  activity?: ModeratorActivity;
  text: string;
  attachments?: Attachment[];
  quote?: Quote;
  variant?: "moderator" | "anonymous";
  messageId?: string;
  clientId?: string;
  footer?: ReactNode;
  onDragState: (from: Source | null) => void;
}) {
  const drag = messageDrag("team", author, text || quote?.text || "", onDragState, messageId);
  const content = <>
    {quote && <QuoteCard author={quote.author} text={quote.text} />}
    {text && <LongText text={text} lines={4} />}
    {attachments?.length ? <AttachmentList items={attachments} /> : null}
  </>;

  if (activity) {
    // The Moderator speaks like everyone else (avatar and name); its bubble shows a short title that opens.
    return (
      <article className="bubble-row team moderator" data-activity={activity.kind}>
        <div className="bubble-col with-avatar">
          <p className="bubble-author">
            {author}
            <em className="ai-tag">AI</em>
          </p>
          <span className="avatar mod-avatar" aria-hidden="true">
            <ModeratorIcon size={15} />
          </span>
          {/* Like main: a short title only; the full message opens on click. Buttons stay visible. */}
          <div className="bubble mod-card" {...drag}>
            <details className="mod-disclosure">
              <summary>
                <ActivityIcon kind={activity.kind} size={15} />
                <strong>{activity.title}</strong>
              </summary>
              <div className="mod-body">
                {quote && <QuoteCard author={quote.author} text={quote.text} />}
                {text && <p className="bubble-text">{text}</p>}
                {attachments?.length ? <AttachmentList items={attachments} /> : null}
              </div>
            </details>
            {footer}
          </div>
          <MessageTime at={at} />
        </div>
      </article>
    );
  }

  return (
    <article className={["bubble-row team", mine ? "mine" : "", variant ?? ""].join(" ")}>
      <div className={mine ? "bubble-col" : "bubble-col with-avatar"}>
        {!mine && <>
          <p className="bubble-author">{author}</p>
          {variant === "anonymous" ? (
            <span className="avatar anon-avatar" aria-hidden="true">?</span>
          ) : <Avatar name={author} />}
        </>}
        <div className="bubble" data-send-id={clientId} {...drag}>
          {content}
        </div>
        <MessageTime at={at} />
      </div>
    </article>
  );
}

/** A quoted card. Long text is clamped; clicking it shows the original in full. */
export function QuoteCard({
  author,
  text,
  label = "↪",
  attached = false,
  onClear,
}: {
  author: string;
  text: string;
  label?: string;
  attached?: boolean;
  onClear?: () => void;
}) {
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const [open, setOpen] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const expandable = truncated || open;

  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node) return;
    const measure = () => {
      if (open) return;
      setTruncated(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);

  function toggle(event: MouseEvent | ReactKeyboardEvent) {
    if (!expandable) return;
    event.stopPropagation();
    setOpen((value) => !value);
  }

  return (
    <div className={["quote-card", attached ? "attached" : "", open ? "open" : ""].filter(Boolean).join(" ")}>
      <div
        className={expandable ? "quote-body expandable" : "quote-body"}
        onClick={expandable ? toggle : undefined}
        onKeyDown={
          expandable
            ? (event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                toggle(event);
              }
            : undefined
        }
        role={expandable ? "button" : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        title={truncated && !open ? "Show full text" : undefined}
      >
        <p className="quote-author">
          {label} {author}
        </p>
        <p ref={textRef} className="quote-text">
          {text}
        </p>
      </div>
      {onClear ? (
        <button className="icon-btn small" type="button" onClick={onClear} aria-label="Remove quote">
          ×
        </button>
      ) : null}
    </div>
  );
}

/** Plain text pasted onto the conversation, rather than into the text box, still lands in the draft. */
export function pasteToDraft(event: ClipboardEvent<HTMLElement>, apply: (text: string) => void) {
  const target = event.target as HTMLElement | null;
  if (target?.closest("textarea, input")) return;
  const text = event.clipboardData.getData("text/plain");
  if (!text) return;
  event.preventDefault();
  apply(text);
}

export function joinDraft(current: string, text: string) {
  if (!current) return text;
  if (current.endsWith("\n") || text.startsWith("\n")) return current + text;
  return `${current}\n${text}`;
}

export function Composer({
  tone,
  textSize = 100,
  active,
  over,
  zone,
  quote,
  quoteLabel,
  onClearQuote,
  value,
  onChange,
  onSubmit,
  placeholder,
  quotePlaceholder = "Add a note (optional)",
  canSend,
  dropLabel,
  busy = false,
  files,
  leading,
}: {
  /** Files attached to the message being written (from useAttachments). */
  files?: Attachments;
  /** Extra buttons on the left of the input, after "+". */
  leading?: ReactNode;
  tone: "team" | "agent";
  /** Text size in percent: the box re-measures its height when it changes. */
  textSize?: number;
  active: boolean;
  over: boolean;
  zone: Zone;
  quote: Quote | null;
  quoteLabel?: string;
  onClearQuote: () => void;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  placeholder: string;
  quotePlaceholder?: string;
  canSend: boolean;
  dropLabel: string;
  busy?: boolean;
}) {
  const className = ["composer", `${tone}-composer`, active ? "active" : "", over ? "over" : ""].join(" ");
  return (
    <div className={className} {...zone}>
      {quote ? (
        <QuoteCard
          author={quote.author}
          text={quote.text}
          label={quoteLabel ?? "↪"}
          attached
          onClear={onClearQuote}
        />
      ) : null}
      {files && (files.items.length > 0 || files.uploading > 0 || files.error) ? <PendingFiles files={files} /> : null}
      <div className="composer-row">
        {files ? <AttachButton files={files} /> : null}
        {leading}
        <form className="composer-message" onSubmit={onSubmit}>
          <GrowingInput
            textSize={textSize}
            value={value}
            onChange={onChange}
            placeholder={over ? dropLabel : quote ? quotePlaceholder : placeholder}
            label={placeholder}
          />
          <button className="btn primary small" type="submit" disabled={!canSend || busy}>
            {busy && tone === "team" ? "..." : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
}

/**
 * A text box that wraps and grows downwards (up to about six lines) instead of scrolling sideways.
 * Enter sends, Shift+Enter adds a line; Enter while composing Korean/Japanese text is left alone.
 */
export function GrowingInput({
  textSize = 100,
  value,
  onChange,
  placeholder,
  label,
}: {
  textSize?: number;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 132)}px`;
  }, [value, textSize]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  return (
    <textarea
      ref={ref}
      className="growing-input"
      rows={1}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      aria-label={label}
    />
  );
}

export function People({ people }: { people: string[] }) {
  const shown = people.slice(0, 4);
  return (
    <div className="people" title={people.join(", ")}>
      <div className="avatar-stack">
        {shown.map((name) => (
          <Avatar key={name} name={name} size="sm" />
        ))}
      </div>
      <span>{people.length}</span>
    </div>
  );
}

export function Typing({ label, showLabel = false }: { label: string; showLabel?: boolean }) {
  return (
    <div className="typing" aria-label={showLabel ? undefined : label}>
      <span aria-hidden="true" />
      <span aria-hidden="true" />
      <span aria-hidden="true" />
      {showLabel && <small>{label}</small>}
    </div>
  );
}

function setDragGhost(event: DragEvent, author: string, text: string, from: Source) {
  const ghost = document.createElement("div");
  ghost.className = `drag-ghost ${from}`;
  const head = document.createElement("div");
  head.className = "drag-ghost-head";
  head.textContent = author;
  const body = document.createElement("div");
  body.className = "drag-ghost-body";
  body.textContent = text.length > 140 ? `${text.slice(0, 137)}...` : text;
  ghost.append(head, body);
  document.body.appendChild(ghost);
  event.dataTransfer.setDragImage(ghost, 24, 20);
  setTimeout(() => ghost.remove(), 0);
}

// ---------- attachments ----------

export type Attachments = {
  items: Attachment[];
  uploading: number;
  error: string;
  add: (files: FileList | File[]) => Promise<void>;
  remove: (id: string) => void;
  clear: () => void;
  set: (items: Attachment[]) => void;
};

/** Files picked for the message being written; each is uploaded right away. */
export function useAttachments(): Attachments {
  const [items, setItems] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState("");
  async function add(list: FileList | File[]) {
    const files = Array.from(list).slice(0, 6);
    setError("");
    setUploading((n) => n + files.length);
    await Promise.all(
      files.map(async (file) => {
        try {
          const uploaded = await api.uploadFile(file);
          setItems((current) => [...current, uploaded].slice(0, 6));
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : "Could not upload the file.");
        } finally {
          setUploading((n) => n - 1);
        }
      }),
    );
  }
  return {
    items,
    uploading,
    error,
    add,
    remove: (id) => setItems((current) => current.filter((item) => item.id !== id)),
    clear: () => {
      setItems([]);
      setError("");
    },
    set: setItems,
  };
}

function AttachButton({ files }: { files: Attachments }) {
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <button
        className="composer-icon-btn"
        type="button"
        onClick={() => input.current?.click()}
        aria-label="Attach a file or photo"
        title="Attach a file or photo (up to 8 MB)"
      >
        <PlusIcon />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept="image/*,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.hwp,.txt,.md,.csv,.zip"
        onChange={(event) => {
          if (event.target.files?.length) void files.add(event.target.files);
          event.target.value = "";
        }}
      />
    </>
  );
}

function PendingFiles({ files }: { files: Attachments }) {
  return (
    <div className="pending-files">
      {files.items.map((item) => (
        <span key={item.id} className="file-chip">
          {item.type.startsWith("image/") ? (
            <img src={item.url} alt="" className="file-chip-thumb" />
          ) : (
            <FileIcon size={15} />
          )}
          <span className="file-chip-name">{item.name}</span>
          <button type="button" className="file-chip-x" onClick={() => files.remove(item.id)} aria-label={`Remove ${item.name}`}>
            ×
          </button>
        </span>
      ))}
      {files.uploading > 0 ? <span className="file-chip uploading">Uploading…</span> : null}
      {files.error ? <span className="file-error">{files.error}</span> : null}
    </div>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Files and pictures inside a message. Pictures show as thumbnails; other files as chips. */
export function AttachmentList({ items }: { items: Attachment[] }) {
  return (
    <div className="bubble-files">
      {items.map((item) =>
        item.type.startsWith("image/") ? (
          <a key={item.id} href={item.url} target="_blank" rel="noreferrer" className="bubble-image" draggable={false}>
            <img src={item.url} alt={item.name} loading="lazy" draggable={false} />
          </a>
        ) : (
          <a key={item.id} href={item.url} target="_blank" rel="noreferrer" className="bubble-file" draggable={false}>
            <FileIcon size={18} />
            <span>
              <strong>{item.name}</strong>
              <small>{formatSize(item.size)}</small>
            </span>
          </a>
        ),
      )}
    </div>
  );
}

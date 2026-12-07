import { useEffect, useRef, useState, type FormEvent } from "react";
import { ModeratorIcon } from "./icons";
import { ActivityIcon } from "./moderatorActivity";
import type { RoomView } from "./api";
import { formatMeetingTime, meetingStatus, type Decision, type Meeting, type MeetingStatus } from "./model";

type Agreement = NonNullable<RoomView["agreement"]>;
type Discussing = RoomView["discussing"];
type Act = (action: string, body: object) => Promise<void>;

/**
 * The chat room's middle panel: the decision log of the meeting happening now (or next).
 * Only the Moderator adds decisions (after everyone agrees); members can fix the wording.
 */
export default function CurrentLog({
  meeting,
  decisions,
  open,
  onToggle,
  onEdit,
  onSchedule,
  onOpenGroup,
  flash,
  agreement,
  discussing,
  act,
}: {
  discussing: Discussing;
  meeting: Meeting | null;
  decisions: Decision[];
  open: boolean;
  onToggle: () => void;
  onEdit: (id: string, text: string) => Promise<void>;
  onSchedule: (title: string, startsAt: string) => Promise<void>;
  onOpenGroup: () => void;
  flash: boolean;
  agreement: Agreement | null;
  act: Act;
}) {
  const [scheduling, setScheduling] = useState(false);
  const status = meeting ? meetingStatus(meeting) : null;
  const panelClass = [
    "log-panel",
    open ? "open" : "closed",
    flash ? "flash" : "",
  ].join(" ");

  // Closed: the panel is gone; the "Decision log" button in the team chat header opens it.
  if (!open) return null;


  return (
    <section className={panelClass}>
      <header className="panel-head log-head">
        <div>
          <h2>
            Decision log <span className="count">{decisions.length}</span>
          </h2>
          <p>Recorded by the Moderator when everyone agrees</p>
        </div>
        <button className="icon-btn" type="button" onClick={onToggle} aria-label="Close decision log" aria-expanded="true" title="Close">
          ×
        </button>
      </header>

      {meeting && status ? (
        <div className="current-meeting">
          <MeetingDate value={meeting.startsAt} status={status} />
          <div className="meeting-info">
            <strong>{meeting.title}</strong>
            <span>
              {formatMeetingTime(meeting.startsAt)}
              <StatusBadge status={status} />
            </span>
          </div>
        </div>
      ) : null}

      <div className="log-split">
        <section className="log-current">
          <h3>Current agreement</h3>
          {agreement && agreement.status !== "cancelled" && agreement.status !== "aligned" ? (
            <AgreementBox agreement={agreement} act={act} />
          ) : discussing ? (
            <DiscussionBox discussing={discussing} />
          ) : (
            <p className="muted small-note">No open check.</p>
          )}
        </section>

        <section className="log-agreed">
          <h3>Agreed</h3>
          {!meeting && !scheduling ? (
            <div className="empty">
              <p>No meeting scheduled.</p>
              <button className="btn small schedule-btn" type="button" onClick={() => setScheduling(true)}>
                + Schedule a meeting
              </button>
            </div>
          ) : null}
          {!meeting && scheduling ? (
            <ScheduleForm
              onCancel={() => setScheduling(false)}
              onSubmit={async (title, startsAt) => {
                await onSchedule(title, startsAt);
                setScheduling(false);
              }}
            />
          ) : null}
          {decisions.length === 0 && meeting ? (
            <div className="empty">
              <p>Nothing agreed yet.</p>
            </div>
          ) : null}
          {decisions.length > 0 ? <DecisionList decisions={decisions} onEdit={onEdit} /> : null}
        </section>
      </div>

      <button className="past-link" type="button" onClick={onOpenGroup}>
        Schedule & past decision logs ›
      </button>
    </section>
  );
}

const CHECK_OPEN_NOTE = "A decision is already being checked. Finish or close it first.";

/** Shortcuts to the Moderator that any member can use; shown above the team chat composer. */
export function ModeratorTools({ act, checking, onDone }: { act: Act; checking: boolean; onDone?: () => void }) {
  const [angle, setAngle] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function run(action: string, body: object, done: string) {
    setBusy(true);
    setNote("");
    try {
      await act(action, body);
      setNote(done);
      setAngle("");
      setAsking(false);
      onDone?.();
    } catch (caught) {
      setNote(caught instanceof Error ? caught.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chat-tools">
      <span className="chat-tools-label">Ask the Moderator</span>
      {asking ? (
        <form
          className="angle-form"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (angle.trim()) void run("angle", { angle: angle.trim() }, "Asked the agents privately.");
          }}
        >
          <input
            aria-describedby="angle-audience"
            value={angle}
            onChange={(event) => setAngle(event.target.value)}
            placeholder="An angle nobody raised, e.g. real campus data"
            aria-label="Angle to ask about"
            autoFocus
          />
          <button className="btn primary small" type="submit" disabled={busy || !angle.trim()}>
            Ask
          </button>
          <button className="btn ghost small" type="button" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="host-buttons">
          {/* One click: the Moderator picks the missing angle. Writing your own is optional. */}
          <span className="angle-tool">
            <button
              className="btn ghost small"
              data-activity="consult"
              type="button"
              disabled={busy}
              onClick={() => void run("angle/find", {}, "The Moderator looked for a new angle.")}
            >
              <ActivityIcon kind="angle" size={15} /> {busy ? "Looking for an angle..." : "Find a missing angle"}
            </button>
            <button className="angle-own" type="button" disabled={busy} onClick={() => setAsking(true)}>
              or Ask about a specific topic
            </button>
          </span>
          {/* While a check is open the button stays visible but disabled. A disabled button gets no
              hover events in some browsers, so the explanation sits on the wrapper. */}
          <span
            className={checking ? "tool-disabled" : undefined}
            title={checking ? CHECK_OPEN_NOTE : undefined}
            tabIndex={checking ? 0 : undefined}
            aria-describedby={checking ? "check-open-note" : undefined}
          >
            <button
              className="btn ghost small"
              data-activity="check"
              type="button"
              disabled={busy || checking}
              onClick={() => void run("check/start", {}, "The Moderator is checking the latest proposal.")}
            >
              <ActivityIcon kind="check" size={15} /> Check agreement now
            </button>
            {checking ? (
              <span className="tool-tip" id="check-open-note" role="tooltip">
                {CHECK_OPEN_NOTE}
              </span>
            ) : null}
          </span>
        </div>
      )}
      {asking ? <p className="host-note" id="angle-audience">Your question will appear in the team chat.</p> : null}
      {note ? <p className="host-note">{note}</p> : null}
    </div>
  );
}

/** The Moderator's agreement check as everyone sees it. Who answered what is never shown. */
export function AgreementBox({
  agreement,
  act,
  inline = false,
}: {
  agreement: Agreement;
  act: Act;
  /** Shown under the Moderator's message in the team chat. */
  inline?: boolean;
}) {
  const [revising, setRevising] = useState(false);
  const [revision, setRevision] = useState(agreement.decision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { status, answered, askedOf } = agreement;
  const total = agreement.total ?? askedOf;

  async function run(action: string, body: object) {
    setBusy(true);
    setError("");
    try {
      await act(action, body);
      setRevising(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  const title =
    status === "collecting"
      ? "Checking agreement"
      : status === "aligned"
        ? `All ${total} agreed`
        : `Not agreed yet · ${agreement.agreed ?? 0} of ${total} read it the same way`;

  return (
    <div className={`agreement ${status}${inline ? " inline" : ""}`}>
      <p className="agreement-title">
        <span className="agreement-dot" aria-hidden="true" />
        {title}
        {agreement.version > 1 ? <em> · version {agreement.version}</em> : null}
      </p>
      {/* In the chat, the Moderator's message above already quotes the proposal. */}
      {inline ? null : <p className="agreement-decision">{agreement.decision}</p>}
      {status === "collecting" && agreement.whyAsked && !inline ? <p className="agreement-asked">{agreement.whyAsked}</p> : null}
      {status === "collecting" ? (
        <>
          <div className="agreement-meter" aria-label={`${answered} of ${askedOf} answered`}>
            <span style={{ width: `${askedOf ? (answered / askedOf) * 100 : 0}%` }} />
          </div>
          <p className="agreement-meta">
            {answered} of {askedOf} answered
          </p>
          {/* Your own answer, so you can see it went in. Nobody else's answer is ever shown. */}
          <p className={agreement.myAnswer ? "agreement-mine done" : "agreement-mine"}>
            {agreement.myAnswer
              ? <>✓ Your answer is in: <strong>{agreement.myAnswer}</strong></>
              : "You have not answered yet. Answer in your Personal agent window."}
          </p>
        </>
      ) : status === "mismatch" && !inline ? (
        <div className="agreement-next">
          <p>
            <strong>Next:</strong> talk it through in the chat. Once you settle, say the final version there and it
            is checked again, or revise it below.
          </p>
        </div>
      ) : status === "mismatch" ? null : (
        <p className="agreement-meta">Saved to the decision log below.</p>
      )}

      {agreement.tally?.length ? (
        <ul className="agreement-tally" aria-label="Answers, without names">
          {agreement.tally.map((row) => (
            <li key={row.label} className={row.unsure ? "unsure" : undefined}>
              <span className="tally-label">{row.label}</span>
              <span className="tally-count">{row.count} {row.count === 1 ? "vote" : "votes"}</span>
              {row.unsure ? <em>not counted as agreeing</em> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {status !== "aligned" ? (
        revising ? (
          <div className="agreement-revise">
            <textarea
              rows={2}
              value={revision}
              onChange={(event) => setRevision(event.target.value)}
              aria-label="Revised proposal"
            />
            <div className="schedule-actions">
              <button className="btn ghost small" type="button" onClick={() => setRevising(false)}>
                Cancel
              </button>
              <button
                className="btn primary small"
                type="button"
                disabled={busy || !revision.trim() || revision.trim() === agreement.decision}
                onClick={() => {
                  if (!window.confirm("이 버튼을 누르면 고친 문장으로 모두에게 투표가 다시 열립니다. 진행하시겠습니까?")) return;
                  void run("check/revise", { checkId: agreement.checkId, decision: revision });
                }}
              >
                Ask everyone again
              </button>
            </div>
          </div>
        ) : (
          <div className="agreement-host">
            {status === "collecting" && answered >= 2 && answered < askedOf ? (
              <button
                className="btn ghost small"
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm("이 버튼을 누르면 아직 답하지 않은 사람을 기다리지 않고, 지금까지의 답으로 바로 비교합니다. 진행하시겠습니까?")) return;
                  void run("check/compare", {});
                }}
              >
                Compare now
              </button>
            ) : null}
            {status === "collecting" ? (
              <button
                className="btn ghost small"
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm("이 버튼을 누르면 모두에게서 투표가 닫힙니다. 닫으시겠습니까?")) return;
                  void run("check/cancel", { checkId: agreement.checkId });
                }}
              >
                Close check
              </button>
            ) : null}
            <button
              className="btn ghost small"
              type="button"
              onClick={() => {
                setRevision(agreement.decision);
                setRevising(true);
              }}
            >
              Revise proposal
            </button>
          </div>
        )
      ) : null}
      {error ? <p className="error small-note">{error}</p> : null}
    </div>
  );
}

/** A Moderator button by the team chat input; it opens the "Ask the Moderator" actions only when needed. */
export function ModeratorMenu({ act, checking }: { act: Act; checking: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="mod-menu" ref={ref}>
      <button
        type="button"
        className={open ? "composer-icon-btn mod on" : "composer-icon-btn mod"}
        aria-expanded={open}
        aria-label="Ask the Moderator"
        title="Ask the Moderator"
        onClick={() => setOpen((value) => !value)}
      >
        <ModeratorIcon size={18} />
      </button>
      {open ? (
        <div className="mod-popover" role="dialog" aria-label="Ask the Moderator">
          <ModeratorTools act={act} checking={checking} onDone={() => setTimeout(() => setOpen(false), 1400)} />
        </div>
      ) : null}
    </div>
  );
}

/** A decision the team is talking about again, while no check is open. */
export function DiscussionBox({ discussing }: { discussing: NonNullable<Discussing> }) {
  return (
    <div className="agreement discussing">
      <p className="agreement-title">
        <span className="agreement-dot" aria-hidden="true" />
        {discussing.status === "asking" ? "Revisit this decision?" : "Under discussion"}
      </p>
      <p className="agreement-decision">{discussing.decision}</p>
      <p className="agreement-meta">
        {discussing.status === "asking"
          ? "The Moderator asked the team in the chat whether to discuss it again."
          : "When the team settles on a new version, say it in the chat and it is checked again."}
      </p>
    </div>
  );
}

/** Agreed decisions. With `onEdit`, members can correct the wording; the agreed original is kept. */
export function DecisionList({
  decisions,
  onEdit,
}: {
  decisions: Decision[];
  onEdit?: (id: string, text: string) => Promise<void>;
}) {
  const newestFirst = decisions.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <ol className="decision-list">
      {newestFirst.map((decision) => (
        <DecisionItem key={decision.id} decision={decision} onEdit={onEdit} />
      ))}
    </ol>
  );
}

function DecisionItem({
  decision,
  onEdit,
}: {
  decision: Decision;
  onEdit?: (id: string, text: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(decision.text);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!onEdit || !value.trim()) return;
    setSaving(true);
    setError("");
    try {
      await onEdit(decision.id, value.trim());
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className={decision.replacedBy ? "decision replaced" : "decision"}>
      <span className="decision-dot" aria-hidden="true" />
      <div className="decision-body">
        {editing ? (
          <div className="decision-edit">
            <textarea rows={2} value={value} onChange={(event) => setValue(event.target.value)} aria-label="Decision wording" />
            <div className="schedule-actions">
              <button
                className="btn ghost small"
                type="button"
                onClick={() => {
                  setValue(decision.text);
                  setEditing(false);
                }}
              >
                Cancel
              </button>
              <button className="btn primary small" type="button" disabled={saving || !value.trim()} onClick={save}>
                Save
              </button>
            </div>
            {error ? <p className="error small-note">{error}</p> : null}
          </div>
        ) : (
          <p className="decision-text">{decision.text}</p>
        )}
        <p className="decision-meta" title={decision.text !== decision.original ? `Agreed wording: ${decision.original}` : undefined}>
          {decision.replacedBy ? "Replaced by a newer version · " : ""}
          {decision.unchecked ? "Recorded without a check" : decision.agreed ? `Agreed ${decision.agreed}` : "Agreed"}
          {decision.editedBy ? ` · edited by ${decision.editedBy}` : ""}
          {decision.replaces ? " · replaces an earlier decision" : ""}
        </p>
      </div>
      {onEdit && !editing ? (
        <button
          className="icon-btn small edit-btn"
          type="button"
          onClick={() => {
            setValue(decision.text);
            setEditing(true);
          }}
          aria-label="Edit wording"
          title="Edit wording"
        >
          ✎
        </button>
      ) : null}
    </li>
  );
}

export function MeetingDate({ value, status }: { value?: string; status: MeetingStatus | "none" }) {
  const date = value ? new Date(value) : null;
  return (
    <span className={`meeting-date ${status}`} aria-hidden="true">
      {date ? (
        <>
          <b>{date.getDate()}</b>
          <small>{date.toLocaleDateString("en-US", { month: "short" })}</small>
        </>
      ) : (
        <b>–</b>
      )}
    </span>
  );
}

export function StatusBadge({ status }: { status: MeetingStatus }) {
  const label = status === "today" ? "Today" : status === "upcoming" ? "Upcoming" : "✓ Done";
  return <em className={`badge ${status}`}>{label}</em>;
}

export function ScheduleForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (title: string, startsAt: string) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState(defaultWhen);
  const [error, setError] = useState("");
  const valid = title.trim().length > 0 && !Number.isNaN(new Date(when).getTime());

  return (
    <form
      className="schedule-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid) return;
        try {
          await onSubmit(title.trim(), new Date(when).toISOString());
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : "Could not schedule it.");
        }
      }}
    >
      <label>
        Meeting
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="User testing meeting" maxLength={60} autoFocus />
      </label>
      <label>
        Date & time
        <input type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} />
      </label>
      {error ? <p className="error small-note">{error}</p> : null}
      <div className="schedule-actions">
        <button className="btn ghost small" type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn primary small" type="submit" disabled={!valid}>
          Schedule
        </button>
      </div>
    </form>
  );
}

function defaultWhen() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(14, 0, 0, 0);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

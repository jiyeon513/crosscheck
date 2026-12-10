// The meeting room: team chat (with the Moderator), the current meeting's decision log,
// and this member's private window with their Personal Agent.
//
// The agents run on the server (agents/meeting.ts, served by server/rooms.ts). This page polls
// the signed-in member's own view of the room.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { TEAM_QUESTION_NOTICE, type GroupMessage } from "../agents/protocol";
import { api, Logo, type RoomView } from "./api";
import {
  Bubble,
  Composer,
  People,
  Typing,
  isMessageDrag,
  joinDraft,
  pasteToDraft,
  readDrop,
  useAttachments,
  type Quote,
  type Source,
} from "./chatParts";
import { AgentIcon } from "./icons";
import { moderatorActivity } from "./moderatorActivity";
import CurrentLog, { AgreementBox, ModeratorMenu } from "./Meetings";
import { currentMeeting, formatMeetingTime, type GroupDetail, type Meeting } from "./model";
import PrivateWindow, { type AgentReference } from "./PrivateWindow";
import { Avatar } from "./ui";
import { useRoom } from "./useRoom";
import { DemoTutorial } from "./DemoTutorial";
import { DemoGuide } from "./DemoGuide";
import { useTeamTyping } from "./useTeamTyping";
import { ChatTimeline } from "./ChatTimeline";
import { TableProgress, TableStart, TableVote } from "./TableProgress";
import { ChatWorkspace } from "./ChatWorkspace";
import { ExportButton } from "./ExportButton";
import { useChatTextSize } from "./useChatTextSize";
import { bubbleKey, newSendId, useOutgoingChat } from "./useOutgoingChat";

type Target = "team" | "agent";

/** Closed by default; the "Decision log" button in the team chat header opens it. */
const LOG_OPEN_KEY = "crosscheck.logOpen.v2";
const GROUP_POLL_MS = 20_000;
const TUTORIAL_KEY = "crosscheck.demoTutorial";

export default function Room({ code, me, onBack, demo = false }: {
  code: string;
  me: string;
  /** For a demo guest this leaves the demo (logs out). */
  onBack: () => void;
  demo?: boolean;
}) {
  const teamTextSize = useChatTextSize("team");
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [teamDraft, setTeamDraft] = useState("");
  const [teamQuote, setTeamQuote] = useState<Quote | null>(null);
  const teamFiles = useAttachments();
  const [sendingTeam, setSendingTeam] = useState(false);
  const [sendingPrivate, setSendingPrivate] = useState(false);
  const [agentReference, setAgentReference] = useState<AgentReference | null>(null);
  const [exploring, setExploring] = useState<string | null>(null);
  const [over, setOver] = useState<Target | null>(null);
  const [dragging, setDragging] = useState<Source | null>(null);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [logOpen, setLogOpen] = useState(() => {
    try {
      return localStorage.getItem(LOG_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [flash, setFlash] = useState(false);
  /** Demo guide: the guest opened the decision log after a decision was recorded. */
  const [logOpenedAfterDecision, setLogOpenedAfterDecision] = useState(false);
  const [tutorial, setTutorial] = useState(() => {
    if (!demo) return false;
    try {
      return localStorage.getItem(`${TUTORIAL_KEY}.${code}`) !== "1";
    } catch {
      return true;
    }
  });
  const teamEnd = useRef<HTMLDivElement | null>(null);

  const loadGroup = useCallback(async () => {
    try {
      setDetail(await api.group(code));
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "Could not load the group.");
    }
  }, [code]);

  useEffect(() => {
    void loadGroup();
    const timer = setInterval(() => void loadGroup(), GROUP_POLL_MS);
    return () => clearInterval(timer);
  }, [loadGroup]);

  const meetings = detail?.meetings ?? [];
  const current = currentMeeting(meetings);
  // Wait for the schedule, so the member enters the room of the right meeting.
  const room = useRoom(code, current?.id ?? null, detail !== null);
  const expectedRoom = `${code}.${current?.id ?? "general"}`;
  const view = room.view?.roomId === expectedRoom && room.view.me === me ? room.view : null;
  const presence = useTeamTyping(view?.roomId);
  const typists = room.error ? [] : (view?.teamTyping ?? []);
  const savedLines = useMemo(() => view?.group ?? [], [view]);
  const teamChat = useOutgoingChat(expectedRoom, savedLines, "team");
  const lines = teamChat.messages;
  const latestCheckLine = useMemo(() => [...lines].reverse().find((line) => line.note?.type === "check_opened")?.id, [lines]);
  const past = useMemo(() => pastResults(lines), [lines]);
  const merged = useMemo(() => mergeModerator(lines), [lines]);
  const people = view?.participants ?? [me];
  const log = view?.log ?? [];

  useEffect(() => {
    if (logOpen && log.length > 0) setLogOpenedAfterDecision(true);
  }, [logOpen, log.length]);

  useEffect(() => {
    teamEnd.current?.scrollIntoView({ block: "end" });
  }, [lines.length]);

  // A new agreed decision: flash the collapsed panel so it is not missed.
  const logCount = useRef(0);
  useEffect(() => {
    if (log.length > logCount.current && logCount.current > 0 && !logOpen) {
      setFlash(true);
      setTimeout(() => setFlash(false), 900);
    }
    logCount.current = log.length;
  }, [log.length, logOpen]);

  function toggleLog() {
    setLogOpen((open) => {
      try {
        localStorage.setItem(LOG_OPEN_KEY, open ? "0" : "1");
      } catch {
        // Preference only.
      }
      return !open;
    });
  }

  function editTeamDraft(value: string) {
    setTeamDraft(value);
    presence.edit(Boolean(value.trim()));
  }

  async function sendTeam(event: FormEvent) {
    event.preventDefault();
    const text = teamDraft.trim();
    const quote = teamQuote;
    const files = teamFiles.items;
    if (!view || (!text && !quote && files.length === 0) || sendingTeam || teamFiles.uploading > 0) return;
    const clientId = newSendId();
    teamChat.enqueue({
      id: clientId, clientId, at: Date.now(), author: me, kind: "user",
      text: text || (files.length ? "" : quote?.text ?? ""), quote: quote ?? undefined, attachments: files,
    });
    setSendingTeam(true);
    presence.stop();
    setTeamDraft("");
    setTeamQuote(null);
    teamFiles.clear();
    try {
      await room.act("group", {
        text,
        clientId,
        composerId: presence.composerId,
        ...(quote ? { quote } : {}),
        ...(files.length ? { attachments: files.map((file) => file.id) } : {}),
      });
      setNotice("");
    } catch (caught) {
      teamChat.reject(clientId);
      setTeamDraft(text);
      setTeamQuote(quote);
      teamFiles.set(files);
      setNotice(caught instanceof Error ? caught.message : "Could not send that message.");
    } finally {
      setSendingTeam(false);
    }
  }

  /** The Moderator offered an angle to everyone; think about it privately with the agent. */
  async function explore(line: GroupMessage) {
    setExploring(line.id);
    try {
      await room.act("private", {
        text: "Help me think about this angle.",
        groupMessageId: line.id,
        intent: "invite_brainstorm",
      });
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "Your agent could not answer just now.");
    } finally {
      setExploring(null);
    }
  }

  function dropZone(target: Target) {
    return {
      onDragOver: (event: DragEvent) => {
        if (!dragging || !isMessageDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
        if (over !== target) setOver(target);
      },
      onDragLeave: (event: DragEvent) => {
        const next = event.relatedTarget as Node | null;
        if (next && (event.currentTarget as Node).contains(next)) return;
        setOver((value) => (value === target ? null : value));
      },
      onDrop: (event: DragEvent) => acceptDrop(event, target),
    };
  }

  function acceptDrop(event: DragEvent, target: Target) {
    if (!dragging || !isMessageDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const payload = readDrop(event);
    setOver(null);
    setDragging(null);
    if (!payload) return;
    event.currentTarget.querySelector("textarea")?.focus({ preventScroll: true });
    if (target === "team") {
      setTeamQuote({ author: payload.author, text: payload.text });
      return;
    }
    setAgentReference(
      payload.from === "team" && payload.messageId
        ? { kind: "group", id: payload.messageId, author: payload.author, text: payload.text }
        : { kind: "text", author: payload.author, text: payload.text },
    );
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code.toUpperCase());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const timeline = buildTimeline(lines.filter((line) => !merged.hidden.has(line.id)), meetings, new Date());
  const onDragState = (from: Source | null) => {
    setDragging(from);
    if (!from) setOver(null);
  };
  const status = room.error || notice;

  return (
    <main className="screen room-screen">
      <header className="app-header room-header">
        <div className="header-title">
          {demo ? null : (
            <button className="icon-btn" type="button" onClick={onBack} aria-label="Back to group">
              ←
            </button>
          )}
          <Logo />
          <span className="divider" aria-hidden="true" />
          <h1>{detail?.group.title ?? ""}</h1>
          {demo ? (
            <span className="demo-badge">Demo</span>
          ) : (
            <button className="code-chip" type="button" onClick={copyCode} title="Copy invitation code">
              {copied ? "Copied" : code.toUpperCase()}
            </button>
          )}
        </div>
        <div className="header-actions">
          {demo ? (
            <button className="btn ghost small" type="button" onClick={() => setTutorial(true)}>
              How it works
            </button>
          ) : null}
          <ExportButton code={code} disabled={sendingTeam || sendingPrivate || Boolean(view?.agentTyping)} />
          <span className="me">
            <Avatar name={me} />
            {me}
          </span>
          {demo ? (
            <button className="btn ghost small" type="button" onClick={onBack}>
              Exit demo
            </button>
          ) : null}
        </div>
      </header>
      {demo && !tutorial ? (
        <DemoGuide view={view} bots={detail?.group.demo?.bots ?? []} logOpened={logOpenedAfterDecision} />
      ) : null}
      {demo && tutorial ? (
        <DemoTutorial
          topic={detail?.group.demo?.topic ?? ""}
          onClose={() => {
            setTutorial(false);
            try {
              localStorage.setItem(`${TUTORIAL_KEY}.${code}`, "1");
            } catch {
              // Shown again next time; nothing else depends on it.
            }
            void room.act("demo/start", {}).catch(() => undefined);
          }}
        />
      ) : null}
      {status ? <p className="status-bar">{status}</p> : null}
      {view?.llm.mode === "unconfigured" ? (
        <p className="status-bar warn">Agents are off: the server has no OPENROUTER_API_KEY.</p>
      ) : null}
      <ChatWorkspace team={
        <section id="team-chat-panel" className="chat-panel team-panel" style={teamTextSize.style}>
          <header className="panel-head">
            <div>
              <h2>Team conversation</h2>
              <p>{current ? `${current.title} · ` : ""}Moderator is listening</p>
            </div>
            <div className="team-head-actions">
              {teamTextSize.controls}
              <People people={people} />
              <button
                className={[
                  "log-toggle",
                  logOpen ? "on" : "",
                  flash ? "flash" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                type="button"
                onClick={toggleLog}
                aria-expanded={logOpen}
                title={logOpen ? "Hide the decision log" : "Show the decision log"}
              >
                <span className="log-toggle-icon" aria-hidden="true">
                  ✓
                </span>
                Decision log
                <span className="count">{log.length}</span>
                {view?.agreement?.status === "collecting" ? (
                  <span className="log-toggle-live" aria-label="An agreement check is open" />
                ) : null}
              </button>
            </div>
          </header>
          <div
            className="panel-stream"
            tabIndex={-1}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              if (target.closest("textarea, input, button, a, summary, .quote-card")) return;
              event.currentTarget.focus({ preventScroll: true });
            }}
            onBlur={(event) => {
              if (event.target instanceof HTMLTextAreaElement) presence.stop();
            }}
            onPaste={(event) => pasteToDraft(event, (text) => editTeamDraft(joinDraft(teamDraft, text)))}
          >
            <div className="thread" ref={teamChat.thread}>
              {timeline.length === 0 ? (
                <p className="empty">Say hello to the team.</p>
              ) : (
                <ChatTimeline items={timeline} isMessage={item => item.kind === "message"}>{item =>
                  item.kind === "meeting" ? (
                    <div
                      key={`m-${item.meeting.id}`}
                      className={current?.id === item.meeting.id ? "meeting-divider on" : "meeting-divider"}
                    >
                      <span>
                        {item.meeting.title} · {formatMeetingTime(item.meeting.startsAt)}
                      </span>
                    </div>
                  ) : (
                    <TeamLine
                      key={bubbleKey(item.line)}
                      line={item.line}
                      agreement={view?.agreement ?? null}
                      discussing={view?.discussing ?? null}
                      latestCheckLine={latestCheckLine}
                      table={view?.table ?? []}
                      past={past}
                      updates={merged.updates.get(item.line.id) ?? NO_UPDATES}
                      act={room.act}
                      mine={item.line.kind === "user" && !item.line.anonymous && item.line.author === me}
                      exploring={exploring === item.line.id}
                      onExplore={() => void explore(item.line)}
                      onDragState={onDragState}
                    />
                  )
                }</ChatTimeline>
              )}
              <div ref={teamEnd} />
            </div>
            <div className="team-typing" role="status" aria-atomic="true">
              {typists.length > 0 && (
                <Typing showLabel label={typists.length > 2 ? `${typists.length} people are typing` :
                  `${typists.join(" and ")} ${typists.length === 1 ? "is" : "are"} typing`} />
              )}
            </div>
            <Composer
              tone="team"
              textSize={teamTextSize.percent}
              active={dragging !== null}
              zone={dropZone("team")}
              over={over === "team"}
              quote={teamQuote}
              onClearQuote={() => setTeamQuote(null)}
              value={teamDraft}
              onChange={editTeamDraft}
              onSubmit={sendTeam}
              placeholder={view ? `Message the team as ${me}...` : "Connecting..."}
              canSend={
                Boolean(view) &&
                teamFiles.uploading === 0 &&
                (teamDraft.trim().length > 0 || teamQuote !== null || teamFiles.items.length > 0)
              }
              busy={sendingTeam}
              dropLabel="Drop to quote in team chat"
              files={teamFiles}
              leading={<ModeratorMenu act={room.act} checking={view?.agreement?.status === "collecting"} />}
            />
          </div>
        </section>
      } log={
        <CurrentLog
          meeting={current}
          decisions={log}
          open={logOpen}
          onToggle={toggleLog}
          onEdit={async (id, text) => {
            await api.editDecision(code, id, text);
            await room.refresh();
          }}
          onSchedule={async (title, startsAt) => {
            await api.scheduleMeeting(code, title, startsAt);
            await loadGroup();
          }}
          onOpenGroup={onBack}
          flash={flash}
          agreement={view?.agreement ?? null}
          discussing={view?.discussing ?? null}
          act={room.act}
        />
      }>
        <PrivateWindow
          key={expectedRoom}
          me={me}
          sending={sendingPrivate}
          setSending={setSendingPrivate}
          view={view}
          act={room.act}
          reference={agentReference}
          onReference={setAgentReference}
          zone={dropZone("agent")}
          active={dragging !== null}
          over={over === "agent"}
          onDragState={onDragState}
        />
      </ChatWorkspace>
    </main>
  );
}

function TeamLine({
  line,
  agreement,
  discussing,
  latestCheckLine,
  table,
  past,
  updates,
  act,
  mine,
  exploring,
  onExplore,
  onDragState,
}: {
  line: GroupMessage;
  agreement: RoomView["agreement"];
  discussing: RoomView["discussing"];
  /** The newest "Agreement check" message: the only one that can show the open check when notes carry no check id. */
  latestCheckLine: string | undefined;
  /** The agents' table: its start button and its steps sit under the Moderator's messages. */
  table: RoomView["table"];
  /** Results kept in later Moderator messages, to redraw boxes once the live state is gone (after a restart). */
  past: PastResults;
  /** Later Moderator messages about the same check or table: they update this bubble instead of adding new ones. */
  updates: GroupMessage[];
  act: (action: string, body: object) => Promise<void>;
  mine: boolean;
  exploring: boolean;
  onExplore: () => void;
  onDragState: (from: Source | null) => void;
}) {
  const note = line.note;
  // Rooms that were already open can still contain the original automatic notice.
  const legacyRelay = note?.type === "angle_requested" && line.quote &&
    line.text === "I passed this question to everyone’s Personal Agent.";
  // The Moderator's "Agreement check" message carries the live status of that check, as in the decision log.
  const liveCheck =
    note?.type === "check_opened" && agreement && agreement.status !== "cancelled" &&
    (note.checkId ? note.checkId === agreement.checkId : line.id === latestCheckLine && agreement.version === note.version);
  // The bubble that opened a check or the agents' table keeps that topic's later steps.
  const checkId = note?.type === "check_opened" ? note.checkId : undefined;
  const offered = checkId ? table.find((t) => t.checkId === checkId && t.status === "offered") : undefined;
  const threadId = note?.type === "agents_table" && note.phase === "started" ? note.threadId : undefined;
  const liveThread = note?.type === "agents_table" && note.phase === "started" ? table.find((t) => t.messageId === line.id) : undefined;
  const pastResult = threadId ? past.tables.get(threadId) : undefined;
  const voteThread = liveThread?.vote ? liveThread
    : pastResult && pastResult.phase !== "no_compromise" && pastResult.summary?.bridge ? pastThread(pastResult, past.votes.get(threadId!) ?? "ended")
    : undefined;
  const checkBox = liveCheck ? <AgreementBox agreement={agreement} act={act} inline />
    : checkId && past.checks.has(checkId) ? <AgreementBox agreement={pastCheck(checkId, note!.type === "check_opened" ? note!.version : 1, past.checks.get(checkId)!)} act={act} inline readOnly />
    : null;
  const mergedFooter = note?.type === "check_opened" && (checkBox || offered) ? (
    <>
      {checkBox}
      {offered ? <TableStart thread={offered} act={act} /> : null}
    </>
  ) : threadId && (liveThread || pastResult) ? (
    <>
      {liveThread ? <TableProgress thread={liveThread} /> : <TableProgress thread={pastThread(pastResult!, undefined)} />}
      {voteThread ? <TableVote thread={voteThread} act={act} /> : null}
    </>
  ) : null;
  const footer = mergedFooter ??
  (note?.type === "angle_prompt" ? (
      <button className="bubble-action" type="button" onClick={onExplore} disabled={exploring}>
        {exploring ? (
          "Asking your agent..."
        ) : (
          <>
            <AgentIcon size={13} className="inline-icon" /> Think about it privately
          </>
        )}
      </button>
    ) : note?.type === "agreement_count" && note.checkId && table.some((t) => t.checkId === note.checkId && t.status === "offered") ? (
      <TableStart thread={table.find((t) => t.checkId === note.checkId && t.status === "offered")!} act={act} />
    ) : note?.type === "agents_table" && note.phase === "started" && table.some((t) => t.messageId === line.id) ? (
      <TableProgress thread={table.find((t) => t.messageId === line.id)!} />
    ) : note?.type === "agents_table" && note.phase === "started" && note.threadId && past.tables.has(note.threadId) ? (
      <TableProgress thread={pastThread(past.tables.get(note.threadId)!, undefined)} />
    ) : note?.type === "agents_table" && table.some((t) => t.resultMessageId === line.id && t.vote) ? (
      <TableVote thread={table.find((t) => t.resultMessageId === line.id && t.vote)!} act={act} />
    ) : note?.type === "agents_table" && note.phase !== "started" && note.phase !== "no_compromise" && note.threadId && note.summary?.bridge ? (
      <TableVote thread={pastThread(note, past.votes.get(note.threadId) ?? "ended")} act={act} />
    ) : liveCheck ? (
      <AgreementBox agreement={agreement} act={act} inline />
    ) : note?.type === "check_opened" && note.checkId && past.checks.has(note.checkId) ? (
      <AgreementBox agreement={pastCheck(note.checkId, note.version, past.checks.get(note.checkId)!)} act={act} inline readOnly />
    ) : note?.type === "reopen_prompt" &&
      discussing?.status === "asking" &&
      discussing.recordId === note.recordId ? (
      <RevisitButtons recordId={note.recordId} act={act} />
    ) : null);
  const shown = updates.at(-1) ?? line;
  const baseText = legacyRelay ? TEAM_QUESTION_NOTICE : note?.type === "check_opened"
    // The bubble's label already says "Agreement check · Version N".
    ? line.text.replace(/(?:Agreement check(?: \(version \d+\))?|합의 확인(?: \(버전 \d+\))?): /, "")
    : line.text;
  return (
    <Bubble
      mine={mine}
      author={line.author}
      at={line.at}
      activity={line.kind === "moderator" ? moderatorActivity(shown.note, shown.text) : undefined}
      // Once the plan is up for OK, the table's opening notice is no longer needed: the plan comes first.
      text={[...(voteThread ? [] : [baseText]), ...updates.map((u) => u.text)].join("\n\n")}
      quote={line.quote}
      variant={line.kind === "moderator" ? "moderator" : line.anonymous ? "anonymous" : undefined}
      messageId={line.id === line.clientId ? undefined : line.id}
      clientId={mine ? line.clientId : undefined}
      attachments={line.attachments}
      footer={footer}
      onDragState={onDragState}
    />
  );
}

/** Answers to the Moderator's "revisit this agreed decision?" question. Any member can answer. */
function RevisitButtons({ recordId, act }: { recordId: string; act: (action: string, body: object) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function answer(reopen: boolean) {
    setBusy(true);
    setError("");
    try {
      await act("reopen", { recordId, reopen });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="revisit-actions">
      <button className="btn primary small" type="button" disabled={busy} onClick={() => void answer(true)}>
        Yes, revisit it
      </button>
      <button className="btn secondary small" type="button" disabled={busy} onClick={() => void answer(false)}>
        No, keep it
      </button>
      {error ? <p className="error small-note">{error}</p> : null}
    </div>
  );
}

type Note = NonNullable<GroupMessage["note"]>;
type TableNote = Extract<Note, { type: "agents_table" }>;
type PastResults = {
  checks: Map<string, Extract<Note, { type: "agreed" | "agreement_count" }>>;
  tables: Map<string, TableNote>;
  votes: Map<string, "agreed" | "declined">;
};

/** The results the Moderator's messages carry. The live state is gone after a restart; these stay in the saved chat. */
function pastResults(lines: GroupMessage[]): PastResults {
  const past: PastResults = { checks: new Map(), tables: new Map(), votes: new Map() };
  for (const line of lines) {
    const note = line.note;
    if (!note) continue;
    if ((note.type === "agreed" || note.type === "agreement_count") && note.checkId) past.checks.set(note.checkId, note);
    if (note.type === "agents_table" && note.phase !== "started" && note.threadId) past.tables.set(note.threadId, note);
    if (note.type === "agreed" && note.threadId) past.votes.set(note.threadId, "agreed");
    if (note.type === "check_closed" && note.threadId) past.votes.set(note.threadId, "declined");
  }
  return past;
}

/** A finished check, redrawn from its result message: no buttons, since it can no longer change. */
function pastCheck(checkId: string, version: number, note: Extract<Note, { type: "agreed" | "agreement_count" }>): NonNullable<RoomView["agreement"]> {
  return {
    checkId, version, approvedCount: note.agreed, status: note.type === "agreed" ? "aligned" : "mismatch",
    decision: "", question: "", answered: note.total, askedOf: note.total, agreed: note.agreed, total: note.total,
    ...(note.tally ? { tally: note.tally } : {}),
  };
}

/** A finished agents' table, redrawn from its result message. */
function pastThread(note: TableNote, vote: "agreed" | "declined" | "ended" | undefined): RoomView["table"][number] {
  const s = note.summary ?? { accepted: 0, changed: 0, rejected: 0 };
  const ko = /[\uac00-\ud7a3]/.test(`${s.wording ?? ""}${s.bridge ?? ""}`);
  return {
    id: note.threadId ?? "", checkId: "", protocol: "shuttle", ...(ko ? { lang: "ko" as const } : {}),
    status: note.phase === "no_compromise" ? "no_bridge" : "bridged", step: "respond", round: 1, decision: "", question: "",
    ...(s.bridge ? { bridge: s.bridge, bridgedBy: s.bridgedBy } : {}),
    agents: 0, waitingFor: 0, mine: [], drafts: [],
    rounds: s.wording ? [{ round: 1, wording: s.wording, note: "", answered: true, accepted: s.accepted, changed: s.changed, rejected: s.rejected, silent: 0, reacted: false, changes: [] }] : [],
    ...(vote ? { vote: { voters: 0, ok: 0, voted: 0, status: vote === "ended" ? "ended" as const : vote, canVote: false, mine: null } } : {}),
  };
}

const NO_UPDATES: GroupMessage[] = [];

/**
 * The Moderator's later messages about one check or one agents' table, folded into the bubble that opened it,
 * so a split check and the table's proposal do not add a new Moderator bubble at every step.
 */
function mergeModerator(lines: GroupMessage[]): { hidden: Set<string>; updates: Map<string, GroupMessage[]> } {
  const checks = new Map<string, string>();
  const threads = new Map<string, string>();
  const hidden = new Set<string>();
  const updates = new Map<string, GroupMessage[]>();
  const attach = (parent: string, line: GroupMessage) => {
    hidden.add(line.id);
    updates.set(parent, [...(updates.get(parent) ?? []), line]);
  };
  for (const line of lines) {
    const note = line.note;
    if (line.kind !== "moderator" || !note) continue;
    if (note.type === "check_opened" && note.checkId) checks.set(note.checkId, line.id);
    else if (note.type === "agents_table" && note.phase === "started" && note.threadId) threads.set(note.threadId, line.id);
    else if ((note.type === "agents_table" || note.type === "agreed" || note.type === "check_closed") && note.threadId && threads.has(note.threadId)) attach(threads.get(note.threadId)!, line);
    else if ((note.type === "agreement_count" || note.type === "agreed") && note.checkId && checks.has(note.checkId)) attach(checks.get(note.checkId)!, line);
  }
  return { hidden, updates };
}

type TimelineItem =
  | { kind: "message"; at: number; line: GroupMessage }
  | { kind: "meeting"; at: number; meeting: Meeting };

/** The team chat is one long thread; meetings that have started appear as dividers in it. */
function buildTimeline(lines: GroupMessage[], meetings: Meeting[], now: Date): TimelineItem[] {
  return [
    ...meetings
      .filter((meeting) => new Date(meeting.startsAt) <= now)
      .map((meeting) => ({ kind: "meeting" as const, at: new Date(meeting.startsAt).getTime(), meeting })),
    ...lines.map((line) => ({ kind: "message" as const, at: line.at, line })),
  ];
}

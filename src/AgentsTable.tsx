// The agents' table in the UI: the table below the team chat (no names, finished steps only), and each member's own
// agent in their private window. Everything here comes from view.table (agents/table-protocol.ts).
import { useState } from "react";
import type { TableDraft, TableRound, ThreadView } from "../agents/table-protocol";
import { AgentIcon } from "./icons";
import { ActivityIcon } from "./moderatorActivity";
import "./agents-table.css";

type Act = (action: string, body: object) => Promise<void>;

function useRun(act: Act) {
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

/** Below the team chat: the offer after a split, then the table as it happens. Once it ends, it moves into the chat. */
export function TableBelowChat({ table, act }: { table: ThreadView[]; act: Act }) {
  const [hidden, setHidden] = useState<string | null>(null);
  const latest = table[table.length - 1];
  if (!latest || latest.status === "closed" || hidden === latest.id || latest.resultMessageId) return null;
  if (latest.status === "offered") return <TableOffer thread={latest} act={act} onHide={() => setHidden(latest.id)} />;
  return <TableTalk thread={latest} onHide={latest.status === "talking" ? undefined : () => setHidden(latest.id)} />;
}

function TableOffer({ thread, act, onHide }: { thread: ThreadView; act: Act; onHide: () => void }) {
  const { busy, error, run } = useRun(act);
  const ko = thread.lang === "ko";
  return (
    <section className="agents-table offer" aria-label="Agents' table">
      <header className="at-head">
        <ActivityIcon kind="table" size={17} />
        <strong>{say(ko, "Let the agents talk it over?", "에이전트끼리 이야기해 보게 할까요?")}</strong>
        <button className="at-close" type="button" onClick={onHide} aria-label={say(ko, "Not now", "나중에")} title={say(ko, "Not now", "나중에")}>
          ×
        </button>
      </header>
      <p className="at-note">
        {ko
          ? `각자의 Personal Agent가 먼저 모더레이터에게만 “${thread.decision}”을(를) 왜 그렇게 이해했는지 알려요. 그다음 에이전트들이 이름 없이 함께 절충안 하나를 찾아요. 개인 메모의 내용은 내가 허락할 때만 보내져요.`
          : `Each Personal Agent first tells the Moderator, alone, why its member read “${thread.decision}” that way. Then the agents work out one compromise together, without names. Anything from your private notes is sent only if you approve it.`}
      </p>
      <div className="at-actions">
        <button className="btn primary small" type="button" disabled={busy} onClick={() => run("table/start", { threadId: thread.id })}>
          {say(ko, "Let our agents talk it over", "에이전트끼리 이야기해 보기")}
        </button>
      </div>
      {error ? <p className="error small-note">{error}</p> : null}
    </section>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The table's public labels follow the team chat's language (thread.lang). */
const say = (ko: boolean, en: string, kr: string) => (ko ? kr : en);

/** Where the table is, as four steps: 0 reasons, 1 compromise, 2 agents answer, 3 team check. */
function currentStep(thread: ThreadView): number {
  if (thread.status === "bridged") return 3;
  if (thread.step === "position") return 0;
  return thread.waitingFor ? 2 : 1;
}

const STEPS = ["Reasons", "Compromise", "Agents answer", "Team check"];
const STEPS_KO = ["이유", "절충안", "에이전트 답변", "팀 확인"];

function Steps({ thread }: { thread: ThreadView }) {
  const now = currentStep(thread);
  return (
    <ol className="at-steps" aria-label="Progress">
      {(thread.lang === "ko" ? STEPS_KO : STEPS).map((label, i) => (
        <li key={label} className={i < now ? "ok" : i === now ? "now" : ""} aria-current={i === now ? "step" : undefined}>
          <span className="at-dot" aria-hidden="true">{i < now ? "✓" : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

/** One circle per agent: ✓ accepted, ✎ suggested an edit, ✕ rejected, – no answer, … still answering. */
function Votes({ round, agents, waitingFor, ko }: { round: TableRound; agents: number; waitingFor?: number; ko: boolean }) {
  if (!round.answered) {
    const answered = Math.max(0, agents - (waitingFor ?? agents));
    return (
      <p className="at-votes">
        {Array.from({ length: agents }, (_, i) => (
          <span key={i} className={`at-v ${i < answered ? "in" : "wait"}`} aria-hidden="true">{i < answered ? "•" : "…"}</span>
        ))}
        <span>{say(ko, `${answered} of ${agents} agents answered`, `에이전트 ${agents}명 중 ${answered}명 답함`)}</span>
      </p>
    );
  }
  const marks = [
    ...Array(round.accepted).fill(["yes", "✓"]),
    ...Array(round.changed).fill(["edit", "✎"]),
    ...Array(round.rejected).fill(["no", "✕"]),
    ...Array(round.silent).fill(["none", "–"]),
  ] as [string, string][];
  const total = marks.length || agents;
  const parts = (ko ? [
    `${total}명 중 ${round.accepted}명 수락`,
    round.changed ? `${round.changed}명 수정 제안` : "",
    round.rejected ? `${round.rejected}명 거절` : "",
    round.silent ? `${round.silent}명 답 없음` : "",
  ] : [
    `${round.accepted} of ${total} ${round.accepted === 1 ? "agent accepts" : "agents accept"}`,
    round.changed ? `${plural(round.changed, "suggested an edit", "suggested edits")}` : "",
    round.rejected ? `${round.rejected} rejected it` : "",
    round.silent ? `${round.silent} did not answer` : "",
  ]).filter(Boolean);
  return (
    <p className="at-votes">
      {marks.map(([kind, mark], i) => (
        <span key={i} className={`at-v ${kind}`} aria-hidden="true">{mark}</span>
      ))}
      <span>{parts.join(" · ")}</span>
    </p>
  );
}

function Edits({ round, ko }: { round: TableRound; ko: boolean }) {
  if (!round.changes.length) return null;
  return (
    <ul className="at-edits">
      {round.changes.map((change) => (
        <li key={change.id}>
          <p className="at-edit-text">
            <b>{say(ko, "Suggested edit:", "수정 제안:")}</b> “{change.wording}”
          </p>
          <p className="at-react">
            {round.reacted ? (
              ko ? (
                <>
                  다른 에이전트: <b className="yes">✓ {change.support}명 찬성</b>
                  <b className="no">✕ {change.object}명 반대</b>
                </>
              ) : (
                <>
                  Other agents: <b className="yes">✓ {change.support} {change.support === 1 ? "agrees" : "agree"}</b>
                  <b className="no">✕ {change.object} {change.object === 1 ? "disagrees" : "disagree"}</b>
                </>
              )
            ) : (
              say(ko, "The other agents are reacting.", "다른 에이전트들이 의견을 내고 있어요.")
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Compromise({ round, label, thread, latest }: { round: TableRound; label: string; thread: ThreadView; latest: boolean }) {
  return (
    <article className={latest ? "at-card" : "at-card earlier"}>
      <p className="at-kicker">{label}</p>
      <p className="at-text-main">“{round.wording}”</p>
      <Votes round={round} agents={thread.agents} waitingFor={latest ? thread.waitingFor : 0} ko={thread.lang === "ko"} />
      <Edits round={round} ko={thread.lang === "ko"} />
    </article>
  );
}

/** In the chat, under the Moderator's result message: the finished table, folded; it opens on click. */
export function TableResult({ thread }: { thread: ThreadView }) {
  const n = thread.rounds.length;
  const ko = thread.lang === "ko";
  return (
    <details className="at-fold">
      <summary>
        {ko ? `에이전트 테이블 보기${n ? ` (절충안 ${n}개)` : ""}` : `See the agents’ table${n ? ` (${plural(n, "compromise", "compromises")})` : ""}`}
      </summary>
      <TableTalk thread={thread} inChat />
    </details>
  );
}

function TableTalk({ thread, onHide, inChat }: { thread: ThreadView; onHide?: () => void; inChat?: boolean }) {
  const rounds = thread.rounds;
  const latest = rounds[rounds.length - 1];
  const done = thread.status === "bridged";
  const stuck = thread.status === "no_bridge";
  const earlier = done || stuck ? rounds : rounds.slice(0, -1);
  const ko = thread.lang === "ko";
  return (
    <section className={`agents-table ${thread.status}`} aria-label="Agents' table">
      <header className="at-head">
        <ActivityIcon kind="table" size={17} />
        <strong>{say(ko, "Agents’ table", "에이전트 테이블")}</strong>
        <span
          className="at-lock"
          tabIndex={0}
          title={say(ko, "Each agent told the Moderator its member’s reasons alone. Only compromises and answers are shown here, without names.",
            "각 에이전트는 멤버의 이유를 모더레이터에게만 따로 알렸어요. 여기에는 절충안과 답만 이름 없이 보여요.")}
        >
          🔒 {say(ko, "Reasons stay private", "이유는 공개되지 않아요")}
        </span>
        {onHide ? (
          <button className="at-close" type="button" onClick={onHide} aria-label="Hide" title="Hide">
            ×
          </button>
        ) : null}
      </header>
      {stuck ? null : <Steps thread={thread} />}

      {done ? (
        <article className="at-card">
          <p className="at-kicker">
            {thread.bridgedBy === "agents"
              ? say(ko, "The agents settled on a suggested edit", "에이전트들이 수정 제안으로 정했어요")
              : say(ko, `All ${thread.agents} agents accept this compromise`, `에이전트 ${thread.agents}명 모두 이 절충안을 수락했어요`)}
          </p>
          <p className="at-text-main">“{thread.bridge}”</p>
          {inChat ? null : <p className="at-next">{say(ko, "↓ Sent to the team as a new agreement check. Answer it in your own window.", "↓ 팀에 새 합의 확인으로 보냈어요. 각자 창에서 답해 주세요.")}</p>}
        </article>
      ) : stuck ? (
        <article className="at-card">
          <p className="at-kicker">{say(ko, "No compromise everyone accepts yet", "아직 모두가 받아들이는 절충안이 없어요")}</p>
          {latest ? <p className="at-text-main">{say(ko, "Last one:", "마지막 안:")} “{latest.wording}”</p> : null}
          {inChat ? null : <p className="at-next stuck">{say(ko, "Keep talking in the chat. When the team settles on a version, the Moderator checks it again.", "채팅에서 계속 이야기해 주세요. 팀이 안을 정하면 모더레이터가 다시 확인해요.")}</p>}
        </article>
      ) : latest ? (
        <Compromise round={latest} label={rounds.length > 1 ? say(ko, "Latest compromise", "최근 절충안") : say(ko, "Compromise", "절충안")} thread={thread} latest />
      ) : (
        <p className="at-wait">{say(ko, "The Moderator is asking each agent, alone, why its member read it that way.", "모더레이터가 각 에이전트에게 따로, 멤버가 왜 그렇게 이해했는지 묻고 있어요.")}</p>
      )}

      {earlier.length ? (
        <details className="at-earlier" open={inChat}>
          <summary>
            {ko
              ? (done || stuck ? `여기까지 온 과정 (절충안 ${earlier.length}개)` : `이전 절충안 (${earlier.length})`)
              : (done || stuck ? `How they got here (${plural(earlier.length, "compromise", "compromises")})` : `Earlier compromise (${earlier.length})`)}
          </summary>
          {earlier.map((round, i) => (
            <Compromise key={round.round} round={round} label={say(ko, `Compromise ${i + 1}`, `절충안 ${i + 1}`)} thread={thread} latest={false} />
          ))}
        </details>
      ) : null}
    </section>
  );
}

/** One short line per thing your agent did, with an icon; the details open on click. */
function logLine(d: TableDraft): { icon: string; kind: string; text: string } {
  if (d.status === "declined") return { icon: "–", kind: "none", text: d.step === "position" ? "You chose not to send your reason" : "You chose not to propose it" };
  if (d.status === "closed") return { icon: "–", kind: "none", text: "Not sent: the step ended" };
  if (d.step === "position") return { icon: "→", kind: "in", text: "Told the Moderator your reason" };
  if (d.step === "react") {
    const yes = (d.reactions ?? []).filter((r) => r.act === "accept").length;
    const no = (d.reactions ?? []).filter((r) => r.act !== "accept").length;
    const parts = [yes ? `agreed with ${yes} ${yes === 1 ? "edit" : "edits"}` : "", no ? `disagreed with ${no}` : ""].filter(Boolean);
    return { icon: "↔", kind: "in", text: parts.length ? parts.join(" · ").replace(/^./, (c) => c.toUpperCase()) : "No reaction" };
  }
  if (d.act === "accept") return { icon: "✓", kind: "yes", text: "Accepted the compromise" };
  if (d.act === "reject") return { icon: "✕", kind: "no", text: "Rejected the compromise" };
  return { icon: "✎", kind: "edit", text: "Suggested an edit" };
}

function logDetail(d: TableDraft): string {
  if (d.step === "position") return d.text;
  if (d.step === "react") return (d.reactions ?? []).map((r) => `${r.act === "accept" ? "✓" : "✕"} “${r.wording}”`).join("  ");
  return d.act === "counter" ? `“${d.text}”` : "";
}

/** In the private window: what your agent did at the table, and anything waiting for your approval. */
export function TableDrafts({ table, act }: { table: ThreadView[]; act: Act }) {
  return (
    <>
      {table.map((thread) => {
        const waiting = thread.drafts.filter((d) => d.status === "waiting");
        const done = thread.drafts.filter((d) => d.status !== "waiting");
        // Once the table is over, its log goes away here; the result stays in the team chat.
        if (!waiting.length && (!done.length || thread.status !== "talking")) return null;
        return (
          <div className="at-drafts" key={thread.id}>
            {done.length && thread.status === "talking" ? (
              <details className="at-said" open>
                <summary>
                  <AgentIcon size={13} className="inline-icon" /> What your agent said for you at the agents’ table ({done.length})
                </summary>
                <p className="at-said-note">Your agent speaks for you while the agents look for a compromise, without your name. This goes away when they finish.</p>
                <ul className="at-log">
                  {done.map((d) => {
                    const line = logLine(d);
                    const detail = logDetail(d);
                    const more = Boolean(detail || d.note || d.condition || d.auto);
                    const head = (
                      <>
                        <span className={`at-v small ${line.kind}`} aria-hidden="true">{line.icon}</span>
                        <span>{line.text}</span>
                      </>
                    );
                    return (
                      <li key={d.id}>
                        {more ? (
                          <details>
                            <summary>{head}</summary>
                            <div className="at-log-more">
                              {detail ? <p>{detail}</p> : null}
                              {d.condition ? <p className="at-muted">If: {d.condition}</p> : null}
                              {d.note ? <p className="at-why">{d.note}</p> : null}
                              {d.auto && d.step !== "react" ? <p className="at-muted">Sent automatically: it used nothing private.</p> : null}
                            </div>
                          </details>
                        ) : (
                          <p className="at-log-line">{head}</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : null}
            {waiting.map((d) => (
              <ApprovalCard key={d.id} draft={d} act={act} />
            ))}
          </div>
        );
      })}
    </>
  );
}

function ApprovalCard({ draft, act }: { draft: TableDraft; act: Act }) {
  const [text, setText] = useState(draft.text);
  const { busy, error, run } = useRun(act);
  const position = draft.step === "position";
  return (
    <article className="pcard speak open">
      <div className="at-ask-head">
        <p className="pcard-kicker">{position ? "Send your reason to the Moderator?" : "Propose this edit to the other agents?"}</p>
        {draft.why ? <span className="at-private-chip" title={draft.why}>🔒 Uses your private notes</span> : null}
      </div>
      <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} aria-label={position ? "What your agent would say" : "The changed compromise"} />
      {draft.condition ? <p className="at-muted">If: {draft.condition}</p> : null}
      <div className="pcard-actions">
        <button className="btn primary small" type="button" disabled={busy || !text.trim()} onClick={() => run("table/speak", { draftId: draft.id, send: true, text })}>
          {position ? "Send" : "Propose"}
        </button>
        <button className="btn ghost small" type="button" disabled={busy} onClick={() => run("table/speak", { draftId: draft.id, send: false })}>
          {position ? "Don't send" : "Don't propose"}
        </button>
        <span className="at-muted">{position ? "Only the Moderator sees it, without your name." : "Shown to everyone without your name."}</span>
      </div>
      <details className="at-why-more">
        <summary>Why?</summary>
        <p>
          <b>{position ? "The Moderator asked:" : "On the table:"}</b> {draft.prompt}
        </p>
        {draft.note ? (
          <p className="at-why">
            <AgentIcon size={12} className="inline-icon" /> {draft.note}
          </p>
        ) : null}
        {draft.why ? <p className="at-muted">{draft.why}</p> : null}
      </details>
      {error ? <p className="error small-note">{error}</p> : null}
    </article>
  );
}

// The agents' table in the team chat, as part of the Moderator's bubbles: a start button under the split result,
// and the steps under "Agents are looking for a compromise". When the table ends, the steps fold into one line.
import { useState } from "react";
import type { ThreadView } from "../agents/table-protocol";

type Act = (action: string, body: object) => Promise<void>;

export function TableStart({ thread, act }: { thread: ThreadView; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ko = thread.lang === "ko";
  async function start() {
    setBusy(true);
    setError("");
    try {
      await act("table/start", { threadId: thread.id });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="tp-start">
      <button className="btn primary small" type="button" disabled={busy} onClick={() => void start()}>
        {ko ? "에이전트에게 절충안 맡기기" : "Let the agents try a compromise"}
      </button>
      {error ? <p className="error small-note">{error}</p> : null}
    </div>
  );
}

/** The result of the table: the plan, and one tap each. Everyone OK puts it in the decision log. */
export function TableVote({ thread, act }: { thread: ThreadView; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const vote = thread.vote!;
  const ko = thread.lang === "ko";
  const k = (en: string, kr: string) => (ko ? kr : en);
  async function tap(ok: boolean) {
    setBusy(true);
    setError("");
    try {
      await act("table/vote", { threadId: thread.id, ok });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={`tp-vote ${vote.status}`}>
      <p className="tp-vote-plan">{thread.bridge}</p>
      {vote.status === "open" ? (
        vote.canVote && vote.mine === null ? (
          <div className="tp-vote-actions">
            <button className="btn primary small" type="button" disabled={busy} onClick={() => void tap(true)}>{k("OK", "좋아요")}</button>
            <button className="btn secondary small" type="button" disabled={busy} onClick={() => void tap(false)}>{k("Not OK", "별로예요")}</button>
            <span className="tp-vote-count">{k(`${vote.ok} of ${vote.voters} OK`, `${vote.voters}명 중 ${vote.ok}명 좋아요`)}</span>
          </div>
        ) : (
          <p className="tp-vote-state">{k(`You tapped OK · ${vote.ok} of ${vote.voters} OK`, `좋아요를 눌렀어요 · ${vote.voters}명 중 ${vote.ok}명`)}</p>
        )
      ) : vote.status === "ended" ? (
        <p className="tp-vote-state">{k("This vote ended when the meeting restarted.", "회의가 다시 시작되면서 이 투표는 끝났어요.")}</p>
      ) : vote.status === "agreed" ? (
        <p className="tp-vote-state ok">✓ {k("Everyone was OK. Saved in the decision log.", "모두 좋아요. 결정 기록에 저장했어요.")}</p>
      ) : (
        <p className="tp-vote-state">{k("Not everyone was OK. Keep talking it over.", "모두 좋아하진 않았어요. 더 이야기해 주세요.")}</p>
      )}
      {error ? <p className="error small-note">{error}</p> : null}
    </div>
  );
}

type Step = { state: "done" | "now" | "todo" | "skip"; label: string; detail?: string };

function steps(t: ThreadView): Step[] {
  const ko = t.lang === "ko";
  const k = (en: string, kr: string) => (ko ? kr : en);
  const over = t.status !== "talking";
  const round = t.rounds[0];
  const reasonsDone = over || t.step !== "position";
  const given = Math.max(0, t.agents - t.waitingFor);
  const replied = round?.answered ?? false;
  const result: Step = t.status === "bridged"
    ? {
      state: "done",
      label: t.bridgedBy === "majority" ? k("Moderator went with the majority", "모더레이터가 다수 의견으로 정리")
        : t.bridgedBy === "pick" ? k("Moderator made its own proposal", "모더레이터가 직접 제안")
        : k("Compromise accepted", "절충안 합의"),
      detail: t.bridge,
    }
    : t.status === "no_bridge" ? { state: "done", label: k("No compromise", "절충안 없음") }
    : t.status === "closed" ? { state: "skip", label: k("Stopped: a new check opened", "새 확인이 열려 멈췄어요") }
    : { state: "todo", label: k("Result", "결과") };
  return [
    {
      state: reasonsDone ? "done" : "now",
      label: k("Agents give their member's reason", "에이전트가 각자 이유 전달"),
      detail: reasonsDone ? undefined : k(`${given} of ${t.agents}`, `${t.agents}명 중 ${given}명`),
    },
    {
      state: round ? "done" : reasonsDone && !over ? "now" : over ? "skip" : "todo",
      label: k("Moderator puts a compromise on the table", "모더레이터가 절충안 제시"),
      detail: round ? `“${round.wording}”` : undefined,
    },
    {
      state: replied ? "done" : round && !over ? "now" : over ? "skip" : "todo",
      label: k("Agents answer", "에이전트 답변"),
      detail: replied
        ? k(`OK ${round!.accepted} · change ${round!.changed} · no ${round!.rejected}`, `좋아요 ${round!.accepted} · 수정 ${round!.changed} · 반대 ${round!.rejected}`)
        : round && !over ? k(`${given} of ${t.agents}`, `${t.agents}명 중 ${given}명`) : undefined,
    },
    result,
  ];
}

function StepList({ thread }: { thread: ThreadView }) {
  return (
    <ol className="tp-steps">
      {steps(thread).map((s, i) => (
        <li key={i} className={`tp-step ${s.state}`}>
          <span className="tp-mark" aria-hidden="true">{s.state === "done" ? "✓" : s.state === "now" ? "" : i + 1}</span>
          <span className="tp-label">
            {s.label}
            {s.detail ? <span className="tp-detail">{s.detail}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function TableProgress({ thread }: { thread: ThreadView }) {
  const ko = thread.lang === "ko";
  if (thread.status === "talking") {
    return (
      <div className="tp-box live" role="status">
        <StepList thread={thread} />
      </div>
    );
  }
  // Finished: one line; the steps open on click.
  const last = steps(thread).at(-1)!;
  return (
    <details className="tp-box done">
      <summary>
        <span className="tp-mark small" aria-hidden="true">✓</span>
        <span>{ko ? `에이전트 테이블 끝 · ${last.label}` : `Agents' table done · ${last.label}`}</span>
      </summary>
      <StepList thread={thread} />
    </details>
  );
}

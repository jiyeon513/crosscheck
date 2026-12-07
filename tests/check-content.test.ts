// What a check asks (docs/moderator-refine-plan.md 2-0): words in the chat that can be read two ways, two readings,
// and no check at all when nothing can be read two ways (the decision is recorded without one).
import { test } from "node:test";
import assert from "node:assert/strict";
import { useFixtureGenerator } from "../agents/llm";
import { detectDecision, type DetectDecisionInput } from "../agents/moderator";
import { checkProblems } from "../agents/critic";
import { Meeting } from "../agents/meeting";
import { enableFixtureModels, fixtureResponse } from "./mocks";
import type { ChatLine, DecisionDetection } from "../agents/protocol";

const chat = (...lines: [string, string][]): ChatLine[] => lines.map(([author, text]) => ({ author, text, kind: "user" }));
const group = chat(["하린", "그럼 모두가 제시어 10개씩 준비해 오는 걸로 할까?"], ["도윤", "좋아요 그렇게 해요"]);
const taken = { proposal_quote: "모두가 제시어 10개씩 준비해 오는 걸로 할까", uptake_quote: "좋아요 그렇게 해요" };

/** detectDecision with the model's answer fixed. */
async function detect(model: Record<string, unknown>, input: Partial<DetectDecisionInput> = {}): Promise<DecisionDetection> {
  useFixtureGenerator(() => ({ is_decision: true, decision: "모두가 제시어를 10개씩 준비한다.", reason: "test", ...taken, ...model }));
  try {
    return await detectDecision({ goal: "", group, trigger: "new_message", ...input });
  } finally {
    enableFixtureModels();
  }
}

test("words that can be read two ways give a check with two readings, not sure and why it is asked", async () => {
  const d = await detect({
    ambiguity_quote: "모두가", ambiguity: "누가", question: "'모두'는 누구를 말하나요?",
    options: ["기획하는 우리 3명", "게임 참가자 전원", "아직 잘 모르겠어요"], why_asked: "'모두'가 누구인지 다르게 읽힐 수 있어서 확인해요.",
  });
  assert.equal(d.record_only, false);
  assert.deepEqual(d.options, ["기획하는 우리 3명", "게임 참가자 전원", "아직 잘 모르겠어요"]);
  assert.equal(d.ambiguity_quote, "모두가");
  assert.equal(d.ambiguity_unverified, undefined);
  assert.match(d.why_asked ?? "", /모두/);
});

test("nothing that can be read two ways: no question, recorded without a check", async () => {
  const d = await detect({ ambiguity_quote: "", question: "", options: [] });
  assert.equal(d.is_decision, true);
  assert.equal(d.record_only, true);
  assert.equal(d.question, "");
  assert.deepEqual(d.options, []);
});

test("a generic question from the model on a new message also means nothing to ask", async () => {
  const d = await detect({ question: "이렇게 이해하셨나요?", options: ["네, 적힌 대로요", "다르게 이해했어요", "아직 잘 모르겠어요"] });
  assert.equal(d.record_only, true);
  assert.deepEqual(d.options, []);
});

test("when the members asked for a check, nothing to ask still gives the generic question in the chat's language", async () => {
  for (const input of [{ trigger: "host_request" as const }, { underDiscussion: "모두가 제시어를 준비한다." }]) {
    const d = await detect({ question: "", options: [] }, input);
    assert.equal(d.record_only, false);
    assert.equal(d.question, "이렇게 이해하셨나요?");
    assert.deepEqual(d.options, ["네, 적힌 대로요", "다르게 이해했어요", "아직 잘 모르겠어요"]);
  }
});

test("at most three readings, and one not-sure option in the chat's language", async () => {
  const d = await detect({
    ambiguity_quote: "모두가", question: "'모두'는 누구인가요?",
    options: ["우리 3명", "참가자 전원", "운영진", "손님", "Not sure yet"],
  });
  assert.deepEqual(d.options, ["우리 3명", "참가자 전원", "운영진", "아직 잘 모르겠어요"]);
});

test("words that are not in the chat still open the check, flagged for the critic", async () => {
  const d = await detect({ ambiguity_quote: "사진 전달 방식", question: "사진은 어떻게 주나요?", options: ["폴라로이드", "QR", "아직 잘 모르겠어요"] });
  assert.equal(d.record_only, false);
  assert.equal(d.ambiguity_unverified, true);
  assert.ok(checkProblems({ goal: "", group, trigger: "new_message" }, d).some((p) => /not in the chat/.test(p)));
  assert.deepEqual(checkProblems({ goal: "", group, trigger: "new_message" }, { ...d, record_only: true }), []);
});

test("in a meeting, a decision with nothing to ask goes into the decision log without a check", async () => {
  const m = new Meeting({ goal: "축제 준비", host: "지우", rules: { requireUptake: false } });
  m.join("민수");
  useFixtureGenerator((prompt, context) => prompt === "moderator/detect_decision" || prompt === "moderator/frame_check"
    ? { is_decision: true, decision: "지우가 내일 18시까지 학생회에 부스 신청서를 낸다.", reason: "test", question: "", options: [] }
    : fixtureResponse(prompt, context));
  try {
    await m.postGroupMessage("지우", "부스 신청서는 내가 내일 오후 6시까지 학생회에 낼게");
    assert.equal(m.check, null);
    assert.equal(m.decisions.length, 1);
    assert.equal(m.decisions[0].unchecked, true);
    assert.equal(m.decisions[0].checkId, undefined);
    const note = m.group.at(-1)?.note;
    assert.equal(note?.type, "decision_recorded");
    // Saying it again does not record it twice.
    await m.postGroupMessage("민수", "그래 그렇게 하자");
    assert.equal(m.decisions.length, 1);
  } finally {
    enableFixtureModels();
  }
});

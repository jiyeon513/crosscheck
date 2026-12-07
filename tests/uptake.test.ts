// 1-1 in docs/moderator-refine-plan.md: a proposal opens a check only after a different member takes it up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useFixtureGenerator } from "../agents/llm";
import { detectDecision, uptakeProblem } from "../agents/moderator";
import { enableFixtureModels } from "./mocks";
import type { ChatLine } from "../agents/protocol";

const chat = (...lines: [string, string][]): ChatLine[] => lines.map(([author, text]) => ({ author, text, kind: "user" }));

test("a proposal taken up by another member passes", () => {
  const group = chat(["Jieun", "엘레베이터 앞에 아이패드를 설치해서 누르게 해도 좋을 것 같아요"], ["JW", "버튼옆에 설치하면 좋을거같습니다"]);
  assert.equal(uptakeProblem(group, "아이패드를 설치해서 누르게", "버튼옆에 설치하면"), "");
});

test("a quote may differ in punctuation and spacing", () => {
  const group = chat(["Jieun", "아이패드를 설정해서 누르게 해도 좋을 것 같ㅇ아ㅛ"], ["gayeon", "투표합시다"]);
  assert.equal(uptakeProblem(group, "아이패드를 설정해서  누르게", "투표합시다."), "");
});

test("a member's own proposal or summary is held back", () => {
  const group = chat(["JW", "그럼 엘레베이터 먼저 정리하고"], ["JW", "언덕이랑 A/B관은 더 얘기해보는거로 할까요?"]);
  assert.match(uptakeProblem(group, "엘레베이터 먼저 정리하고", "더 얘기해보는거로 할까요?"), /same member/);
});

test("quotes that are not in the chat are held back", () => {
  const group = chat(["Minsu", "Let's go with a study app."], ["Jiwoo", "OK!"]);
  assert.match(uptakeProblem(group, "Let's go with a chatbot.", "OK!"), /no proposal/);
  assert.match(uptakeProblem(group, "Let's go with a study app.", "Sure, sounds right"), /no uptake/);
  assert.match(uptakeProblem(group, "", ""), /no proposal/);
});

test("an uptake from long ago does not settle a new message", () => {
  const group = chat(["Minsu", "Let's go with a study app."], ["Jiwoo", "Yes, the study app."],
    ["Taeho", "a"], ["Minsu", "b"], ["Jiwoo", "c"], ["Taeho", "d"]);
  assert.match(uptakeProblem(group, "Let's go with a study app.", "Yes, the study app."), /too far back/);
});

test("quoting someone in a reply does not make the replier the proposer", () => {
  const group = chat(["Taeho", "Wi-Fi counts could measure crowding."],
    ["Jiwoo", `(replying to Taeho: "Wi-Fi counts could measure crowding.") Yes, let's use them!`]);
  assert.equal(uptakeProblem(group, "Wi-Fi counts could measure crowding.", "Yes, let's use them!"), "");
});

test("an anonymous post cannot count as the second member", () => {
  const group = chat(["Minsu", "Let's go with a study app."], ["Anonymous", "Agreed, study app."]);
  assert.match(uptakeProblem(group, "Let's go with a study app.", "Agreed, study app."), /same member/);
});

test("detectDecision drops a decision without an uptake, but a host request needs none", async () => {
  useFixtureGenerator(() => ({
    is_decision: true, proposal_quote: "Let's go with a study app.", uptake_quote: "Let's go with a study app.",
    decision: "Make a study app.", ambiguity: "scope", question: "Which scope?", options: ["A", "B"], reason: "",
  }));
  try {
    const group = chat(["Minsu", "Let's go with a study app."]);
    const auto = await detectDecision({ goal: "g", group, trigger: "new_message" });
    assert.equal(auto.is_decision, false);
    assert.match(auto.held_back ?? "", /no uptake/);
    const asked = await detectDecision({ goal: "g", group, trigger: "host_request" });
    assert.equal(asked.is_decision, true);
    const oldRule = await detectDecision({ goal: "g", group, trigger: "new_message", requireUptake: false });
    assert.equal(oldRule.is_decision, true);
  } finally {
    enableFixtureModels();
  }
});

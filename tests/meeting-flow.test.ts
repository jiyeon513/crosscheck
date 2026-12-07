// Flow changes made in this repository's copy of the engine (agents/meeting.ts, agents/personal.ts).
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { useFixtureGenerator } from "../agents/llm";
import { Meeting } from "../agents/meeting";
import * as personal from "../agents/personal";
import { TEAM_QUESTION_NOTICE, type Card, type ShareSuggestionCard } from "../agents/protocol";
import { enableFixtureModels, fixtureResponse } from "./mocks";

enableFixtureModels();

async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(ok(), "timed out");
}

const cards = (m: Meeting, user: string): Card[] =>
  m.view(user).private.flatMap((item) => (item.type === "card" ? [item.card] : []));
const openCheckCard = (m: Meeting, user: string) =>
  cards(m, user).find((c) => c.kind === "understanding_check" && c.status === "open");

/** A member states a proposal in the team chat and the Moderator detects exactly that text. */
async function proposeInChat(m: Meeting, user: string, text: string) {
  useFixtureGenerator((prompt, context) => prompt === "moderator/detect_decision" || prompt === "moderator/frame_check"
    ? {
      is_decision: true, decision: text, ambiguity: "wording", ambiguity_quote: text, challenged: 0, reason: "test proposal",
      question: "What do you take this to mean?", options: ["Exactly as written", "Something broader", "Not sure yet"],
    }
    : fixtureResponse(prompt, context));
  try {
    await m.postGroupMessage(user, text);
  } finally {
    enableFixtureModels();
  }
}

function room(rules: ConstructorParameters<typeof Meeting>[0]["rules"] = {}) {
  // These tests are about what happens once a check opens, so one message may open it (the uptake rule has its own tests).
  const m = new Meeting({ goal: "Pick a project topic", host: "Minsu", rules: { requireUptake: false, ...rules } });
  m.join("Jiwoo");
  m.join("Taeho");
  return m;
}

test("a new decision replaces an open check that nobody has answered yet", async () => {
  const m = room();
  await m.postGroupMessage("Minsu", "Let's go with a study app.");
  const first = m.check!;
  assert.equal(first.status, "collecting");
  await m.postGroupMessage("Jiwoo", "Actually, let's go with crowding prediction for the library.");
  assert.equal(first.status, "cancelled");
  assert.equal(m.check!.version, 2);
  assert.match(m.group.at(-1)!.text, /^Replacing the earlier check\. Agreement check \(version 2\)/);
});

test("a different version settled while most members answered replaces the check; old answers count for nothing", async () => {
  const m = room();
  await m.postGroupMessage("Minsu", "Let's go with a study app.");
  const check = m.check!;
  await m.answerCheck("Minsu", check.id, "Yes, as stated", true);
  await m.answerCheck("Jiwoo", check.id, "Yes, as stated", true);
  await m.postGroupMessage("Taeho", "Let's go with crowding prediction instead.");
  assert.equal(check.status, "cancelled");
  assert.equal(m.check!.version, 2);
  assert.match(m.check!.decision, /crowding prediction/);
  assert.deepEqual(Object.keys(m.check!.answers), []);
  await assert.rejects(m.answerCheck("Taeho", check.id, "Yes, as stated", true));
  assert.equal(m.decisions.length, 0);
});

test("a message written while a check is still opening is not lost", async () => {
  enableFixtureModels({ "personal/suggest_check_answer": 40 });
  try {
    const m = room();
    const opening = m.postGroupMessage("Minsu", "Let's go with a Friday deadline for the draft.");
    await until(() => m.check?.status === "collecting");
    // The agents are still preparing their suggested answers when Taeho writes.
    await m.postGroupMessage("Taeho", "Could we push it to Saturday morning instead?");
    await opening;
    assert.equal(m.check!.status, "cancelled");
    assert.equal(m.group.at(-1)!.note?.type, "check_closed");
  } finally {
    enableFixtureModels();
  }
});

test("a message being read when a proposal opens a check is read again against that check", async () => {
  enableFixtureModels({ "moderator/detect_decision": 30 });
  try {
    const m = room();
    await m.postGroupMessage("Minsu", "Let's go with a Thursday deadline for the draft.");
    const first = m.check!;
    // Minsu (host) revises the proposal; while it is framed, Taeho asks to change it in the chat.
    const revision = m.reviseCheck("Minsu", first.id, "Submit the draft on Friday");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const change = m.postGroupMessage("Taeho", "Could we push it to Saturday morning instead?");
    await Promise.all([revision, change]);
    assert.equal(first.status, "cancelled");
    assert.equal(m.check!.version, 2);
    assert.equal(m.check!.status, "cancelled");
    assert.match(m.group.at(-1)!.text, /stopped collecting answers/);
  } finally {
    enableFixtureModels();
  }
});

test("a request to change the open proposal puts it on hold; going back to it needs everyone again", async () => {
  const m = room();
  await m.postGroupMessage("Minsu", "Let's go with a Friday deadline for the draft.");
  const friday = m.check!;
  await m.answerCheck("Minsu", friday.id, "Yes, as stated", true);
  await m.answerCheck("Jiwoo", friday.id, "Yes, as stated", true);

  // Taeho has not answered yet and asks to move it. The check closes without a result.
  await m.postGroupMessage("Taeho", "Could we push it to Saturday morning instead?");
  assert.equal(friday.status, "cancelled");
  assert.equal(m.group.at(-1)!.note?.type, "check_closed");
  assert.match(m.group.at(-1)!.text, /stopped collecting answers/);
  assert.deepEqual(m.view("Minsu").discussing, { decision: friday.decision, status: "open" });
  assert.equal(cards(m, "Taeho").find((c) => c.kind === "understanding_check")!.status, "closed");
  // The two earlier answers can never complete the old version.
  await assert.rejects(m.answerCheck("Taeho", friday.id, "Yes, as stated", true));
  assert.equal(m.decisions.length, 0);

  // The team keeps Friday after all: the same wording is checked again, as version 2.
  await m.postGroupMessage("Minsu", "Let's go with a Friday deadline for the draft.");
  const again = m.check!;
  assert.equal(again.version, 2);
  assert.equal(again.status, "collecting");
  assert.equal(m.decisions.length, 0);
  for (const user of ["Minsu", "Jiwoo", "Taeho"]) await m.answerCheck(user, again.id, "Yes, as stated", true);
  assert.equal(again.status, "aligned");
  assert.equal(m.decisions.length, 1);
  assert.equal(m.view("Minsu").discussing, null);
});

test("Check agreement now with nothing to check says so", async () => {
  const m = room();
  await m.startCheck("Jiwoo");
  assert.equal(m.check, null);
  assert.equal(m.group.at(-1)?.note?.type, "no_proposal");
});

test("a public amendment after two approvals requires three fresh approvals of the revised wording", async () => {
  const m = room();
  const original = "Publish the visitor guide";
  const revision = "in print only";
  const full = original + " " + revision;
  await proposeInChat(m, "Minsu", original);
  const first = m.check!;
  for (const user of ["Minsu", "Jiwoo"]) await m.answerCheck(user, first.id, "Yes", true);
  assert.equal(m.view("Taeho").agreement?.approvedCount, 2);

  useFixtureGenerator((prompt) => prompt === "moderator/detect_decision" || prompt === "moderator/frame_check"
    ? { is_decision: true, decision: full, revision_quote: revision, options: ["Yes", "No"] }
    : { suggested_option: null, why: "Please choose your reading.", evidence: [] });
  try {
    // A quote from someone else's post, even if the model cites it, cannot authorize a revision.
    await m.postGroupMessage("Taeho", "What do you mean?", { quote: { author: "Minsu", text: revision } });
    assert.equal(m.check, first);
    await m.postGroupMessage("Minsu", "Let's publish it in print only.");
    assert.equal(first.status, "cancelled");
    const next = m.check!;
    assert.equal(next.version, 2);
    assert.notEqual(next.id, first.id);
    assert.equal(next.decision, full);
    await m.postGroupMessage("Minsu", "Yes, in print only.");
    assert.equal(m.check, next);
  } finally {
    enableFixtureModels();
  }

  const next = m.check!;
  await assert.rejects(m.answerCheck("Taeho", first.id, "Yes", true), /closed/);
  for (const user of m.participants) {
    assert.equal(cards(m, user).find(c => c.checkId === first.id)?.status, "closed");
    const fresh = openCheckCard(m, user);
    assert.ok(fresh?.kind === "understanding_check");
    assert.equal(fresh.checkId, next.id);
    assert.equal(fresh.answer, undefined);
    assert.equal(fresh.approved, undefined);
  }
  for (const [count, user] of m.participants.entries()) {
    const view = m.view(user);
    assert.equal(view.agreement?.answered, count);
    assert.equal(view.agreement.approvedCount, count);
    assert.equal(view.decisions.length, 0);
    await m.answerCheck(user, next.id, "Yes", true);
  }
  assert.equal(next.status, "aligned");
  assert.equal(m.view("Taeho").agreement?.approvedCount, 3);
  assert.deepEqual(m.decisions.map(r => [r.checkId, r.version, r.statement]), [[next.id, 2, full]]);
});

test("a mismatch closes the check, explains the next step, and the next decision opens a new version", async () => {
  const m = room();
  await m.postGroupMessage("Minsu", "Let's go with crowding prediction for the campus.");
  const check = m.check!;
  await m.answerCheck("Minsu", check.id, "The whole campus", true);
  await m.answerCheck("Jiwoo", check.id, "Library and cafeteria only", true);
  await m.answerCheck("Taeho", check.id, "Library and cafeteria only", true);
  assert.equal(check.status, "mismatch");
  const note = m.group.at(-1)!;
  assert.match(note.text, /^Agreement 2\/3\./);
  assert.match(note.text, /say it in the chat and I will check it again/);
  assert.equal(cards(m, "Jiwoo").find((c) => c.kind === "understanding_check")!.status, "closed");

  await m.postGroupMessage("Taeho", "OK, let's go with the library and cafeteria only.");
  assert.equal(m.check!.version, 2);
  for (const user of ["Minsu", "Jiwoo", "Taeho"]) {
    assert.ok(openCheckCard(m, user));
    await m.answerCheck(user, m.check!.id, "Library and cafeteria only", true);
  }
  assert.equal(m.check!.status, "aligned");
  assert.equal(m.decisions.length, 1);
  assert.equal(m.stage, "ideation");
});

test("re-confirming an agreed decision does not open another check", async () => {
  const m = room();
  await proposeInChat(m, "Jiwoo", "Send the consent forms by Friday");
  for (const user of ["Minsu", "Jiwoo", "Taeho"]) await m.answerCheck(user, m.check!.id, "Yes, as stated", true);
  assert.equal(m.decisions.length, 1);
  const agreed = m.check;
  await proposeInChat(m, "Taeho", "Send the consent forms by Friday");
  assert.equal(m.check, agreed);
  assert.equal(m.decisions.length, 1);
});

test("any member can close a check; its cards stay, marked closed", async () => {
  const m = room();
  await proposeInChat(m, "Taeho", "Meet every Monday at 7 pm");
  m.cancelCheck("Taeho", m.check!.id);
  assert.equal(m.check!.status, "cancelled");
  assert.equal(openCheckCard(m, "Jiwoo"), undefined);
  assert.equal(m.group.at(-1)?.note?.type, "check_closed");
});

test("any member can compare the answers so far once two have answered", async () => {
  const m = room();
  await proposeInChat(m, "Taeho", "Meet every Monday at 7 pm");
  const id = m.check!.id;
  await m.answerCheck("Taeho", id, "Exactly as written", true);
  await assert.rejects(m.compareNow("Jiwoo"), /two answers/);
  await m.answerCheck("Jiwoo", id, "Exactly as written", true);
  await m.compareNow("Jiwoo");
  assert.notEqual(m.check!.status, "collecting");
});

test("a revised proposal gets a real question with several readings", async () => {
  const m = room();
  await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
  await m.reviseCheck("Minsu", m.check!.id, "Predict crowding in the library and cafeteria only.");
  assert.equal(m.check!.version, 2);
  assert.ok(m.check!.options.length >= 2);
});

test("agents read quoted replies, and suggestion cards pause while a check collects answers", async () => {
  const seen: string[] = [];
  useFixtureGenerator(async (prompt, context) => {
    if (prompt === "moderator/detect_decision") {
      const c = context as { group: { text: string }[] };
      seen.push(c.group.at(-1)!.text);
      return { is_decision: /let's go/i.test(c.group.at(-1)!.text), decision: "Go", ambiguity: "", question: "Q?", options: ["A", "B"], reason: "" };
    }
    if (prompt === "moderator/frame_check") return { question: "Q?", options: ["A", "B"] };
    if (prompt === "personal/react") {
      seen.push("react");
      return { kind: "none", nudge: "", draft: "", evidence: [] };
    }
    if (prompt === "personal/chat") return { reply: "ok", share_draft: null, concern: null };
    return { suggested_option: null, why: "Why?", evidence: [] };
  });
  try {
    const m = room();
    await m.sendPrivateMessage("Jiwoo", "I like libraries.");
    await m.postGroupMessage("Taeho", "Sure", { quote: { author: "Minsu", text: "Library first?" } });
    assert.ok(seen.some((text) => text.includes('(replying to Minsu: "Library first?") Sure')));
    assert.ok(seen.includes("react"));
    await m.postGroupMessage("Minsu", "Let's go with the library.");
    assert.equal(m.check?.status, "collecting");
    seen.length = 0;
    await m.postGroupMessage("Taeho", "Great, the library sounds fun.");
    assert.equal(seen.filter((x) => x === "react").length, 0);
  } finally {
    enableFixtureModels();
  }
});

test("a reply with both a concern and a draft keeps the concern instead of failing", async () => {
  const result = await personal.chat(
    { user: "Min", goal: "g", group: [], privateHistory: [], stage: "agreement", message: "This worries me." },
    undefined,
    async () => ({ reply: "Let's raise it.", share_draft: "Could we narrow it?", concern: { label: "scope", draft: "Too big?" } }),
  );
  assert.deepEqual(result.concern, { label: "scope", draft: "Too big?" });
  assert.equal(result.share_draft, null);
});

test("any member, not only the host, can ask about an angle or ask for an agreement check", async () => {
  const m = room();
  await m.sendPrivateMessage("Taeho", "Wi-Fi access counts are public data.");
  await m.requestAngle("Jiwoo", "using real campus data", "find_contribution");
  assert.ok(cards(m, "Taeho").some((c) => c.kind === "share_suggestion" && c.source === "missing_angle"));
  await m.postGroupMessage("Taeho", "How about a study app?");
  await m.startCheck("Jiwoo");
  assert.equal(m.check?.status, "collecting");
});

test("a team invitation relays its original message privately, once per relevant idea", async () => {
  const m = room();
  const idea = "Wi-Fi access counts are public data.";
  await m.sendPrivateMessage("Taeho", idea);
  await m.sendPrivateMessage("Jiwoo", "I like drawing logos.");
  const question = "What other campus data could we use?";
  // Another teammate can keep typing while the Moderator classifies the question.
  await Promise.all([
    m.postGroupMessage("Minsu", question),
    m.postGroupMessage("Jiwoo", "Give me a second to think."),
  ]);
  const relay = m.trace.filter(e => e.type === "mod_to_agents" && e.data.type === "angle_query");
  assert.deepEqual(relay.map(e => e.data), [{ type: "angle_query", angle: question, intent: "find_contribution" }]);
  assert.equal(m.trace.some(e => e.type === "agent_to_mod" && e.data.type === "angle_reply"), false);
  const suggestions = cards(m, "Taeho").filter(c => c.kind === "share_suggestion" && c.source === "group_question");
  assert.equal(suggestions.length, 1);
  const card = suggestions[0];
  assert.ok(card.kind === "share_suggestion");
  assert.deepEqual(card.relayedQuestion, { author: "Minsu", text: question });
  const evidence = m.view("Taeho").private.find(item => item.type === "user" && item.text === idea);
  assert.deepEqual(card.evidenceIds, [evidence!.id]);
  assert.deepEqual(m.group.filter(line => line.kind === "user").map(line => line.text), [question, "Give me a second to think."]);
  const receipts = m.group.filter(line => line.kind === "moderator").map(({ id, at, ...line }) => line);
  assert.deepEqual(receipts, [{ author: "Moderator", kind: "moderator", note: { type: "angle_requested" },
    text: TEAM_QUESTION_NOTICE, quote: { author: "Minsu", text: question } }]);
  for (const user of ["Minsu", "Jiwoo"]) {
    assert.equal(cards(m, user).some(c => c.kind === "share_suggestion" && c.source === "group_question"), false);
    assert.ok(!JSON.stringify(m.view(user)).includes(idea));
  }
  await m.postGroupMessage("Minsu", question);
  assert.equal(cards(m, "Taeho").filter(c => c.kind === "share_suggestion" && c.source === "group_question").length, 1);
});

test("different ideas in one private note get separate cards, but a reworded idea stays quiet", async () => {
  const meeting = room();
  const wait = "show the usual wait time";
  const seats = "show how many seats are empty";
  const waitDraft = "Could the menu show typical waiting times?";
  const seatDraft = "Could we show available seats at each cafeteria?";
  await meeting.sendPrivateMessage("Taeho", `We could ${wait}. We could also ${seats}.`);
  const note = meeting.view("Taeho").private.find(item => item.type === "user")!;
  const suggestions = () => cards(meeting, "Taeho").filter((c): c is ShareSuggestionCard => c.kind === "share_suggestion" && c.source !== "chat");
  let quote = wait;
  let draft = waitDraft;
  useFixtureGenerator((prompt, context) => {
    if (prompt === "personal/react" || prompt === "personal/angle_reply") {
      return { kind: "grounded", nudge: "You mentioned something relevant.", draft, evidence: [{ id: note.id, quote }] };
    }
    return fixtureResponse(prompt, context);
  });
  try {
    await meeting.postGroupMessage("Minsu", "We have space beside the cafeteria menus.");
    const [first] = suggestions();
    assert.equal(first?.source, "react");
    meeting.dismissCard("Taeho", first.id);

    quote = seats;
    draft = seatDraft;
    await meeting.requestAngle("Minsu", "Finding a place to sit", "find_contribution");
    assert.deepEqual(suggestions().map(c => c.draft), [waitDraft, seatDraft]);

    quote = wait + ".";
    draft = "Let's display how long lunch service normally takes.";
    await meeting.requestAngle("Minsu", "Predicting queues", "find_contribution");
    assert.deepEqual(suggestions().map(c => c.draft), [waitDraft, seatDraft]);
    for (const user of ["Minsu", "Jiwoo"]) {
      const view = JSON.stringify(meeting.view(user));
      assert.ok(!view.includes(waitDraft) && !view.includes(seatDraft) && !view.includes(note.id));
    }
  } finally {
    enableFixtureModels();
  }
});

test("a lead-in to a pitch and a question appearing only in a quoted reply cannot trigger a relay", async () => {
  const m = room();
  let citation = "We need an idea.";
  useFixtureGenerator(() => ({ is_decision: false, invitation_quote: citation }));
  try {
    await m.postGroupMessage("Minsu", "We need an idea. What about a night at the gallery?");
    citation = "Where else should we look?";
    await m.postGroupMessage("Minsu", "I will think about it.", {
      quote: { author: "Jiwoo", text: citation },
    });
    assert.equal(m.trace.some(e => e.data.type === "angle_query"), false);
  } finally {
    enableFixtureModels();
  }
});

test("the team sees a delivery receipt even when nobody has relevant private notes; open checks take precedence", async () => {
  const m = room();
  const question = "What other campus data could we use?";
  await m.postGroupMessage("Jiwoo", question);
  assert.equal(m.group.length, 2);
  const { id, at, ...receipt } = m.group[1];
  assert.deepEqual(receipt, { author: "Moderator", kind: "moderator", note: { type: "angle_requested" },
    text: TEAM_QUESTION_NOTICE, quote: { author: "Jiwoo", text: question } });
  assert.ok(m.participants.every(user => cards(m, user).length === 0));
  assert.equal(m.trace.filter(e => e.data.type === "angle_query").length, 1);
  assert.equal(m.trace.filter(e => e.data.prompt === "personal/react").length, 0);
  await proposeInChat(m, "Minsu", "Start with the campus library.");
  await m.postGroupMessage("Jiwoo", question);
  assert.equal(m.trace.filter(e => e.data.type === "angle_query").length, 1);
});

test("Ask immediately posts the same public receipt whether or not a private card is offered", async () => {
  const question = "How could we use real campus data?";
  for (const hasIdea of [false, true]) {
    const m = room();
    if (hasIdea) await m.sendPrivateMessage("Taeho", "Wi-Fi access counts are public data.");
    const asking = m.requestAngle("Jiwoo", question, "find_contribution");
    assert.equal(m.group.length, 1);
    await asking;

    for (const user of m.participants) {
      const publicLines = m.view(user).group.map(({ id, at, ...message }) => message);
      assert.deepEqual(publicLines, [{
        author: "Moderator", kind: "moderator", text: `I asked everyone’s Personal Agent about “${question}”`,
        note: { type: "angle_requested" },
      }]);
      const offered = cards(m, user).some(c => c.kind === "share_suggestion" && c.source === "missing_angle");
      assert.equal(offered, hasIdea && user === "Taeho");
    }
  }
});

test("an Ask receipt does not interrupt detection of a team decision", async () => {
  const m = room();
  const deciding = m.postGroupMessage("Minsu", "Let's go with a study app.");
  await m.requestAngle("Jiwoo", "Who can test it?", "find_contribution");
  await deciding;
  assert.equal(m.check?.status, "collecting");
  assert.match(m.check!.decision, /study app/);
});

test("the reply follows the member's language; a draft follows the group chat's language", async () => {
  const seen: unknown[] = [];
  const capture: personal.Generate = async (_prompt, context) => {
    const { reply_language: reply, draft_language: draft } = context as { reply_language: string; draft_language: string };
    seen.push([reply, draft]);
    return {
      reply: reply === "Korean" ? "좋아요, 같이 생각해 봐요." : "Sure, let's think it through.",
      share_draft: draft === "Korean" ? "금요일까지 초안을 마칠까요?" : "Shall we finish the draft by Friday?",
      concern: null,
    };
  };
  const english = [{ id: "g1", author: "Ana", kind: "user" as const, text: "When should we finish the draft?" }];
  const base = { user: "Min", goal: "g", privateHistory: [], stage: "ideation" as const };
  await personal.chat({ ...base, group: [], message: "What should I bring?" }, undefined, capture);
  // A Korean member in an English-speaking team: the reply is Korean, the draft for the team is English.
  const res = await personal.chat({ ...base, group: english, message: "금요일까지 하자고 해볼까?" }, undefined, capture);
  assert.deepEqual(seen, [["English", "English"], ["Korean", "English"]]);
  assert.match(res.reply, /좋아요/);
  assert.equal(res.share_draft, "Shall we finish the draft by Friday?");
});

test("a reply in the wrong language is asked for once more", async () => {
  let calls = 0;
  const drifting: personal.Generate = async () => {
    calls++;
    return { reply: calls === 1 ? "Sure, bring the slides." : "슬라이드를 가져오면 좋아요.", share_draft: null, concern: null };
  };
  const res = await personal.chat(
    { user: "Min", goal: "g", group: [], privateHistory: [], stage: "ideation", message: "뭘 준비하면 좋을까?" }, undefined, drifting,
  );
  assert.equal(calls, 2);
  assert.match(res.reply, /슬라이드/);
  assert.equal(personal.isInLanguage("지연 said Friday works for the team.", "English"), true);
  assert.equal(personal.isInLanguage("Friday로 하면 좋겠어요, 다들 괜찮죠?", "Korean"), true);
});

test("a language correction replaces only the member's old draft and still requires explicit sharing", async () => {
  const m = room();
  await m.postGroupMessage("Minsu", "We are almost ready for the demo.");
  const words = "우리 화이팅해보자!";
  const english = "Let's do our best!";
  useFixtureGenerator((prompt, context) => {
    if (prompt !== "personal/chat") return fixtureResponse(prompt, context);
    const { current_draft, message } = context as { current_draft: string | null; message: string };
    if (message.includes("한국어로")) {
      assert.equal(current_draft, english);
      return { reply_mode: "verbatim_draft", reply: words, share_draft: null, concern: null, revises_current_draft: true };
    }
    return { reply_mode: "conversation", reply: "공유 초안이에요.", share_draft: english, concern: null };
  });
  try {
    // Recreate a card already made by the prior release.
    await m.sendPrivateMessage("Taeho", `${words} 를 익명으로 보내고 싶어`);
    await m.sendPrivateMessage("Taeho", "아니 한국어로 보내고 싶다니까?");
    const drafts = cards(m, "Taeho").filter(c => c.kind === "share_suggestion");
    assert.deepEqual(drafts.map(c => [c.draft, c.status]), [[english, "superseded"], [words, "open"]]);
    assert.ok(!JSON.stringify(m.view("Minsu")).includes(words));
    await assert.rejects(m.shareCard("Taeho", drafts[0].id, english), /not open/);
    await m.shareCard("Taeho", drafts[1].id, words, "anonymous");
    assert.deepEqual(m.group.filter(l => l.text === words).map(l => l.author), ["Anonymous"]);
  } finally {
    enableFixtureModels();
  }
});

test("translating a selected message stays private; a requested English draft can be edited before sharing", async () => {
  const m = room();
  const source = "금요일에는 식당이 두 시에 문을 닫아요.";
  const translation = "The cafeteria closes at two on Fridays.";
  const edited = "On Fridays the cafeteria closes at 2 p.m.";
  await m.postGroupMessage("Minsu", source);
  const messageId = m.group.find(line => line.text === source)!.id;
  useFixtureGenerator((prompt, context) => {
    if (prompt !== "personal/chat") return fixtureResponse(prompt, context);
    const { message, reference } = context as { message: string; reference: { text: string } };
    assert.equal(reference.text, source);
    return {
      reply_mode: message.includes("공유") ? "translation_draft" : "translation", reply: translation,
      share_draft: "Unrequested alternate wording", concern: null,
    };
  });
  try {
    await m.sendPrivateMessage("Taeho", "이 메시지 영어로 번역해줘.", { groupMessageId: messageId });
    assert.ok(m.view("Taeho").private.some(i => i.type === "agent" && i.text === translation));
    assert.equal(cards(m, "Taeho").length, 0);
    await m.sendPrivateMessage("Taeho", "팀에 공유할 영어 초안으로 번역해줘.", { groupMessageId: messageId });
    const [draft] = cards(m, "Taeho");
    assert.ok(draft?.kind === "share_suggestion");
    assert.equal(draft.draft, translation);
    assert.ok(!JSON.stringify(m.view("Jiwoo")).includes(translation));
    await m.shareCard("Taeho", draft.id, edited, "anonymous");
    assert.ok(m.group.some(line => line.author === "Anonymous" && line.text === edited));
    assert.ok(!m.group.some(line => line.text === translation));
  } finally {
    enableFixtureModels();
  }
});

/** Scripted Moderator for the revisit tests: decisions, challenges and comparisons by keyword. */
function revisitModels(seenUnderDiscussion: (string | null)[]) {
  useFixtureGenerator(async (prompt, context) => {
    const c = context as {
      group?: { text: string }[]; underDiscussion?: string | null; agreed?: string[]; labels?: string[];
    };
    switch (prompt) {
      case "moderator/detect_decision": {
        const newest = c.group?.at(-1)?.text ?? "";
        seenUnderDiscussion.push(c.underDiscussion ?? null);
        const decide = (decision: string) => ({
          is_decision: true, decision, ambiguity: "scope", question: "Which places?",
          options: ["Library only", "Library and cafeteria"], challenged: 0, reason: "",
        });
        if (/let's go with crowding/i.test(newest)) return decide("Predict crowding in the library and cafeteria");
        if (/just the library/i.test(newest)) return decide("Predict crowding in the library only");
        if (/not sure the cafeteria/i.test(newest)) {
          return { is_decision: false, decision: "", ambiguity: "", question: "", options: [], challenged: 1, reason: "" };
        }
        return { is_decision: false, decision: "", ambiguity: "", question: "", options: [], challenged: 0, reason: "" };
      }
      case "moderator/frame_check":
        return { ambiguity: "scope", question: "Which places?", options: ["Library only", "Library and cafeteria"] };
      case "moderator/compare_understanding": {
        const labels = c.labels ?? [];
        const same = labels.every((label) => label === labels[0]);
        return {
          groups: same ? [labels.map((_, i) => i + 1)] : labels.map((_, i) => [i + 1]),
          aligned: same, final_statement: "", anonymous_question: same ? "" : "Which places do we mean?", reason: "",
        };
      }
      case "personal/chat":
        return { reply: "ok", share_draft: null, concern: null };
      case "personal/suggest_check_answer":
        return { suggested_option: null, why: "Which reading is yours?", evidence: [] };
      default:
        return { kind: "none", nudge: "", draft: "", evidence: [] };
    }
  });
}

async function answerAll(m: Meeting, label: string) {
  for (const user of ["Minsu", "Jiwoo", "Taeho"]) await m.answerCheck(user, m.check!.id, label, true);
}

test("after a split check, follow-up messages are read as about that decision and open its next version", async () => {
  const seen: (string | null)[] = [];
  revisitModels(seen);
  try {
    const m = room();
    await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
    await m.answerCheck("Minsu", m.check!.id, "Library and cafeteria", true);
    await m.answerCheck("Jiwoo", m.check!.id, "Library only", true);
    await m.answerCheck("Taeho", m.check!.id, "Library only", true);
    assert.equal(m.check!.status, "mismatch");
    assert.deepEqual(m.view("Jiwoo").discussing, { decision: "Predict crowding in the library and cafeteria", status: "open" });
    seen.length = 0;
    await m.postGroupMessage("Taeho", "OK, just the library then.");
    assert.equal(seen[0], "Predict crowding in the library and cafeteria"); // the Moderator knew what was being discussed
    assert.equal(m.check!.version, 2);
    assert.equal(m.check!.decision, "Predict crowding in the library only");
    assert.equal(m.view("Jiwoo").discussing, null);
  } finally {
    enableFixtureModels();
  }
});

test("when someone questions an agreed decision, the Moderator asks the team first; a new agreed version replaces it", async () => {
  revisitModels([]);
  try {
    const m = room();
    await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
    await answerAll(m, "Library and cafeteria");
    const agreed = m.decisions[0];
    assert.ok(agreed);

    await m.postGroupMessage("Taeho", "Actually, I'm not sure the cafeteria data is available.");
    const ask = m.group.at(-1)!;
    assert.equal(ask.note?.type, "reopen_prompt");
    assert.ok(!ask.text.includes("Taeho")); // nobody is named
    assert.equal(m.check!.status, "aligned"); // nothing reopened yet
    assert.deepEqual(m.view("Minsu").discussing, { decision: agreed.statement, status: "asking", recordId: agreed.id });

    m.answerRevisit("Jiwoo", agreed.id, true);
    assert.equal(m.view("Minsu").discussing?.status, "open");
    assert.throws(() => m.answerRevisit("Minsu", agreed.id, false), /already answered/);

    await m.postGroupMessage("Minsu", "Fine, just the library then.");
    assert.equal(m.check!.replaces, agreed.id);
    assert.match(m.group.at(-1)!.text, /New version of an agreed decision/);
    await answerAll(m, "Library only");
    const replacement = m.decisions[1];
    assert.equal(replacement.replaces, agreed.id);
    assert.equal(agreed.replacedBy, replacement.id);
    assert.match(m.group.at(-1)!.text, /This replaces the earlier decision\.$/);
  } finally {
    enableFixtureModels();
  }
});

test("if the team keeps an agreed decision, the Moderator does not ask again right away", async () => {
  revisitModels([]);
  try {
    const m = room();
    await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
    await answerAll(m, "Library and cafeteria");
    await m.postGroupMessage("Taeho", "Hmm, not sure the cafeteria works.");
    m.answerRevisit("Minsu", m.decisions[0].id, false);
    assert.match(m.group.at(-1)!.text, /stays as agreed/);
    assert.equal(m.view("Minsu").discussing, null);
    const before = m.group.length;
    await m.postGroupMessage("Taeho", "Still not sure the cafeteria works, though.");
    assert.equal(m.group.length, before + 1); // only Taeho's message, no new question
    assert.equal(m.decisions[0].replacedBy, undefined);
  } finally {
    enableFixtureModels();
  }
});

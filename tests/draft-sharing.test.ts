import assert from "node:assert/strict";
import { test } from "node:test";
import { Meeting } from "../agents/meeting";
import { chat, react } from "../agents/personal";
import { useFixtureGenerator } from "../agents/llm";
import type { PrivateTurn, ShareSuggestionCard } from "../agents/protocol";
import { fixtureResponse } from "./mocks";

test("a Korean idea has one private English draft across chat and repeated angle checks; only the confirmed edit is posted once", async () => {
  const meeting = new Meeting({ goal: "Plan the lunch study", host: "Jia" });
  meeting.join("Taeho");
  const idea = "점심에 학식당 줄을 직접 세어 보자.";
  const draft = "Could we count the lunch line ourselves?";
  const final = "How about counting the lunch line at noon on Friday?";
  const drafts = (name: string) => meeting.view(name).private.flatMap(item =>
    item.type === "card" && item.card.kind === "share_suggestion" ? [item.card] : []);
  let recalls = 0;
  useFixtureGenerator((prompt, context) => {
    const input = context as { message_id: string; privateHistory: PrivateTurn[]; draft_language: string; reply_language: string };
    if (prompt === "personal/chat") {
      assert.equal(input.reply_language, "Korean");
      assert.equal(input.draft_language, "English");
      return { reply_mode: "conversation", reply: "직접 세는 아이디어를 팀에 이렇게 물어볼 수 있어.", share_draft: draft,
        concern: null, draft_evidence: [{ id: input.message_id, quote: "학식당 줄을 직접 세어 보자" }] };
    }
    if (prompt === "personal/angle_reply" && input.privateHistory.some(t => t.text === idea)) {
      const note = input.privateHistory.find(t => t.text === idea)!;
      const quotes = ["점심에 학식당 줄을 직접", "줄을 직접 세어 보자"];
      const paraphrases = ["What if we measured the queue in person at lunch?", "We could tally students waiting for lunch."];
      const i = recalls++ % quotes.length;
      return { kind: "grounded", nudge: "직접 세겠다는 생각과 연결돼.", draft: paraphrases[i], evidence: [{ id: note.id, quote: quotes[i] }] };
    }
    return fixtureResponse(prompt, context);
  });
  await meeting.postGroupMessage("Jia", "What should we measure at lunch?");
  await meeting.sendPrivateMessage("Taeho", idea);
  await Promise.all(["Counting students", "Measuring queues"].map(angle => meeting.requestAngle("Jia", angle, "find_contribution")));
  assert.ok(recalls >= 2);
  assert.equal(drafts("Taeho").length, 1);
  const card: ShareSuggestionCard = drafts("Taeho")[0];
  assert.equal(card.draft, draft);
  assert.equal(drafts("Jia").length, 0);
  const peer = JSON.stringify(meeting.view("Jia"));
  assert.ok(!peer.includes(idea) && !peer.includes(draft) && !peer.includes(card.id));
  await assert.rejects(meeting.shareCard("Jia", card.id, final));
  await assert.rejects(meeting.shareCard("Taeho", card.id, " "));
  await Promise.all([meeting.shareCard("Taeho", card.id, final), meeting.shareCard("Taeho", card.id, final)]);
  await assert.rejects(meeting.shareCard("Taeho", card.id, "A different edit."));
  assert.deepEqual(meeting.view("Jia").group.filter(m => m.author === "Taeho").map(m => m.text), [final]);
  assert.equal(drafts("Taeho")[0].status, "shared");
  assert.deepEqual(drafts("Taeho")[0].shared, { text: final, mode: "named" });
});

test("an English version of an open Korean draft reuses the card; an anonymous share exposes just the confirmed text", async () => {
  const m = new Meeting({ goal: "Study lunch lines", host: "Jia" });
  m.join("Taeho");
  const idea = "줄 선 사람을 직접 세어 보자.";
  const english = "How about counting the people in line?";
  useFixtureGenerator((prompt, ctx) => {
    if (prompt !== "personal/chat") return fixtureResponse(prompt, ctx);
    const input = ctx as { message_id: string; privateHistory: PrivateTurn[] };
    const note = input.privateHistory.find(t => t.role === "user");
    return { reply_mode: note ? "translation_draft" : "conversation", reply: note ? english : "이렇게 말해보면 어때?",
      share_draft: note ? null : idea, concern: null, draft_evidence: [{ id: note?.id ?? input.message_id, quote: idea }] };
  });
  const drafts = () => m.view("Taeho").private.flatMap(i => i.type === "card" && i.card.kind === "share_suggestion" ? [i.card] : []);
  await m.sendPrivateMessage("Taeho", idea);
  const originalId = drafts()[0].id;
  await m.sendPrivateMessage("Taeho", "영어로 바꿔서 팀에 보낼 초안으로 써줘.");
  assert.deepEqual(drafts().map(c => [c.id, c.draft]), [[originalId, english]]);
  const edited = "We could count the line during lunch.";
  await m.shareCard("Taeho", originalId, edited, "anonymous");
  await m.shareCard("Taeho", originalId, edited, "anonymous");
  const publicPosts = m.view("Jia").group.filter(x => x.kind === "user");
  assert.deepEqual(publicPosts.map(x => [x.author, x.text]), [["Anonymous", edited]]);
  assert.ok(!JSON.stringify(publicPosts).includes("Taeho"));
});

test("a long draft is retried while the private reply can be longer; a translation can keep its full meaning privately", async () => {
  const long = "We could count at noon. We could try Friday. Then we could compare both lines.";
  const brief = "Could we compare both lunch lines at noon this Friday?";
  const message = "점심 줄을 비교하는 아이디어를 팀에 보낼 초안으로 써줘.";
  const input = { user: "Min", goal: "Lunch study", privateHistory: [], message,
    group: [{ author: "Jia", text: "When should we count?", kind: "user" as const }], stage: "ideation" as const };
  let attempts = 0;
  const result = await chat(input, undefined, async (_, context) => {
    if (attempts++) assert.ok("validation_error" in context);
    return { reply: "이렇게 물어볼 수 있어.", share_draft: attempts === 1 ? long : brief, concern: null };
  });
  assert.equal(attempts, 2);
  assert.equal(result.share_draft, brief);
  const translated = await chat(input, undefined, async () =>
    ({ reply_mode: "translation_draft", reply: long, share_draft: brief, concern: null }));
  assert.equal(translated.reply, long);
  assert.equal(translated.share_draft, brief);
  const bilingual = await chat({ ...input, message: "팀에 보낼 영어 초안으로 써 줘." }, undefined, async () =>
    ({ reply_mode: "translation_draft", reply: "영어 초안: " + brief, share_draft: brief, concern: null }));
  assert.equal(bilingual.share_draft, brief);
  const note = { role: "user" as const, id: "note1", text: "Can we count at noon?" };
  const passive = await react({ ...input, privateHistory: [note], newMessage: input.group[0] }, undefined, async () =>
    ({ kind: "grounded", nudge: "Your idea fits.", draft: long, evidence: [{ id: note.id, quote: note.text }] }));
  assert.equal(passive.suggest, false);
});

// The agents' table: after a split check, a member starts it. Each agent gives its reason to the Moderator alone (asking its
// member one quick question if it lacks context), then the agents answer one wording together without names. One try: if they do
// not accept it, the Moderator decides once (the majority reading, or its own proposal). Members then tap OK; everyone OK logs it.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { findPrivacyLeaks, Meeting } from "../agents/meeting";
import { approvalReason } from "../agents/membrane";
import { enableFixtureModels } from "./mocks";

enableFixtureModels();

const NAMES = ["Minsu", "Soyeon", "Taeho"];
const TOO_BIG = "Honestly this whole campus plan is too big for one semester.";
const CARES = "I mostly care about the cafeteria and the library.";
const TAEHO_NOTE = "Wi-Fi access counts for every building are public.";

/** A split: two read it as library and cafeteria only, one as the whole campus. Minsu said nothing privately. */
async function splitMeeting(soyeonNote: string, options: { now?: () => number; goal?: string } = {}) {
  const m = new Meeting({ goal: options.goal ?? "Campus app proposal", host: "Minsu", rules: { requireUptake: false }, tracePrompts: true, ...(options.now ? { now: options.now } : {}) });
  m.join("Soyeon");
  m.join("Taeho");
  await m.sendPrivateMessage("Soyeon", soyeonNote);
  await m.sendPrivateMessage("Taeho", TAEHO_NOTE);
  await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
  const check = m.check!;
  const narrow = check.options.find((o) => /library/i.test(o))!;
  const wide = check.options.find((o) => /whole/i.test(o))!;
  await m.answerCheck("Minsu", check.id, narrow, true);
  await m.answerCheck("Soyeon", check.id, narrow, true);
  await m.answerCheck("Taeho", check.id, wide, false);
  assert.equal(check.status, "mismatch");
  // Offered, not started: nothing is said and no model is called until a member presses the button.
  const thread = m.table.threads[0];
  assert.equal(thread.status, "offered");
  assert.equal(thread.messages.length, 0);
  assert.equal(m.view("Minsu").group.at(-1)!.note?.type, "agreement_count");
  await m.table.start("Taeho", thread.id);
  return { m, check, thread, narrow, wide };
}

const draft = (m: Meeting, user: string) => m.view(user).table[0].drafts.at(-1)!;
/** Everything a member sees of the table except their own agent's thread and drafts. */
const publicPart = (m: Meeting, user: string) => {
  const { mine: _mine, drafts: _drafts, vote: _vote, ...rest } = m.view(user).table[0];
  return JSON.stringify(rest);
};
/** Each member answers their agent's quick question (first choice) and approves what waits for them, in name order. */
async function answerAll(m: Meeting) {
  const thread = m.table.threads.at(-1)!;
  for (let i = 0; i < 8 && thread.status === "talking"; i++) {
    let acted = false;
    for (const u of NAMES) {
      for (const d of m.view(u).table.at(-1)!.drafts) {
        if (thread.status !== "talking") break;
        if (d.status === "asking") { await m.table.reply(u, d.id, d.ask!.choices[0]); acted = true; }
        else if (d.status === "waiting") { await m.table.answer(u, d.id, true, d.text); acted = true; }
      }
    }
    if (!acted) break;
  }
}
const phases = (m: Meeting) => m.view("Minsu").group.filter((line) => line.note?.type === "agents_table").map((line) => (line.note as { phase: string }).phase);

test("table: an agent without context asks its member once; the reply needs no second approval", async () => {
  const { m, thread } = await splitMeeting(TOO_BIG);
  const ask = draft(m, "Minsu");
  assert.equal(ask.status, "asking");
  assert.ok(ask.ask!.question && ask.ask!.choices.length >= 2);
  for (const user of ["Soyeon", "Taeho"]) assert.equal(draft(m, user).status, "waiting");
  await m.table.reply("Minsu", ask.id, ask.ask!.choices[0]);
  // The question and the answer stay in Minsu's own chat, and his agent spoke from it without asking again.
  const own = m.view("Minsu").private.filter((i) => i.type !== "card").map((i) => (i as { text: string }).text);
  assert.ok(own.includes(ask.ask!.question) && own.includes(ask.ask!.choices[0]));
  assert.equal(draft(m, "Minsu").status, "sent");
  assert.equal(draft(m, "Minsu").auto, true);
  assert.ok(thread.messages.some((x) => x.step === "position" && x.from === thread.aliases.Minsu && x.act === "justify"));
  await assert.rejects(m.table.reply("Minsu", ask.id, "again"), /no longer open/);
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: one try; an objected change makes the Moderator go with the majority, and everyone's OK logs it", async () => {
  const { m, check, thread, narrow } = await splitMeeting(TOO_BIG);
  await answerAll(m);
  assert.equal(thread.status, "bridged");
  assert.equal(thread.bridgedBy, "majority");
  assert.equal(thread.wordings.length, 1); // one compromise try only
  const round = m.view("Minsu").table[0].rounds[0];
  assert.deepEqual([round.accepted, round.changed, round.rejected], [2, 1, 0]);
  assert.deepEqual([round.changes[0].support, round.changes[0].object], [1, 1]);
  assert.deepEqual(phases(m), ["started", "fallback"]);
  assert.match(m.group.at(-1)!.text, new RegExp(`Most of you read it as “${narrow}”`));
  // No second agreement check: a one-tap OK under the result.
  assert.equal(m.check, check);
  assert.equal(m.view("Minsu").table[0].vote!.status, "open");
  for (const user of NAMES) m.table.vote(user, thread.id, true);
  assert.equal(m.view("Taeho").table[0].vote!.status, "agreed");
  assert.equal(m.decisions.at(-1)!.statement, thread.bridge);
  assert.equal(m.group.at(-1)!.note?.type, "agreed");
  assert.notEqual(m.view("Minsu").agreement?.status, "mismatch"); // the split check no longer reads "not agreed yet"
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: the agents settle on one agent's change; one Not OK ends it without a decision", async () => {
  const { m, thread } = await splitMeeting(CARES);
  await answerAll(m);
  assert.equal(thread.status, "bridged");
  assert.equal(thread.bridgedBy, "agents");
  const round = m.view("Soyeon").table[0].rounds[0];
  assert.deepEqual([round.changes.length, round.changes[0].support, round.changes[0].object], [1, 2, 0]);
  assert.equal(thread.bridge, round.changes[0].wording);
  assert.deepEqual(phases(m), ["started", "compromise"]);
  m.table.vote("Minsu", thread.id, true);
  assert.equal(m.view("Minsu").table[0].vote!.mine, true);
  assert.throws(() => m.table.vote("Minsu", thread.id, true), /already/);
  m.table.vote("Soyeon", thread.id, false);
  assert.equal(m.view("Taeho").table[0].vote!.status, "declined");
  assert.equal(m.decisions.length, 0);
  assert.match(m.group.at(-1)!.text, /Not everyone was OK/);
  assert.throws(() => m.table.vote("Taeho", thread.id, true), /no longer open/);
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: it runs once per topic; a later split on the same topic offers no second table", async () => {
  const { m, thread } = await splitMeeting(CARES);
  await answerAll(m);
  m.table.vote("Minsu", thread.id, false);
  await m.postGroupMessage("Soyeon", "Let's go with crowding prediction for the library and cafeteria only.");
  const again = m.check!;
  assert.notEqual(again.id, thread.checkId);
  await m.answerCheck("Minsu", again.id, again.options[0], true);
  await m.answerCheck("Soyeon", again.id, again.options[0], true);
  await m.answerCheck("Taeho", again.id, again.options[1], false);
  assert.equal(again.status, "mismatch");
  assert.equal(m.table.threads.length, 1);
  assert.match(m.group.at(-1)!.text, /Keep talking/);
});

test("table: nobody can tell who said what, and reasons never reach another agent", async () => {
  const { m, thread } = await splitMeeting(TOO_BIG);
  await answerAll(m);
  const positions = thread.messages.filter((x) => x.step === "position" && x.from !== "Moderator");
  assert.equal(positions.length, 3);
  for (const user of NAMES) {
    const seen = publicPart(m, user);
    // No code names, no member names, no reasons in what members see of the table.
    assert.ok(!/Agent [A-Z]/.test(seen), `${user} sees a code name`);
    for (const name of NAMES) assert.ok(!seen.includes(name), `${user} sees ${name}`);
    for (const p of positions) assert.ok(!seen.includes(p.text), `${user} sees a reason`);
    // Their own thread holds only their own agent, called "Your agent".
    const mine = m.view(user).table[0].mine;
    assert.ok(mine.length > 0);
    assert.ok(mine.every((x) => ["Your agent", "Moderator", "all", "another agent"].includes(x.from) && !/Agent [A-Z]/.test(JSON.stringify(x))));
    assert.ok(mine.some((x) => x.from === "Your agent" && x.step === "position"));
  }
  // No agent's model input holds another member's reason; only the Moderator reads them.
  for (const p of positions) {
    const author = Object.entries(thread.aliases).find(([, a]) => a === p.from)![0];
    for (const call of m.trace.filter((e) => e.type === "llm_call" && String(e.from).startsWith("agent:") && e.from !== `agent:${author}`)) {
      assert.ok(!String(call.data.input).includes(p.text), `${call.from} received ${author}'s reason`);
    }
  }
  // The Moderator reads code names, never member names.
  for (const call of m.trace.filter((e) => e.type === "llm_call" && e.data.prompt === "moderator/propose_bridge")) {
    for (const name of NAMES) assert.ok(!String(call.data.input).includes(name), name);
  }
  // A step is shown only once it is over: no counts while agents are still answering.
  assert.ok(m.view("Minsu").table[0].rounds.every((r) => r.answered));
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: a Moderator wording that repeats a private reason is refused; the Moderator then decides without it", async () => {
  const { m, thread } = await splitMeeting(TOO_BIG, { goal: "LEAKY campus app proposal" });
  await answerAll(m);
  assert.equal(thread.wordings.length, 0);
  const bridges = m.trace.filter((e) => e.type === "llm_call" && e.data.prompt === "moderator/propose_bridge");
  assert.equal(bridges.length, 3); // asked once more, dropped, then the Moderator's one decision
  assert.equal(thread.status, "bridged");
  assert.equal(thread.bridgedBy, "majority");
  assert.ok(!m.group.some((l) => l.text.includes("too big for one semester")));
  const last = m.group.at(-1)!.note as { type: string; phase: string; threadId?: string; summary?: { bridge?: string } };
  assert.deepEqual([last.type, last.phase, last.threadId], ["agents_table", "fallback", thread.id]);
  // The result is kept in the note so the chat can show it after a restart.
  assert.equal(last.summary?.bridge, thread.bridge);
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: a Moderator wording may use a few words a member told it, without quoting the reason", async () => {
  const { m, thread } = await splitMeeting(TOO_BIG, { goal: "REUSE campus app proposal" });
  await answerAll(m);
  assert.ok(thread.wordings.length >= 1);
  assert.match(thread.wordings[0].text, /whole campus plan is too/);
});

test("table: declining sends nothing, and a new version in the chat ends the table", async () => {
  const { m, thread } = await splitMeeting(TOO_BIG);
  await m.table.answer("Soyeon", draft(m, "Soyeon").id, false);
  assert.equal(draft(m, "Soyeon").status, "declined");
  assert.ok(!thread.messages.some((x) => x.text.includes(TOO_BIG)));
  await m.postGroupMessage("Minsu", "OK, let's just do the library and the cafeteria.");
  assert.equal(thread.status, "closed");
  assert.equal(draft(m, "Taeho").status, "closed");
  assert.equal(draft(m, "Minsu").status, "closed"); // the open quick question closes too
  await assert.rejects(m.table.answer("Taeho", draft(m, "Taeho").id, true, "too late"), /not waiting/);
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: members who do not answer in time are skipped, and the Moderator still decides once", async () => {
  let clock = 1_000_000;
  const { m, thread } = await splitMeeting(TOO_BIG, { now: () => clock });
  clock += m.table.rules.roundMs;
  await m.tick();
  for (let i = 0; i < 3 && thread.status === "talking"; i++) {
    clock += m.table.rules.roundMs;
    await m.tick();
  }
  assert.equal(thread.status, "bridged");
  assert.equal(thread.bridgedBy, "majority");
  for (const user of NAMES) assert.ok(m.view(user).table[0].drafts.every((d) => d.status !== "asking" && d.status !== "waiting"));
  assert.deepEqual(findPrivacyLeaks(m), []);
});

test("table: one member's change request leaves the check open and offers no table", async () => {
  const m = new Meeting({ goal: "Campus app proposal", host: "Minsu", rules: { requireUptake: false } });
  m.join("Soyeon");
  m.join("Taeho");
  await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
  const check = m.check!;
  await m.answerCheck("Minsu", check.id, check.options[0], true);
  await m.answerCheck("Soyeon", check.id, check.options[1], true);
  const threads = m.table.threads.length;
  await m.postGroupMessage("Taeho", "Could we change it to something smaller instead?");
  assert.equal(check.status, "collecting");
  assert.equal(m.table.threads.length, threads);
});

test("a decision about something else waits for a nearly finished check; the table's OK does not disturb it", async () => {
  const m = new Meeting({ goal: "Campus app proposal", host: "Minsu", rules: { requireUptake: false } });
  m.join("Soyeon");
  m.join("Taeho");
  await m.postGroupMessage("Minsu", "Let's go with crowding prediction.");
  const scope = m.check!;
  const narrow = scope.options.find((o) => /library/i.test(o))!, wide = scope.options.find((o) => /whole/i.test(o))!;
  await m.answerCheck("Minsu", scope.id, narrow, true);
  await m.answerCheck("Soyeon", scope.id, narrow, true);

  // Two of three answered; Taeho settles something unrelated. The scope check is not thrown away.
  await m.postGroupMessage("Taeho", "Let's go with Figma for the slides.");
  assert.equal(m.check, scope);
  assert.equal(scope.status, "collecting");
  assert.equal(m.group.at(-1)!.note?.type, "check_queued");

  // The scope check ends (split): the table is offered, and the waiting decision opens without closing the table.
  await m.answerCheck("Taeho", scope.id, wide, false);
  assert.equal(scope.status, "mismatch");
  const figma = m.check!;
  assert.match(figma.decision, /Figma/);
  assert.equal(figma.status, "collecting");
  const thread = m.table.threads.at(-1)!;
  assert.equal(thread.status, "offered");

  // The table runs while the Figma check is open; its result is a one-tap OK, so the Figma check stays as it is.
  await m.table.start("Taeho", thread.id);
  await answerAll(m);
  assert.equal(thread.status, "bridged");
  assert.equal(m.check, figma);
  assert.equal(figma.status, "collecting");
  for (const u of NAMES) m.table.vote(u, thread.id, true);
  assert.equal(m.decisions.at(-1)!.statement, thread.bridge);
  assert.equal(m.check, figma);
  for (const u of NAMES) await m.answerCheck(u, figma.id, figma.options[0], true);
  assert.equal(figma.status, "aligned");
});

test("membrane: what needs the member's approval before it leaves their agent", () => {
  const notes = [{ id: "p1", text: "I'm commuting from Daejeon Station on Tuesdays" }, { id: "p2", text: "too risky" }];
  const base = { evidenceIds: [], privateNotes: notes, publicTexts: ["Let's do the library and cafeteria."], names: ["Minsu", "Taeho"] };
  assert.equal(approvalReason({ ...base, text: "My member prefers the library and cafeteria." }), null);
  assert.match(approvalReason({ ...base, text: "Fine.", evidenceIds: ["p1"] })!, /privately/);
  assert.match(approvalReason({ ...base, text: "They are commuting from Daejeon Station, so later is better." })!, /repeats/);
  assert.match(approvalReason({ ...base, text: "My member finds it too risky." })!, /repeats/);
  assert.match(approvalReason({ ...base, text: "Taeho agrees with this." })!, /name/);
  // For the Moderator's wordings: a phrase from a never-shared note counts only if it reveals a new word.
  const shared = ["My member said only the cafeteria and library matter."];
  assert.equal(approvalReason({ ...base, privateNotes: [{ id: "s", text: "only the cafeteria and the library matter" }], publicTexts: shared, text: "Start with the cafeteria and the library.", newWordsOnly: true }), null);
  assert.match(approvalReason({ ...base, publicTexts: shared, text: "Meet after commuting from Daejeon Station.", newWordsOnly: true })!, /repeats/);
  // Words already said in the team chat are not private.
  assert.equal(approvalReason({ ...base, privateNotes: [{ id: "p3", text: "do the library and cafeteria" }], text: "Let's do the library and cafeteria first." }), null);
});

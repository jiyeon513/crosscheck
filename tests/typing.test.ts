import assert from "node:assert/strict";
import test from "node:test";
import { useFixtureGenerator } from "../agents/llm";
import { createGroup, joinGroup, scheduleMeeting } from "../server/groups";
import { joinRoom, resetRooms, roomAction } from "../server/rooms";
import { store } from "../server/store";
import { enableFixtureModels, fixtureResponse } from "./mocks";

function room() {
  store.open({ memory: true });
  resetRooms();
  enableFixtureModels();
  const { code } = createGroup("Minsu", { title: "Typing test" });
  const { roomKey } = joinRoom("Minsu", { code });
  for (const name of ["Taeho", "Soyeon"]) {
    joinGroup(name, { code });
    joinRoom(name, { code });
  }
  const typing = (name: string, active: boolean, composerId = "tab") =>
    roomAction(name, roomKey, "POST typing", { active, composerId });
  const view = async (name: string, key = roomKey) => {
    const data = await roomAction(name, key, "GET view", {});
    assert.ok("teamTyping" in data);
    return data;
  };
  return { roomKey, code, typing, view };
}

test("only peers in the same room see typing; no messages, private text or model calls are produced", async () => {
  const { roomKey, code, typing, view } = room();
  const scheduled = scheduleMeeting("Minsu", code, { title: "Other room", startsAt: new Date().toISOString() });
  const other = joinRoom("Soyeon", { code, meetingId: scheduled.id }).roomKey;
  const before = JSON.stringify(store.db);
  const prompts: string[] = [];
  useFixtureGenerator((prompt, context) => { prompts.push(prompt); return fixtureResponse(prompt, context); });
  await roomAction("Taeho", roomKey, "POST typing", { active: true, composerId: "tab", name: "Soyeon", text: "unsent draft" });
  await typing("Soyeon", true);
  const peer = await view("Minsu");
  assert.deepEqual(peer.teamTyping, ["Taeho", "Soyeon"]);
  assert.deepEqual((await view("Taeho")).teamTyping, ["Soyeon"]);
  assert.deepEqual((await view("Soyeon", other)).teamTyping, []);
  assert.deepEqual(peer.group, []);
  assert.doesNotMatch(JSON.stringify(peer), /unsent draft/);
  assert.equal(JSON.stringify(store.db), before);
  assert.deepEqual(prompts, []);
  await assert.rejects(typing("Outsider", true), { status: 403 });
  await assert.rejects(roomAction("Taeho", roomKey, "POST typing", { active: "yes" }), { status: 400 });
  await typing("Taeho", false);
  await typing("Soyeon", false);
  await roomAction("Taeho", roomKey, "POST private", { text: "Remember my private plan." });
  assert.deepEqual((await view("Minsu")).teamTyping, []);
});

test("a group send or blur clears just its composer; renewed typing survives until the last heartbeat expires", async (t) => {
  const { roomKey, typing, view } = room();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await typing("Taeho", true, "laptop");
  await typing("Taeho", true, "phone");
  await typing("Soyeon", true);
  assert.deepEqual((await view("Minsu")).teamTyping, ["Taeho", "Soyeon"]);
  await roomAction("Taeho", roomKey, "POST group", { text: "Hello", composerId: "laptop" });
  assert.deepEqual((await view("Minsu")).teamTyping, ["Taeho", "Soyeon"]);
  await typing("Taeho", false, "phone");
  assert.deepEqual((await view("Minsu")).teamTyping, ["Soyeon"]);
  now += 4_000;
  await typing("Soyeon", true);
  now += 2_000;
  assert.deepEqual((await view("Minsu")).teamTyping, ["Soyeon"]);
  now += 3_000;
  assert.deepEqual((await view("Minsu")).teamTyping, []);
});

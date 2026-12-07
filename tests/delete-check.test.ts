// Any member can delete the open check for everyone: its cards disappear, nothing is compared,
// no compromise check follows, and the Moderator says so in the group chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useFixtureGenerator } from "../agents/llm";
import { Meeting } from "../agents/meeting";
import { enableFixtureModels, fixtureResponse } from "./mocks";

async function openedCheck(): Promise<Meeting> {
  const m = new Meeting({ goal: "Pick a festival booth", host: "Minsu", rules: { requireUptake: false } });
  m.join("Seoyeon");
  m.join("Taeho");
  useFixtureGenerator((prompt, context) => prompt === "moderator/detect_decision" || prompt === "moderator/frame_check"
    ? {
      is_decision: true, decision: "Our booth is a photo booth.", reason: "test", ambiguity: "form", ambiguity_quote: "photo booth",
      question: "What kind of photo booth?", options: ["A rented photo machine", "A photo zone we decorate", "Not sure yet"],
    }
    : fixtureResponse(prompt, context));
  try {
    await m.postGroupMessage("Seoyeon", "Let's do a photo booth");
  } finally {
    enableFixtureModels();
  }
  assert.equal(m.check?.status, "collecting");
  return m;
}

const checkCards = (m: Meeting, user: string) =>
  m.view(user).private.filter((i) => i.type === "card" && i.card.kind === "understanding_check");

test("a member who is not the host deletes the open check: it disappears for everyone and the Moderator says so", async () => {
  const m = await openedCheck();
  const id = m.check!.id;
  await m.answerCheck("Minsu", id, "A rented photo machine", true);
  m.deleteCheck("Taeho", id);
  assert.equal(m.check, null);
  assert.equal(m.view("Seoyeon").agreement, null);
  for (const user of ["Minsu", "Seoyeon", "Taeho"]) assert.equal(checkCards(m, user).length, 0);
  const last = m.group.at(-1)!;
  assert.equal(last.note?.type, "check_deleted");
  assert.equal(last.text, "The agreement check was deleted.");
  // Nothing was agreed or recorded, and no agents' table or compromise check follows.
  assert.equal(m.decisions.length, 0);
  assert.equal(m.view("Minsu").table.length, 0);
});

test("a deleted check cannot be answered or deleted again", async () => {
  const m = await openedCheck();
  const id = m.check!.id;
  m.deleteCheck("Seoyeon", id);
  await assert.rejects(m.answerCheck("Taeho", id, "A photo zone we decorate", true));
  assert.throws(() => m.deleteCheck("Minsu", id));
});

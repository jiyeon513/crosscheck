// Automatic angle questions: at most two between recorded decisions, and the second waits for more talk.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { useFixtureGenerator } from "../agents/llm";
import { Meeting } from "../agents/meeting";
import { enableFixtureModels, fixtureResponse } from "./mocks";

test("two angles per round, the second after three new messages, and a new round after a recorded decision", async () => {
  let clock = 0;
  let asked = 0;
  useFixtureGenerator((prompt, context) => prompt === "moderator/find_missing_angle"
    ? { action: "ask_angle", angle: `angle ${++asked}`, group_prompt: "Any thoughts on this?", reason: "test" }
    : fixtureResponse(prompt, context));
  try {
    const m = new Meeting({ goal: "Pick a project topic", host: "Minsu", now: () => clock, rules: { requireUptake: false } });
    m.join("Jiwoo");
    m.join("Taeho");
    const angles = () => m.trace.filter((e) => e.type === "mod_to_agents" && e.data.type === "angle_query").length;
    const quietTick = async () => { clock += 65_000; await m.tick(); };
    const say = async (n: number) => {
      for (let i = 0; i < n; i++) await m.postGroupMessage(["Minsu", "Jiwoo", "Taeho"][i % 3], `Another idea, number ${clock}-${i}.`);
    };

    await say(2);
    await quietTick();
    assert.equal(angles(), 1, "the first angle comes after a quiet minute");

    await say(1);
    await quietTick();
    assert.equal(angles(), 1, "one new message is not enough for a second angle");

    await say(2);
    await quietTick();
    assert.equal(angles(), 2, "three new messages allow the second angle");

    await say(3);
    await quietTick();
    assert.equal(angles(), 2, "no third angle in the same round");

    // A decision is agreed and recorded: a new round starts.
    await m.postGroupMessage("Minsu", "Let's go with crowding prediction for the campus.");
    for (const user of ["Minsu", "Jiwoo", "Taeho"]) await m.answerCheck(user, m.check!.id, "The whole campus", true);
    assert.equal(m.decisions.length, 1);
    assert.equal(m.stage, "ideation");

    await say(2);
    await quietTick();
    assert.equal(angles(), 3, "after a recorded decision the count starts again");
  } finally {
    enableFixtureModels();
  }
});

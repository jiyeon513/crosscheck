// Any member can delete the open check for everyone: its cards disappear, nothing is compared,
// no compromise check follows, and the Moderator says so in the group chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { useFixtureGenerator } from "../agents/llm";
import { Meeting } from "../agents/meeting";
import { enableFixtureModels, fixtureResponse } from "./mocks";

async function openedCheck(): Promise<Meeting> {
  const m = new Meeting({ goal: "축제 부스 정하기", host: "민수", rules: { requireUptake: false } });
  m.join("서연");
  m.join("태호");
  useFixtureGenerator((prompt, context) => prompt === "moderator/detect_decision" || prompt === "moderator/frame_check"
    ? {
      is_decision: true, decision: "축제 부스는 포토부스로 한다.", reason: "test", ambiguity: "형태", ambiguity_quote: "포토부스",
      question: "어떤 포토부스인가요?", options: ["대여한 사진 기계", "직접 꾸민 포토존", "아직 잘 모르겠어요"],
    }
    : fixtureResponse(prompt, context));
  try {
    await m.postGroupMessage("서연", "포토부스로 하자");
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
  await m.answerCheck("민수", id, "대여한 사진 기계", true);
  m.deleteCheck("태호", id);
  assert.equal(m.check, null);
  assert.equal(m.view("서연").agreement, null);
  for (const user of ["민수", "서연", "태호"]) assert.equal(checkCards(m, user).length, 0);
  const last = m.group.at(-1)!;
  assert.equal(last.note?.type, "check_deleted");
  assert.equal(last.text, "투표가 삭제되었습니다.");
  // Nothing was agreed or recorded, and no agents' table or compromise check follows.
  assert.equal(m.decisions.length, 0);
  assert.equal(m.view("민수").table.length, 0);
});

test("a deleted check cannot be answered or deleted again", async () => {
  const m = await openedCheck();
  const id = m.check!.id;
  m.deleteCheck("서연", id);
  await assert.rejects(m.answerCheck("태호", id, "직접 꾸민 포토존", true));
  assert.throws(() => m.deleteCheck("민수", id));
});

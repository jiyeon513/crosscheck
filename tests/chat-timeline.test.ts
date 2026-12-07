import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatTimeline, MessageTime } from "../src/ChatTimeline";

type Entry = { id: string; at: number; meeting?: boolean };
function render(items: Entry[]) {
  return renderToStaticMarkup(createElement(ChatTimeline<Entry>, {
    items,
    isMessage: entry => !entry.meeting,
    children: entry => createElement("div", { key: entry.id }, entry.id, !entry.meeting && createElement(MessageTime, { at: entry.at })),
  }));
}

test("both sides of local midnight keep their sent times, with a single heading per day in chronological order", () => {
  const late = new Date(2026, 11, 31, 23, 59).getTime();
  const early = new Date(2027, 0, 1, 0, 1).getTime();
  const html = render([{ id: "reply", at: early }, { id: "first", at: late }, { id: "second", at: late + 1000 }]);
  assert.deepEqual([...html.matchAll(/class="chat-day-divider"><time dateTime="([^"]+)"/gi)].map(m => m[1]), ["2026-12-31", "2027-01-01"]);
  assert.ok(html.indexOf("first") < html.indexOf("second") && html.indexOf("second") < html.indexOf("reply"));
  assert.equal(html.match(/class="message-time"/g)?.length, 3);
  for (const at of [late, early]) {
    assert.ok(html.includes(new Date(at).toISOString()));
    assert.ok(html.includes(new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at)));
  }
});

test("an empty conversation and meeting markers alone do not introduce a chat date", () => {
  assert.equal(render([]), "");
  assert.ok(!render([{ id: "meeting", at: 1000, meeting: true }]).includes("chat-day-divider"));
});

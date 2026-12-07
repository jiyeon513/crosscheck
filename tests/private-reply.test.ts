import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyText } from "../src/PrivateReply";

const render = (text: string) => renderToStaticMarkup(createElement(ReplyText, { text }));

test("short replies have no empty disclosure; longer replies keep the exact remaining paragraphs", () => {
  assert.doesNotMatch(render("Yes."), /<details/);
  const more = "민수가 가격 외의 기준을 물었어요.\n\n두 곳을 비교해 보세요.";
  const html = render("지금 꺼내도 자연스러워요. " + more);
  assert.match(html, /<p class="private-lead">지금 꺼내도 자연스러워요\.<\/p>/);
  assert.match(html, /<details class="reply-detail"><summary>자세히 보기<\/summary>/);
  assert.ok(html.includes(more));
});

test("a decimal stays in the lead, and a multiline answer without terminal punctuation keeps its first line", () => {
  assert.ok(render("It takes 2.5 minutes. Check again at noon.").includes(">It takes 2.5 minutes.</p>"));
  assert.ok(render("Two options\n• Sample at noon\n• Sample at one").includes(">Two options</p>"));
});

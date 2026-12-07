import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyText } from "../src/PrivateReply";

const render = (text: string) => renderToStaticMarkup(createElement(ReplyText, { text }));

for (const text of [
  "지금 꺼내도 자연스러워요. 민수가 가격 외의 기준을 물었어요.\n\n두 곳을 비교해 보세요.",
  "It takes 2.5 minutes. Check again at noon.\n\nTwo options\n• Sample at noon\n• Sample at one",
]) {
  test(`shows the entire reply with its original paragraph breaks: ${text.split("\n")[0]}`, () => {
    assert.equal(render(text), `<p class="private-reply">${text}</p>`);
  });
}

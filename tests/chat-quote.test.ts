import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Bubble } from "../src/chatParts";

test("a team post displays the quoted agent text once, with or without a comment", () => {
  const quote = { author: "Personal Agent", text: "Count the line at noon." };
  for (const text of [quote.text, "I can do that."]) {
    const html = renderToStaticMarkup(createElement(Bubble, {
      author: "Taeho", at: 0, text, quote, onDragState() {},
    }));
    assert.equal(html.split(quote.text).length - 1, 1);
    assert.ok(html.includes(quote.author));
    assert.ok(html.includes(`<p class="bubble-text">${text}</p>`));
  }
});

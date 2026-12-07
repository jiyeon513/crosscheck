import type { Meeting } from "../agents/meeting";

/** Observe the same member views used by the app. Expectations select which fields to compare. */
export function checkStep(meeting: Meeting, expect: unknown) {
  const view = meeting.view(meeting.host);
  const check = view.agreement;
  const posts = view.group.filter(m => m.kind === "user");
  const lastPost = posts.at(-1);
  const members = Object.fromEntries(meeting.participants.map(name => {
    const items = meeting.view(name).private;
    const replies = items.flatMap(i => i.type === "agent" ? [i.text] : []);
    const suggestions = items.flatMap(i => i.type === "card" && i.card.kind === "share_suggestion" && i.card.status === "open" ? [i.card] : []);
    return [name, {
      replies: replies.length, latestReply: replies.at(-1) ?? "",
      openSuggestions: suggestions.length, latestDraft: suggestions.at(-1)?.draft ?? "",
    }];
  }));
  const actual = {
    agreement: check && { version: check.version, approved: check.approvedCount, total: check.askedOf, status: check.status, decision: check.decision },
    decisions: view.decisions.length, lastDecisionVersion: view.decisions.at(-1)?.version ?? null,
    memberPosts: posts.length, lastPost: lastPost ? { author: lastPost.author, text: lastPost.text } : null,
    members,
  };
  if (!isRecord(expect)) throw new Error("expect must be an object with at least one checkpoint");
  compare(actual, expect, "expect");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compare(actual: unknown, expected: unknown, field: string): void {
  if (isRecord(expected)) {
    const keys = Object.keys(expected);
    if (!keys.length) throw new Error(`${field}: empty expectation`);
    if (typeof actual === "string" && keys.length === 1 && typeof expected.contains === "string" && expected.contains.trim()) {
      if (actual.toLowerCase().includes(expected.contains.toLowerCase())) return;
    } else if (isRecord(actual)) {
      for (const key of keys) {
        if (!Object.hasOwn(actual, key)) throw new Error(`${field}.${key}: unknown checkpoint`);
        compare(actual[key], expected[key], `${field}.${key}`);
      }
      return;
    }
  } else if (actual === expected) return;
  throw new Error(`${field}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual) ?? "missing"}`);
}

// Demo mode: one person can try CrossCheck alone. "Try a demo" makes a guest account with one group
// (a fixed topic and two scripted teammates). The first lines of the chat come from a short script so
// the guest has something to answer; the Moderator and the guest's Personal Agent are the real agents.

import { randomBytes, randomInt } from "node:crypto";
import { HttpError } from "./auth";
import { store, type DemoInfo, type GroupRecord } from "./store";

export const DEMO_TOPIC = "Idea meeting: a campus cafeteria app";
export const DEMO_BOTS = ["Minsu (bot)", "Taeho (bot)"] as const;

/** Names ending in "(bot)" belong to demo teammates; nobody can sign up with one. */
export const isBotName = (name: string) => /\(bot\)\s*$/i.test(name);

/** Opening lines, posted one by one after the guest closes the tutorial. `{me}` is the guest's name. */
export const DEMO_SCRIPT: { author: string; text: string; delayMs: number }[] = [
  {
    author: DEMO_BOTS[0],
    text: "Hi all! Today's idea meeting is about our campus cafeteria app. Let's figure out what the first version should do.",
    delayMs: 1200,
  },
  {
    author: DEMO_BOTS[1],
    text: "Not much from me yet 😅 I keep thinking about the long lunch lines, though.",
    delayMs: 2600,
  },
  {
    author: DEMO_BOTS[0],
    text: "{me}, you eat there every day too. Share whatever comes to mind, even a rough idea 🙂",
    delayMs: 2400,
  },
];

/** When the guest's first team post is too short to be an idea. */
export const DEMO_NUDGE = [
  {
    author: DEMO_BOTS[1],
    text: "Hi {me}! If you have a rough thought, try it with your Personal Agent on the right first 🙂",
    delayMs: 2200,
  },
];

/** When the guest shares an idea: both teammates agree, the last one quoting it so the Moderator sees the proposal. */
export const DEMO_AGREE = [
  { author: DEMO_BOTS[1], text: "Oh, I like that! I'd actually use it.", delayMs: 2200 },
  { author: DEMO_BOTS[0], text: "Same here 👍 Let's go with this for the first version.", delayMs: 2600 },
];

function guestName() {
  for (;;) {
    const name = `Guest ${randomInt(1000, 10000)}`;
    if (!store.db.users[name.toLowerCase()]) return name;
  }
}

function makeCode() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  for (;;) {
    const code = `demo-${Array.from(randomBytes(6), (byte) => alphabet[byte % alphabet.length]).join("")}`;
    if (!store.db.groups[code]) return code;
  }
}

/** POST /api/auth/demo — a guest account (no password) with its own demo group. */
export function startDemo() {
  const name = guestName();
  const now = new Date().toISOString();
  // No password: a guest can only come back through this session.
  store.db.users[name.toLowerCase()] = { name, salt: "", hash: randomBytes(64).toString("base64"), createdAt: now, demo: true };
  const demo: DemoInfo = { topic: DEMO_TOPIC, bots: [...DEMO_BOTS], started: false };
  const group: GroupRecord = { code: makeCode(), title: "Campus cafeteria app", createdBy: name, createdAt: now, members: [name, ...DEMO_BOTS], demo };
  store.db.groups[group.code] = group;
  store.db.opened[`${name.toLowerCase()}|${group.code}`] = now;
  const token = randomBytes(32).toString("base64url");
  store.db.sessions[token] = { name, createdAt: now };
  store.save();
  return { name, token, demoGroup: group.code };
}

/** The demo group of a guest, if this member is one. */
export function demoGroupOf(name: string): string | undefined {
  if (!store.db.users[name.toLowerCase()]?.demo) return undefined;
  return Object.values(store.db.groups).find((group) => group.demo && group.createdBy === name)?.code;
}

export function requireDemo(group: GroupRecord): DemoInfo {
  if (!group.demo) throw new HttpError(404, "Not a demo group.");
  return group.demo;
}

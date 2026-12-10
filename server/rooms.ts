// Meeting rooms for the chat UI, built on the agent engine in agents/meeting.ts.
//
// One room = one scheduled meeting of one group (key "<groupCode>.<meetingId>"). The engine decides
// when the Moderator and the Personal Agents run and what crosses the privacy boundary. This file
// adds who may enter (signed-in group members), starts a room from the group's earlier chat so the
// agents keep context across meetings, and saves new chat lines and agreed decisions in the store.

import { randomUUID } from "node:crypto";
import { Meeting, PersonalAgentUnavailable } from "../agents/meeting";
import type { Quote } from "../agents/protocol";
import { HttpError } from "./auth";
import { isUnsure } from "../agents/format";
import { DEMO_AGREE, DEMO_NUDGE, DEMO_SCRIPT, requireDemo } from "./demo";
import { readAttachments } from "./files";
import { findMeeting, memberGroup } from "./groups";
import { store } from "./store";

type Body = Record<string, unknown>;

type Room = {
  key: string;
  code: string;
  meetingId: string;
  /** Distinguishes this process's copy of the room, so saved ids never collide after a restart. */
  instance: string;
  meeting: Meeting;
  // A member may have more than one composer open. Presence lasts only in this room.
  typists: Map<string, { name: string; expires: number }>;
  savedGroup: number;
};

const rooms = new Map<string, Room>();
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const acknowledge = { ok: true };
const HISTORY = 60;

function createRoom(code: string, meetingId: string, host: string): Room {
  const group = store.db.groups[code];
  const scheduled = findMeeting(code, meetingId);
  const goal = group.demo ? group.demo.topic : scheduled ? `${scheduled.title} (${group.title})` : group.title;
  const logMeetingId = meetingId === "general" ? null : meetingId;
  const meeting = new Meeting({
    id: `${code}.${meetingId}`, goal, host,
    scripted: group.demo?.bots,
    privateChat: {
      load: (user) => store.privateChatsFor(code, user)[meetingId] ?? [],
      append: (user, exchange) => store.appendPrivateExchange(code, meetingId, user, exchange),
    },
    onDecision: (decision, agreed) => {
      const records = store.db.decisions.map((item) =>
        item.id === decision.replaces ? { ...item, replacedBy: decision.id } : item);
      records.push({
        id: decision.id, groupCode: code, meetingId: logMeetingId, version: decision.version,
        original: decision.statement, text: decision.statement, agreed, unchecked: decision.unchecked,
        createdAt: new Date(decision.at).toISOString(), replaces: decision.replaces,
      });
      store.writeDecisions(records);
    },
  });
  // Keep agreed proposals available for later discussion. Votes and open checks belong to the live session.
  meeting.decisions = store.db.decisions
    .filter((item) => item.groupCode === code && item.meetingId === logMeetingId)
    .map((item, index) => ({
      id: item.id, unchecked: item.unchecked, checkId: item.unchecked ? undefined : `archived_${item.id}`, version: item.version ?? index + 1,
      statement: item.original, at: Date.parse(item.createdAt), replaces: item.replaces, replacedBy: item.replacedBy,
    }));

  // Earlier team chat is context for the agents, not new ideas for this meeting.
  const history = (store.db.chats[code] ?? []).slice(-HISTORY);
  history.forEach((line, index) => {
    meeting.group.push({
      id: `h_${index + 1}`,
      ...(line.clientId ? { clientId: line.clientId } : {}),
      author: line.author,
      kind: line.kind,
      text: line.text,
      at: line.at,
      ...(line.anonymous ? { anonymous: true } : {}),
      ...(line.quote ? { quote: line.quote } : {}),
      ...(line.note ? { note: line.note } : {}),
      ...(line.attachments ? { attachments: line.attachments } : {}),
    });
  });
  // The silence trigger should wait for this meeting's own posts.
  (meeting as unknown as { userMsgsAtLastAngleRun: number }).userMsgsAtLastAngleRun = history.filter(
    (line) => line.kind === "user",
  ).length;

  // Demo teammates are in the room from the start, so the scripted lines can be posted as theirs.
  for (const bot of group.demo?.bots ?? []) meeting.join(bot);

  const room: Room = {
    key: meeting.id,
    code,
    meetingId,
    instance: randomUUID().slice(0, 8),
    meeting,
    typists: new Map(),
    savedGroup: meeting.group.length,
  };
  rooms.set(room.key, room);
  return room;
}

/** POST /api/rooms/join { code, meetingId } — enter the room of a group meeting. */
export function joinRoom(name: string, body: Body) {
  const group = memberGroup(text(body.code), name);
  const requested = text(body.meetingId).replace(/[^\w-]/g, "").slice(0, 80);
  const meetingId = requested && findMeeting(group.code, requested) ? requested : "general";
  const key = `${group.code}.${meetingId}`;
  const room = rooms.get(key) ?? createRoom(group.code, meetingId, name);
  if (!room.meeting.participants.includes(name)) room.meeting.join(name);
  return { roomKey: key };
}

/** Group actions return once stored; agent work continues and shows up on the next poll. */
async function run(room: Room, job: Promise<void>) {
  await Promise.race([job, Promise.resolve()]);
  job
    .catch((error) => console.error("[CrossCheck] background agent work failed:", error))
    .finally(() => save(room));
  save(room);
  return acknowledge;
}

function shareMode(value: unknown): "named" | "anonymous" {
  if (value !== "named" && value !== "anonymous") throw new HttpError(400, "Choose how to share the confirmed text");
  return value;
}

function readQuote(value: unknown): Quote | undefined {
  if (!value || typeof value !== "object") return undefined;
  const quote = value as Body;
  const quoteText = text(quote.text).trim().slice(0, 2000);
  return quoteText ? { author: text(quote.author).trim().slice(0, 60) || "Someone", text: quoteText } : undefined;
}

function readClientId(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value) ? value : undefined;
}

/** /api/rooms/:key/<action> for a signed-in member. */
export async function roomAction(name: string, key: string, action: string, body: Body) {
  const room = rooms.get(key);
  if (!room) throw new HttpError(404, "Room not found. Join again.");
  memberGroup(room.code, name);
  const { meeting } = room;
  if (action === "POST typing") {
    if (!meeting.participants.includes(name)) throw new HttpError(409, "Join the meeting first.");
    if (typeof body.active !== "boolean" || typeof body.composerId !== "string" || !/^[\w-]{1,64}$/.test(body.composerId)) {
      throw new HttpError(400, "Invalid typing update.");
    }
    const id = `${name}:${body.composerId}`;
    if (body.active) room.typists.set(id, { name, expires: Date.now() + 5_000 });
    else room.typists.delete(id);
    return acknowledge;
  }
  if (!meeting.participants.includes(name)) meeting.join(name);

  switch (action) {
    case "GET view":
      return {
        ...meeting.view(name),
        teamTyping: otherTypists(room, name),
        meetingId: room.meetingId,
        // This meeting's decision log as saved (with any wording fixes by members).
        log: store.db.decisions.filter(
          (d) => d.groupCode === room.code && d.meetingId === (room.meetingId === "general" ? null : room.meetingId),
        ),
      };
    case "POST group": {
      const quote = readQuote(body.quote);
      const attachments = readAttachments(name, body.attachments);
      const typed = text(body.text).trim();
      if (typeof body.composerId === "string") room.typists.delete(`${name}:${body.composerId}`);
      const posted = await run(room, meeting.postGroupMessage(name, typed || (attachments ? "" : quote?.text || ""), {
        quote, attachments, clientId: readClientId(body.clientId),
      }));
      demoAfterPost(room, name);
      return posted;
    }
    case "POST private": {
      const intent = body.intent;
      if (intent !== undefined && intent !== "invite_brainstorm") throw new HttpError(400, "Unknown private intent");
      await meeting.sendPrivateMessage(name, text(body.text), {
        clientId: readClientId(body.clientId),
        cardId: text(body.cardId) || undefined,
        groupMessageId: text(body.groupMessageId) || undefined,
        intent,
        attachments: readAttachments(name, body.attachments),
        quote: readQuote(body.quote),
      });
      return acknowledge;
    }
    case "POST share": {
      const shared = await run(room, meeting.shareCard(name, text(body.cardId), text(body.text), shareMode(body.mode)));
      demoAfterPost(room, name);
      return shared;
    }
    case "POST concern":
      return run(room, meeting.raiseConcern(name, text(body.cardId), shareMode(body.mode), text(body.text)));
    case "POST dismiss":
      meeting.dismissCard(name, text(body.cardId));
      return acknowledge;
    case "POST angle":
      return run(room, meeting.requestAngle(name, text(body.angle), "find_contribution"));
    case "POST angle/find":
      return run(room, meeting.findAngleNow(name));
    case "POST check/answer":
      if (typeof body.approve !== "boolean") throw new HttpError(400, "Choose whether to approve this proposal");
      {
        const answered = await run(room, meeting.answerCheck(name, text(body.checkId), text(body.label), body.approve));
        demoBotsAnswer(room, name, text(body.checkId), text(body.label));
        return answered;
      }
    case "POST check/revise":
      return run(room, meeting.reviseCheck(name, text(body.checkId), text(body.decision)));
    case "POST check/start":
      return run(room, meeting.startCheck(name));
    case "POST table/start":
      return run(room, meeting.table.start(name, text(body.threadId)));
    case "POST table/vote":
      if (typeof body.ok !== "boolean") throw new HttpError(400, "Choose OK or Not OK");
      meeting.table.vote(name, text(body.threadId), body.ok);
      return acknowledge;
    case "POST table/reply":
      return run(room, meeting.table.reply(name, text(body.draftId), typeof body.text === "string" ? body.text : null));
    case "POST table/speak":
      if (typeof body.send !== "boolean") throw new HttpError(400, "Choose whether to send it");
      return run(room, meeting.table.answer(name, text(body.draftId), body.send, text(body.text)));
    case "POST reopen":
      if (typeof body.reopen !== "boolean") throw new HttpError(400, "Choose whether to revisit the decision");
      meeting.answerRevisit(name, text(body.recordId), body.reopen);
      save(room);
      return acknowledge;
    case "POST demo/start":
      startDemoScript(room, name);
      return acknowledge;
    case "POST check/compare":
      return run(room, meeting.compareNow(name));
    case "POST check/cancel":
      meeting.cancelCheck(name, text(body.checkId));
      save(room);
      return acknowledge;
    case "POST check/delete":
      meeting.deleteCheck(name, text(body.checkId));
      save(room);
      return acknowledge;
    default:
      throw new HttpError(404, "Unknown endpoint");
  }
}

/** Posts scripted lines one by one, each after a moment of "typing". */
function postScript(room: Room, lines: { author: string; text: string; delayMs: number; quote?: Quote }[], quiet = false) {
  let wait = 0;
  for (const line of lines) {
    const typingFrom = wait + 300;
    wait += line.delayMs;
    const postAt = wait;
    setTimeout(() => room.typists.set(`${line.author}:demo`, { name: line.author, expires: Date.now() + postAt - typingFrom + 500 }), typingFrom);
    setTimeout(() => {
      room.typists.delete(`${line.author}:demo`);
      if (!room.meeting.participants.includes(line.author)) return;
      if (quiet) {
        room.meeting.postScriptedLine(line.author, line.text);
        save(room);
        return;
      }
      void run(room, room.meeting.postGroupMessage(line.author, line.text, line.quote ? { quote: line.quote } : {}));
    }, postAt);
  }
}

/**
 * Demo groups: the guest posted in the team chat. The first post that reads like an idea gets the teammates'
 * agreement (quoting it, so the Moderator sees what they agree to and can open a check). A shorter post gets
 * one nudge toward the Personal Agent instead.
 */
function demoAfterPost(room: Room, guest: string) {
  const group = store.db.groups[room.code];
  const demo = group?.demo;
  if (!demo || demo.agreed || group.createdBy !== guest) return;
  const post = [...room.meeting.group].reverse().find((line) =>
    line.kind === "user" && (line.author === guest || line.anonymous) && !demo.bots.includes(line.author));
  if (!post) return;
  const words = post.text.trim().split(/\s+/).filter(Boolean).length;
  if (words < 6) {
    if (demo.nudged) return;
    demo.nudged = true;
    store.save();
    postScript(room, DEMO_NUDGE.map((line) => ({ ...line, text: line.text.replace("{me}", guest) })), true);
    return;
  }
  demo.agreed = true;
  store.save();
  const quote = { author: post.author, text: post.text };
  postScript(room, DEMO_AGREE.map((line, index) => ({
    ...line, text: line.text.replace("{me}", post.anonymous ? "that" : guest), ...(index === DEMO_AGREE.length - 1 ? { quote } : {}),
  })));
}

/**
 * Demo groups: once the guest answers an agreement check, the teammates answer too. In the first check the last
 * teammate reads it another way, so the guest sees the answers split and the agents' table find a compromise.
 * Later checks are answered the guest's way.
 */
function demoBotsAnswer(room: Room, guest: string, checkId: string, label: string) {
  const demo = store.db.groups[room.code]?.demo;
  const check = room.meeting.check;
  if (!demo || !label || !check || check.id !== checkId) return;
  const other = check.options.find((option) => option !== label && !isUnsure(option));
  const split = !demo.split && Boolean(other);
  if (split) {
    demo.split = true;
    store.save();
  }
  demo.bots.forEach((bot, index) => {
    const answer = split && index === demo.bots.length - 1 ? other! : label;
    setTimeout(() => {
      const open = room.meeting.check;
      if (!open || open.id !== checkId || open.status !== "collecting" || open.answers[bot] || !open.askedOf.includes(bot)) return;
      void run(room, room.meeting.answerCheck(bot, checkId, answer, true));
    }, 1500 + index * 1300);
  });
}

/** Demo groups: the teammates tap OK on a compromise once it is put to a vote. */
function demoBotsVote(room: Room) {
  const demo = store.db.groups[room.code]?.demo;
  if (!demo) return;
  for (const thread of room.meeting.table.threads) {
    const vote = thread.vote;
    if (!vote || vote.status !== "open") continue;
    const bot = demo.bots.find((name) => vote.voters.includes(name) && !(name in vote.votes));
    if (bot) room.meeting.table.vote(bot, thread.id, true);
  }
}

/** Demo groups: after the tutorial, the scripted teammates post their opening lines, typing first. Runs once. */
function startDemoScript(room: Room, guest: string) {
  const group = store.db.groups[room.code];
  const demo = requireDemo(group);
  if (demo.started || group.createdBy !== guest) return;
  demo.started = true;
  store.save();
  // The opening lines are small talk: the Moderator does not treat them as a question to the team.
  postScript(room, DEMO_SCRIPT.map((line) => ({ ...line, text: line.text.replace("{me}", guest) })), true);
}

export function errorStatus(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof PersonalAgentUnavailable) return 503;
  return 400;
}

function otherTypists(room: Room, viewer: string): string[] {
  const now = Date.now();
  const names = new Set<string>();
  for (const [id, typing] of room.typists) {
    if (typing.expires <= now) room.typists.delete(id);
    else if (typing.name !== viewer) names.add(typing.name);
  }
  return [...names];
}

/** Time-based rules (silence → missing angle, check timeout). Called every few seconds. */
export function tickRooms() {
  for (const room of rooms.values()) {
    try {
      demoBotsVote(room);
    } catch (error) {
      console.error("[CrossCheck] demo vote failed:", error);
    }
    room.meeting
      .tick()
      .catch((error) => console.error("[CrossCheck] background meeting update failed:", error))
      .finally(() => save(room));
  }
}

/** Copy new team chat lines into the store. */
function save(room: Room) {
  const { meeting } = room;
  while (room.savedGroup < meeting.group.length) {
    const line = meeting.group[room.savedGroup++];
    store.appendChat(room.code, {
      id: `${room.instance}-${line.id}`,
      ...(line.clientId ? { clientId: line.clientId } : {}),
      author: line.author,
      kind: line.kind,
      text: line.text,
      at: line.at,
      ...(line.anonymous ? { anonymous: true } : {}),
      ...(line.quote ? { quote: line.quote } : {}),
      ...(line.note ? { note: line.note } : {}),
      ...(line.attachments ? { attachments: line.attachments } : {}),
    });
  }
}

/** Tests: forget every room. */
export function resetRooms() {
  rooms.clear();
}

// Groups, meetings and decision logs of the signed-in member.

import { randomBytes } from "node:crypto";
import type { Attachment, Quote } from "../agents/protocol";
import { HttpError } from "./auth";
import { store, type DecisionRecord, type GroupRecord, type MeetingRecord } from "./store";

type Body = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isMember = (group: GroupRecord, name: string) =>
  group.members.some((member) => member.toLowerCase() === name.toLowerCase());

export function cleanCode(value: unknown) {
  return text(value).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
}

function makeCode() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  for (;;) {
    const code = Array.from(randomBytes(6), (byte) => alphabet[byte % alphabet.length]).join("");
    if (!store.db.groups[code]) return code;
  }
}

/** The group, if this member belongs to it. */
export function memberGroup(code: string, name: string): GroupRecord {
  const group = store.db.groups[cleanCode(code)];
  if (!group) throw new HttpError(404, "No group has that code.");
  if (!isMember(group, name)) throw new HttpError(403, "Join this group first.");
  return group;
}

const meetingsOf = (code: string) =>
  store.db.meetings.filter((m) => m.groupCode === code).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
const decisionsOf = (code: string) =>
  store.db.decisions.filter((d) => d.groupCode === code).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const openedKey = (name: string, code: string) => `${name.toLowerCase()}|${code}`;

/** GET /api/groups */
export function listGroups(name: string) {
  return Object.values(store.db.groups)
    .filter((group) => isMember(group, name))
    .map((group) => ({
      ...group,
      meetings: meetingsOf(group.code),
      decisionCount: decisionsOf(group.code).length,
      openedAt: store.db.opened[openedKey(name, group.code)] ?? group.createdAt,
    }))
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
}

/** POST /api/groups { title } */
export function createGroup(name: string, body: Body) {
  const title = text(body.title).slice(0, 80);
  if (!title) throw new HttpError(400, "Give the group a name.");
  const group: GroupRecord = {
    code: makeCode(),
    title,
    createdBy: name,
    createdAt: new Date().toISOString(),
    members: [name],
  };
  store.db.groups[group.code] = group;
  store.db.opened[openedKey(name, group.code)] = group.createdAt;
  store.save();
  return group;
}

/** POST /api/groups/join { code } */
export function joinGroup(name: string, body: Body) {
  const group = store.db.groups[cleanCode(body.code)];
  if (!group) throw new HttpError(404, "No group has that code. Check it with whoever invited you.");
  if (!isMember(group, name)) group.members.push(name);
  store.db.opened[openedKey(name, group.code)] = new Date().toISOString();
  store.save();
  return group;
}

/** GET /api/groups/:code — also marks the group as just opened by this member. */
export function groupDetail(name: string, code: string) {
  const group = memberGroup(code, name);
  store.db.opened[openedKey(name, group.code)] = new Date().toISOString();
  store.save();
  return { group, meetings: meetingsOf(group.code), decisions: decisionsOf(group.code) };
}

/** POST /api/groups/:code/meetings { title, startsAt } */
export function scheduleMeeting(name: string, code: string, body: Body): MeetingRecord {
  const group = memberGroup(code, name);
  const title = text(body.title).slice(0, 60);
  const startsAt = new Date(text(body.startsAt));
  if (!title) throw new HttpError(400, "Name the meeting.");
  if (Number.isNaN(startsAt.getTime())) throw new HttpError(400, "Pick a date and time.");
  const meeting: MeetingRecord = {
    id: `mtg_${randomBytes(8).toString("hex")}`,
    groupCode: group.code,
    title,
    startsAt: startsAt.toISOString(),
    createdBy: name,
    createdAt: new Date().toISOString(),
  };
  store.db.meetings.push(meeting);
  store.save();
  return meeting;
}

/** PATCH /api/groups/:code/decisions/:id { text } — members may correct the wording; the agreed original is kept. */
export function editDecision(name: string, code: string, id: string, body: Body): DecisionRecord {
  const group = memberGroup(code, name);
  const decision = store.db.decisions.find((d) => d.id === id && d.groupCode === group.code);
  if (!decision) throw new HttpError(404, "Decision not found.");
  const next = text(body.text).slice(0, 500);
  if (!next) throw new HttpError(400, "A decision cannot be empty.");
  if (next === decision.text) return decision;
  const updated = { ...decision, text: next, editedBy: name, editedAt: new Date().toISOString() };
  store.writeDecisions(store.db.decisions.map((item) => item === decision ? updated : item));
  return updated;
}

export function findMeeting(code: string, meetingId: string): MeetingRecord | undefined {
  return store.db.meetings.find((m) => m.groupCode === code && m.id === meetingId);
}

function formatMessage(message: { at: number; text: string; attachments?: Attachment[]; quote?: Quote }, author: string) {
  const lines = [`[${new Date(message.at).toISOString()}] ${author}`];
  if (message.quote) lines.push(`Replying to ${message.quote.author}: ${message.quote.text}`);
  if (message.text) lines.push(message.text);
  for (const file of message.attachments ?? []) lines.push(`Attachment: ${file.name}`);
  return lines.join("\n");
}

function privateChatText(code: string, name: string) {
  const chats = Object.entries(store.privateChatsFor(code, name))
    .filter(([, messages]) => messages.length)
    .sort(([, a], [, b]) => a[0].at - b[0].at);
  return chats.map(([id, messages]) => {
    const meeting = findMeeting(code, id);
    const heading = meeting ? `Meeting: ${meeting.title} (${meeting.startsAt})` : "General chat";
    const turns = messages.map(message => formatMessage(message, message.type === "user" ? name : "Personal Agent"));
    return [heading, ...turns].join("\n\n");
  }).join("\n\n");
}

function decisionText(code: string) {
  const decisions = decisionsOf(code);
  const numbers = new Map(decisions.map((d, i) => [d.id, i + 1]));
  return decisions.map((decision, index) => {
    const meeting = decision.meetingId && findMeeting(code, decision.meetingId);
    const lines = [`#${index + 1} · ${meeting ? meeting.title : "General chat"} · ${decision.createdAt}`, decision.text];
    if (decision.unchecked) lines.push("Recorded without an agreement check.");
    if (decision.agreed) lines.push(`Agreed: ${decision.agreed}`);
    if (decision.editedAt) lines.push(`Originally agreed: ${decision.original}`, `Edited by ${decision.editedBy} at ${decision.editedAt}`);
    if (decision.replaces) lines.push(`Replaces: #${numbers.get(decision.replaces) ?? decision.replaces}`);
    if (decision.replacedBy) lines.push(`Replaced by: #${numbers.get(decision.replacedBy) ?? decision.replacedBy}`);
    return lines.join("\n");
  }).join("\n\n");
}

/** All saved meetings in the group. The session determines whose private turns to include. */
export function exportChat(name: string, code: string) {
  const group = memberGroup(code, name);
  const team = (store.db.chats[group.code] ?? []).slice().sort((a, b) => a.at - b.at)
    .map(message => formatMessage(message, message.anonymous ? "Anonymous" : message.author)).join("\n\n");
  const sections = [
    `CrossCheck · ${group.title}`,
    `Team conversation\n\n${team || "No team messages yet."}`,
    `Personal Agent conversation · ${name}\n\n${privateChatText(group.code, name) || "No saved private messages."}`,
    `Decision log\n\n${decisionText(group.code) || "No decisions recorded yet."}`,
  ];
  return { transcript: sections.join("\n\n") + "\n" };
}

export function exportPrivateChats(name: string, code: string) {
  const group = memberGroup(code, name);
  const content = privateChatText(group.code, name);
  if (!content) throw new HttpError(404, "You have no saved Personal Agent conversations in this group yet.");
  return { transcript: `CrossCheck · ${group.title}\nPrivate conversations of ${name}\n\n${content}\n` };
}

export function exportDecisionLog(name: string, code: string) {
  const group = memberGroup(code, name);
  const content = decisionText(group.code);
  if (!content) throw new HttpError(404, "This group has no agreed decisions to export yet.");
  return { transcript: `CrossCheck · ${group.title}\nDecision log\n\n${content}\n` };
}

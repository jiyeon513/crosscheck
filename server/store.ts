// Everything the app keeps between requests: accounts, sessions, groups, meetings, decisions and the
// team chat of each group. Stored as one JSON file in DATA_DIR (default ./data), written shortly after
// each change. Small and dependency-free on purpose; swap for a database if the app grows.

import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Attachment, ModeratorNote, PrivateMessage, Quote } from "../agents/protocol";

export type User = { name: string; salt: string; hash: string; createdAt: string; /** A demo guest (server/demo.ts): no password. */ demo?: boolean };
export type Session = { name: string; createdAt: string };
/** A demo group (server/demo.ts): a fixed topic, scripted teammates, and whether the opening script has run. */
export type DemoInfo = {
  topic: string;
  bots: string[];
  /** The opening script has run. */
  started: boolean;
  /** The teammates were nudged once to bring an idea. */
  nudged?: boolean;
  /** The teammates agreed to the guest's idea. */
  agreed?: boolean;
  /** A teammate answered the first agreement check another way, to show the agents' table. */
  split?: boolean;
};
export type GroupRecord = { code: string; title: string; createdBy: string; createdAt: string; members: string[]; demo?: DemoInfo };
export type MeetingRecord = {
  id: string;
  groupCode: string;
  title: string;
  startsAt: string;
  createdBy: string;
  createdAt: string;
};
export type DecisionRecord = {
  id: string;
  groupCode: string;
  meetingId: string | null;
  /** Current wording. Members can edit it; the wording everyone agreed on stays in `original`. */
  text: string;
  original: string;
  /** "3/3": how many agreed when the Moderator recorded it. */
  agreed: string;
  version?: number;
  /** Recorded without a check: nothing in it could be read two ways (agents/meeting.ts recordWithoutCheck). */
  unchecked?: boolean;
  createdAt: string;
  editedBy?: string;
  editedAt?: string;
  /** The earlier decision this one replaced, after the team revisited it. */
  replaces?: string;
  /** The later decision that replaced this one. */
  replacedBy?: string;
};
export type ChatRecord = {
  id: string;
  clientId?: string;
  author: string;
  kind: "user" | "moderator";
  text: string;
  at: number;
  anonymous?: boolean;
  quote?: Quote;
  note?: ModeratorNote;
  attachments?: Attachment[];
};

/** An uploaded file or picture. The bytes live in <DATA_DIR>/uploads/<id>. */
export type FileRecord = { id: string; name: string; type: string; size: number; uploadedBy: string; createdAt: string };

type Data = {
  users: Record<string, User>; // key: lower-case name
  sessions: Record<string, Session>; // key: token
  groups: Record<string, GroupRecord>; // key: code
  meetings: MeetingRecord[];
  decisions: DecisionRecord[];
  chats: Record<string, ChatRecord[]>; // key: group code
  privateChats: Record<string, Record<string, PrivateMessage[]>>; // group + member, then meeting id
  opened: Record<string, string>; // key: "<lower-case name>|<code>", last time the member opened the group
  files: Record<string, FileRecord>; // key: file id
};

function empty(): Data {
  return { users: {}, sessions: {}, groups: {}, meetings: [], decisions: [], chats: {}, privateChats: {}, opened: {}, files: {} };
}

class Store {
  private data: Data = empty();
  private file = "";
  private timer: NodeJS.Timeout | undefined;
  /** Where uploaded files are kept. */
  uploadsDir = "";

  /** Load from DATA_DIR. With `memory`, nothing is read or written (tests). */
  open(options: { memory?: boolean } = {}) {
    clearTimeout(this.timer);
    this.data = empty();
    if (options.memory) {
      this.file = "";
      this.uploadsDir = mkdtempSync(join(tmpdir(), "crosscheck-uploads-"));
      return;
    }
    const dir = resolve(process.env.DATA_DIR || "data");
    mkdirSync(dir, { recursive: true });
    this.uploadsDir = join(dir, "uploads");
    mkdirSync(this.uploadsDir, { recursive: true });
    this.file = join(dir, "crosscheck.json");
    try {
      this.data = { ...empty(), ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<Data>) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  get db(): Data {
    return this.data;
  }

  /** Call after every change. Writes are batched and atomic (temp file + rename). */
  save() {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    if (!this.file) return;
    clearTimeout(this.timer);
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(temp, this.file);
  }

  appendChat(code: string, record: ChatRecord) {
    const list = (this.data.chats[code] ??= []);
    list.push(record);
    this.save();
  }

  privateChatsFor(code: string, user: string): Readonly<Record<string, PrivateMessage[]>> {
    return this.data.privateChats[`${code}|${user.toLowerCase()}`] ?? {};
  }

  writeDecisions(records: DecisionRecord[]) {
    const previous = this.data.decisions;
    this.data.decisions = records;
    try {
      this.flush();
    } catch (error) {
      this.data.decisions = previous;
      throw error;
    }
  }

  appendPrivateExchange(code: string, meetingId: string, user: string, exchange: PrivateMessage[]) {
    const chats = (this.data.privateChats[`${code}|${user.toLowerCase()}`] ??= {});
    const messages = (chats[meetingId] ??= []);
    const count = messages.length;
    messages.push(...exchange);
    try {
      // A successful private reply acknowledges both turns only after the atomic write.
      this.flush();
    } catch (error) {
      messages.length = count;
      throw error;
    }
  }
}

export const store = new Store();

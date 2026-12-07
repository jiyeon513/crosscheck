// The server API used by the web app, end to end over HTTP with offline fixture models.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { useFixtureGenerator } from "../agents/llm";
import type { Card } from "../agents/protocol";
import { startServer } from "../server/index";
import { resetRooms } from "../server/rooms";
import { store } from "../server/store";
import { enableFixtureModels, fixtureResponse } from "./mocks";

enableFixtureModels();
store.open({ memory: true });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

test("accounts, meetings, private exports and agreed decisions survive a server restart", async () => {
  const previousDir = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "crosscheck-history-test-"));
  const dbFile = join(dir, "crosscheck.json");
  writeFileSync(dbFile, JSON.stringify({ decisions: [] })); // existing store without privateChats
  process.env.DATA_DIR = dir;
  store.open();
  let server = startServer(0);
  await once(server, "listening");
  const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tokens = new Map<string, string>();

  async function call(method: string, path: string, user: string | null, body?: object): Promise<Json> {
    const response = await fetch(base() + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(user && tokens.get(user) ? { Authorization: `Bearer ${tokens.get(user)}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await response.json()) as Json;
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    return data;
  }
  async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean) {
    for (let i = 0; i < 50; i++) {
      const value = await read();
      if (ok(value)) return value;
      await delay(20);
    }
    throw new Error("timed out");
  }
  const cards = (view: Json): Card[] => view.private.flatMap((i: Json) => (i.type === "card" ? [i.card] : []));

  try {
    // Accounts: each person signs up; wrong passwords and taken names are refused.
    for (const name of ["Minsu", "Jiwoo", "Taeho"]) {
      tokens.set(name, (await call("POST", "/api/auth/signup", null, { name, password: `${name}-secret` })).token);
    }
    await assert.rejects(call("POST", "/api/auth/signup", null, { name: "minsu", password: "another1" }), /taken/);
    await assert.rejects(call("POST", "/api/auth/login", null, { name: "Minsu", password: "wrong-pass" }), /Wrong/);
    tokens.set("Minsu", (await call("POST", "/api/auth/login", null, { name: "Minsu", password: "Minsu-secret" })).token);
    await assert.rejects(call("GET", "/api/groups", null), /log in/);

    // Groups: Minsu creates one; the others join with the code; each sees only their own groups.
    const group = await call("POST", "/api/groups", "Minsu", { title: "CS473 · Final project" });
    const chatExport = `/api/groups/${group.code}/private-chats/export`;
    const logExport = `/api/groups/${group.code}/decisions/export`;
    const combinedExport = `/api/groups/${group.code}/export`;
    for (const path of [combinedExport, chatExport, logExport]) {
      await assert.rejects(call("GET", path, null), { status: 401 });
      await assert.rejects(call("GET", path, "Jiwoo"), { status: 403 });
    }
    const empty = (await call("GET", combinedExport, "Minsu")).transcript;
    assert.match(empty, /Team conversation\n\nNo team messages yet\./);
    assert.match(empty, /Personal Agent conversation · Minsu\n\nNo saved private messages\./);
    assert.match(empty, /Decision log\n\nNo decisions recorded yet\./);
    await assert.rejects(call("GET", `/api/groups/${group.code}`, "Jiwoo"), /Join this group/);
    await call("POST", "/api/groups/join", "Jiwoo", { code: group.code.toUpperCase() });
    await call("POST", "/api/groups/join", "Taeho", { code: group.code });
    assert.equal((await call("GET", "/api/groups", "Jiwoo")).length, 1);
    const startsAt = new Date().toISOString();
    const meeting = await call("POST", `/api/groups/${group.code}/meetings`, "Minsu", { title: "Topic meeting", startsAt });

    // The meeting room. The first one in is the host.
    let key = "";
    for (const name of ["Minsu", "Jiwoo", "Taeho"]) {
      key = (await call("POST", "/api/rooms/join", name, { code: group.code, meetingId: meeting.id })).roomKey;
    }
    assert.equal(key, `${group.code}.${meeting.id}`);
    const view = (name: string) => call("GET", `/api/rooms/${key}/view`, name);
    const act = (name: string, action: string, body: object) => call("POST", `/api/rooms/${key}/${action}`, name, body);
    assert.equal((await view("Minsu")).isHost, true);
    assert.equal((await view("Jiwoo")).isHost, false);

    // Taeho thinks privately. Jiwoo asks the Moderator about a missing angle (any member can);
    // only Taeho's agent finds a related note, so only Taeho gets a suggestion. He shares it anonymously.
    const privateSend = "1".repeat(32), groupSend = "2".repeat(32);
    await act("Taeho", "private", { text: "I found that campus Wi-Fi access counts are public.", clientId: privateSend });
    await act("Jiwoo", "group", { text: "What about predicting how crowded the cafeteria gets?", clientId: groupSend });
    await act("Jiwoo", "angle", { angle: "using real campus data" });
    const taeho = await until(() => view("Taeho"), (v) => cards(v).some((c) => c.kind === "share_suggestion"));
    assert.equal(taeho.private.filter((m: Json) => m.type === "user" && m.clientId === privateSend).length, 1);
    assert.equal(taeho.group.filter((m: Json) => m.clientId === groupSend).length, 1);
    assert.ok(!JSON.stringify(await view("Jiwoo")).includes(privateSend));
    assert.equal(cards(await view("Jiwoo")).some((c) => c.kind === "share_suggestion"), false);
    const suggestion = cards(taeho).find((c) => c.kind === "share_suggestion")!;
    await act("Taeho", "share", { cardId: suggestion.id, text: "Wi-Fi counts could measure crowding.", mode: "anonymous" });
    await until(() => view("Minsu"), (v) => v.group.some((m: Json) => m.anonymous));

    // A quoted reply keeps its quote.
    await act("Jiwoo", "group", { text: "Yes!", quote: { author: "Anonymous", text: "Wi-Fi counts could measure crowding." } });
    assert.ok((await view("Minsu")).group.some((m: Json) => m.quote?.author === "Anonymous"));

    // Jiwoo settles it in the chat; the Moderator opens a check; everyone answers the same reading; it is recorded.
    const settled = "Let's go with predicting crowding in the library and cafeteria.";
    await act("Jiwoo", "group", { text: settled });
    await until(() => view("Minsu"), (v) => v.agreement?.status === "collecting");
    // Dragging a message into the decision log no longer proposes it.
    await assert.rejects(act("Jiwoo", "propose", { text: "Anything" }));
    for (const name of ["Minsu", "Jiwoo", "Taeho"]) {
      const check = cards(await view(name)).find((c) => c.kind === "understanding_check" && c.status === "open")!;
      assert.ok(check && check.kind === "understanding_check");
      await act(name, "check/answer", { checkId: check.checkId, label: "Yes, as stated", approve: true });
    }
    const agreed = await until(() => view("Minsu"), (v) => v.log.length === 1);
    const statement = agreed.log[0].text;
    assert.match(statement, /predicting crowding in the library and cafeteria/i);
    assert.equal(agreed.log[0].agreed, "3/3");
    assert.equal(JSON.parse(readFileSync(dbFile, "utf8")).decisions[0].agreed, "3/3");

    // Members can fix the wording later; the agreed original is kept. The group page shows it.
    await call("PATCH", `/api/groups/${group.code}/decisions/${agreed.log[0].id}`, "Taeho", {
      text: "Predict crowding in the library and cafeteria (pilot)",
    });
    const detail = await call("GET", `/api/groups/${group.code}`, "Jiwoo");
    assert.equal(detail.decisions[0].text, "Predict crowding in the library and cafeteria (pilot)");
    assert.equal(detail.decisions[0].original, statement);
    assert.equal(detail.decisions[0].editedBy, "Taeho");

    // The team chat is saved for the next meeting's room.
    assert.ok((store.db.chats[group.code] ?? []).length >= 4);

    // Privacy: nobody else's view contains Taeho's private note.
    for (const name of ["Minsu", "Jiwoo"]) {
      assert.equal(JSON.stringify(await view(name)).includes("Wi-Fi access counts are public"), false);
    }

    const turns = (await view("Taeho")).private.filter((i: Json) => i.type !== "card");
    const otherRoom = (await call("POST", "/api/rooms/join", "Taeho", { code: group.code })).roomKey;
    const newMeetingView = await call("GET", `/api/rooms/${otherRoom}/view`, "Taeho");
    assert.deepEqual(newMeetingView.private, []);
    assert.ok(newMeetingView.group.some((message: Json) => message.text === settled));
    await call("POST", `/api/rooms/${otherRoom}/private`, "Taeho", { text: "A separate general-room note." });
    await act("Minsu", "private", { text: "Minsu's private timing note." });

    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRooms();
    store.open(); // reload the on-disk data, without flushing at shutdown
    server = startServer(0);
    await once(server, "listening");
    const mine = (await call("GET", chatExport, "Taeho")).transcript;
    assert.ok(mine.includes(turns[0].text) && mine.includes(turns[1].text));
    assert.match(mine, /Topic meeting/);
    assert.match(mine, /General chat[\s\S]*separate general-room note/);
    assert.doesNotMatch(mine, /Minsu's private timing note/);
    const theirs = (await call("GET", chatExport + "?user=Taeho", "Minsu")).transcript;
    assert.match(theirs, /Minsu's private timing note/);
    assert.ok(!theirs.includes(turns[0].text));
    await assert.rejects(call("GET", chatExport, "Jiwoo"), { status: 404 });
    const logText = (await call("GET", logExport, "Jiwoo")).transcript;
    assert.ok(logText.includes(statement) && logText.includes(detail.decisions[0].text));
    assert.match(logText, /Agreed: 3\/3/);
    assert.match(logText, /Edited by Taeho/);
    assert.ok(!logText.includes(turns[0].text));

    const combined = (await call("GET", combinedExport, "Taeho")).transcript as string;
    const [team, personalAndLog] = combined.split("\n\nPersonal Agent conversation · Taeho\n\n");
    const [personal, log] = personalAndLog.split("\n\nDecision log\n\n");
    assert.match(team, /Team conversation/);
    assert.match(team, /\] Anonymous\nWi-Fi counts could measure crowding\./);
    assert.match(team, /\] Jiwoo\nReplying to Anonymous: Wi-Fi counts could measure crowding\.\nYes!/);
    assert.ok(team.includes(settled) && !team.includes(turns[0].text));
    assert.ok(personal.includes(turns[0].text) && personal.includes(turns[1].text));
    assert.match(personal, /Topic meeting[\s\S]+General chat[\s\S]+separate general-room note/);
    assert.ok(log.includes(statement) && log.includes(detail.decisions[0].text));
    assert.match(log, /Agreed: 3\/3/);
    assert.doesNotMatch(combined, /Minsu's private timing note/);
    const asMinsu = (await call("GET", combinedExport + "?user=Taeho", "Minsu")).transcript;
    assert.match(asMinsu, /Minsu's private timing note/);
    assert.ok(!asMinsu.includes(turns[0].text));
    const asJiwoo = (await call("GET", combinedExport, "Jiwoo")).transcript;
    assert.match(asJiwoo, /No saved private messages\./);
    assert.ok(asJiwoo.includes(settled) && asJiwoo.includes(detail.decisions[0].text));

    await call("POST", "/api/rooms/join", "Taeho", { code: group.code, meetingId: meeting.id });
    const restored = await view("Taeho");
    assert.equal(restored.group.filter((m: Json) => m.clientId === groupSend).length, 1);
    assert.deepEqual(restored.private, turns);
    assert.deepEqual(restored.log, detail.decisions);
    assert.equal(restored.decisions[0].id, detail.decisions[0].id);
    await act("Taeho", "private", { text: "Draft this for the group." });
    const continued = await view("Taeho");
    assert.ok(cards(continued).some(c => c.kind === "share_suggestion" && c.draft === turns[0].text));
    assert.equal(new Set(continued.private.map((i: Json) => i.id)).size, continued.private.length);

    // Revisit an agreement from before the restart. Both versions must refer to the same saved IDs.
    useFixtureGenerator((prompt, context) => prompt === "moderator/detect_decision"
      ? { is_decision: false, challenged: 1, reason: "A member asked to revisit." }
      : fixtureResponse(prompt, context));
    await act("Taeho", "group", { text: "Could we revisit our decision?" });
    await until(() => view("Taeho"), (v) => v.discussing?.status === "asking");
    enableFixtureModels();
    await act("Taeho", "reopen", { recordId: restored.log[0].id, reopen: true });
    await act("Taeho", "group", { text: "Let's go with the library alone." });
    const revised = await until(() => view("Taeho"), (v) => v.agreement?.status === "collecting");
    assert.equal(revised.agreement.approvedCount, 0);
    await assert.rejects(act("Taeho", "check/answer", { checkId: agreed.agreement.checkId, label: "Old", approve: true }));
    await act("Taeho", "check/answer", { checkId: revised.agreement.checkId, label: "Library only", approve: true });
    const replaced = await until(() => view("Taeho"), (v) => v.log.length === 2);
    assert.equal(replaced.log[0].replacedBy, replaced.log[1].id);
    assert.equal(replaced.log[1].replaces, restored.log[0].id);
    const both = (await call("GET", logExport, "Jiwoo")).transcript;
    assert.match(both, /Replaces: #1/);
    assert.match(both, /Replaced by: #2/);

    // A group's full export extends past the room's public context window and the former 500-line cap.
    const archive = await call("POST", "/api/groups", "Taeho", { title: "Archive" });
    for (let i = 0; i <= 500; i++) {
      store.appendChat(archive.code, { id: String(i), at: i, author: "Taeho", kind: "user", text: `Archive line ${i}.` });
    }
    const full = (await call("GET", `/api/groups/${archive.code}/export`, "Taeho")).transcript;
    assert.match(full, /Archive line 0\.[\s\S]*Archive line 500\./);
    assert.equal(full.match(/Archive line /g)?.length, 501);
    assert.doesNotMatch(full, /Wi-Fi counts|separate general-room note|Agreed: 3\/3/);
  } finally {
    enableFixtureModels();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRooms();
    if (previousDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDir;
    store.open({ memory: true });
    rmSync(dir, { force: true, recursive: true });
  }
});

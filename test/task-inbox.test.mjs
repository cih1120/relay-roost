import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, consoleScript } from "./fixtures/task-cli.mjs";
import { ackInbox, claimInbox, claimMessage, pendingInbox } from "../skills/worktree-console/scripts/task-inbox.mjs";

const inboxModule = fileURLToPath(new URL("../skills/worktree-console/scripts/task-inbox.mjs", import.meta.url));
// What the watcher does: claim, print, then mark.
function handOverInbox(task) {
  const claimed = claimInbox(task);
  ackInbox(task, claimed);
  return claimed.map(({ message }) => message);
}

const fakeHerdr = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "worktree-console", "fake-herdr.mjs");

// A task, a registered commander in pane w1:p9 with session cmd-s, and a worker pane w1:p2 that reports.
function world(t, { registered = "cmd-s", live = "cmd-s", status = "idle" } = {}) {
  const task = makeTask(t);
  const herdr = path.join(task.home, "herdr");
  const registry = path.join(task.home, "registry");
  fs.mkdirSync(herdr, { recursive: true });
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(path.join(herdr, "state.json"), JSON.stringify({
    panes: [{ pane_id: "w1:p9", tab_id: "w1:t9" }, { pane_id: "w1:p2", tab_id: "w1:t2" }],
    agents: [{ pane_id: "w1:p9", agent: "claude", agent_status: status, agent_session: { kind: "id", value: live } }],
  }));
  fs.writeFileSync(path.join(registry, "commander.json"), JSON.stringify({ host: "herdr", handle: "w1:p9", scope: { socket_path: "/fixture/herdr.sock", session: "fixture" }, task: task.root, session_id: registered }));
  const env = { ...task.env, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: herdr, COMMANDER_REGISTRY_DIR: registry, CLAUDE_CODE_SESSION_ID: "worker-s", CLAUDE_PROJECTS_DIR: path.join(task.home, "projects"), FAKE_HERDR_TRANSCRIPTS: path.join(task.home, "projects"), NOTIFY_ACK_MS: "300" };
  const notify = (...args) => spawnSync(process.execPath, [consoleScript, "notify", "--dir", task.root, ...args], { env: { ...env, ...notify.env }, encoding: "utf8" });
  const sends = () => { try { return fs.readFileSync(path.join(herdr, "sends.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
  const messages = () => fs.readdirSync(path.join(task.root, ".console", "inbox")).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(task.root, ".console", "inbox", name), "utf8")));
  // The commander's transcript as the fake herdr writes it when a prompt lands.
  const transcript = path.join(task.home, "projects", "fake-project", `${live}.jsonl`);
  const said = (minutesAgo) => { fs.mkdirSync(path.dirname(transcript), { recursive: true }); fs.appendFileSync(transcript, JSON.stringify({ type: "assistant", timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "好" }] } }) + "\n"); };
  return { task, notify, sends, messages, transcript, said };
}
const REPORT = ["--line", "takeover-panel", "--text", "好了", "--report", "/notes/lines/takeover-panel/report.md"];

test("notify stores the report before delivery and delivers to the registered commander", (t) => {
  const w = world(t);
  const result = w.notify(...REPORT);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /已送達總指揮（w1:p9）/);
  const [message] = w.messages();
  assert.deepEqual([message.line, message.report, message.delivered.pane, message.delivered.via], ["takeover-panel", "/notes/lines/takeover-panel/report.md", "w1:p9", "prompt"]);
  assert.deepEqual(w.sends().map((send) => [send.pane, send.text]), [["w1:p9", "[takeover-panel] 好了（回報：/notes/lines/takeover-panel/report.md）"]]);
});

test("a commander showing a menu leaves the report pending with the reason", (t) => {
  const w = world(t, { status: "blocked" });
  const result = w.notify(...REPORT);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /已存進任務收件匣，總指揮的 watcher 會轉交（agent_blocked）/);
  const [message] = w.messages();
  assert.equal(message.delivered, null);
  assert.equal(message.attempts[0].reason, "agent_blocked");
  assert.deepEqual(pendingInbox(w.task.root).map((entry) => entry.id), [message.id]);
});

test("a stale pane from an older commander is never used", (t) => {
  const w = world(t, { registered: "old-session", live: "new-session" });
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /已存進任務收件匣.*session 已更換/);
  assert.deepEqual(w.sends(), []);
});

test("resending a report under the same --id does not send twice", (t) => {
  const w = world(t);
  assert.equal(w.notify(...REPORT, "--id", "r1").status, 0);
  const again = w.notify(...REPORT, "--id", "r1");
  assert.equal(again.status, 0);
  assert.match(again.stdout, /已送達過/);
  assert.equal(w.sends().length, 1);
  assert.equal(w.messages().length, 1);
});

test("the watcher's inbox helpers hand each pending message over once", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT);
  const [message] = pendingInbox(w.task.root);
  assert.deepEqual(handOverInbox(w.task.root).map((entry) => entry.id), [message.id]);
  assert.deepEqual(handOverInbox(w.task.root), []);
  assert.deepEqual(pendingInbox(w.task.root), []);
  assert.equal(w.messages()[0].delivered.via, "watcher");
});

test("the same sentence sent again after a redo is a new message unless --id names it", (t) => {
  const w = world(t);
  assert.equal(w.notify(...REPORT).status, 0);
  const again = w.notify(...REPORT);
  assert.match(again.stdout, /已送達總指揮/);
  assert.equal(w.sends().length, 2);
  assert.equal(w.messages().length, 2);
});

test("an --id that is not a plain name is refused before anything is written", (t) => {
  const w = world(t);
  const result = w.notify(...REPORT, "--id", "../escape");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /--id/);
  assert.equal(fs.existsSync(path.join(w.task.root, ".console", "escape.json")), false);
  assert.equal(fs.existsSync(path.join(w.task.root, ".console", "inbox")), false);
});

test("a message another sender is delivering is neither sent by notify nor handed over by the watcher", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  const release = claimMessage(w.task.root, "r1");
  assert.ok(release);
  assert.equal(claimMessage(w.task.root, "r1"), null);
  assert.deepEqual(handOverInbox(w.task.root), []);
  fs.writeFileSync(path.join(w.task.home, "herdr", "state.json"), JSON.stringify({
    panes: [{ pane_id: "w1:p9", tab_id: "w1:t9" }],
    agents: [{ pane_id: "w1:p9", agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: "cmd-s" } }],
  }));
  const resent = w.notify(...REPORT, "--id", "r1");
  assert.match(resent.stdout, /正在送/);
  assert.deepEqual(w.sends(), []);
  release();
  assert.deepEqual(handOverInbox(w.task.root).map((message) => message.id), ["r1"]);
  assert.deepEqual(handOverInbox(w.task.root), []);
  assert.equal(w.messages()[0].delivered.via, "watcher");
});

// What a sender killed mid-send leaves: a claim naming a process that no longer exists.
const deadClaim = (w, id) => fs.writeFileSync(path.join(w.task.root, ".console", "inbox", `${id}.sending`), JSON.stringify({ pid: 999999, start: "gone", token: "dead" }));

test("a claim left behind by a crashed sender is taken over", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  deadClaim(w, "r1");
  assert.deepEqual(handOverInbox(w.task.root).map((message) => message.id), ["r1"]);
});

test("a live sender's claim is never taken over, however old", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  const live = claimMessage(w.task.root, "r1");
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(path.join(w.task.root, ".console", "inbox", "r1.sending"), old, old);
  assert.deepEqual(handOverInbox(w.task.root), []);
  live();
});

test("of two senders reclaiming the same dead claim only one holds it, and a third cannot slip in", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  deadClaim(w, "r1");
  let first;
  const second = claimMessage(w.task.root, "r1", (point) => { if (point === "beforeReclaim" && !first) first = claimMessage(w.task.root, "r1"); });
  assert.ok(first);
  assert.equal(second, null);
  assert.equal(claimMessage(w.task.root, "r1"), null);
  first();
  assert.ok(claimMessage(w.task.root, "r1"));
});

test("a reclaimer whose dead claim another sender took and already released loses the round quietly", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  deadClaim(w, "r1");
  let raced = false;
  const late = claimMessage(w.task.root, "r1", (point) => { if (point === "beforeReclaim" && !raced) { raced = true; claimMessage(w.task.root, "r1")(); } });
  assert.equal(raced, true);
  assert.equal(late, null);
  assert.ok(claimMessage(w.task.root, "r1"));
});

// Task membership is not command: a worker bound to the task, the sender's own pane and a predecessor commander are all live registry entries.
function crowd(t, { consoles = [], takeovers = null, extra = [], at = {} } = {}) {
  const w = world(t);
  const herdrDir = path.join(w.task.home, "herdr");
  const state = JSON.parse(fs.readFileSync(path.join(herdrDir, "state.json"), "utf8"));
  for (const [pane, session] of extra) {
    state.panes.push({ pane_id: pane, tab_id: pane.replace(":p", ":t") });
    state.agents.push({ pane_id: pane, agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: session } });
    fs.writeFileSync(path.join(w.task.home, "registry", `${pane.replace(":", "-")}.json`), JSON.stringify({ host: "herdr", handle: pane, scope: { socket_path: "/fixture/herdr.sock", session: "fixture" }, task: w.task.root, session_id: session, ...(at[pane] !== undefined ? { at: at[pane] } : {}) }));
  }
  fs.writeFileSync(path.join(herdrDir, "state.json"), JSON.stringify(state));
  if (consoles.length) { fs.mkdirSync(w.task.env.WORKTREE_CONSOLE_HOME, { recursive: true }); fs.writeFileSync(path.join(w.task.env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify(consoles)); }
  if (takeovers) { fs.mkdirSync(path.join(w.task.root, ".console"), { recursive: true }); fs.writeFileSync(path.join(w.task.root, ".console", "takeovers.json"), JSON.stringify(takeovers)); }
  return w;
}

test("a worker bound to the task is not mistaken for its commander", (t) => {
  const w = crowd(t, { consoles: ["w1:p9"], extra: [["w1:p3", "other-worker-s"]] });
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /已送達總指揮（w1:p9）/, result.stdout);
  assert.deepEqual(w.sends().map((send) => send.pane), ["w1:p9"]);
});

test("the sender's own bound pane is never the recipient", (t) => {
  const w = crowd(t, { extra: [["w1:p2", "worker-s"]] });
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /已送達總指揮（w1:p9）/, result.stdout);
});

test("of two live commanders the newer takeover wins and the predecessor keeps its binding", (t) => {
  const w = crowd(t, { consoles: ["w1:p9", "w1:p8"], extra: [["w1:p8", "old-cmd-s"]], takeovers: [
    { gen: 5, session: "old-cmd-s", pane: "w1:p8", socket: "/fixture/herdr.sock", scope: "fixture", at: "2026-11-01T00:00:00Z", name: "x｜總指揮 v5" },
    { gen: 6, session: "cmd-s", pane: "w1:p9", socket: "/fixture/herdr.sock", scope: "fixture", at: "2026-11-02T00:00:00Z", name: "x｜總指揮 v6" },
  ] });
  const before = fs.readFileSync(path.join(w.task.home, "registry", "w1-p8.json"), "utf8");
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /已送達總指揮（w1:p9）/, result.stdout);
  assert.equal(fs.readFileSync(path.join(w.task.home, "registry", "w1-p8.json"), "utf8"), before);
});

test("two live commanders with no takeover to tell them apart still leave the report pending", (t) => {
  const w = crowd(t, { consoles: ["w1:p9", "w1:p8"], extra: [["w1:p8", "old-cmd-s"]] });
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /已存進任務收件匣.*2 個總指揮分頁/, result.stdout);
  assert.deepEqual(w.sends(), []);
});

test("a commander idle past the cache limit is not prompted; the report waits in the inbox and the sender is told", (t) => {
  const w = world(t);
  w.said(61);
  const result = w.notify(...REPORT);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /沒有直接送：總指揮已閒置 61 分鐘/);
  assert.deepEqual(w.sends(), []);
  const [message] = w.messages();
  assert.equal(message.delivered, null);
  assert.equal(message.attempts[0].reason, "cold:61");
});

test("a commander still inside the cache window is prompted as before", (t) => {
  const w = world(t);
  w.said(20);
  assert.match(w.notify(...REPORT).stdout, /已送達總指揮（w1:p9）/);
});

test("a prompt herdr accepted but the session never took in stays submitted until it shows up", (t) => {
  const w = world(t);
  w.notify.env = { FAKE_HERDR_TRANSCRIPTS: "" };
  const first = w.notify(...REPORT, "--id", "r1");
  assert.match(first.stdout, /已送進總指揮分頁（w1:p9），但還沒看到它收下/);
  const [message] = w.messages();
  assert.equal(message.delivered, null);
  assert.equal(message.submitted.pane, "w1:p9");
  assert.deepEqual(pendingInbox(w.task.root).map((entry) => entry.id), ["r1"]);
  const early = w.notify(...REPORT, "--id", "r1");
  assert.match(early.stdout, /還沒看到它收下；不重送/);
  assert.equal(w.sends().length, 1, "a rerun before it shows up does not prompt again");
  fs.mkdirSync(path.dirname(w.transcript), { recursive: true });
  fs.appendFileSync(w.transcript, JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: new Date().toISOString(), content: "[takeover-panel] 好了（回報：/notes/lines/takeover-panel/report.md）" }) + "\n");
  const again = w.notify(...REPORT, "--id", "r1");
  assert.match(again.stdout, /已送達總指揮（w1:p9）/);
  assert.equal(w.sends().length, 1);
  assert.equal(w.messages()[0].delivered.via, "prompt");
});

test("a watcher that dies after claiming but before printing leaves every message pending", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  const crashed = spawnSync(process.execPath, ["--input-type=module", "-e", `import { claimInbox } from ${JSON.stringify(inboxModule)}; claimInbox(${JSON.stringify(w.task.root)}); process.exit(0);`], { encoding: "utf8" });
  assert.equal(crashed.status, 0, crashed.stderr);
  assert.equal(w.messages()[0].delivered, null);
  assert.deepEqual(handOverInbox(w.task.root).map((message) => message.id), ["r1"]);
  assert.equal(w.messages()[0].delivered.via, "watcher");
});

test("claimed messages are marked only by the ack that follows printing", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT, "--id", "r1");
  const claimed = claimInbox(w.task.root);
  assert.deepEqual(claimed.map(({ message }) => message.id), ["r1"]);
  assert.equal(w.messages()[0].delivered, null);
  assert.deepEqual(claimInbox(w.task.root), [], "a held claim is not handed out twice");
  ackInbox(w.task.root, claimed);
  assert.equal(w.messages()[0].delivered.via, "watcher");
  assert.ok(claimMessage(w.task.root, "r1"), "the ack released the claim");
});

test("a submitted message the commander already took in is closed without printing it again", (t) => {
  const w = world(t);
  w.notify.env = { FAKE_HERDR_TRANSCRIPTS: "" };
  w.notify(...REPORT, "--id", "r1");
  fs.mkdirSync(path.dirname(w.transcript), { recursive: true });
  fs.appendFileSync(w.transcript, JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: "[takeover-panel] 好了（回報：/notes/lines/takeover-panel/report.md）" } }) + "\n");
  assert.deepEqual(claimInbox(w.task.root, { env: { ...process.env, CLAUDE_PROJECTS_DIR: path.join(w.task.home, "projects") } }), []);
  assert.deepEqual([w.messages()[0].delivered.via, w.messages()[0].delivered.pane], ["prompt", "w1:p9"]);
});

test("a commander that just took over is chosen before its watcher registers it, over the retired console", (t) => {
  const w = crowd(t, { consoles: ["w1:p8"], extra: [["w1:p8", "old-cmd-s"]], takeovers: [
    { gen: 5, session: "old-cmd-s", pane: "w1:p8", socket: "/fixture/herdr.sock", scope: "fixture", at: "2026-11-01T00:00:00Z", name: "x｜總指揮 v5" },
    { gen: 6, session: "cmd-s", pane: "w1:p9", socket: "/fixture/herdr.sock", scope: "fixture", at: "2026-11-02T00:00:00Z", name: "x｜總指揮 v6" },
  ] });
  assert.match(w.notify(...REPORT).stdout, /已送達總指揮（w1:p9）/);
});

test("a console bound by hand after the last takeover makes the takeover receipt doubtful, so the report waits", (t) => {
  const w = crowd(t, { consoles: ["w1:p9", "w1:p8"], extra: [["w1:p8", "old-cmd-s"]], at: { "w1:p8": Date.parse("2026-11-01T00:00:00Z") / 1000 },
    takeovers: [{ gen: 5, session: "old-cmd-s", pane: "w1:p8", socket: "/fixture/herdr.sock", scope: "fixture", at: "2026-10-30T00:00:00Z", name: "x｜總指揮 v5" }] });
  const registry = path.join(w.task.home, "registry", "commander.json");
  fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(fs.readFileSync(registry, "utf8")), at: Date.parse("2026-11-03T00:00:00Z") / 1000 }));
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /已存進任務收件匣.*2 個總指揮分頁/, result.stdout);
});

test("a malformed NOTIFY_ACK_MS falls back to the default wait instead of waiting forever", (t) => {
  const w = world(t);
  w.notify.env = { FAKE_HERDR_TRANSCRIPTS: "", NOTIFY_ACK_MS: "abc" };
  const started = Date.now();
  const result = w.notify(...REPORT);
  assert.match(result.stdout, /還沒看到它收下/);
  assert.ok(Date.now() - started < 20_000);
});

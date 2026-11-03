import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, consoleScript } from "./fixtures/task-cli.mjs";
import { markDelivered, pendingInbox } from "../skills/worktree-console/scripts/task-inbox.mjs";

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
  const env = { ...task.env, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: herdr, COMMANDER_REGISTRY_DIR: registry, CLAUDE_CODE_SESSION_ID: "worker-s" };
  const notify = (...args) => spawnSync(process.execPath, [consoleScript, "notify", "--dir", task.root, ...args], { env, encoding: "utf8" });
  const sends = () => { try { return fs.readFileSync(path.join(herdr, "sends.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
  const messages = () => fs.readdirSync(path.join(task.root, ".console", "inbox")).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(task.root, ".console", "inbox", name), "utf8")));
  return { task, notify, sends, messages };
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

test("resending the same report does not send twice", (t) => {
  const w = world(t);
  assert.equal(w.notify(...REPORT).status, 0);
  const again = w.notify(...REPORT);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /已送達過/);
  assert.equal(w.sends().length, 1);
  assert.equal(w.messages().length, 1);
});

test("the watcher's inbox helpers hand each pending message over once", (t) => {
  const w = world(t, { status: "blocked" });
  w.notify(...REPORT);
  const [message] = pendingInbox(w.task.root);
  assert.equal(markDelivered(w.task.root, message.id, { via: "watcher" }), true);
  assert.equal(markDelivered(w.task.root, message.id, { via: "watcher" }), false);
  assert.deepEqual(pendingInbox(w.task.root), []);
  assert.equal(w.messages()[0].delivered.via, "watcher");
});

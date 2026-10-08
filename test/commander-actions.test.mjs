import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { commanderAction } from "../skills/worktree-console/scripts/commander-actions.mjs";
import { readCommanderScope, scopeStatePath } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { readKeepalive, writeKeepalive } from "../skills/worktree-console/scripts/lib.mjs";

const now = new Date(2026, 9, 7, 14, 0).getTime();
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-actions-")));
  const env = { COMMANDER_REGISTRY_DIR: path.join(root, "registry"), COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"), HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: path.join(root, "socket"), HERDR_SESSION: "", CLAUDE_CODE_SESSION_ID: "self", WORKTREE_CONSOLE_HOME: path.join(root, "console"), CLAUDE_PROJECTS_DIR: path.join(root, "projects"), WORKTREE_CONSOLE_LOG_DIR: path.join(root, "log") };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } fs.rmSync(root, { recursive: true, force: true }); });
  for (const dir of Object.values(env).filter((v) => v.startsWith(root))) fs.mkdirSync(dir, { recursive: true });
  const task = path.join(root, "task");
  fs.mkdirSync(task);
  const registry = path.join(env.COMMANDER_REGISTRY_DIR, "self.json");
  fs.writeFileSync(registry, JSON.stringify({ host: "herdr", handle: "w1:p1", session_id: "self", task, scope: { socket_path: env.HERDR_SOCKET_PATH, session: "" }, at: now }));
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify(["w1:p1"]));
  const transcript = path.join(root, "self.jsonl");
  const model = (at) => fs.writeFileSync(transcript, JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { model: "claude", usage: { input_tokens: 50 } } }) + "\n");
  model(now - 51 * 60000);
  const agent = { paneKey: "w1:p1", sessionId: "self", state: "done", stateStartedAt: now - 50 * 60000, transcript, prompt: "完成工作" };
  const terminal = { handle: "w1:p1", tabId: "w1", leafId: "p1", cwd: root, sessionId: "self", agentAlive: true };
  let snapshots = 0;
  const manager = { selfHandle: () => "w1:p1", snapshot: () => { snapshots++; return { terminals: [terminal], ps: [{ agents: [agent] }] }; }, closeTab: () => assert.fail("不得關閉 pane"), createTab: () => assert.fail("不得建立 pane") };
  const sends = [];
  const deliver = async (handle, text) => { sends.push({ handle, text }); return { verdict: "delivered" }; };
  const run = (kind, extra = {}) => commanderAction(manager, kind, { now, deliver, ...extra });
  return { root, task, registry, terminal, agent, model, manager, sends, run, env, snapshots: () => snapshots };
}

test("worker 與未綁定中控台不能使用任何總指揮操作", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  for (const kind of ["ping", "pin", "handoff", "status", "poll"]) assert.match((await f.run(kind, { pin: true })).reason, /只有綁定本任務的總指揮/);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), '["w1:p1"]');
  fs.unlinkSync(f.registry);
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
});

test("Ping 在快取滿 60 分鐘、忙碌、身分變更或上游送出及交棒時拒絕", async (t) => {
  const f = fixture(t);
  f.model(now - 60 * 60000);
  assert.equal((await f.run("ping")).reason, "快取已過期");
  f.model(now - 30 * 60000);
  f.agent.state = "working";
  assert.equal((await f.run("ping")).reason, "這輪結束後可操作");
  f.agent.state = "done";
  for (const phase of ["sent", "handing"]) {
    writeKeepalive({ "w1:p1": { phase } }, readCommanderScope());
    assert.match((await f.run("ping")).reason, /上游/);
  }
  writeKeepalive({}, readCommanderScope());
  const snapshot = f.manager.snapshot;
  f.manager.snapshot = () => { const result = snapshot(); if (f.snapshots() >= 2) f.terminal.sessionId = "changed"; return result; };
  assert.match((await f.run("ping")).reason, /身分已變更/);
  assert.deepEqual(f.sends, []);
});

test("Ping 只送一次，下一次及同時送出不能重送", async (t) => {
  const f = fixture(t);
  let release;
  const first = f.run("ping", { deliver: async (handle, text) => { f.sends.push({ handle, text }); await new Promise((resolve) => { release = resolve; }); return { verdict: "delivered" }; } });
  assert.equal((await f.run("ping")).reason, "送出中…");
  release();
  assert.equal((await first).ok, true);
  assert.equal((await f.run("ping")).ok, false);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].handle, "w1:p1");
  assert.match(f.sends[0].text, /只回「收到」/);
});

test("Pin 關閉不送，開啟後 focus 輪詢每次停下最多一封，下一個人類回覆後可再保溫", async (t) => {
  const f = fixture(t);
  assert.equal((await f.run("poll")).pin, false);
  assert.equal(f.sends.length, 0);
  assert.equal((await f.run("pin", { pin: true })).pin, true);
  assert.equal((await f.run("poll")).ok, true);
  await f.run("poll");
  assert.equal(f.sends.length, 1);
  writeKeepalive({}, readCommanderScope());
  await f.run("poll");
  assert.equal(f.sends.length, 1);
  f.agent.stateStartedAt -= 60000;
  await f.run("poll");
  assert.equal(f.sends.length, 2);
  await f.run("pin", { pin: false });
  writeKeepalive({}, readCommanderScope());
  f.agent.stateStartedAt -= 60000;
  await f.run("poll");
  assert.equal(f.sends.length, 2);
});

test("Pin 不搶上游已保溫的輪次，也不把保溫回覆當成新一輪", async (t) => {
  const f = fixture(t);
  await f.run("pin", { pin: true });
  writeKeepalive({ "w1:p1": { phase: "kept" } }, readCommanderScope());
  await f.run("poll");
  writeKeepalive({}, readCommanderScope());
  f.agent.prompt = "（中控台自動訊息，不是使用者的新指令）只回「收到」兩個字，不要做任何事，也不要呼叫任何工具。";
  await f.run("poll");
  assert.deepEqual(f.sends, []);
});

test("handoff 編號取最大值加一，只確認確切文件且 mtime 必須更新", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.task, "handoff-v2.md"), "舊文件");
  fs.writeFileSync(path.join(f.task, "handoff-v9.md"), "舊文件");
  const result = await f.run("handoff");
  const doc = path.join(f.task, "handoff-v10.md");
  assert.equal(result.handoff.path, doc);
  assert.equal(result.handoff.state, "sent");
  assert.match(f.sends[0].text, /只寫文件，不開新 session/);
  assert.ok(f.sends[0].text.includes(doc));
  assert.equal((await f.run("status", { now: now + 1 })).handoff.state, "writing");
  fs.writeFileSync(path.join(f.task, "handoff-v11.md"), "另一份文件");
  fs.writeFileSync(doc, "舊文件");
  fs.utimesSync(doc, new Date(now), new Date(now));
  assert.equal((await f.run("status", { now: now + 1 })).handoff.state, "writing");
  fs.utimesSync(doc, new Date(now + 1000), new Date(now + 1000));
  assert.equal((await f.run("status", { now: now + 2000 })).handoff.state, "confirmed");
  assert.equal(f.sends.length, 1);
});

test("handoff 忙碌與上游交棒時拒絕，文件尚未寫入不重送", async (t) => {
  const f = fixture(t);
  f.agent.state = "working";
  assert.equal((await f.run("handoff")).ok, false);
  f.agent.state = "done";
  writeKeepalive({ "w1:p1": { phase: "handing" } }, readCommanderScope());
  assert.equal((await f.run("handoff")).ok, false);
  writeKeepalive({}, readCommanderScope());
  assert.equal((await f.run("handoff")).ok, true);
  assert.equal((await f.run("handoff")).reason, "handoff 文件仍在寫入中");
  assert.equal(f.sends.length, 1);
});

test("同 session id 搬到另一個 herdr socket 或 session 也不能沿用舊 pane 登記", async (t) => {
  const f = fixture(t);
  process.env.HERDR_SOCKET_PATH = path.join(f.root, "other-socket");
  for (const kind of ["pin", "ping", "handoff", "status", "poll"]) assert.equal((await f.run(kind, { pin: true })).ok, false);
  process.env.HERDR_SOCKET_PATH = f.env.HERDR_SOCKET_PATH;
  process.env.HERDR_SESSION = "另一個連線";
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
});

test("明確送出失敗的 Ping 釋放保留且不自動重送", async (t) => {
  const f = fixture(t);
  await f.run("pin", { pin: true });
  const result = await f.run("ping", { deliver: async () => ({ verdict: "failed", accepted: false, reason: "送出失敗" }) });
  assert.equal(result.lastAction.state, "failed");
  assert.equal((await f.run("status")).pingBlocked, null);
  await f.run("poll");
  assert.equal(f.sends.length, 0);
  assert.equal((await f.run("ping")).ok, true);
});

test("手動 Ping 不覆寫上游 kept 與原本交棒時間", async (t) => {
  const f = fixture(t);
  const record = { phase: "kept", keptAt: now - 49 * 60000 };
  writeKeepalive({ "w1:p1": record }, readCommanderScope());
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(readKeepalive(readCommanderScope())["w1:p1"], record);
});

test("handoff 送出前已保存確切路徑與時間", async (t) => {
  const f = fixture(t);
  await f.run("handoff", { deliver: async () => {
    const state = JSON.parse(fs.readFileSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json", readCommanderScope()), "utf8"));
    assert.equal(state.handoff.path, path.join(f.task, "handoff-v1.md"));
    assert.equal(state.handoff.sentAt, now);
    return { verdict: "delivered" };
  } });
});

test("handoff 不明投遞保留重送防護", async (t) => {
  const f = fixture(t);
  const result = await f.run("handoff", { deliver: async () => ({ verdict: "failed", accepted: true }) });
  assert.equal(result.handoff.state, "uncertain");
  assert.equal((await f.run("handoff")).ok, false);
});

test("handoff 未寫出十五分鐘後可要求新編號", async (t) => {
  const f = fixture(t);
  await f.run("handoff");
  assert.equal((await f.run("status", { now: now + 15 * 60000 })).handoff.state, "failed");
  const next = await f.run("handoff", { now: now + 15 * 60000 });
  assert.equal(next.handoff.path, path.join(f.task, "handoff-v2.md"));
});

test("投遞結果不明仍由原本精確文件確認且不重送", async (t) => {
  const f = fixture(t);
  const result = await f.run("handoff", { deliver: async () => ({ verdict: "failed", accepted: true }) });
  fs.writeFileSync(result.handoff.path, "交接內容");
  fs.utimesSync(result.handoff.path, new Date(now + 1000), new Date(now + 1000));
  assert.equal((await f.run("status", { now: now + 2000 })).handoff.state, "confirmed");
  assert.deepEqual(f.sends, []);
});

test("中斷程序的送出中在狀態及未啟用 Pin 輪詢轉結果不明", async (t) => {
  const f = fixture(t);
  const file = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json", readCommanderScope());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sessionId: "self", pingStopAt: f.agent.stateStartedAt, lastAction: { kind: "ping", at: now, ok: null } }));
  const dead = spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" });
  assert.equal(dead.status, 0);
  fs.writeFileSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json.lock", readCommanderScope()), dead.stdout.trim());
  assert.equal((await f.run("poll")).lastAction.state, "uncertain");
  assert.equal((await f.run("status")).lastAction.reason, "結果不明");
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
});

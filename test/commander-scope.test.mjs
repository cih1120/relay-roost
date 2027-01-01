import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readCommanderScope, checkMutation, scopeStatePath, acquireWatcher } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { HANDOFF_TOKENS, keepaliveStep, KEEPALIVE_AFTER_MS } from "../skills/worktree-console/scripts/keepalive.mjs";
import { CACHE_HANDOFF_TEXT, KEEPALIVE_TEXT } from "../hooks/auto-handoff.mjs";
import { registryKey } from "../skills/worktree-console/scripts/task-home.mjs";

const scripts = path.resolve("skills/worktree-console/scripts");
const hook = path.resolve("hooks/auto-handoff.mjs");
const fakeHerdr = path.resolve("test/fixtures/worktree-console/fake-herdr.mjs");

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-ownership-")));
  // Detached handoff children can still be writing when the test ends; rmSync retries ENOTEMPTY until they finish.
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const registry = path.join(root, "registry");
  const receipts = path.join(root, "receipts");
  fs.mkdirSync(registry);
  fs.mkdirSync(path.join(receipts, "spawned"), { recursive: true });
  const taskA = path.join(root, "任務 A");
  const taskB = path.join(root, "任務 B");
  const workA = path.join(root, "workA");
  const workB = path.join(root, "workB");
  const env = { ...process.env, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: receipts, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", CLAUDE_CODE_SESSION_ID: "self", WORKTREE_CONSOLE_HOME: path.join(root, "console"), WORKTREE_CONSOLE_LOG_DIR: path.join(root, "log"), AUTO_HANDOFF_HOME: path.join(root, "handoff"), CLAUDE_PROJECTS_DIR: path.join(root, "projects"), CLAUDE_HOME: path.join(root, "claude"), HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: path.join(root, "herdr"), WATCH_TIMEOUT_MS: "0", WATCH_INTERVAL_MS: "10" };
  function register(name, task, handle, session_id, at = "2026-10-07T00:00:00Z", socket_path = env.HERDR_SOCKET_PATH) {
    const value = { host: "herdr", handle, session_id, task, scope: { socket_path, session: "fixture" }, at };
    fs.writeFileSync(path.join(registry, `${name}.json`), JSON.stringify(value));
  }
  function receipt(name, task, worktree, line = "code", gen = 1, handed = false) {
    const file = path.join(receipts, handed ? `${name}.handed-off` : `spawned/${name}.receipt`);
    fs.writeFileSync(file, `handoff-receipt handle=w1:p2 worktree=${JSON.stringify(worktree)} doc=${JSON.stringify(path.join(task, "lines", line, "handoff.md"))} host=herdr mode=worker gen=${gen}\n`);
    return file;
  }
  register("a", taskA, "w1:p1", "self");
  register("b", taskB, "w2:p1", "other");
  receipt("a", taskA, workA);
  receipt("b", taskB, workB);
  const scope = (extra = {}) => readCommanderScope({ env, ...extra });
  return { root, registry, receipts, taskA, taskB, workA, workB, env, register, receipt, scope };
}
const target = (handle, cwd, alive = true) => ({ handle, cwd, alive });

function world(f, { consoleSkill = false } = {}) {
  fs.mkdirSync(f.taskA, { recursive: true });
  fs.mkdirSync(f.taskB, { recursive: true });
  fs.writeFileSync(path.join(f.taskA, "board.md"), "## 活著的線\n");
  fs.writeFileSync(path.join(f.taskB, "board.md"), "## 活著的線\n");
  const app = path.join(f.root, "app");
  fs.mkdirSync(app);
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: app, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(app, "a"), "fixture\n");
  git("add", "a");
  git("commit", "-qm", "fixture");
  git("worktree", "add", "-q", "-b", "PROJ-1", f.workA);
  git("worktree", "add", "-q", "-b", "PROJ-2", f.workB);
  fs.mkdirSync(f.env.FAKE_HERDR_DIR);
  const specs = [["w1:p1", app, "self"], ["w1:p2", f.workA, "worker-a"], ["w2:p1", f.workB, "other"]];
  const state = { panes: specs.map(([pane_id, cwd]) => ({ pane_id, cwd, foreground_cwd: cwd, workspace_id: pane_id.split(":")[0] })), agents: specs.map(([pane_id, cwd, value]) => ({ pane_id, cwd, agent: "claude", agent_status: "done", agent_session: { kind: "id", value } })) };
  const stateFile = path.join(f.env.FAKE_HERDR_DIR, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const project = path.join(f.env.CLAUDE_PROJECTS_DIR, "fixture");
  fs.mkdirSync(project, { recursive: true });
  for (const [, , id] of specs) fs.writeFileSync(path.join(project, `${id}.jsonl`), [
    { type: "user", timestamp: new Date(Date.now() - KEEPALIVE_AFTER_MS - 120000).toISOString(), message: { role: "user", content: "請完成任務。" } },
    ...(consoleSkill && id === "self" ? [{ type: "user", message: { role: "user", content: [{ type: "text", text: "Base directory for this skill: /x/skills/worktree-console\n\n# Worktree Console" }] } }] : []),
    { type: "assistant", timestamp: new Date(Date.now() - KEEPALIVE_AFTER_MS - 60000).toISOString(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "完成。" }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const calls = () => fs.existsSync(path.join(f.env.FAKE_HERDR_DIR, "calls.log")) ? fs.readFileSync(path.join(f.env.FAKE_HERDR_DIR, "calls.log"), "utf8").trim().split("\n").map(JSON.parse) : [];
  const run = (file, args = [], options = {}) => spawnSync(process.execPath, [file, ...args], { encoding: "utf8", env: f.env, cwd: app, ...options });
  return { app, state, stateFile, run, calls };
}

// brief: resolves task from registry by pane handle
test("以 pane handle 從登記找出任務", (t) => {
  const f = fixture(t);
  assert.equal(f.scope({ sessionId: "" }).task, f.taskA);
  assert.equal(f.scope({ selfHandle: "not-a-pane", sessionId: "self" }).task, f.taskA);
  f.register("new", f.taskB, "w1:p1", "changed", "2026-10-07T01:00:00Z");
  assert.equal(f.scope({ sessionId: "" }).task, f.taskB);
  assert.equal(f.scope({ sessionId: "", socketPath: "/other/socket" }).task, null);
  assert.equal(f.scope({ selfHandle: "not-a-pane", sessionId: "changed" }).task, f.taskB);
  assert.equal(f.scope({ sessionId: "" }).visible(target("w1:p1", "/console")), true);
  assert.equal(f.scope({ sessionId: "" }).mutation(target("w1:p1", "/console")).ok, true);
  assert.equal(f.scope({ sessionId: "", socketSession: "" }).task, null);
});

// brief: in-scope = own pane + newest receipt worktree per line
test("範圍＝自己 pane＋每條線最新 receipt 的 worktree", (t) => {
  const f = fixture(t);
  f.receipt("new", f.taskA, "/new/worktree", "code", 2, true);
  f.receipt("review", f.taskA, "/review", "review");
  const scope = f.scope();
  assert.equal(scope.visible(target("w1:p1", "/console", false)), true);
  assert.equal(scope.visible(target("w1:p2", f.workA)), false);
  assert.equal(scope.visible(target("w1:p3", "/new/worktree")), true);
  assert.equal(scope.visible(target("w1:p4", "/review")), true);
  assert.equal(scope.visible(target("w1:p5", "/review", false)), false);
  assert.equal(scope.visible(target("w1:p6", "/review/subdir")), false);
});

// brief: other task sessions hidden and not mutable
test("其他任務的 session 不顯示也不能操作", (t) => {
  const f = fixture(t);
  const w = world(f);
  const board = w.run(path.join(scripts, "console.mjs"), ["board", "--repo", w.app]);
  assert.equal(board.status, 0, board.stderr);
  assert.match(board.stdout, /PROJ-1/);
  assert.doesNotMatch(board.stdout, /PROJ-2/);
  for (const method of ["send", "type", "key", "closeTab"]) {
    const code = `import {terminals} from ${JSON.stringify(path.join(scripts, "terminals.mjs"))};console.log(JSON.stringify(terminals().${method}("w2:p1", "拒絕")))`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: f.env, encoding: "utf8", cwd: w.app });
    assert.equal(JSON.parse(r.stdout).ok, false, r.stderr);
    assert.match(JSON.parse(r.stdout).code, /拒絕操作/);
  }
  const opened = w.run(path.join(scripts, "console.mjs"), ["open", "--path", f.workB, "--continue"]);
  assert.notEqual(opened.status, 0);
  assert.match(opened.stdout, /拒絕操作/);
  assert.equal(w.calls().some((a) => a[1] === "create" || a[1] === "start"), false);
  assert.equal(w.calls().some((a) => ["prompt", "send-text", "send-keys", "close"].includes(a[1])), false);
});

// brief: no task: unclaimed sessions behave as upstream, claimed ones refuse mutation
test("沒有任務時，未認領的 session 照上游，已認領的拒絕操作", (t) => {
  const f = fixture(t);
  const scope = f.scope({ selfHandle: "w9:p9", sessionId: "unregistered" });
  assert.equal(scope.task, null);
  assert.equal(scope.visible(target("w1:p2", f.workA)), true);
  assert.equal(scope.mutation(target("w9:p8", "/unclaimed")).ok, true);
  assert.equal(scope.mutation(target("w1:p2", f.workA)).ok, false);
  assert.equal(scope.mutation(target("w2:p1", f.workB)).ok, false);
});

// brief: malformed receipt refuses mutation with reason
test("壞 receipt 讓所屬任務暫停操作並說明原因", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.receipts, "broken.handed-off"), `handoff-receipt doc="${path.join(f.taskA, "lines", "code", "handoff.md")}`);
  const scope = f.scope();
  assert.equal(scope.reason, null);
  assert.match(scope.notice, /receipt 格式錯誤/);
  assert.equal(scope.visible(target("w1:p2", f.workA)), true);
  assert.match(scope.mutation(target("w1:p2", f.workA)).reason, /本任務的歸屬資料有問題/);
  assert.equal(scope.mutation(target("w1:p1", "/console")).ok, true);
  const w = world(f);
  const board = w.run(path.join(scripts, "console.mjs"), ["board", "--repo", w.app]);
  assert.match(board.stdout, /歸屬資料無法讀取/);
  assert.match(board.stdout, /PROJ-1/);
  assert.doesNotMatch(board.stdout, /PROJ-2/);
});

test("登記檔是 null 或數字時只暫停未認領的操作，不清空看板", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.registry, "null.json"), "null");
  fs.writeFileSync(path.join(f.registry, "num.json"), "42");
  const scope = f.scope();
  assert.equal(scope.reason, null);
  assert.equal(scope.task, f.taskA);
  assert.equal(scope.visible(target("w1:p2", f.workA)), true);
  assert.equal(scope.mutation(target("w1:p2", f.workA)).ok, true);
  assert.equal(scope.mutation(target("w9:p9", "/unclaimed")).ok, false);
});

test("與已登記任務無關的壞收據不影響看板與操作", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.receipts, "spawned", "smoke.receipt"), "handoff-receipt mode=branch gen=1 handle=w9:p1 worktree=/tmp/x doc=/private/tmp/smoke 交接/handoff-v1.md host=paseo\n");
  fs.writeFileSync(path.join(f.receipts, "doc.handed-off"), `handoff-receipt mode=doc gen=- title="-" handle=w1:p1 worktree=- doc=${path.join(f.taskA, "handoff-v2.md")} host=herdr\n`);
  const scope = f.scope();
  assert.equal(scope.reason, null);
  assert.equal(scope.notice, null);
  assert.equal(scope.mutation(target("w1:p2", f.workA)).ok, true);
});

test("只寫文件的收據（worktree=-）只列進 relays，不給任何顯示或操作權", (t) => {
  const f = fixture(t);
  const doc = (task, line, handle) => fs.writeFileSync(path.join(f.receipts, "spawned", `${line}.receipt`), `handoff-receipt mode=doc gen=- title="-" handle=${handle} worktree=- doc=${JSON.stringify(path.join(task, "lines", line, "handoff-v2.md"))} host=herdr parent=- scope=x session=s-${line}\n`);
  doc(f.taskA, "docs", "w1:p7");
  const scope = f.scope();
  assert.deepEqual(scope.relays.map(({ line, handle, session, worktree }) => [line, handle, session, worktree]), [["docs", "w1:p7", "s-docs", null]]);
  assert.deepEqual(scope.receipts.map((receipt) => receipt.line), ["code", "code"]);
  assert.equal(scope.visible(target("w1:p7", path.join(f.root, "docs"))), false);
  assert.equal(scope.mutation(target("w1:p7", path.join(f.root, "docs"))).ok, false);
});

test("舊格式登記（只有 task／at）不清空看板，仍認領該任務的 worker", (t) => {
  const f = fixture(t);
  const taskC = path.join(f.root, "任務 C");
  const workC = path.join(f.root, "workC");
  fs.writeFileSync(path.join(f.registry, "legacy.json"), JSON.stringify({ task: taskC, at: 1791277387.5 }));
  f.receipt("c", taskC, workC);
  const scope = f.scope();
  assert.equal(scope.reason, null);
  assert.equal(scope.notice, null);
  assert.equal(scope.task, f.taskA);
  assert.equal(scope.visible(target("w1:p2", f.workA)), true);
  assert.equal(scope.visible(target("w3:p1", workC)), false);
  assert.match(scope.mutation(target("w3:p1", workC)).reason, /其他已登記任務/);
});

// A fork-task commander binds the state folder; workers' receipts and older bindings name the notes folder.
function forkTask(f, readme) {
  const state = path.join(f.root, "fork-tasks", "S1");
  const notes = path.join(f.root, "notes", "結帳");
  for (const folder of [state, path.join(f.root, "fork-tasks", "S2"), path.join(notes, "lines")]) fs.mkdirSync(folder, { recursive: true });
  for (const name of ["S1", "S2"]) fs.writeFileSync(path.join(f.root, "fork-tasks", name, "task-state.json"), "{}\n");
  fs.writeFileSync(path.join(notes, "README.md"), `home: ${notes}｜現任總指揮：結帳｜總指揮 v1\n${readme}\n\n# 結帳\n`);
  f.register("a", state, "w1:p1", "self", "2026-10-07T02:00:00Z");
  f.register("old-commander", notes, "w1:p9", "retired", "2026-10-06T00:00:00Z");
  const worker = path.join(f.root, "notes-worker");
  f.receipt("notes-worker", notes, worker, "poc-merge");
  return { state, notes, worker };
}

test("notes folder naming the state folder counts as the same task", (t) => {
  const f = fixture(t);
  for (const readme of [`state: ${path.join(f.root, "fork-tasks", "S1")}`, "待辦正本：魔改版任務 ~/fork-tasks/S1（2026-10-12 起；讀法見 board.md 頂端）"]) {
    const { state, worker } = forkTask(f, readme);
    const scope = f.scope({ env: { ...f.env, HOME: f.root } });
    assert.equal(scope.task, state);
    assert.equal(scope.visible(target("w1:p5", worker)), true, readme);
    assert.equal(scope.mutation(target("w1:p5", worker)).ok, true, readme);
    assert.equal(scope.mutation({ path: worker, alive: true }).ok, true, readme);
    assert.equal(scope.mutation(target("w1:p9", "/old-commander")).ok, true, readme);
  }
});

test("notes folder naming another state folder is still a different task", (t) => {
  const f = fixture(t);
  for (const readme of [`state: ${path.join(f.root, "fork-tasks", "S2")}`, `state: ${path.join(f.root, "notes")}`, "（沒有狀態資料夾）"]) {
    const { worker } = forkTask(f, readme);
    const scope = f.scope({ env: { ...f.env, HOME: f.root } });
    assert.equal(scope.visible(target("w1:p5", worker)), false, readme);
    assert.match(scope.mutation(target("w1:p5", worker)).reason, /屬於其他已登記任務/, readme);
  }
});

test("預設 herdr server 沒有 HERDR_SESSION 時，以空字串比對登記", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.registry, "a.json"), JSON.stringify({ host: "herdr", handle: "w1:p1", session_id: "self", task: f.taskA, scope: { socket_path: "/fixture/herdr.sock", session: "" }, at: "2026-10-07T00:00:00Z" }));
  const env = { ...f.env };
  delete env.HERDR_SESSION;
  const scope = readCommanderScope({ env, sessionId: "not-registered" });
  assert.equal(scope.reason, null);
  assert.equal(scope.task, f.taskA);
});

// brief: ownership rechecked before send
test("送出前重新確認歸屬", (t) => {
  const f = fixture(t);
  const w = world(f);
  assert.equal(f.scope().mutation(target("w1:p2", f.workA)).ok, true);
  f.receipt("b-takes-line", f.taskB, f.workA, "new-owner");
  const sent = w.run(path.join(scripts, "console.mjs"), ["send", "--terminal", "w1:p2", "--", "不要送出"]);
  assert.notEqual(sent.status, 0);
  assert.match(sent.stdout, /拒絕操作/);
  assert.equal(w.calls().some((a) => a[0] === "agent" && a[1] === "prompt"), false);
});

// brief: watcher takeover in task A leaves task B watcher running
test("任務 A 接手 watcher 不影響任務 B 的 watcher", async (t) => {
  const f = fixture(t);
  const module = path.join(scripts, "commander-scope.mjs");
  const children = [];
  t.after(() => { for (const child of children) child.kill(); });
  async function start(scope) {
    const code = `import { acquireWatcher } from ${JSON.stringify(module)};const lock=acquireWatcher(${JSON.stringify(f.env.WORKTREE_CONSOLE_HOME)},${JSON.stringify({ key: scope, reason: null })});if(!lock.ok)throw Error(JSON.stringify(lock));process.on('SIGTERM',()=>process.exit(0));process.on('exit',lock.release);console.log('ready');setInterval(()=>{},1000)`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: f.env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    const [bytes] = await once(child.stdout, "data");
    assert.match(bytes.toString(), /ready/);
    return child;
  }
  const a = await start(f.taskA);
  const b = await start(f.taskB);
  const exitedA = once(a, "exit");
  const lock = acquireWatcher(f.env.WORKTREE_CONSOLE_HOME, f.scope(), { takeover: true });
  assert.equal(lock.ok, true);
  t.after(lock.release);
  await exitedA;
  assert.doesNotThrow(() => process.kill(b.pid, 0), "B 的 watcher 仍在執行");
  const again = acquireWatcher(f.env.WORKTREE_CONSOLE_HOME, { key: f.taskB, reason: null });
  assert.equal(again.running, true);
});

// brief: keepalive never targets out-of-scope session
test("保溫不會送給範圍外的 session", (t) => {
  const f = fixture(t);
  const w = world(f);
  const r = w.run(path.join(scripts, "watch.mjs"));
  assert.equal(r.status, 0, r.stderr);
  const sends = w.calls().filter((a) => a[0] === "agent" && a[1] === "prompt");
  assert.ok(sends.some((a) => a[2] === "w1:p2"));
  assert.equal(sends.some((a) => a[2] === "w2:p1"), false);
  assert.ok(fs.existsSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "keepalive.json", f.scope())));
  assert.equal(fs.existsSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "keepalive.json")), false);
});

// brief: stop-hook cache handoff refused for out-of-scope trigger
test("範圍外觸發的 Stop hook 快取交棒被拒", (t) => {
  const f = fixture(t);
  const w = world(f);
  f.env.HERDR_PANE_ID = "w1:p2";
  f.env.CLAUDE_CODE_SESSION_ID = "worker-a";
  const transcript = path.join(f.root, "trigger.jsonl");
  fs.writeFileSync(transcript, JSON.stringify({ type: "user", uuid: "cache", entrypoint: "cli", message: { content: CACHE_HANDOFF_TEXT } }) + "\n");
  const r = w.run(hook, ["stop"], { input: JSON.stringify({ session_id: "worker-a", cwd: f.workA, transcript_path: transcript }) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).systemMessage, /拒絕操作/);
  assert.equal(w.calls().some((a) => a[1] === "create" || a[1] === "close" || a[1] === "prompt"), false);
  assert.equal(fs.existsSync(f.env.AUTO_HANDOFF_HOME), false);
});

test("登記檔不可讀時，看板照常但未認領的 session 不能操作", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.registry, "broken.json"), "{");
  const scope = f.scope();
  assert.equal(scope.reason, null);
  assert.match(scope.notice, /registry 無法解析/);
  assert.match(scope.mutation(target("w9:p9", "/unclaimed")).reason, /是否屬於其他任務/);
  assert.equal(scope.mutation(target("w1:p2", f.workA)).ok, true);
  assert.equal(scope.visible(target("w1:p1", "/console")), true);
});

test("共享 worktree 以其他任務優先拒絕，session 已換身分也拒絕", (t) => {
  const f = fixture(t);
  const w = world(f);
  const old = { ...process.env };
  Object.assign(process.env, f.env);
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]; Object.assign(process.env, old); });
  const manager = { selfHandle: () => "w1:p1", snapshot: () => ({ terminals: [{ handle: "w1:p2", tabId: "w1", leafId: "p2", cwd: f.workA, sessionId: "replacement", agentAlive: true }], ps: [] }) };
  assert.match(checkMutation(manager, { handle: "w1:p2" }, { sessionId: "original" }).reason, /身分已變更/);
  f.receipt("shared", f.taskB, f.workA, "shared");
  assert.equal(f.scope().visible(target("w1:p2", f.workA)), false);
  assert.match(checkMutation(manager, { path: f.workA }).reason, /其他已登記任務/);
});

function cacheScenario(f, w) {
  const since = Date.now() - KEEPALIVE_AFTER_MS - 60000;
  const scope = f.scope();
  const rows = [{ path: f.workA, label: "PROJ-1", sessions: [{ handle: "w1:p2", paneKey: "w1:p2", agent: { sessionId: "worker-a", state: "done", stateStartedAt: since, prompt: KEEPALIVE_TEXT }, status: { kind: "done", text: "收到" } }] }];
  const kept = keepaliveStep(rows, { "w1:p2": { phase: "kept", handle: "w1:p2", keptAt: since, at: since } }, Date.now(), { scope, contextOf: () => HANDOFF_TOKENS });
  assert.equal(kept.actions[0].type, "handoff");
  const file = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "keepalive.json", scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(kept.state));
  f.env.HERDR_PANE_ID = "w1:p2";
  f.env.CLAUDE_CODE_SESSION_ID = "worker-a";
  f.env.FAKE_HERDR_TRANSCRIPTS = f.env.CLAUDE_PROJECTS_DIR;
  f.env.AUTO_HANDOFF_POLL_MS = "10";
  f.env.AUTO_HANDOFF_DELIVER_MS = "1000";
  const transcript = path.join(f.root, "cache-trigger.jsonl");
  fs.writeFileSync(transcript, [
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "原題要選哪個？" }] } },
    { type: "user", uuid: "cache", entrypoint: "cli", message: { role: "user", content: CACHE_HANDOFF_TEXT } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const input = { session_id: "worker-a", cwd: f.workA, transcript_path: transcript };
  return { scope, input, run: () => w.run(hook, ["stop"], { input: JSON.stringify(input) }) };
}

test("本任務 watcher 授權的快取交棒照原策略完成，說明與事件只寫入本範圍", async (t) => {
  const f = fixture(t);
  const w = world(f);
  const scenario = cacheScenario(f, w);
  const first = scenario.run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).decision, "block", first.stdout + first.stderr);
  const note = scopeStatePath(f.env.AUTO_HANDOFF_HOME, "notes/worker-a.md", scenario.scope);
  const permission = w.run(hook, ["pre-tool-use"], { input: JSON.stringify({ ...scenario.input, tool_input: { file_path: note } }) });
  assert.equal(JSON.parse(permission.stdout).hookSpecificOutput.permissionDecision, "allow");
  assert.equal(JSON.parse(scenario.run().stdout).decision, "block", "第一次提醒仍保留寫交棒說明的機會");
  const finished = scenario.run();
  assert.equal(finished.status, 0, finished.stderr);
  assert.equal(finished.stderr, "");
  const event = JSON.parse(fs.readFileSync(scopeStatePath(f.env.AUTO_HANDOFF_HOME, "events/worker-a.json", scenario.scope), "utf8"));
  assert.equal(event.status, "done");
  assert.equal(event.cache, true);
  assert.match(fs.readFileSync(note, "utf8"), /原題要選哪個/);
  assert.equal(fs.existsSync(path.join(f.env.AUTO_HANDOFF_HOME, "sessions")), false);
  assert.ok(w.calls().some((a) => a[0] === "tab" && a[1] === "create"));
  assert.ok(w.calls().some((a) => a[0] === "agent" && a[1] === "prompt" && a[2] === event.newHandle));
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && JSON.parse(fs.readFileSync(w.stateFile, "utf8")).panes.some((p) => p.pane_id === "w1:p2")) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(JSON.parse(fs.readFileSync(w.stateFile, "utf8")).panes.some((p) => p.pane_id === "w1:p2"), false, "送達確認後才關舊 pane");
  assert.ok(JSON.parse(fs.readFileSync(w.stateFile, "utf8")).panes.some((p) => p.pane_id === "w2:p1"), "B 不受交棒影響");
});

// The commander pane w1:p1 (bound to task A in the fixture) hands off by hand.
function consoleHandoff(f, w, { consoles, mode }) {
  f.env.HERDR_PANE_ID = "w1:p1";
  f.env.CLAUDE_CODE_SESSION_ID = "self";
  f.env.FAKE_HERDR_TRANSCRIPTS = f.env.CLAUDE_PROJECTS_DIR;
  f.env.AUTO_HANDOFF_POLL_MS = "10";
  f.env.AUTO_HANDOFF_DELIVER_MS = "1000";
  fs.mkdirSync(f.env.WORKTREE_CONSOLE_HOME, { recursive: true });
  const consolesFile = path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json");
  fs.writeFileSync(consolesFile, JSON.stringify(consoles));
  const transcript = path.join(f.root, "console-handoff.jsonl");
  fs.writeFileSync(transcript, [
    { type: "user", uuid: "m1", entrypoint: "cli", message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } },
    { type: "assistant", uuid: "m2", message: { role: "assistant", content: [{ type: "text", text: "好。" }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const input = { session_id: "self", cwd: w.app, transcript_path: transcript, ...(mode ? { permission_mode: mode } : {}) };
  const scope = f.scope({ selfHandle: "w1:p1", sessionId: "self" });
  const stop = () => w.run(hook, ["stop"], { input: JSON.stringify(input) });
  const registryHandles = () => fs.readdirSync(f.registry).map((n) => JSON.parse(fs.readFileSync(path.join(f.registry, n), "utf8")).handle);
  const panes = () => JSON.parse(fs.readFileSync(w.stateFile, "utf8")).panes.map((p) => p.pane_id);
  const event = () => JSON.parse(fs.readFileSync(scopeStatePath(f.env.AUTO_HANDOFF_HOME, "events/self.json", scope), "utf8"));
  const prompts = () => fs.readFileSync(path.join(f.env.FAKE_HERDR_DIR, "sends.jsonl"), "utf8").trim().split("\n").map(JSON.parse).filter((s) => s.via === "prompt");
  function run() {
    assert.equal(JSON.parse(stop().stdout).decision, "block");
    const note = scopeStatePath(f.env.AUTO_HANDOFF_HOME, "notes/self.md", scope);
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, "# 交棒說明\n");
    const done = stop();
    assert.equal(done.status, 0, done.stderr);
  }
  const taskOf = (pane) => f.scope({ selfHandle: pane, sessionId: null }).task;
  return { run, event, prompts, registryHandles, panes, taskOf, consolesFile, consoles: () => JSON.parse(fs.readFileSync(consolesFile, "utf8")) };
}

test("中控台交棒模型：綁定任務的中控台使用 Opus 1M 與 high，保留名稱及權限模式", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"], mode: "acceptEdits" });
  h.run();
  assert.equal(h.event().status, "done");
  const start = w.calls().find(c => c[0] === "agent" && c[1] === "start");
  assert.deepEqual(start.slice(start.indexOf("--")), ["--", "-n", "交棒接手 v2", "--model", "opus[1m]", "--effort", "high", "--settings", '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"300000","AUTO_HANDOFF_OFF":"1"}}', "--permission-mode", "acceptEdits"]);
});

test("中控台交棒模型：設定檔的 claudeArgs 排在最前，總指揮釘的 model／effort 排在 -n 之後，權限模式最後", (t) => {
  const f = fixture(t);
  const w = world(f);
  fs.mkdirSync(f.env.AUTO_HANDOFF_HOME, { recursive: true });
  fs.writeFileSync(path.join(f.env.AUTO_HANDOFF_HOME, "config.json"), JSON.stringify({ claudeArgs: ["--model", "sonnet", "--effort", "low"] }));
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"], mode: "acceptEdits" });
  h.run();
  assert.equal(h.event().status, "done");
  const start = w.calls().find(c => c[0] === "agent" && c[1] === "start");
  assert.deepEqual(start.slice(start.indexOf("--")), ["--", "--model", "sonnet", "--effort", "low", "-n", "交棒接手 v2", "--model", "opus[1m]", "--effort", "high", "--settings", '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"300000","AUTO_HANDOFF_OFF":"1"}}', "--permission-mode", "acceptEdits"]);
});

test("中控台交棒模型：綁定任務但不是中控台的啟動參數不變", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: [], mode: "acceptEdits" });
  h.run();
  assert.equal(h.event().status, "done");
  const start = w.calls().find(c => c[0] === "agent" && c[1] === "start");
  assert.deepEqual(start.slice(start.indexOf("--")), ["--", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
});

test("中控台交棒模型：未綁定的中控台與一般 session 啟動參數不變", (t) => {
  for (const consoles of [["w1:p1"], []]) {
    const f = fixture(t);
    const w = world(f);
    fs.rmSync(path.join(f.registry, "a.json"));
    const h = consoleHandoff(f, w, { consoles });
    h.run();
    assert.equal(h.event().status, "done");
    const start = w.calls().find(c => c[0] === "agent" && c[1] === "start");
    assert.deepEqual(start.slice(start.indexOf("--")), ["--", "-n", "交棒接手 v2"]);
  }
});

test("綁定任務且登記過的中控台交棒：新 pane 在送出接手指令前已綁到同一任務，consoles.json 換成新 pane", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: ["w1:p1", "w9:p9"] });
  h.run();
  const ev = h.event();
  assert.equal(ev.status, "done", JSON.stringify(ev));
  const [prompt] = h.prompts();
  assert.equal(prompt.pane, ev.newHandle);
  assert.ok(prompt.registryHandles.includes(ev.newHandle), "送出接手指令時新 pane 已在 registry");
  assert.equal(h.taskOf(ev.newHandle), f.taskA);
  assert.match(prompt.text, new RegExp(`你是任務 .*任務 A.* 的 worktree-console 中控台`));
  assert.match(prompt.text, /task-bind[\s\S]*載入 relay-roost:worktree-console skill[\s\S]*--takeover/);
  assert.deepEqual(h.consoles().sort(), ["w9:p9", ev.newHandle].sort());
  assert.equal(ev.isConsole, true);
});

test("綁定任務但沒登記中控台的總指揮交棒：新 pane 一樣先綁定，指令沒有中控台段落", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: ["w9:p9"] });
  h.run();
  const ev = h.event();
  assert.equal(ev.status, "done", JSON.stringify(ev));
  const [prompt] = h.prompts();
  assert.ok(prompt.registryHandles.includes(ev.newHandle));
  assert.equal(h.taskOf(ev.newHandle), f.taskA);
  assert.doesNotMatch(prompt.text, /中控台|--takeover/);
  assert.deepEqual(h.consoles(), ["w9:p9"]);
  assert.equal(ev.isConsole, false);
});

test("舊 Markdown 任務（只有 board.md）的中控台交棒：新 pane 綁到同一資料夾", (t) => {
  const f = fixture(t);
  const w = world(f);
  assert.equal(fs.existsSync(path.join(f.taskA, "task-state.json")), false);
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"] });
  h.run();
  assert.equal(h.taskOf(h.event().newHandle), fs.realpathSync(f.taskA));
});

test("預先綁定後交棒失敗：新 pane 的登記被移除，舊 pane 保留", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"] });
  f.env.FAKE_HERDR_START_FAIL = "1";
  h.run();
  const ev = h.event();
  assert.equal(ev.status, "failed");
  assert.ok(ev.newHandle);
  assert.equal(h.registryHandles().includes(ev.newHandle), false, "失敗後新 pane 不留登記");
  assert.ok(h.registryHandles().includes("w1:p1"), "舊 pane 的登記還在");
  assert.ok(h.panes().includes("w1:p1"));
  assert.deepEqual(h.consoles(), ["w1:p1"]);
});

test("新 pane 的同一把 key 已有登記屬於別的任務：預先綁定不覆蓋，交棒被拒絕，別人的登記原樣保留", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"] });
  const file = path.join(f.registry, `${registryKey({ HERDR_SOCKET_PATH: f.env.HERDR_SOCKET_PATH, HERDR_SESSION: "fixture", HERDR_PANE_ID: "w1:p101" })}.json`);
  const stale = JSON.stringify({ host: "herdr", handle: "w1:p101", session_id: null, task: f.taskB, scope: { socket_path: f.env.HERDR_SOCKET_PATH, session: "fixture" }, at: "2026-10-07T00:00:00Z" });
  fs.writeFileSync(file, stale);
  h.run();
  const ev = h.event();
  assert.equal(ev.status, "failed", JSON.stringify(ev));
  assert.match(JSON.stringify(ev), /其他已登記任務/);
  assert.equal(ev.newHandle, "w1:p101");
  assert.equal(fs.readFileSync(file, "utf8"), stale, "別的任務的登記沒被覆蓋也沒被刪");
  assert.deepEqual(h.consoles(), ["w1:p1"]);
});

test("registry 讀不到時中控台交棒：不送任何接手指令（所以沒有中控台段落），consoles.json 不換手", (t) => {
  const f = fixture(t);
  const w = world(f);
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"] });
  const broken = path.join(f.root, "registry-file");
  fs.writeFileSync(broken, "not a directory");
  f.env.COMMANDER_REGISTRY_DIR = broken;
  const first = JSON.parse(w.run(hook, ["stop"], { input: JSON.stringify({ session_id: "self", cwd: w.app, transcript_path: path.join(f.root, "console-handoff.jsonl") }) }).stdout || "{}");
  assert.ok(first.systemMessage ?? first.decision, "hook 有回應");
  const sends = path.join(f.env.FAKE_HERDR_DIR, "sends.jsonl");
  assert.equal(fs.existsSync(sends) && /"via":"prompt"/.test(fs.readFileSync(sends, "utf8")), false);
  assert.deepEqual(h.consoles(), ["w1:p1"]);
  assert.equal(h.panes().length, 3, "沒開新 pane");
});

test("登記過但沒綁任務的中控台交棒（herdr）：接手指令不叫它當中控台，沒有預先綁定，consoles.json 不換手，事件 isConsole=false", (t) => {
  const f = fixture(t);
  const w = world(f);
  fs.rmSync(path.join(f.registry, "a.json"));
  const h = consoleHandoff(f, w, { consoles: ["w1:p1", "w9:p9"] });
  h.run();
  const ev = h.event();
  assert.equal(ev.status, "done", JSON.stringify(ev));
  const [prompt] = h.prompts();
  assert.doesNotMatch(prompt.text, /你是.*中控台|--takeover|task-bind/);
  assert.match(prompt.text, /這次交棒不自動接手中控台/);
  assert.equal(h.registryHandles().includes(ev.newHandle), false);
  assert.deepEqual(h.consoles(), ["w1:p1", "w9:p9"]);
  assert.equal(ev.isConsole, false);
});

test("新 pane 的同一把 key 已有讀不出任務的登記檔（格式壞掉）：預先綁定不覆蓋它，交棒照常完成，失敗清理也不刪它", (t) => {
  for (const startFails of [false, true]) {
    const f = fixture(t);
    const w = world(f);
    const h = consoleHandoff(f, w, { consoles: ["w1:p1"] });
    const file = path.join(f.registry, `${registryKey({ HERDR_SOCKET_PATH: f.env.HERDR_SOCKET_PATH, HERDR_SESSION: "fixture", HERDR_PANE_ID: "w1:p101" })}.json`);
    const damaged = JSON.stringify({ host: "herdr", handle: "w1:p101", session_id: null, task: 42, scope: { socket_path: f.env.HERDR_SOCKET_PATH, session: "fixture" } });
    fs.writeFileSync(file, damaged);
    if (startFails) f.env.FAKE_HERDR_START_FAIL = "1";
    h.run();
    const ev = h.event();
    assert.equal(ev.newHandle, "w1:p101");
    assert.equal(ev.status, startFails ? "failed" : "done", JSON.stringify(ev));
    assert.equal(fs.readFileSync(file, "utf8"), damaged, "壞掉的登記沒被預先綁定覆蓋，失敗清理也沒刪");
    if (!startFails) assert.match(h.prompts()[0].text, /task-bind/, "新 session 仍被要求自己 task-bind");
  }
});

test("預先綁定失敗時交棒照常完成", (t) => {
  const f = fixture(t);
  const w = world(f);
  fs.rmSync(path.join(f.taskA, "board.md"));
  const h = consoleHandoff(f, w, { consoles: ["w1:p1"] });
  h.run();
  const ev = h.event();
  assert.equal(ev.status, "done", JSON.stringify(ev));
  const [prompt] = h.prompts();
  assert.equal(h.registryHandles().includes(ev.newHandle), false, "資料夾讀不到所以沒綁成");
  assert.match(prompt.text, /task-bind/, "指令仍要求新 session 自己 task-bind");
});

test("交棒新 pane 被其他任務認領時，不啟動、不送接手指令、不關舊 pane", (t) => {
  const f = fixture(t);
  const w = world(f);
  const scenario = cacheScenario(f, w);
  f.env.FAKE_HERDR_CLAIM_CREATED_TASK = f.taskB;
  assert.equal(JSON.parse(scenario.run().stdout).decision, "block");
  assert.equal(JSON.parse(scenario.run().stdout).decision, "block");
  const rejected = scenario.run();
  assert.match(JSON.parse(rejected.stdout).systemMessage, /其他已登記任務/);
  assert.match(JSON.parse(rejected.stdout).systemMessage, /舊分頁保留[\s\S]*新分頁 \S+ 已開/);
  assert.equal(w.calls().some((a) => a[1] === "start" || a[1] === "prompt" || a[1] === "close"), false);
  assert.equal(w.calls().some((a) => a[0] === "tab" && a[1] === "rename"), false);
  assert.ok(JSON.parse(fs.readFileSync(w.stateFile, "utf8")).panes.some((p) => p.pane_id === "w1:p2"));
});

test("交棒新 pane 在首次核對後才被認領，不改名、不送指令、不關舊 pane", (t) => {
  const f = fixture(t);
  const w = world(f);
  const scenario = cacheScenario(f, w);
  f.env.FAKE_HERDR_CLAIM_STARTED_TASK = f.taskB;
  assert.equal(JSON.parse(scenario.run().stdout).decision, "block");
  assert.equal(JSON.parse(scenario.run().stdout).decision, "block");
  const rejected = scenario.run();
  assert.match(JSON.parse(rejected.stdout).systemMessage, /其他已登記任務/);
  assert.ok(w.calls().some((a) => a[1] === "start"));
  assert.equal(w.calls().some((a) => ["rename", "prompt", "close"].includes(a[1])), false);
  assert.ok(JSON.parse(fs.readFileSync(w.stateFile, "utf8")).panes.some((p) => p.pane_id === "w1:p2"));
});

test("registry 的欄位型別損壞時，無任務操作也拒絕", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.registry, "broken.json"), JSON.stringify({ host: "herdr", task: f.taskA, handle: {}, scope: { socket_path: "/fixture/herdr.sock", session: "fixture" }, at: "2026-10-07T00:00:00Z" }));
  assert.match(f.scope().notice, /registry 格式錯誤/);
  assert.equal(f.scope({ selfHandle: "w9:p9", sessionId: "" }).mutation(target("w9:p8", "/unclaimed")).ok, false);
});

test("自己 pane 封存後不再出現在待回覆，取消封存可恢復", (t) => {
  const f = fixture(t);
  const w = world(f);
  const archived = w.run(path.join(scripts, "console.mjs"), ["archive", "--repo", w.app, "main"]);
  assert.equal(archived.status, 0, archived.stdout + archived.stderr);
  const archivedState = () => w.run(path.join(scripts, "console.mjs"), ["archived", "--repo", w.app]);
  assert.match(archivedState().stdout, /main/);
  const restored = w.run(path.join(scripts, "console.mjs"), ["unarchive", "--repo", w.app, "main"]);
  assert.equal(restored.status, 0, restored.stdout + restored.stderr);
  assert.doesNotMatch(archivedState().stdout, /main/);
});

test("takeover 遇到 PID 重用的殘留鎖不殺掉其他程序，舊 release 不刪新鎖", async (t) => {
  const f = fixture(t);
  const child = spawn(process.execPath, ["-e", "console.log('ready');setInterval(()=>{},1000)"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  await once(child.stdout, "data");
  const scope = f.scope();
  const file = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, token: "舊的程序", scope: scope.key, stamp: "上一個已結束的 watcher" }));
  const lock = acquireWatcher(f.env.WORKTREE_CONSOLE_HOME, scope, { takeover: true });
  assert.equal(lock.ok, true);
  assert.doesNotThrow(() => process.kill(child.pid, 0), "重用 PID 的程序不得被停止");
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...record, token: "新 watcher" }));
  lock.release();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).token, "新 watcher");
});

test("receipt 使用 symlink 路徑時，實體 cwd 仍正確歸屬且其他任務不得操作", (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.taskA);
  fs.mkdirSync(f.workA);
  const alias = path.join(f.root, "alias");
  fs.symlinkSync(f.root, alias, "dir");
  const aliasedTask = path.join(alias, path.basename(f.taskA));
  const aliasedWork = path.join(alias, path.basename(f.workA));
  f.register("a", aliasedTask, "w1:p1", "self");
  f.receipt("a", aliasedTask, aliasedWork);
  assert.equal(f.scope().visible(target("w1:p2", f.workA)), true);
  assert.equal(f.scope({ selfHandle: "w2:p1", sessionId: "other" }).mutation(target("w1:p2", f.workA)).ok, false);
});

function startScopeWatcher(t, f, w) {
  const child = spawn(process.execPath, [path.join(scripts, "watch.mjs")], { env: f.env, cwd: w.app, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (bytes) => { output += bytes; });
  child.stderr.on("data", (bytes) => { output += bytes; });
  const exited = once(child, "exit");
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  return { child, exited, output: () => output };
}

async function waitScopeFile(check, watcher) {
  const deadline = Date.now() + 10000;
  while (!check()) {
    assert.equal(watcher.child.exitCode, null, watcher.output());
    assert.ok(Date.now() < deadline, "等待 watcher 狀態逾時");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("watcher 無法確認範圍時重試後退出，不建立任何鎖或登記", (t) => {
  const f = fixture(t);
  const w = world(f, { consoleSkill: true });
  fs.rmSync(f.registry, { recursive: true });
  fs.writeFileSync(f.registry, "不是目錄");
  f.env.WATCH_SCOPE_RETRY_MS = "10";
  const result = w.run(path.join(scripts, "watch.mjs"), [], { timeout: 10000 });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^\[watch\] 任務範圍無法確認：.*ENOTDIR/m);
  assert.equal(fs.existsSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: "global" })), false);
  assert.equal(fs.existsSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "scopes")), false);
  const consoles = path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json");
  assert.equal((fs.existsSync(consoles) ? JSON.parse(fs.readFileSync(consoles, "utf8")) : []).includes("w1:p1"), false);
});

test("watcher 首輪範圍讀取失敗，重試恢復後只鎖定任務", async (t) => {
  const f = fixture(t);
  const w = world(f, { consoleSkill: true });
  const saved = `${f.registry}-saved`;
  fs.renameSync(f.registry, saved);
  fs.writeFileSync(f.registry, "不是目錄");
  f.env.WATCH_SCOPE_RETRY_MS = "2000";
  f.env.WATCH_TIMEOUT_MS = "60000";
  const watcher = startScopeWatcher(t, f, w);
  await waitScopeFile(() => w.calls().some((call) => call[0] === "api" && call[1] === "snapshot"), watcher);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(watcher.child.exitCode, null, watcher.output());
  assert.equal(fs.existsSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json")), false);
  fs.unlinkSync(f.registry);
  fs.renameSync(saved, f.registry);
  const taskLock = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: f.taskA });
  await waitScopeFile(() => fs.existsSync(taskLock), watcher);
  const consoles = path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json");
  await waitScopeFile(() => fs.existsSync(consoles) && JSON.parse(fs.readFileSync(consoles, "utf8")).includes("w1:p1"), watcher);
  assert.equal(fs.existsSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: "global" })), false);
  watcher.child.kill("SIGTERM");
  await watcher.exited;
  assert.doesNotMatch(watcher.output(), /任務範圍無法確認|任務範圍已變更/);
});

test("watcher 執行中重新綁定任務立即退出並釋放原鎖", async (t) => {
  const f = fixture(t);
  const w = world(f);
  f.env.WATCH_TIMEOUT_MS = "60000";
  const watcher = startScopeWatcher(t, f, w);
  const taskLock = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: f.taskA });
  await waitScopeFile(() => fs.existsSync(taskLock), watcher);
  f.register("a", f.taskB, "w1:p1", "self");
  const [code] = await watcher.exited;
  assert.equal(code, 1, watcher.output());
  assert.ok(watcher.output().split("\n").includes(`[watch] 任務範圍已變更：${f.taskA} → ${f.taskB}，停止 watcher`), watcher.output());
  assert.equal(fs.existsSync(taskLock), false);
});

test("watcher 後續輪詢無法確認範圍時保留原鎖直到重試結束", async (t) => {
  const f = fixture(t);
  const w = world(f);
  f.env.WATCH_TIMEOUT_MS = "60000";
  f.env.WATCH_SCOPE_RETRY_MS = "500";
  const watcher = startScopeWatcher(t, f, w);
  const taskLock = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: f.taskA });
  await waitScopeFile(() => fs.existsSync(taskLock), watcher);
  fs.rmSync(f.registry, { recursive: true });
  fs.writeFileSync(f.registry, "不是目錄");
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(watcher.child.exitCode, null, watcher.output());
  assert.equal(fs.existsSync(taskLock), true);
  assert.equal(fs.existsSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: "global" })), false);
  const [code] = await watcher.exited;
  assert.equal(code, 1, watcher.output());
  assert.match(watcher.output(), /^\[watch\] 任務範圍無法確認：.*ENOTDIR/m);
  assert.equal(fs.existsSync(taskLock), false);
});

// A console pane (w3:p1, session gcons) that loaded the skill and is not bound to any task.
function globalConsole(t) {
  const f = fixture(t);
  const w = world(f);
  const state = JSON.parse(fs.readFileSync(w.stateFile, "utf8"));
  state.panes.push({ pane_id: "w3:p1", cwd: w.app, foreground_cwd: w.app, workspace_id: "w3" });
  state.agents.push({ pane_id: "w3:p1", cwd: w.app, agent: "claude", agent_status: "done", agent_session: { kind: "id", value: "gcons" } });
  fs.writeFileSync(w.stateFile, JSON.stringify(state));
  const projectFile = path.join(f.env.CLAUDE_PROJECTS_DIR, "fixture", "gcons.jsonl");
  fs.writeFileSync(projectFile, JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "Base directory for this skill: /plugin/skills/worktree-console\n\nbody" }] } }) + "\n");
  f.env.HERDR_PANE_ID = "w3:p1";
  f.env.CLAUDE_CODE_SESSION_ID = "gcons";
  const watch = path.join(scripts, "watch.mjs");
  const lockFile = (key = "global") => scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key });
  const children = [];
  t.after(() => { for (const child of children) child.kill(); });
  // A stand-in watcher holding the lock of one scope; it only takes the lock and waits.
  async function hold(key) {
    const module = path.join(scripts, "commander-scope.mjs");
    const code = `import { acquireWatcher } from ${JSON.stringify(module)};const lock=acquireWatcher(${JSON.stringify(f.env.WORKTREE_CONSOLE_HOME)},${JSON.stringify({ key, reason: null })});if(!lock.ok)throw Error(JSON.stringify(lock));process.on('SIGTERM',()=>process.exit(0));process.on('exit',lock.release);console.log('ready');setInterval(()=>{},1000)`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: f.env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    const [bytes] = await once(child.stdout, "data");
    assert.match(bytes.toString(), /ready/);
    return child;
  }
  const alive = (child) => { try { process.kill(child.pid, 0); return true; } catch { return false; } };
  const watchRun = (args = [], options = {}) => w.run(watch, args, { timeout: 30000, killSignal: "SIGKILL", ...options });
  const managedFiles = () => {
    const found = [];
    const walk = (dir) => { for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) { if (e.name === ".git") continue; const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name === "managed.json") found.push(p); } };
    walk(f.env.WORKTREE_CONSOLE_LOG_DIR);
    return found;
  };
  const consolesFile = path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json");
  return { f, w, watchRun, hold, alive, lockFile, managedFiles, consolesFile };
}

const REFUSED = /拒絕接手[\s\S]*task-bind[\s\S]*--takeover-global/;

test("global 範圍 --takeover 沒帶 --takeover-global：exit 1、訊息點名兩個出路、原 global watcher 還活著、watcher.json 內容不變", async (t) => {
  const g = globalConsole(t);
  const old = await g.hold("global");
  const before = fs.readFileSync(g.lockFile(), "utf8");
  const res = g.watchRun(["--takeover"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, REFUSED);
  assert.equal(g.alive(old), true);
  assert.equal(fs.readFileSync(g.lockFile(), "utf8"), before);
});

test("被拒絕的 --takeover 不會把這個分頁寫進 consoles.json，也不改 managed 狀態", async (t) => {
  const g = globalConsole(t);
  const old = await g.hold("global");
  const refused = g.watchRun(["--takeover"]);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.equal(fs.existsSync(g.consolesFile), false);
  assert.deepEqual(g.managedFiles(), []);
  // Same pane, takeover allowed: it does register, so the checks above can fail.
  g.f.env.WATCH_TIMEOUT_MS = "1500";
  g.f.env.WATCH_INTERVAL_MS = "50";
  const exited = once(old, "exit");
  const allowed = g.watchRun(["--takeover-global"]);
  await exited;
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
  assert.ok(JSON.parse(fs.readFileSync(g.consolesFile, "utf8")).includes("w3:p1"));
  assert.equal(g.managedFiles().length, 1);
  assert.equal(g.alive(old), false);
});

test("watcher 在第一輪 poll 就逾時退出，這個分頁也已寫進 consoles.json", async (t) => {
  const g = globalConsole(t);
  g.f.env.WATCH_TIMEOUT_MS = "1";
  g.f.env.WATCH_INTERVAL_MS = "50";
  const res = g.watchRun([]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /\[watch\] timeout/);
  assert.ok(JSON.parse(fs.readFileSync(g.consolesFile, "utf8")).includes("w3:p1"));
});

test("global 範圍 --takeover-global：停掉身分吻合的舊 watcher 並接手", async (t) => {
  const g = globalConsole(t);
  const old = await g.hold("global");
  const exited = once(old, "exit");
  const res = g.watchRun(["--takeover-global"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.doesNotMatch(res.stdout, /拒絕接手/);
  await exited;
  assert.equal(g.alive(old), false);
});

test("綁任務的 --takeover 不需要新參數，只停同任務 watcher，global 與其他任務的 watcher 不動", async (t) => {
  const g = globalConsole(t);
  g.f.env.HERDR_PANE_ID = "w1:p1";
  g.f.env.CLAUDE_CODE_SESSION_ID = "self";
  const taskA = await g.hold(g.f.taskA);
  const taskB = await g.hold(g.f.taskB);
  const global = await g.hold("global");
  const exited = once(taskA, "exit");
  const res = g.watchRun(["--takeover"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  await exited;
  assert.equal(g.alive(taskA), false);
  assert.equal(g.alive(taskB), true);
  assert.equal(g.alive(global), true);
});

test("global 殘留鎖（pid 已死）不帶任何參數照樣啟動", async (t) => {
  const g = globalConsole(t);
  const dead = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await once(dead, "exit");
  fs.mkdirSync(path.dirname(g.lockFile()), { recursive: true });
  fs.writeFileSync(g.lockFile(), JSON.stringify({ pid: dead.pid, token: "舊的", scope: "global", stamp: "已結束的 watcher" }));
  const res = g.watchRun();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.doesNotMatch(res.stdout, /拒絕接手|already-running/);
});

test("自己的 registry 登記格式壞掉時範圍落在 global：--takeover 一樣被拒", async (t) => {
  const g = globalConsole(t);
  fs.writeFileSync(path.join(g.f.registry, "mine.json"), JSON.stringify({ host: "herdr", handle: "w3:p1", task: g.f.taskA, scope: { socket_path: g.f.env.HERDR_SOCKET_PATH, session: "fixture" }, session_id: "gcons", at: "not a time" }));
  assert.equal(g.f.scope({ selfHandle: "w3:p1", sessionId: "gcons" }).task, null);
  const old = await g.hold("global");
  const res = g.watchRun(["--takeover"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, REFUSED);
  assert.equal(g.alive(old), true);
});

const IN_TASK = (task) => `這個分頁在任務資料夾 ${task} 裡但沒有綁定：先 console.mjs task-bind ${task}`;

test("cwd 在已登記任務資料夾內的未綁定分頁：board 與 watch 都拒絕並指出 task-bind", (t) => {
  const g = globalConsole(t);
  const lines = path.join(g.f.taskA, "lines");
  fs.mkdirSync(lines);
  for (const cwd of [g.f.taskA, lines]) {
    const board = g.w.run(path.join(scripts, "console.mjs"), ["board", "--repo", g.w.app], { timeout: 30000, cwd });
    assert.ok((board.stdout + board.stderr).includes(IN_TASK(g.f.taskA)), board.stdout + board.stderr);
    const watch = g.watchRun([], { cwd });
    assert.equal(watch.status, 1, watch.stdout + watch.stderr);
    assert.ok(watch.stdout.includes(IN_TASK(g.f.taskA)), watch.stdout);
  }
  assert.equal(fs.existsSync(g.consolesFile), false, "被拒絕的分頁沒有被登記成中控台");
  assert.deepEqual(g.managedFiles(), []);
});

test("cwd 在 repo checkout 的未綁定分頁照常是全機中控台", (t) => {
  const g = globalConsole(t);
  const board = g.w.run(path.join(scripts, "console.mjs"), ["board", "--repo", g.w.app], { timeout: 30000 });
  assert.equal(board.status, 0, board.stdout + board.stderr);
  assert.doesNotMatch(board.stdout + board.stderr, /沒有綁定：先/);
  assert.ok(JSON.parse(fs.readFileSync(g.consolesFile, "utf8")).includes("w3:p1"));
  const watch = g.watchRun();
  assert.doesNotMatch(watch.stdout, /沒有綁定：先/);
  assert.equal(watch.status, 0, watch.stdout + watch.stderr);
});

test("已綁定任務的分頁，cwd 在任務資料夾內照常運作", (t) => {
  const g = globalConsole(t);
  g.f.env.HERDR_PANE_ID = "w1:p1";
  g.f.env.CLAUDE_CODE_SESSION_ID = "self";
  const board = g.w.run(path.join(scripts, "console.mjs"), ["board", "--repo", g.w.app], { timeout: 30000, cwd: g.f.taskA });
  assert.equal(board.status, 0, board.stdout + board.stderr);
  assert.doesNotMatch(board.stdout + board.stderr, /沒有綁定：先/);
});

test("任務資料夾 /a/task 已登記時，未綁定分頁在 /a/task-2 不被拒絕", (t) => {
  const g = globalConsole(t);
  const sibling = `${g.f.taskA}-2`;
  fs.mkdirSync(sibling);
  const board = g.w.run(path.join(scripts, "console.mjs"), ["board", "--repo", g.w.app], { timeout: 30000, cwd: sibling });
  assert.equal(board.status, 0, board.stdout + board.stderr);
  assert.doesNotMatch(board.stdout + board.stderr, /沒有綁定：先/);
  const watch = g.watchRun([], { cwd: sibling });
  assert.doesNotMatch(watch.stdout, /沒有綁定：先/);
  assert.equal(watch.status, 0, watch.stdout + watch.stderr);
});

test("已綁定的分頁在自己的任務資料夾內：watch 也照常啟動", (t) => {
  const g = globalConsole(t);
  g.f.env.HERDR_PANE_ID = "w1:p1";
  g.f.env.CLAUDE_CODE_SESSION_ID = "self";
  const watch = g.watchRun([], { cwd: g.f.taskA });
  assert.doesNotMatch(watch.stdout, /沒有綁定：先/);
  assert.equal(watch.status, 0, watch.stdout + watch.stderr);
});

const consoleScript = path.join(scripts, "console.mjs");

// An unclaimed worktree with its own live session, next to the two tasks' worktrees.
function freeWorktree(g) {
  const workC = path.join(g.f.root, "workC");
  const git = spawnSync("git", ["-C", g.w.app, "worktree", "add", "-q", "-b", "PROJ-3", workC], { encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  const state = JSON.parse(fs.readFileSync(g.w.stateFile, "utf8"));
  state.panes.push({ pane_id: "w3:p2", cwd: workC, foreground_cwd: workC, workspace_id: "w3" });
  state.agents.push({ pane_id: "w3:p2", cwd: workC, agent: "claude", agent_status: "done", agent_session: { kind: "id", value: "worker-c" } });
  fs.writeFileSync(g.w.stateFile, JSON.stringify(state));
  return workC;
}
const namesOf = (g) => { try { return JSON.parse(fs.readFileSync(path.join(g.f.env.WORKTREE_CONSOLE_HOME, "nicknames.json"), "utf8")); } catch { return {}; } };

test("沒綁任務的中控台不能替已被其他任務認領的 worktree 取暱稱，nicknames.json 不變", (t) => {
  const g = globalConsole(t);
  const res = g.w.run(consoleScript, ["nickname", "PROJ-1", "alfa"], { timeout: 30000 });
  assert.notEqual(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout + res.stderr, /拒絕操作/);
  assert.deepEqual(namesOf(g), {});
});

test("沒綁任務的中控台照樣能替沒人認領的 worktree 取暱稱", (t) => {
  const g = globalConsole(t);
  const workC = freeWorktree(g);
  const res = g.w.run(consoleScript, ["nickname", "PROJ-3", "bravo"], { timeout: 30000 });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(namesOf(g)[fs.realpathSync(workC)]?.nickname, "bravo");
});

test("綁任務的中控台能替本任務的 worktree 取暱稱", (t) => {
  const g = globalConsole(t);
  g.f.env.HERDR_PANE_ID = "w1:p1";
  g.f.env.CLAUDE_CODE_SESSION_ID = "self";
  const res = g.w.run(consoleScript, ["nickname", "PROJ-1", "carol"], { timeout: 30000 });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(namesOf(g)[fs.realpathSync(g.f.workA)]?.nickname, "carol");
  const other = g.w.run(consoleScript, ["nickname", "PROJ-2", "delta"], { timeout: 30000 });
  assert.notEqual(other.status, 0, "別的任務的 worktree 本來就看不到");
  assert.equal(Object.keys(namesOf(g)).length, 1);
});

test("registry 讀不到時取暱稱被拒", (t) => {
  const g = globalConsole(t);
  const workC = freeWorktree(g);
  const broken = path.join(g.f.root, "registry-file");
  fs.writeFileSync(broken, "not a directory");
  g.f.env.COMMANDER_REGISTRY_DIR = broken;
  const res = g.w.run(consoleScript, ["nickname", "PROJ-3", "echo"], { timeout: 30000 });
  assert.notEqual(res.status, 0, res.stdout + res.stderr);
  assert.equal((res.stdout + res.stderr).trim(), "[PROJ-3] 找不到這個 worktree", "範圍讀不到時看不到任何 worktree，所以是找不到而不是進到 requireMutation");
  assert.deepEqual(namesOf(g), {});
  assert.ok(workC);
});

test("console.mjs focus：綁任務的中控台把 focus 狀態寫進自己範圍的資料夾，global 檔不動", (t) => {
  const g = globalConsole(t);
  const home = g.f.env.WORKTREE_CONSOLE_HOME;
  const skillLoad = JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "Base directory for this skill: /plugin/skills/worktree-console\n\nbody" }] } }) + "\n";
  fs.appendFileSync(path.join(g.f.env.CLAUDE_PROJECTS_DIR, "fixture", "self.jsonl"), skillLoad);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(g.consolesFile, JSON.stringify(["w1:p1", "w3:p1"]));
  const read = (env) => {
    const res = g.w.run(consoleScript, ["focus"], { timeout: 30000, env: { ...g.f.env, ...env } });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).active, true, res.stdout);
  };
  read({ HERDR_PANE_ID: "w1:p1", CLAUDE_CODE_SESSION_ID: "self" });
  const scoped = scopeStatePath(home, "focus.json", g.f.scope({ selfHandle: "w1:p1", sessionId: "self" }));
  assert.ok(scoped.includes(`${path.sep}scopes${path.sep}`));
  assert.ok(JSON.parse(fs.readFileSync(scoped, "utf8")).modsAt > 0);
  const globalFile = path.join(home, "focus.json");
  const afterScoped = fs.existsSync(globalFile) ? JSON.parse(fs.readFileSync(globalFile, "utf8")) : {};
  assert.equal(afterScoped.modsAt ?? 0, 0, "任務範圍的輪詢不蓋 global 的 mods 心跳（global 檔只留 console session 快取）");
  assert.deepEqual(afterScoped.consoleSessions, ["self"]);
  read({ HERDR_PANE_ID: "w3:p1", CLAUDE_CODE_SESSION_ID: "gcons" });
  const global = JSON.parse(fs.readFileSync(path.join(home, "focus.json"), "utf8"));
  assert.ok(global.modsAt > 0);
  assert.ok(JSON.parse(fs.readFileSync(scoped, "utf8")).modsAt > 0, "global 的輪詢也不動任務範圍的檔");
});

test("console.mjs reply：綁任務的中控台回覆橫條上的題目時只動自己範圍的 focus 檔，global 檔逐位元不變", (t) => {
  const g = globalConsole(t);
  const home = g.f.env.WORKTREE_CONSOLE_HOME;
  fs.mkdirSync(home, { recursive: true });
  const globalFile = path.join(home, "focus.json");
  fs.writeFileSync(globalFile, JSON.stringify({ current: "別人的題目@1", seen: { "別人的題目@1": 1 }, answered: ["別人的題目@1"], modsAt: 0 }));
  const before = fs.readFileSync(globalFile);
  const env = { ...g.f.env, HERDR_PANE_ID: "w1:p1", CLAUDE_CODE_SESSION_ID: "self" };
  const res = g.w.run(consoleScript, ["reply", "--", "好的請繼續"], { timeout: 30000, env });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(fs.readFileSync(globalFile), before, "global focus.json 不能被綁任務中控台改寫");
  const scoped = scopeStatePath(home, "focus.json", g.f.scope({ selfHandle: "w1:p1", sessionId: "self" }));
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(scoped, "utf8")).seen).length > 0, "題目記在自己範圍的檔");
});

test("範圍讀不到時 --takeover 重試後退出，訊息說明無法確認範圍", async (t) => {
  const g = globalConsole(t);
  const broken = path.join(g.f.root, "registry-file");
  fs.writeFileSync(broken, "not a directory");
  g.f.env.COMMANDER_REGISTRY_DIR = broken;
  const res = g.watchRun(["--takeover"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /\[watch\] 任務範圍無法確認：.*ENOTDIR/);
  assert.doesNotMatch(res.stdout, /沒有綁定任務/);
});

test("綁定任務的 watcher 不把自己的分頁當成子 session 回報", (t) => {
  const f = fixture(t);
  const w = world(f, { consoleSkill: true });
  const state = JSON.parse(fs.readFileSync(w.stateFile, "utf8"));
  for (const agent of state.agents) agent.agent_status = agent.pane_id === "w1:p1" ? "blocked" : "working";
  fs.writeFileSync(w.stateFile, JSON.stringify(state));
  f.env.WATCH_TIMEOUT_MS = "300";
  const result = w.run(path.join(scripts, "watch.mjs"), ["--baseline", "w1:p1=idle,w1:p2=busy"], { timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^baseline: w1:p1=anomaly,w1:p2=busy$/m);
  assert.doesNotMatch(result.stdout, /異常|w1:p1 看畫面/);
});

test("an unclaimed target's refusal says how to fix the binding; another task's does not", (t) => {
  const f = fixture(t);
  const unclaimed = f.scope().mutation(target("w9:p8", "/unclaimed")).reason;
  assert.match(unclaimed, /不在本任務內/);
  assert.match(unclaimed, /task-bind/);
  assert.match(unclaimed, /先問 使用者/);
  const foreign = f.scope().mutation(target("w2:p1", f.workB)).reason;
  assert.match(foreign, /其他已登記任務/);
  assert.doesNotMatch(foreign, /task-bind/);
});

test("the watcher holds worker reports while its own commander pane is busy, in a menu or asking permission, then hands them over in order", (t) => {
  const f = fixture(t);
  const w = world(f, { consoleSkill: true });
  const inbox = path.join(f.taskA, ".console", "inbox");
  fs.mkdirSync(inbox, { recursive: true });
  const write = (id, text, createdAt) => fs.writeFileSync(path.join(inbox, `${id}.json`), JSON.stringify({ id, line: "deploy", text, report: null, createdAt, delivered: null, attempts: [] }));
  write("second", "第二則", "2026-11-22T01:00:00Z");
  write("first", "第一則", "2026-11-22T00:00:00Z");
  const transcript = path.join(f.env.CLAUDE_PROJECTS_DIR, "fixture", "self.jsonl");
  const settled = fs.readFileSync(transcript, "utf8");
  // A pending tool call in the commander's transcript is what tells herdr's blocked apart: a menu or a permission prompt.
  const selfStatus = (agent_status, pendingTool = null) => {
    const state = JSON.parse(fs.readFileSync(w.stateFile, "utf8"));
    state.agents.find((agent) => agent.pane_id === "w1:p1").agent_status = agent_status;
    fs.writeFileSync(w.stateFile, JSON.stringify(state));
    fs.writeFileSync(transcript, settled + (pendingTool ? JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_1", name: pendingTool, input: {} }] } }) + "\n" : ""));
  };
  const pending = () => fs.readdirSync(inbox).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(inbox, name), "utf8"))).filter((message) => !message.delivered).map((message) => message.id).sort();
  for (const [status, tool] of [["working", null], ["blocked", "AskUserQuestion"], ["blocked", "Bash"]]) {
    selfStatus(status, tool);
    const held = w.run(path.join(scripts, "watch.mjs"), [], { timeout: 20000 });
    assert.equal(held.status, 0, held.stdout + held.stderr);
    assert.doesNotMatch(held.stdout, /\[收件匣\]/, `${status} ${tool}`);
    assert.deepEqual(pending(), ["first", "second"]);
  }
  selfStatus("done");
  const handed = w.run(path.join(scripts, "watch.mjs"), [], { timeout: 20000 });
  assert.equal(handed.status, 0, handed.stdout + handed.stderr);
  assert.deepEqual(handed.stdout.split("\n").filter((line) => line.startsWith("[收件匣]")), ["[收件匣] [deploy] 第一則", "[收件匣] [deploy] 第二則"]);
  assert.deepEqual(pending(), []);
});

test("while the owner is away the watcher holds routine reports for one batch and hands over at once when one is urgent or the oldest has waited out the interval", (t) => {
  const f = fixture(t);
  const w = world(f, { consoleSkill: true });
  const inbox = path.join(f.taskA, ".console", "inbox");
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(f.env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true, since: "2026-12-08T05:00:00Z" }));
  const write = (id, text, createdAt, extra = {}) => fs.writeFileSync(path.join(inbox, `${id}.json`), JSON.stringify({ id, line: "deploy", text, report: null, createdAt, delivered: null, ...extra }));
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const handed = (result) => result.stdout.split("\n").filter((line) => line.startsWith("[收件匣]"));
  // Every run starts with the commander's pane stopped (done), so only the away rule can hold a report.
  const watch = (env = {}) => {
    fs.writeFileSync(w.stateFile, JSON.stringify(w.state));
    return w.run(path.join(scripts, "watch.mjs"), [], { timeout: 20000, env: { ...f.env, ...env } });
  };

  write("a", "第一則", ago(3));
  write("b", "第二則", ago(1));
  const held = watch();
  assert.equal(held.status, 0, held.stdout + held.stderr);
  assert.deepEqual(handed(held), []);

  write("c", "CI 紅了", ago(0), { urgent: true });
  const urgent = watch();
  assert.deepEqual(handed(urgent), ["[收件匣] [deploy] 第一則", "[收件匣] [deploy] 第二則", "[收件匣] [deploy] CI 紅了"]);
  assert.match(urgent.stdout, /^\[離座彙整\] 3 則/m);

  write("d", "第四則", ago(2));
  assert.deepEqual(handed(watch({ WATCH_AWAY_DIGEST_MS: String(60 * 60_000) })), []);
  assert.deepEqual(handed(watch({ WATCH_AWAY_DIGEST_MS: String(60_000) })), ["[收件匣] [deploy] 第四則"]);

  write("e", "回座後", ago(0));
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: false }));
  const back = watch();
  assert.deepEqual(handed(back), ["[收件匣] [deploy] 回座後"]);
  assert.doesNotMatch(back.stdout, /離座彙整/);
});

// A reboot empties TMPDIR: no receipt survives, the handoff docs and task-state.json do.
function afterReboot(t) {
  const f = fixture(t);
  const w = world(f);
  fs.rmSync(path.join(f.receipts, "spawned"), { recursive: true });
  const doc = (task, line, name, worktree) => {
    const dir = path.join(task, "lines", line);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), `# Handoff｜worker\n${worktree ? `Worktree: ${worktree}\n` : ""}Effort: medium\n`);
  };
  const lines = (task, ...worktrees) => fs.writeFileSync(path.join(task, "task-state.json"), JSON.stringify({ lines: worktrees.map((worktree, i) => ({ id: `l${i}`, label: `線${i}`, worktree, status: "closed" })) }));
  const close = (dir) => {
    const r = w.run(consoleScript, ["close", "--path", dir], { timeout: 30000 });
    return { status: r.status, text: r.stdout + r.stderr, kept: fs.existsSync(dir), closedPanes: w.calls().filter((a) => a[0] === "pane" && a[1] === "close").map((a) => a[2]) };
  };
  const pane = (change) => {
    const state = JSON.parse(fs.readFileSync(w.stateFile, "utf8"));
    change(state);
    fs.writeFileSync(w.stateFile, JSON.stringify(state));
  };
  return { f, w, doc, lines, close, pane };
}
const refusedClose = (r, reason) => {
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, reason);
  assert.equal(r.kept, true);
  assert.deepEqual(r.closedPanes, []);
};

test("重開機後收據清空，交接文件記著的本任務舊線仍可關（分頁與 worktree）", (t) => {
  const g = afterReboot(t);
  g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
  g.doc(g.f.taskA, "code", "handoff-v2.md", null);
  const r = g.close(g.f.workA);
  assert.match(r.text, /已關閉：worktree 已移除/);
  assert.equal(r.status, 0);
  assert.equal(r.kept, false);
  assert.deepEqual(r.closedPanes, ["w1:p2"]);
});

test("重開機後沒有分頁或只剩 shell 分頁的本任務舊線仍可關", (t) => {
  for (const shell of [false, true]) {
    const g = afterReboot(t);
    g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
    g.pane((s) => {
      s.agents = s.agents.filter((a) => a.pane_id !== "w1:p2");
      if (!shell) s.panes = s.panes.filter((p) => p.pane_id !== "w1:p2");
    });
    const r = g.close(g.f.workA);
    assert.match(r.text, /已關閉：worktree 已移除/);
    assert.equal(r.kept, false);
    assert.deepEqual(r.closedPanes, shell ? ["w1:p2"] : []);
  }
});

test("重開機後 task-state 工作線登記的 worktree 仍可關", (t) => {
  const g = afterReboot(t);
  g.lines(g.f.taskA, g.f.workA);
  const r = g.close(g.f.workA);
  assert.match(r.text, /已關閉：worktree 已移除/);
  assert.equal(r.kept, false);
});

test("重開機後：別的任務的、沒有記錄的 worktree 照樣拒絕關閉", (t) => {
  const foreign = afterReboot(t);
  foreign.doc(foreign.f.taskB, "code", "handoff-v1.md", foreign.f.workB);
  refusedClose(foreign.close(foreign.f.workB), /拒絕操作/);

  const unknown = afterReboot(t);
  refusedClose(unknown.close(unknown.f.workA), /不在本任務內/);
});

test("重開機後：兩個任務都記錄（含巢狀路徑與別任務的舊文件）就拒絕關閉", (t) => {
  for (const claim of [
    (g) => { g.doc(g.f.taskB, "other", "handoff-v1.md", g.f.workA); g.doc(g.f.taskB, "other", "handoff-v2.md", g.f.workB); },
    (g) => g.lines(g.f.taskB, g.f.workA),
    (g) => g.doc(g.f.taskB, "other", "handoff-v1.md", `\`${g.f.workA}\`（branch x，draft）`),
    (g) => g.doc(g.f.taskB, "other", "handoff-v1.md", path.join(g.f.workA, "nested")),
  ]) {
    const g = afterReboot(t);
    g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
    claim(g);
    refusedClose(g.close(g.f.workA), /其他已登記任務/);
  }
});

test("重開機後：任一任務的記錄讀不懂就拒絕關閉", (t) => {
  for (const owner of ["taskA", "taskB"]) {
    const g = afterReboot(t);
    g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
    fs.writeFileSync(path.join(g.f[owner], "task-state.json"), "{");
    refusedClose(g.close(g.f.workA), /記錄無法確認/);
  }
});

test("重開機後：線已換到別的 worktree，舊文件不再算；分頁裡是別任務的 session 也拒絕", (t) => {
  const moved = afterReboot(t);
  moved.doc(moved.f.taskA, "code", "handoff-v9.md", moved.f.workA);
  moved.doc(moved.f.taskA, "code", "handoff-v10.md", path.join(moved.f.root, "elsewhere"));
  refusedClose(moved.close(moved.f.workA), /不在本任務內/);

  const visitor = afterReboot(t);
  visitor.doc(visitor.f.taskA, "code", "handoff-v1.md", visitor.f.workA);
  // The reboot moved task B's registered session into a pane the registry does not know.
  visitor.pane((s) => { s.agents.find((a) => a.pane_id === "w1:p2").agent_session.value = "other"; });
  refusedClose(visitor.close(visitor.f.workA), /其他已登記任務/);
});

test("持久記錄只放行關閉：送文字與開新分頁照樣拒絕，看板也不顯示", (t) => {
  const g = afterReboot(t);
  g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
  const sent = g.w.run(consoleScript, ["send", "--terminal", "w1:p2", "--", "不要送出"]);
  assert.notEqual(sent.status, 0);
  const opened = g.w.run(consoleScript, ["open", "--path", g.f.workA, "--continue"], { timeout: 30000 });
  assert.notEqual(opened.status, 0);
  assert.equal(g.f.scope().visible(target("w1:p2", g.f.workA)), false);
  assert.equal(g.w.calls().some((a) => ["prompt", "send-text", "create", "start"].includes(a[1])), false);
});

test("重開機後：別任務寫的不是路徑或只是相似路徑，不擋本任務關線", (t) => {
  const g = afterReboot(t);
  g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
  g.doc(g.f.taskB, "other", "handoff-v1.md", "(this session's cwd)");
  g.doc(g.f.taskB, "near", "handoff-v1.md", `${g.f.workA}-2, branch x`);
  assert.match(g.close(g.f.workA).text, /已關閉：worktree 已移除/);
});

test("重開機後：同一路徑後來重建成新 worktree，建立前的文件與已關的線不算", (t) => {
  const g = afterReboot(t);
  g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
  const old = new Date(Date.now() - 86_400_000);
  fs.utimesSync(path.join(g.f.taskA, "lines", "code", "handoff-v1.md"), old, old);
  fs.writeFileSync(path.join(g.f.taskA, "task-state.json"), JSON.stringify({ lines: [{ id: "l", label: "線", worktree: g.f.workA, status: "closed", closedAt: old.toISOString() }] }));
  refusedClose(g.close(g.f.workA), /不在本任務內/);
});

test("重開機後：別任務文件用 ~ 或沒有 Worktree 字樣的行提到、或登記已被同分頁新綁定蓋過，也拒絕", (t) => {
  for (const line of ["工作目錄：~/workA（branch x）", "Repo: WORK"]) {
    const g = afterReboot(t);
    g.f.env.HOME = g.f.root;
    g.doc(g.f.taskA, "code", "handoff-v1.md", g.f.workA);
    g.doc(g.f.taskB, "other", "handoff-v1.md", null);
    fs.appendFileSync(path.join(g.f.taskB, "lines", "other", "handoff-v1.md"), `${line.replace("WORK", g.f.workA)}\n`);
    g.f.register("rebound", g.f.taskA, "w2:p1", "self", "2026-10-08T00:00:00Z");
    refusedClose(g.close(g.f.workA), /其他已登記任務/);
  }
});

test("未登記的工作線分身可交棒給自己的分頁", (t) => {
  const f = fixture(t);
  // 任務 A 最新的收據（gen 2）指向 workA；較舊的 gen 1 指向別的 worktree，證明取的是最新那筆。
  f.receipt("a-older", f.taskA, path.join(f.root, "workA-old"), "code", 1);
  f.receipt("a", f.taskA, f.workA, "code", 2);
  // w1:p2 沒有任何登記，readCommanderScope 的 mine 為空；它的 cwd 正是 workA。
  const selfHandle = "w1:p2";
  const selfSession = "worker-a";
  const scope = f.scope({ selfHandle, sessionId: selfSession });
  assert.equal(scope.task, null);
  assert.equal(scope.identity, null);
  const own = { handle: selfHandle, cwd: f.workA, alive: true, sessionId: selfSession };
  const decision = scope.mutation(own);
  assert.equal(decision.ok, true, decision.reason);
  // 交棒給同一個 worktree 上的新分頁（不同 handle、未登記）。
  const successor = { handle: "w1:p3", cwd: f.workA, alive: true, sessionId: "successor" };
  const handed = scope.continuation(own, successor);
  assert.equal(handed.ok, true, handed.reason);
  assert.equal(handed.sessionId, "successor");
  // 別任務（任務 B）的總指揮操作這個 worker 分頁仍然被拒。
  const commanderB = f.scope({ selfHandle: "w2:p1", sessionId: "other" });
  assert.match(commanderB.mutation(own).reason, /其他已登記任務/);
  // 已登記在任務 B 的 session 站在任務 A 的分頁上：不套用例外。
  f.register("b-elsewhere", f.taskB, "w5:p1", "b-session", "2026-10-08T00:00:00Z");
  const fromB = f.scope({ selfHandle: "w1:p2", sessionId: "b-session" });
  assert.match(fromB.mutation({ ...own, sessionId: "b-session" }).reason, /其他已登記任務/);
  // 沒有分頁身分的 session 對路徑目標也不套用例外。
  const paneless = readCommanderScope({ env: { ...f.env, HERDR_PANE_ID: "" }, sessionId: "worker-a" });
  assert.match(paneless.mutation({ path: f.workA, alive: true }).reason, /其他已登記任務/);
});

test("任務綁定總指揮用 start --kind agy 開新線：自動綁定新分頁並送出首則指令，別任務仍無法碰", (t) => {
  const f = fixture(t);
  const w = world(f);
  const newPath = path.join(f.root, "new-agy-line");
  const started = w.run(path.join(scripts, "console.mjs"), [
    "start", "--repo", w.app, "--branch", "feat-agy-line", "--dir", "new-agy-line",
    "--path", newPath, "--kind", "agy", "--name", "接後端新欄位", "--", "請完成接後端新欄位",
  ]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const handle = started.stdout.match(/^terminal:\s*(\S+)/m)?.[1];
  assert.ok(handle, started.stdout);
  assert.ok(fs.existsSync(newPath), "worktree should exist");
  const sends = fs.readFileSync(path.join(f.env.FAKE_HERDR_DIR, "sends.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const prompt = sends.find((s) => s.via === "prompt" && s.pane === handle);
  assert.ok(prompt, "opening prompt should be sent");
  assert.equal(prompt.text, "請完成接後端新欄位");
  assert.ok(prompt.registryHandles.includes(handle), "new pane must be bound before prompt");
  const scopeA = f.scope();
  assert.equal(scopeA.visible(target(handle, newPath)), true);
  assert.equal(scopeA.mutation(target(handle, newPath)).ok, true);
  const scopeB = f.scope({ selfHandle: "w2:p1", sessionId: "other" });
  assert.equal(scopeB.visible(target(handle, newPath)), false);
  assert.match(scopeB.mutation(target(handle, newPath)).reason, /其他已登記任務/);
  // Existing worktree belonging to another task (PROJ-2 -> workB) must still be refused by start.
  const foreignStart = w.run(path.join(scripts, "console.mjs"), [
    "start", "--repo", w.app, "--branch", "PROJ-2", "--dir", "hijack", "--kind", "agy", "--", "不可覆蓋",
  ]);
  assert.notEqual(foreignStart.status, 0);
  assert.match(foreignStart.stdout + foreignStart.stderr, /拒絕操作/);
});

test("任務綁定總指揮用 open --kind agy：task-state 活線放行並綁定新分頁，已關線或別任務拒絕", (t) => {
  const f = fixture(t);
  const w = world(f);
  const activeWork = path.join(f.root, "active-line");
  const closedWork = path.join(f.root, "closed-line");
  for (const [branch, dir] of [["ACTIVE-LINE", activeWork], ["CLOSED-LINE", closedWork]]) {
    const r = spawnSync("git", ["worktree", "add", "-q", "-b", branch, dir], { cwd: w.app, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  fs.writeFileSync(path.join(f.taskA, "task-state.json"), JSON.stringify({
    schemaVersion: 1,
    taskId: "task-a",
    title: "任務 A",
    timezone: "Asia/Taipei",
    revision: 0,
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T00:00:00Z",
    items: [],
    reports: [],
    events: [],
    questions: [],
    decisions: [],
    authorizations: [],
    runs: [],
    claims: [],
    lines: [
      { id: "l-active", label: "活線", worktree: activeWork },
      { id: "l-closed", label: "已關線", worktree: closedWork, status: "closed", closedAt: "2026-12-14T00:00:00Z" },
    ],
  }));
  const opened = w.run(path.join(scripts, "console.mjs"), ["open", "--path", activeWork, "--kind", "agy"]);
  assert.equal(opened.status, 0, opened.stdout + opened.stderr);
  const handle = opened.stdout.match(/^terminal:\s*(\S+)/m)?.[1];
  assert.ok(handle, opened.stdout);
  assert.equal(f.scope().mutation(target(handle, activeWork)).ok, true);
  assert.match(f.scope({ selfHandle: "w2:p1", sessionId: "other" }).mutation(target(handle, activeWork)).reason, /其他已登記任務/);

  const refusedClosed = w.run(path.join(scripts, "console.mjs"), ["open", "--path", closedWork, "--kind", "agy"]);
  assert.notEqual(refusedClosed.status, 0);
  assert.match(refusedClosed.stdout + refusedClosed.stderr, /拒絕操作/);
});

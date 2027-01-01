import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { registryKey, taskHome, newTask, bindTask, unbindTask, archiveTask, gcTasks, taskBoardIntro } from "../skills/worktree-console/scripts/task-home.mjs";
import { readCommanderScope, scopeName } from "../skills/worktree-console/scripts/commander-scope.mjs";
const consolePath = path.resolve("skills/worktree-console/scripts/console.mjs");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-home-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { CLAUDE_HOME: root, WORKTREE_CONSOLE_HOME: path.join(root, "console"), COMMANDER_REGISTRY_DIR: path.join(root, "registry"), COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"), HERDR_PANE_ID: "w:1", HERDR_SOCKET_PATH: "/tmp/herdr.sock", HERDR_SESSION: "", HERDR_WORKSPACE_ID: "w", CLAUDE_CODE_SESSION_ID: "self" };
  const make = (name = "測試") => newTask(name, { env, cwd: root, now: new Date(2026, 9, 7) });
  const manager = { snapshot: () => ({ terminals: [{ handle: "w:1", agentAlive: true, cwd: root }] }) };
  return { root, env, make, manager, file: () => path.join(env.COMMANDER_REGISTRY_DIR, registryKey(env) + ".json") };
}
// python3: hashlib.sha256(json.dumps([socket, "", "w:1"]).encode()).hexdigest()
test("登記鍵與 Python 的 ASCII 與中文 socket 編碼相同", () => {
  assert.equal(registryKey({ HERDR_PANE_ID: "w:1", HERDR_SOCKET_PATH: "/tmp/herdr.sock" }), "354400ed942496bc10ce72b2e6e4301762e8acb303f2b5574c9d44a20bb5c981");
  assert.equal(registryKey({ HERDR_PANE_ID: "w:1", HERDR_SOCKET_PATH: "/tmp/中文.sock" }), "9a38f17dc8dccee370748efc39d6e50fec6d9ba9d9085669c074fecb238e9a49");
});
test("建立中文任務、綁定與既有資料夾保護", (t) => {
  const f = fixture(t), folder = f.make("中文 任務/一");
  assert.equal(folder, fs.realpathSync(path.join(taskHome(f.env), "2026-10-07-中文-任務-一")));
  assert.match(fs.readFileSync(path.join(folder, "README.md"), "utf8"), /^home: .*｜現任總指揮：w:1｜總指揮 v1\n\n# 中文 任務\/一/);
  assert.equal(readCommanderScope({ env: f.env }).task, folder);
  assert.deepEqual(fs.readdirSync(path.join(folder, "lines")), []);
  assert.match(fs.readFileSync(path.join(folder, "pending-owner.md"), "utf8"), /# 等待回答\n\n（無）/);
  assert.throws(() => f.make("中文 任務/一"), /EEXIST/);
  assert.equal(fs.readdirSync(f.env.COMMANDER_REGISTRY_DIR).length, 1);
});
test("綁定拒絕缺少看板與非 herdr，重綁只替換自己的登記", (t) => {
  const f = fixture(t);
  assert.throws(() => bindTask(f.root, f.env), /無法讀取/);
  assert.throws(() => bindTask(f.root, { ...f.env, HERDR_PANE_ID: "" }), /需要 herdr 或 Rex/);
  const first = f.make("第一"), second = f.make("第二");
  assert.notEqual(first, second);
  assert.equal(readCommanderScope({ env: f.env }).task, second);
  fs.writeFileSync(path.join(f.env.COMMANDER_REGISTRY_DIR, "other.json"), '{"task":"保留"}');
  unbindTask(f.env);
  assert.deepEqual(fs.readdirSync(f.env.COMMANDER_REGISTRY_DIR), ["other.json"]);
});

test("封存拒絕存活 worker 與未乾淨工作樹", (t) => {
  const f = fixture(t), folder = f.make();
  const worker = { ...f.env, HERDR_PANE_ID: "w:2", CLAUDE_CODE_SESSION_ID: "worker" };
  bindTask(folder, worker);
  const manager = { snapshot: () => ({ terminals: [{ handle: "w:2", agentAlive: true, cwd: f.root }] }) };
  assert.equal(archiveTask(manager, { env: f.env, yes: true }).ok, false);
  const repo = path.join(f.root, "repo");
  fs.mkdirSync(repo);
  assert.equal(spawnSync("git", ["init", repo]).status, 0);
  fs.writeFileSync(path.join(repo, "dirty"), "使用者資料");
  fs.appendFileSync(path.join(folder, "board.md"), "");
  const board = fs.readFileSync(path.join(folder, "board.md"), "utf8").replace("\n\n## 待辦", `\n| 工作 | ${repo} | — | — | 工作中 | — | — | — |\n\n## 待辦`);
  fs.writeFileSync(path.join(folder, "board.md"), board);
  const result = archiveTask(f.manager, { env: f.env, yes: true });
  assert.equal(result.ok, false);
  assert.match(result.lines.join("\n"), /未乾淨的 worktree：.*repo/);
  assert.equal(fs.readFileSync(path.join(repo, "dirty"), "utf8"), "使用者資料");
  assert.ok(fs.existsSync(folder));
});

test("封存先預覽，確認才搬移且保留筆記、報告及核對", (t) => {
  const f = fixture(t), folder = f.make();
  fs.mkdirSync(path.join(folder, ".console"));
  fs.writeFileSync(path.join(folder, ".console/live-state.json"), "{}");
  fs.writeFileSync(path.join(folder, ".console/acked.json"), "{}");
  fs.mkdirSync(path.join(folder, "lines/a"));
  fs.writeFileSync(path.join(folder, "lines/a/report.md"), "Status: done\n成果");
  const preview = archiveTask(f.manager, { env: f.env });
  assert.match(preview.lines.join("\n"), /未核對報告：lines\/a\/report.md/);
  assert.ok(fs.existsSync(folder));
  assert.equal(archiveTask(f.manager, { env: f.env, yes: true }).ok, true);
  const archived = path.join(taskHome(f.env), "archive", path.basename(folder));
  assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.readFileSync(path.join(archived, "lines/a/report.md"), "utf8"), "Status: done\n成果");
  assert.ok(fs.existsSync(path.join(archived, ".console/acked.json")));
  assert.equal(fs.existsSync(path.join(archived, ".console/live-state.json")), false);
  assert.equal(fs.existsSync(f.file()), false);
});

test("外部任務封存只解除綁定、不搬移文件", (t) => {
  const f = fixture(t), external = path.join(f.root, "外部");
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, "board.md"), "## 活著的線\n");
  bindTask(external, f.env);
  assert.match(archiveTask(f.manager, { env: f.env, yes: true }).lines.join("\n"), /外部任務資料夾不搬移/);
  assert.ok(fs.existsSync(path.join(external, "board.md")));
  assert.equal(fs.existsSync(f.file()), false);
});

test("首屏提示限 herdr，失效綁定只顯示原因與重新綁定", (t) => {
  const f = fixture(t), folder = f.make();
  assert.deepEqual(taskBoardIntro({ task: null }, {}).lines, []);
  assert.equal(taskBoardIntro({ task: null }, f.env).lines[0], "任務模式：console.mjs task-new <名稱> 或 task-bind <資料夾>");
  fs.renameSync(folder, folder + "-moved");
  const intro = taskBoardIntro(readCommanderScope({ env: f.env }), f.env);
  assert.equal(intro.blocked, true);
  assert.equal(intro.lines.length, 2);
  const result = spawnSync(process.execPath, [consolePath, "board"], { env: { ...process.env, ...f.env, HERDR_ENV: "1", HERDR_BIN: "/不存在" }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /任務資料夾不存在或無法讀取/);
  assert.match(result.stdout, /重新綁定：/);
  assert.doesNotMatch(result.stdout, /worker|目前沒有/);
});

test("整理預覽不改登記，確認搬到 history 且保留近期與異 scope", (t) => {
  const f = fixture(t), folder = f.make();
  const registry = f.env.COMMANDER_REGISTRY_DIR;
  const write = (name, entry) => fs.writeFileSync(path.join(registry, name + ".json"), JSON.stringify(entry));
  const entry = JSON.parse(fs.readFileSync(f.file(), "utf8"));
  write("missing", { ...entry, task: path.join(f.root, "不存在") });
  write("legacy", { task: folder, at: 1 });
  fs.mkdirSync(path.join(f.root, "projects/p"), { recursive: true });
  const oldFile = path.join(f.root, "projects/p/old.jsonl");
  fs.writeFileSync(oldFile, "舊 session");
  const old = new Date(Date.now() - 8 * 86400000);
  fs.utimesSync(oldFile, old, old);
  write("old", { ...entry, handle: "w:9", session_id: "old" });
  write("foreign", { ...entry, handle: "w:9", session_id: "old", scope: { socket_path: "/other.sock", session: "" } });
  const lines = gcTasks(f.manager, { env: f.env });
  assert.equal(lines.length, 3);
  assert.match(lines.join("\n"), /舊格式/);
  assert.equal(fs.existsSync(path.join(registry, "history")), false);
  gcTasks(f.manager, { env: f.env, yes: true });
  assert.deepEqual(fs.readdirSync(path.join(registry, "history")).sort(), ["legacy.json", "missing.json", "old.json"]);
  assert.ok(fs.existsSync(f.file()));
  assert.ok(fs.existsSync(path.join(registry, "foreign.json")));
  assert.equal(fs.readFileSync(oldFile, "utf8"), "舊 session");
});

test("實際命令建立、重綁與解除只使用隔離位置", (t) => {
  const f = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [consolePath, ...args], { cwd: f.root, env: { ...process.env, ...f.env }, encoding: "utf8" });
  const created = run("task-new", "命令測試");
  assert.equal(created.status, 0, created.stderr);
  const folder = JSON.parse(created.stdout).task;
  assert.ok(fs.existsSync(path.join(folder, "board.md")));
  assert.ok(fs.existsSync(path.join(folder, "task-state.json")));
  assert.equal(run("task-bind", folder).status, 0);
  assert.equal(run("task-mode", "disable").status, 0);
  assert.equal(fs.existsSync(f.file()), false);
});

test("封存只檢查本任務的工作樹，確認前重新核對存活 session", (t) => {
  const f = fixture(t), folder = f.make("甲");
  const other = path.join(f.root, "乙");
  fs.mkdirSync(path.join(other, "lines/b"), { recursive: true });
  fs.writeFileSync(path.join(other, "board.md"), "## 活著的線\n");
  bindTask(other, { ...f.env, HERDR_PANE_ID: "w:3", CLAUDE_CODE_SESSION_ID: "乙" });
  const repo = path.join(f.root, "乙repo");
  fs.mkdirSync(repo);
  spawnSync("git", ["init", repo]);
  fs.writeFileSync(path.join(repo, "dirty"), "乙的資料");
  fs.mkdirSync(f.env.COMMANDER_RECEIPTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(f.env.COMMANDER_RECEIPTS_DIR, "b.handed-off"), `handoff-receipt doc="${path.join(other, "lines/b/handoff-v1.md")}" worktree="${repo}"\n`);
  assert.equal(archiveTask(f.manager, { env: f.env }).ok, true);
  bindTask(folder, { ...f.env, HERDR_PANE_ID: "w:2", CLAUDE_CODE_SESSION_ID: "worker" });
  let calls = 0;
  const late = { snapshot: () => ({ terminals: [{ handle: "w:1", agentAlive: true, cwd: f.root }, ...(calls++ ? [{ handle: "w:2", agentAlive: true, cwd: f.root }] : [])] }) };
  const result = archiveTask(late, { env: f.env, yes: true });
  assert.equal(result.ok, false);
  assert.ok(fs.existsSync(folder));
});

test("封存把其他分頁的舊綁定移到 history，清掉可重建狀態但保留交棒筆記", (t) => {
  const f = fixture(t), folder = f.make();
  const env = { ...f.env, WORKTREE_CONSOLE_HOME: path.join(f.root, "console"), AUTO_HANDOFF_HOME: path.join(f.root, "handoff") };
  bindTask(folder, { ...env, HERDR_PANE_ID: "w:2", CLAUDE_CODE_SESSION_ID: "舊" });
  const name = scopeName(fs.realpathSync(folder));
  for (const dir of [path.join(env.WORKTREE_CONSOLE_HOME, "scopes", name), ...["sessions", "events", "notes"].map((p) => path.join(env.AUTO_HANDOFF_HOME, "scopes", name, p))]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "x"), "x");
  }
  const result = archiveTask(f.manager, { env, yes: true });
  assert.equal(result.ok, true);
  assert.match(result.lines.join("\n"), /其他分頁的舊綁定移至 history/);
  assert.match(result.lines.join("\n"), /交棒筆記保留在/);
  assert.deepEqual(fs.readdirSync(env.COMMANDER_REGISTRY_DIR), ["history"]);
  assert.equal(fs.existsSync(path.join(env.WORKTREE_CONSOLE_HOME, "scopes", name)), false);
  assert.deepEqual(fs.readdirSync(path.join(env.AUTO_HANDOFF_HOME, "scopes", name)), ["notes"]);
});

test("整理保留無法確認的舊格式，socket 別名視為同一 scope", (t) => {
  const f = fixture(t);
  f.make();
  const registry = f.env.COMMANDER_REGISTRY_DIR;
  fs.writeFileSync(path.join(registry, "bad.json"), JSON.stringify({ task: "relative/path", at: "invalid" }));
  const entry = JSON.parse(fs.readFileSync(f.file(), "utf8"));
  fs.mkdirSync(path.join(f.root, "projects/p"), { recursive: true });
  const oldFile = path.join(f.root, "projects/p/old.jsonl");
  fs.writeFileSync(oldFile, "");
  const old = new Date(Date.now() - 8 * 86400000);
  fs.utimesSync(oldFile, old, old);
  const sock = path.join(f.root, "herdr.sock");
  fs.writeFileSync(sock, "");
  const alias = path.join(f.root, "alias");
  fs.symlinkSync(f.root, alias);
  fs.writeFileSync(path.join(registry, "old.json"), JSON.stringify({ ...entry, handle: "w:9", session_id: "old", scope: { socket_path: path.join(alias, "herdr.sock"), session: "" } }));
  gcTasks(f.manager, { env: { ...f.env, HERDR_SOCKET_PATH: sock }, yes: true });
  assert.ok(fs.existsSync(path.join(registry, "bad.json")));
  assert.deepEqual(fs.readdirSync(path.join(registry, "history")), ["old.json"]);
});

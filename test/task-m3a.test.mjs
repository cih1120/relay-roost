import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCoreTask, readTaskMode, tasksDirectory, selectedTask, writeTaskMode } from "../skills/worktree-console/scripts/task-core-home.mjs";
import { executeCoreCommand } from "../skills/worktree-console/scripts/task-core-commands.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
const scripts = fileURLToPath(new URL("../skills/worktree-console/scripts/", import.meta.url));
import { prepareHandoff } from "../skills/worktree-console/scripts/task-claims.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { validateTaskState as validateCoreState } from "../skills/worktree-console/scripts/task-core-schema.mjs";
import { readTaskTodos, renderTodos } from "../skills/worktree-console/scripts/task-todos.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
function isolated(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-m3a-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const env = { ...process.env, CLAUDE_HOME: dir, WORKTREE_CONSOLE_HOME: path.join(dir, "console"), WORKTREE_CONSOLE_TASKS_DIR: path.join(dir, "tasks") }; for (const key of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_WORKSPACE_ID", "HERDR_TAB_ID", "COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR"]) delete env[key]; return { dir, env }; }
function cli(env, ...args) { const result = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), ...args], { env, encoding: "utf8" }); assert.equal(result.status, 0, result.stdout + result.stderr); return result.stdout.trim(); }
function command(root, operation, data) { return executeCoreCommand(root, operation, { commandId: crypto.randomUUID(), expectedRevision: readTask(root).revision, actor: { host: "local", id: "驗收者" }, data }); }
function add(root, id, parentId) { return command(root, "item add", { id, kind: parentId ? "leaf" : "group", ...(parentId ? { parentId, completionPolicy: [{ criterion: "證據經驗收", target: "report.md", evidenceType: "report", verifier: "human" }] } : {}), title: id, order: 0, nextAction: "執行工作", sourceRef: "README.md" }); }

test("M3a 預設關閉保留非任務模式快照與票務正本", t => {
  const { dir, env } = isolated(t); fs.mkdirSync(env.WORKTREE_CONSOLE_HOME); const file = path.join(env.WORKTREE_CONSOLE_HOME, "tasks.json"); fs.writeFileSync(file, '[{"title":"原有票務"}]'); const before = fs.readFileSync(file); const files = fs.readdirSync(env.WORKTREE_CONSOLE_HOME);
  assert.deepEqual(readTaskMode(env), { enabled: false, todoGraph: false }); assert.equal(selectedTask(env), null);
  assert.deepEqual(JSON.parse(cli(env, "focus")), { active: false });
  assert.deepEqual(JSON.parse(cli(env, "task-mode", "read")), { enabled: false, todoGraph: false }); assert.deepEqual(fs.readFileSync(file), before); assert.deepEqual(fs.readdirSync(env.WORKTREE_CONSOLE_HOME), files); assert.equal(fs.existsSync(path.join(dir, "commander-registry")), false);
});
test("M3a 無 registry 三步首次使用顯示兩小項進度與建立時間線", t => {
  const { env } = isolated(t); cli(env, "task-mode", "enable", "--todo-graph"); const root = JSON.parse(cli(env, "task-new", "登入改善任務")).task;
  const group = JSON.parse(cli(env, "task", "item", "add", "--title", "登入改善", "--id", "login", "--group")).result.id;
  cli(env, "task", "item", "add", "--title", "整理錯誤訊息", "--parent", group, "--criterion", "訊息清楚"); cli(env, "task", "item", "add", "--title", "修正重複送出", "--parent", group, "--criterion", "只送一次");
  const output = cli(env, "task-todos"); assert.match(output, /登入改善 0\/2/); assert.match(output, /├─ ◦ 整理錯誤訊息/); assert.match(output, /╰─ ◦ 修正重複送出/); assert.match(output, /建立任務/);
  const state = readTask(root); for (const key of ["runs", "claims", "lines", "questions", "decisions", "authorizations"]) assert.equal(Object.hasOwn(state, key), false);
  const events = state.events;
  assert.throws(() => command(root, "item add", { id: "未提交", kind: "leaf", parentId: "missing", title: "不應出現", order: 0, nextAction: "驗收", sourceRef: "README.md", completionPolicy: [{ criterion: "證據", target: "report.md", evidenceType: "report", verifier: "human" }] }), { code: "INVALID_STATE" });
  assert.deepEqual(readTask(root).events, events);
  assert.doesNotMatch(cli(env, "task-todos", "--timeline"), /未提交/);
  for (const file of ["pending-owner.md", "decisions.md", "lines"]) assert.equal(fs.existsSync(path.join(root, file)), false);
});
test("M3a 共用入口直接報告與驗收同交易完成父項，ack 不代替 accept", t => {
  const { env } = isolated(t); const root = JSON.parse(cli(env, "task-new", "驗收工作")).task; add(root, "parent"); add(root, "leaf", "parent");
  const report = JSON.parse(cli(env, "task", "report", "submit", "--item", "leaf", "--reviewer", "驗收者", "--evidence", "report.md")).result.id;
  cli(env, "task", "report", "ack", "--id", report); assert.equal(readTask(root).items[1].status, "review");
  const accepted = JSON.parse(cli(env, "task", "report", "accept", "--id", report, "--by", "驗收者")); const state = readTask(root); assert.equal(state.revision, accepted.revision); assert.deepEqual(state.items.map(item => item.status), ["done", "done"]); assert.equal(state.reports[0].acceptance.status, "accepted");
});
test("M3a 重開後舊 attempt 直接報告只入歷史", t => {
  const { env } = isolated(t); const root = createCoreTask("重開工作", { env }); add(root, "parent"); add(root, "leaf", "parent"); const attempt = readTask(root).items[1].attemptId; command(root, "item reopen", { id: "leaf", reason: "修改範圍" }); command(root, "report submit", { itemId: "leaf", attemptId: attempt, outcome: "success", evidence: [] }); const state = readTask(root); assert.equal(state.reports[0].history, true); assert.equal(state.items[1].status, "queued"); assert.equal(state.items[0].status, "queued");
});
test("M3a 生成看板由正本補建且支援任務內自訂路徑", t => {
  const { env } = isolated(t); const root = createCoreTask("生成工作", { env }); add(root, "parent"); fs.writeFileSync(path.join(root, ".console/config.json"), JSON.stringify({ todoGraph: false, boardPath: "snapshots/board.md" })); executeCoreCommand(root, "read"); const file = path.join(root, "snapshots/board.md"); fs.writeFileSync(file, "<!-- GENERATED / 損壞 -->\n錯誤手寫內容"); const result = executeCoreCommand(root, "read"); assert.deepEqual(result.viewErrors, []); assert.match(fs.readFileSync(file, "utf8"), /parent 0\/0/); assert.match(fs.readFileSync(file, "utf8"), new RegExp(`revision=${result.revision}`)); assert.doesNotMatch(fs.readFileSync(file, "utf8"), /錯誤手寫內容/);
});
test("M3a 設定位置優先序與失效綁定不退回全機", t => {
  const { dir, env } = isolated(t); const clean = { ...env }; delete clean.WORKTREE_CONSOLE_TASKS_DIR; assert.equal(tasksDirectory(clean), path.join(env.WORKTREE_CONSOLE_HOME, "fork-tasks")); writeTaskMode({ tasksDir: path.join(dir, "configured") }, env); assert.equal(tasksDirectory(clean), path.join(dir, "configured")); assert.equal(tasksDirectory(env), env.WORKTREE_CONSOLE_TASKS_DIR); writeTaskMode({ enabled: true, task: path.join(dir, "missing") }, env); assert.throws(() => selectedTask(env), { code: "INVALID_BINDING" });
});

test("M3a PR6 共用設定不阻擋 fork 入口且設定與任務資料保持原文", t => {
  const { env } = isolated(t);
  delete env.WORKTREE_CONSOLE_TASKS_DIR;
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME);
  const shared = path.join(env.WORKTREE_CONSOLE_HOME, "task-mode.json");
  const foreignTasks = path.join(env.WORKTREE_CONSOLE_HOME, "tasks");
  fs.mkdirSync(foreignTasks);
  const foreignTask = path.join(foreignTasks, "pr6");
  fs.mkdirSync(foreignTask);
  const stateFile = path.join(foreignTask, "task-state.json");
  const foreignState = '{"schemaVersion":2,"title":"PR6 任務"}\n';
  fs.writeFileSync(stateFile, foreignState);
  const before = Buffer.from(JSON.stringify({ task: foreignTask, tasksDir: foreignTasks }, null, 2) + "\n");
  fs.writeFileSync(shared, before);
  const root = JSON.parse(cli(env, "task-new", "獨立 fork 任務")).task;
  assert.equal(path.dirname(root), fs.realpathSync(path.join(env.WORKTREE_CONSOLE_HOME, "fork-tasks")));
  assert.match(cli(env, "task-todos"), /獨立 fork 任務/);
  cli(env, "task-mode", "disable");
  assert.deepEqual(fs.readFileSync(shared), before);
  assert.equal(fs.readFileSync(stateFile, "utf8"), foreignState);
});

test("M3a 舊 fork 設定只遷移一次，保留共用原文與之後的獨立設定", t => {
  const { env } = isolated(t);
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME);
  const shared = path.join(env.WORKTREE_CONSOLE_HOME, "task-mode.json");
  const fork = path.join(env.WORKTREE_CONSOLE_HOME, "fork-task-mode.json");
  const before = '{ "enabled": false, "todoGraph": true, "tasksDir": "/舊任務" }\n';
  fs.writeFileSync(shared, before);
  assert.equal(readTaskMode(env).todoGraph, true);
  assert.equal(fs.readFileSync(fork, "utf8"), before);
  assert.equal(fs.readFileSync(shared, "utf8"), before);
  writeTaskMode({ todoGraph: false }, env);
  fs.writeFileSync(shared, '{"enabled":true,"task":"/另一個任務"}\n');
  assert.equal(readTaskMode(env).enabled, false);
  assert.equal(readTaskMode(env).todoGraph, false);
  assert.equal(fs.readFileSync(shared, "utf8"), '{"enabled":true,"task":"/另一個任務"}\n');
});
test("M3a shared imports 可獨立載入且不依賴 fork 模組", t => {
  const shared = ["task-core-schema.mjs", "task-store.mjs", "task-completion.mjs", "task-core-commands.mjs", "task-core-generated.mjs", "task-core-home.mjs", "task-core-cli.mjs", "display-width.mjs", "state-dirs.mjs"];
  const allowed = new Set(shared); const visited = new Set();
  function check(name) { if (visited.has(name)) return; visited.add(name); const source = fs.readFileSync(path.join(scripts, name), "utf8"); for (const match of source.matchAll(/(?:from\s*|import\s*\()(["'])(\.\/[^"']+)\1/g)) { const target = match[2].slice(2); assert.ok(allowed.has(target), `${name} → ${target}`); check(target); } }
  for (const name of shared) check(name);
});

test("M3a fork claim 寫入仍拒絕過寬交棒原因，不更動正本", t => {
  const { dir } = isolated(t);
  const root = path.join(dir, "fork-task"); fs.mkdirSync(root);
  const state = fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8");
  fs.writeFileSync(path.join(root, "task-state.json"), state);
  assert.throws(() => prepareHandoff(root, { sourceGeneration: 1, owner: { host: "synthetic", id: "owner" }, requestId: "交棒", reason: "過寬原因".repeat(10) }), { code: "INVALID_STATE" });
  assert.equal(fs.readFileSync(path.join(root, "task-state.json"), "utf8"), state);
});

for (const explicit of [false, true]) test(`M3a fork 查看待辦保留執行異常並補收 durable 結果${explicit ? "（綁定核心並指定目錄）" : ""}`, t => {
  const { dir, env } = isolated(t);
  const root = path.join(dir, "fork-task"); fs.mkdirSync(root);
  const state = JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));
  state.claims = []; state.reports = []; state.items[1].status = "queued";
  state.runs[0] = { ...state.runs[0], status: "interrupted", resultRef: null, nextAction: "重新執行中斷工作" };
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(state));
  const bound = explicit ? createCoreTask("綁定核心任務", { env }) : root;
  writeTaskMode({ enabled: true, task: bound }, env);
  const actor = { host: "synthetic", id: "executor" };
  executeTaskCommand(root, "item add", { commandId: "新增待收項", expectedRevision: state.revision, actor, data: { id: "pending", kind: "leaf", parentId: "group", title: "待收結果", order: 1, nextAction: "執行", sourceRef: "README.md", completionPolicy: [{ criterion: "證據", target: "report.md", evidenceType: "report", verifier: "human" }] } });
  executeTaskCommand(root, "run start", { commandId: "啟動待收項", expectedRevision: readTask(root).revision, actor, data: { id: "pending-run", itemId: "pending", executor: actor, mode: "independent" } });
  assert.throws(() => executeTaskCommand(root, "run submit", { commandId: "提交待收項", expectedRevision: readTask(root).revision, actor, data: { id: "pending-run", reportId: "pending-report", outcome: "success", evidence: [], review: { reviewer: "使用者", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" } } }, { fault(point, file) {
    if (point === "beforeRename" && path.basename(file) === "task-state.json") throw Object.assign(new Error("合成寫入失敗"), { code: "EIO" });
  } }), { code: "EIO" });
  assert.equal(readTask(root).runs[1].status, "running");
  const output = cli(env, "task-todos", ...(explicit ? ["--dir", bound, `--dir=${root}`] : []));
  assert.match(output, new RegExp(state.runs[0].id));
  assert.match(output, /執行中斷/);
  assert.match(output, /重新執行中斷工作/);
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /執行異常/);
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /重新執行中斷工作/);
  assert.equal(readTask(root).runs[1].status, "completed");
  assert.equal(readTask(root).reports[0].id, "pending-report");
});

test("M3a fork 待辦摘要只計葉項，保留停泊與待驗收，只把目前待驗收的報告算未核對", t => {
  const { dir } = isolated(t);
  const state = JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));
  const parent = { ...state.items[0], status: "doing" };
  state.items = [parent, ...["waiting", "blocked", "review", "doing", "queued", "parked", "done"].map((status, index) => ({
    ...state.items[1], id: `leaf-${index}`, parentId: parent.id, status, title: `工作 ${status}`, order: index,
  }))];
  state.items[3].review = { reviewer: "驗收者", requestedAt: "2026-10-08T00:00:00Z", revisitAt: "2026-10-09T00:00:00Z", nextAction: "核對結果" };
  state.events = [];
  state.items[3].review.reportId = "report";
  // An accepted report left unacknowledged is legacy noise, not a ★.
  state.reports = [{ ...state.reports[0], itemId: "leaf-2", attemptId: state.items[3].attemptId, acceptance: { status: "pending" } },
    { ...state.reports[0], id: "accepted", itemId: "leaf-6", attemptId: state.items[7].attemptId }];
  state.questions = []; state.decisions = []; state.authorizations = []; state.runs = [];
  for (const report of state.reports) delete report.runId;
  fs.writeFileSync(path.join(dir, "task-state.json"), JSON.stringify(state));
  const tree = readTaskTodos(dir);
  assert.equal(tree[0].children[5].status, "parked");
  const output = renderTodos(tree, { columns: 120 });
  const summary = output.split("\n")[0];
  assert.match(summary, /^◊ 1 待回答 · ! 1 受阻 · ⍚ 1 待驗收 · ➞ 1 進行 · ◦ 1 待辦 · = 1 停泊 +✶ 1 未核對$/);
  assert.equal(displayWidth(summary), 120);
  assert.match(output, /├─ = 工作 parked/);
  assert.match(output, /⍚ 工作 review ✶1/);
  assert.match(output, /╰─ ✓ 工作 done$/m);
  assert.match(renderTodos(tree, { columns: 46 }).split("\n")[0], /^◊ 1 待回答 · ! 1 受阻 · ⍚ 1 待驗收 · ➞ 1/);
  assert.match(renderTodos(tree, { columns: 36 }).split("\n")[0], /^◊ 1 · ! 1 · ⍚ 1 · ➞ 1 · ◦ 1 · = 1/);
});

for (const invalid of ["lineId", "generation"]) test(`M3a fork validate 拒絕核心有效的錯誤 ${invalid}`, t => {
  const { dir, env } = isolated(t); const root = path.join(dir, "fork-task"); fs.mkdirSync(root);
  const state = JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));
  if (invalid === "lineId") state.items[1].lineId = "missing";
  else state.claims[0].generation = -1;
  assert.deepEqual(validateCoreState(state), { ok: true, errors: [] });
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(state));
  writeTaskMode({ enabled: true, task: createCoreTask("綁定核心", { env }) }, env);
  const result = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), "task", "validate", "--dir", env.WORKTREE_CONSOLE_TASKS_DIR, `--dir=${root}`], { env, encoding: "utf8" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).code, "INVALID_STATE");
  assert.match(result.stdout, new RegExp(invalid));
});

test("M3a task-todos 生成路徑禁止覆寫正本時顯示原因並非零退出", t => {
  const { env } = isolated(t); const root = createCoreTask("生成失敗任務", { env });
  fs.writeFileSync(path.join(root, ".console/config.json"), JSON.stringify({ boardPath: "task-state.json" }));
  const before = fs.readFileSync(path.join(root, "task-state.json"), "utf8");
  const result = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), "task-todos"], { env, encoding: "utf8" });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /看板.*不可覆寫.*正本/);
  assert.equal(fs.readFileSync(path.join(root, "task-state.json"), "utf8"), before);
});

test("M3a 綁定 fork 指定核心目錄使用核心驗證器且最後目錄優先", t => {
  const { dir, env } = isolated(t);
  const core = createCoreTask("核心任務", { env });
  add(core, "parent");
  const state = readTask(core);
  state.claims = [{ generation: -1 }];
  assert.deepEqual(validateCoreState(state), { ok: true, errors: [] });
  fs.writeFileSync(path.join(core, "task-state.json"), JSON.stringify(state));
  const fork = path.join(dir, "fork-task"); fs.mkdirSync(fork);
  fs.copyFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), path.join(fork, "task-state.json"));
  writeTaskMode({ enabled: true, task: fork }, env);
  assert.match(cli(env, "task-todos", `--dir=${fork}`, "--dir", core), /parent/);
  assert.match(cli(env, "task-todos", `--dir=${core}`), /parent/);
  assert.equal(JSON.parse(cli(env, "task", "validate", `--dir=${fork}`, "--dir", core)).ok, true);
  assert.equal(JSON.parse(cli(env, "task", "validate", `--dir=${core}`)).ok, true);
});

test("M3a task-todos 收集失敗輸出原因並退出 2", t => {
  const { dir, env } = isolated(t);
  const root = path.join(dir, "fork-task"); fs.mkdirSync(root);
  const state = JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));
  state.runs[0].status = "running";
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(state));
  fs.mkdirSync(path.join(root, "runs", state.runs[0].id), { recursive: true });
  fs.writeFileSync(path.join(root, "runs", state.runs[0].id, "result.json"), "{}");
  writeTaskMode({ enabled: true, task: root }, env);
  const result = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), "task-todos"], { env, encoding: "utf8" });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, new RegExp(`run ${state.runs[0].id}：`));
  assert.equal(readTask(root).runs[0].status, "running");
});

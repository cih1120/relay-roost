import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCoreTask, writeTaskMode } from "../skills/worktree-console/scripts/task-core-home.mjs";
import { executeCoreCommand } from "../skills/worktree-console/scripts/task-core-commands.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";
import { beginTaskHandoff } from "../skills/worktree-console/scripts/task-handoff.mjs";
import { renderTodos } from "../skills/worktree-console/scripts/task-todos.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
import { bindTask } from "../skills/worktree-console/scripts/task-home.mjs";

const consoleScript = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));
const actor = { host: "synthetic", id: "測試執行者" };
const policy = [{ criterion: "內容符合規格", target: "result.txt", evidenceType: "semantic", verifier: "Morgan" }];
const THIRTY = "中".repeat(15);

function reducedTask(t, titles = ["驗證升級"]) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-upgrade-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, WORKTREE_CONSOLE_HOME: path.join(home, "home"), WORKTREE_CONSOLE_TASKS_DIR: path.join(home, "tasks") };
  const root = createCoreTask("升級測試任務", { env, bind: (r) => r });
  titles.forEach((title, order) => executeCoreCommand(root, "item add", { commandId: `add-${order}`, expectedRevision: readTask(root).revision, actor, data: { id: `leaf-${order}`, kind: "leaf", title, order, nextAction: "執行工作", sourceRef: "README.md", completionPolicy: policy } }));
  return { root, env };
}
function upgrade(env, args) {
  const run = spawnSync(process.execPath, [consoleScript, "task-upgrade", ...args], { encoding: "utf8", env, timeout: 30000, killSignal: "SIGKILL" });
  return run;
}
const backups = (root) => fs.readdirSync(path.join(root, ".console")).filter((name) => /^previous-\d+\.json$/.test(name));

test("Herdr 升級與檢查只用本 pane 綁定，明確目錄優先", (t) => {
  const { root, env } = reducedTask(t);
  const other = reducedTask(t);
  writeTaskMode({ enabled: true, task: other.root }, env);
  Object.assign(env, { HERDR_PANE_ID: "w:1", HERDR_SOCKET_PATH: "/tmp/upgrade-test.sock", HERDR_SESSION: "", CLAUDE_CODE_SESSION_ID: "self", COMMANDER_REGISTRY_DIR: path.join(path.dirname(root), "registry"), COMMANDER_RECEIPTS_DIR: path.join(path.dirname(root), "receipts") });
  const unbound = upgrade(env, []);
  assert.equal(unbound.status, 1);
  assert.match(JSON.parse(unbound.stdout).message, /task-bind <資料夾>.*--dir <資料夾>/);
  bindTask(root, env);
  const stale = upgrade({ ...env, COMMANDER_REGISTRY_DIR: path.join(root, "task-state.json") }, []);
  assert.equal(stale.status, 1);
  assert.match(JSON.parse(stale.stdout).message, /task-bind <資料夾>.*--dir <資料夾>/);
  const before = readTask(root).revision;
  const check = upgrade(env, ["--check"]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(JSON.parse(check.stdout).task, root);
  assert.equal(readTask(root).revision, before);
  const explicit = upgrade(env, ["--dir", other.root, "--check"]);
  assert.equal(JSON.parse(explicit.stdout).task, other.root);
  const result = upgrade(env, []);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readTask(root).revision, before + 1);
  assert.equal(readTask(other.root).runs, undefined);
});

test("reduced → full 成功且 revision 只加一次，產出任務視圖", (t) => {
  const { root, env } = reducedTask(t);
  const before = readTask(root);
  assert.equal(before.runs, undefined);
  const run = upgrade(env, ["--dir", root]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const after = readTask(root, validateTaskState);
  assert.equal(after.revision, before.revision + 1);
  for (const name of ["questions", "decisions", "authorizations", "lines", "runs", "claims"]) assert.deepEqual(after[name], []);
  const event = after.events.at(-1);
  assert.equal(event.commandId, `task-upgrade:${before.taskId}:${before.revision}`);
  assert.deepEqual(event.actor, { host: "local", id: "task-upgrade" });
  assert.ok(fs.existsSync(path.join(root, "pending-hannah.md")) && fs.existsSync(path.join(root, "decisions.md")));
  assert.deepEqual(validateTaskState(after), { ok: true, errors: [] });
});

test("第二次執行是 replay，不產生新 revision", (t) => {
  const { root, env } = reducedTask(t);
  assert.equal(upgrade(env, ["--dir", root]).status, 0);
  const revision = readTask(root, validateTaskState).revision;
  const again = upgrade(env, ["--dir", root]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(JSON.parse(again.stdout).replay, true);
  assert.equal(readTask(root, validateTaskState).revision, revision);
});

test("title 超過 30 格：列出違規、不寫入、revision 不變、exit 非零", (t) => {
  const { root, env } = reducedTask(t, ["短標題", THIRTY + "超長"]);
  const bytes = fs.readFileSync(path.join(root, "task-state.json"), "utf8");
  const kept = backups(root);
  const run = upgrade(env, ["--dir", root]);
  assert.notEqual(run.status, 0);
  const lines = run.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].split("\t"), ["leaf-1", "items[1].title", "34 格", "上限 30 格"]);
  assert.equal(fs.readFileSync(path.join(root, "task-state.json"), "utf8"), bytes);
  assert.deepEqual(backups(root), kept);
});

test("--check 只印違規、無違規時 exit 0，兩種情況都不寫入", (t) => {
  for (const titles of [["合規"], [THIRTY + "a"]]) {
    const { root, env } = reducedTask(t, titles);
    const bytes = fs.readFileSync(path.join(root, "task-state.json"), "utf8");
    const files = fs.readdirSync(root).sort();
    const consoleFiles = fs.readdirSync(path.join(root, ".console")).sort();
    const run = upgrade(env, ["--dir", root, "--check"]);
    assert.equal(run.status, titles[0] === "合規" ? 0 : 1, run.stdout + run.stderr);
    assert.equal(fs.readFileSync(path.join(root, "task-state.json"), "utf8"), bytes);
    assert.deepEqual(fs.readdirSync(root).sort(), files);
    assert.deepEqual(fs.readdirSync(path.join(root, ".console")).sort(), consoleFiles);
  }
});

test("備份檔 previous-<rev>.json 出現且是升級前的 reduced 狀態", (t) => {
  const { root, env } = reducedTask(t);
  const revision = readTask(root).revision;
  assert.equal(upgrade(env, ["--dir", root]).status, 0);
  assert.ok(backups(root).includes(`previous-${revision}.json`));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, ".console", `previous-${revision}.json`), "utf8")).runs, undefined);
});

test("升級後 task-todos 照常輸出", (t) => {
  const { root, env } = reducedTask(t, ["待辦一", "待辦二"]);
  assert.equal(upgrade(env, ["--dir", root]).status, 0);
  writeTaskMode({ enabled: true, task: root }, env);
  const run = spawnSync(process.execPath, [consoleScript, "task-todos", "--dir", root], { encoding: "utf8", env, timeout: 30000, killSignal: "SIGKILL" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /待辦一/);
  assert.match(run.stdout, /待辦二/);
});

test("升級後 task run start 被接受", (t) => {
  const { root, env } = reducedTask(t);
  assert.equal(upgrade(env, ["--dir", root]).status, 0);
  const result = executeTaskCommand(root, "run start", { commandId: "start-1", expectedRevision: readTask(root, validateTaskState).revision, actor, data: { id: "run-1", itemId: "leaf-0", executor: actor, mode: "independent" } });
  assert.ok(result.revision > 1);
  assert.equal(readTask(root, validateTaskState).runs.length, 1);
});

test("認領交棒：升級後 beginTaskHandoff 讀得到原本 reduced 的狀態", (t) => {
  const { root, env } = reducedTask(t);
  const owner = { host: "herdr", id: "source-session" };
  assert.throws(() => beginTaskHandoff(root, owner, "relay", {}));
  assert.equal(upgrade(env, ["--dir", root]).status, 0);
  const context = beginTaskHandoff(root, owner, "relay", {});
  assert.equal(context.claim.role, "commander");
  assert.equal(readTask(root, validateTaskState).claims.length, 1);
});

test("title 上限：30 格通過、31 格被拒", () => {
  const base = JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));
  for (const filler of [THIRTY, "a".repeat(30), "a" + "中".repeat(14) + "b"]) {
    base.items[0].title = filler; base.title = filler;
    assert.equal(displayWidth(filler), 30);
    assert.deepEqual(validateTaskState(base), { ok: true, errors: [] });
    base.items[0].title = filler + "a"; base.title = filler;
    const result = validateTaskState(base);
    assert.ok(result.errors.some((e) => e.path === "$.items[0].title" && e.message.startsWith("31 格，最多 30 格")));
  }
});

test("30 格標題在 46 欄的文字圖安全截斷，不超出欄寬", () => {
  const long = (title) => ({ id: "a", title, status: "doing", star: false, children: [] });
  const out = renderTodos([long(THIRTY)], { columns: 46 });
  for (const line of out.split("\n")) assert.ok(displayWidth(line) <= 46, line);
  const nested = renderTodos([{ ...long(THIRTY), children: [long(THIRTY), long(THIRTY)] }], { columns: 46, expand: true });
  for (const line of nested.split("\n")) assert.ok(displayWidth(line) <= 46, line);
  assert.ok(!nested.includes("…"), "30 格在 46 欄放得下，不必截斷");
  const narrow = renderTodos([{ ...long(THIRTY), children: [long(THIRTY)] }], { columns: 30, expand: true });
  for (const line of narrow.split("\n")) assert.ok(displayWidth(line) <= 30, line);
  assert.ok(narrow.includes("…"));
});

function editState(root, edit) {
  const file = path.join(root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  edit(state);
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n");
}

test("a previously upgraded task that lost a collection is upgraded again for real, not reported as replay", (t) => {
  const { root, env } = reducedTask(t);
  assert.equal(upgrade(env, ["--dir", root]).status, 0);
  editState(root, (state) => { delete state.claims; });
  const revision = readTask(root).revision;
  const again = upgrade(env, ["--dir", root]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  const out = JSON.parse(again.stdout);
  assert.equal(out.upgraded, true);
  assert.notEqual(out.replay, true);
  const state = readTask(root, validateTaskState);
  assert.deepEqual(state.claims, []);
  assert.equal(state.revision, revision + 1);
});

test("a partial state with only some fork collections is upgraded", (t) => {
  const { root, env } = reducedTask(t);
  editState(root, (state) => { state.questions = []; state.runs = []; });
  const run = upgrade(env, ["--dir", root]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(JSON.parse(run.stdout).upgraded, true);
  assert.deepEqual(validateTaskState(readTask(root, validateTaskState)), { ok: true, errors: [] });
});

test("a view that cannot be written after the upgrade is described as view-only", (t) => {
  const { root, env } = reducedTask(t);
  fs.writeFileSync(path.join(root, "decisions.md"), "手寫決策\n");
  const run = upgrade(env, ["--dir", root]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /state upgraded; only the view failed: .*decisions\.md/);
  assert.deepEqual(readTask(root, validateTaskState).claims, []);
  assert.equal(fs.readFileSync(path.join(root, "decisions.md"), "utf8"), "手寫決策\n");
});

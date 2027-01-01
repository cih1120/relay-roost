import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TAKEOVER_HEAD } from "../hooks/auto-handoff.mjs";
import { registryKey } from "../skills/worktree-console/scripts/task-home.mjs";
import { makeTask } from "./fixtures/task-cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const consoleScript = path.join(root, "skills", "worktree-console", "scripts", "console.mjs");
const fakeHerdr = path.join(root, "test", "fixtures", "worktree-console", "fake-herdr.mjs");
const TITLE = "把結帳優惠提示做完整並驗收";

// A herdr world with a console pane w1:p1 and a task folder; `labels` are tab labels already open in the workspace.
function fixture(t, { labels = [], transcripts = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-cmdr-open-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const herdrDir = path.join(dir, "herdr");
  const projects = path.join(dir, "projects");
  const registry = path.join(dir, "registry");
  const task = path.join(dir, "task");
  const cwd = path.join(dir, "cwd");
  for (const d of [herdrDir, projects, task, cwd]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(task, "board.md"), "## 活著的線\n");
  fs.writeFileSync(path.join(task, "README.md"), `# ${TITLE}\n`);
  const panes = [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd, foreground_cwd: cwd }];
  labels.forEach((label, i) => panes.push({ pane_id: `w1:p${50 + i}`, tab_id: `w1:t${50 + i}`, workspace_id: "w1", cwd, foreground_cwd: cwd, label }));
  fs.writeFileSync(path.join(herdrDir, "state.json"), JSON.stringify({ panes, agents: [], workspaces: [{ workspace_id: "w1", label: "app" }] }));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ORCA_|HERDR_|AUTO_HANDOFF_|FAKE_HERDR|CLAUDE_CODE_SESSION_ID)/.test(k)));
  const env = {
    ...clean,
    HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", HERDR_BIN: fakeHerdr,
    FAKE_HERDR_DIR: herdrDir, CLAUDE_PROJECTS_DIR: projects, COMMANDER_REGISTRY_DIR: registry, WORKTREE_CONSOLE_HOME: path.join(dir, "console"),
    AUTO_HANDOFF_POLL_MS: "10", AUTO_HANDOFF_DELIVER_MS: "300", AUTO_HANDOFF_READY_MS: "300",
    ...(transcripts ? { FAKE_HERDR_TRANSCRIPTS: projects } : {}),
  };
  const run = (...args) => {
    const res = spawnSync(process.execPath, [consoleScript, "commander-open", ...args], { cwd, env, encoding: "utf8" });
    return { code: res.status, out: res.stdout, err: res.stderr };
  };
  const state = () => JSON.parse(fs.readFileSync(path.join(herdrDir, "state.json"), "utf8"));
  const calls = () => fs.readFileSync(path.join(herdrDir, "calls.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const sends = () => { try { return fs.readFileSync(path.join(herdrDir, "sends.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const bindingFile = (pane) => path.join(registry, `${registryKey({ ...env, HERDR_PANE_ID: pane })}.json`);
  return { nextPane: "w1:p101", dir, task, cwd, env, registry, run, state, calls, sends, bindingFile };
}

const newPanes = (f) => f.state().panes.filter((p) => p.pane_id !== "w1:p1" && !/^w1:p5\d$/.test(p.pane_id));

test("opens a named tab, binds the task and sends the takeover instruction", (t) => {
  const f = fixture(t);
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  const [pane] = newPanes(f);
  const name = "把結帳優惠…｜總指揮 v1";
  assert.match(res.out, new RegExp(`^terminal: ${pane.pane_id}\\nname: ${name}\\n$`));
  assert.equal(pane.label, name);
  assert.equal(pane.cwd, f.cwd);
  const create = f.calls().find((c) => c[0] === "tab" && c[1] === "create");
  assert.ok(create.includes("--no-focus") && create.includes("--workspace") && create.includes("w1"));
  const start = f.calls().find((c) => c[0] === "agent" && c[1] === "start");
  assert.deepEqual(start.slice(start.indexOf("--") + 1), ["-n", name, "--model", "opus[1m]", "--effort", "high", "--settings", '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"300000","AUTO_HANDOFF_OFF":"1"}}']);
  const binding = JSON.parse(fs.readFileSync(f.bindingFile(pane.pane_id), "utf8"));
  assert.equal(binding.task, f.task);
  assert.equal(binding.handle, pane.pane_id);
  const [prompt] = f.sends().filter((s) => s.via === "prompt");
  assert.equal(prompt.pane, pane.pane_id);
  assert.ok(prompt.text.startsWith(`${TAKEOVER_HEAD}你是 ${name}。你是這個任務的總指揮：照接手卡接手：`), prompt.text);
  assert.ok(prompt.text.includes(`task-bind ${f.task}`) && prompt.text.includes(`takeover --dir ${f.task}`) && !prompt.text.includes("task digest"));
  assert.ok(prompt.registryHandles.includes(pane.pane_id), "the pane is bound before it reads the instruction");
});

test("generation follows the highest existing commander tab", (t) => {
  const f = fixture(t, { labels: ["把結帳優惠…｜總指揮 v2", "把結帳優惠…｜總指揮 v7", "別的任務｜總指揮 v9", "把結帳優惠…｜總指揮 v3（已交接）"] });
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 把結帳優惠…｜總指揮 v8\n/);
});

test("--name and --gen override the defaults", (t) => {
  const f = fixture(t, { labels: ["自訂｜總指揮 v4"] });
  const res = f.run("--dir", f.task, "--name", "自訂", "--gen", "12");
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 自訂｜總指揮 v12\n/);
  const again = fixture(t, { labels: ["自訂｜總指揮 v4"] }).run("--dir", f.task, "--name", "自訂");
  assert.match(again.out, /name: 自訂｜總指揮 v5\n/);
});

test("an invalid task folder opens nothing", (t) => {
  const f = fixture(t);
  const res = f.run("--dir", path.join(f.dir, "missing"));
  assert.equal(res.code, 1);
  assert.match(res.out + res.err, /commander-open 失敗：/);
  assert.equal(newPanes(f).length, 0);
  assert.equal(fs.existsSync(path.join(f.dir, "herdr", "calls.log")), false, "herdr is never called");
});

test("outside Herdr it refuses", (t) => {
  const f = fixture(t);
  for (const key of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_WORKSPACE_ID", "HERDR_SOCKET_PATH"]) delete f.env[key];
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 1);
  assert.match(res.out + res.err, /Herdr/);
  assert.equal(fs.existsSync(path.join(f.dir, "herdr", "calls.log")), false);
});

test("a pane that already has a binding entry is not overwritten", (t) => {
  const f = fixture(t);
  const file = f.bindingFile("w1:p101");
  assert.equal(f.nextPane, "w1:p101");
  fs.mkdirSync(f.registry, { recursive: true });
  fs.writeFileSync(file, '{"stale":true}\n');
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(fs.readFileSync(file, "utf8"), '{"stale":true}\n');
  assert.equal(newPanes(f)[0].pane_id, "w1:p101", "the pane that was protected is the one opened");
});

test("a takeover that never arrives exits 1 and names the step", (t) => {
  const f = fixture(t, { transcripts: false });
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 1);
  assert.match(res.out + res.err, /commander-open 失敗：確認接手指令送達：.+分頁 \S+ 留著/);
  const [pane] = newPanes(f);
  assert.ok(pane, "the tab stays");
  assert.equal(fs.existsSync(f.bindingFile(pane.pane_id)), false, "this run's pre-binding is undone");
});

test("existing labels in every real shape count toward the generation", (t) => {
  const f = fixture(t, { labels: ["結帳｜總指揮 v166", "結帳總指揮v168", "結帳｜總指揮 v167（已交接）", "結帳總指揮v1x"] });
  const res = f.run("--dir", f.task, "--name", "結帳");
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 結帳｜總指揮 v169\n/);
});

test("a --gen that already exists is refused", (t) => {
  const f = fixture(t, { labels: ["結帳總指揮v168", "結帳｜總指揮 v5（已交接）"] });
  for (const gen of ["168", "5"]) {
    const res = f.run("--dir", f.task, "--name", "結帳", "--gen", gen);
    assert.equal(res.code, 1, res.out + res.err);
    assert.match(res.out, /commander-open 失敗：決定分頁名稱：.*v\d+ 已存在/);
  }
  assert.equal(newPanes(f).length, 0);
});

test("a long title becomes 11 cells plus an ellipsis, and that form is what generation matches", (t) => {
  const f = fixture(t, { labels: ["把結帳優惠…｜總指揮 v3"] });
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 把結帳優惠…｜總指揮 v4\n/);
});

test("--notes puts the README line 1 instruction in", (t) => {
  const f = fixture(t);
  const notes = path.join(f.dir, "notes");
  const res = f.run("--dir", f.task, "--notes", notes);
  assert.equal(res.code, 0, res.out + res.err);
  const [prompt] = f.sends().filter((s) => s.via === "prompt");
  assert.ok(prompt.text.includes(`${notes}/README.md 第 1 行`) && prompt.text.includes("notes｜總指揮 v1"), "no README field: the notes folder name");
  const plain = fixture(t);
  assert.equal(plain.run("--dir", plain.task).code, 0);
  assert.ok(!plain.sends().find((x) => x.via === "prompt").text.includes("README.md 第 1 行"));
});

test("the undo keeps a binding whose entry already has a session id", (t) => {
  const f = fixture(t, { transcripts: false });
  const wrapper = path.join(f.dir, "wrap-herdr.mjs");
  fs.writeFileSync(wrapper, `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const args = process.argv.slice(2);
const res = spawnSync(process.execPath, [${JSON.stringify(fakeHerdr)}, ...args], { encoding: "utf8" });
if (args[0] === "agent" && args[1] === "start") {
  const file = ${JSON.stringify(f.bindingFile("w1:p101"))};
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), session_id: "the-new-session" }) + "\\n");
}
process.stdout.write(res.stdout);
process.stderr.write(res.stderr);
process.exit(res.status);
`);
  fs.chmodSync(wrapper, 0o755);
  f.env.HERDR_BIN = wrapper;
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 1);
  assert.match(res.out, /確認接手指令送達/);
  assert.equal(newPanes(f)[0].pane_id, "w1:p101");
  assert.equal(JSON.parse(fs.readFileSync(f.bindingFile("w1:p101"), "utf8")).session_id, "the-new-session");
  assert.ok(!res.out.includes("已移除這次的預綁定"));
});

test("with --notes and no --name the base name is the notes README's 任務 field", (t) => {
  const f = fixture(t, { labels: ["acme-storef…｜總指揮 v42"] });
  const notes = path.join(f.dir, "notes-folder");
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, "README.md"), "home: /x\n任務：acme-storefront\n\n# 別的標題\n");
  const res = f.run("--dir", f.task, "--notes", notes);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: acme-storef…｜總指揮 v43\n/);
});

// A long takeover prompt is recorded as a paste and was reported as never delivered.
test("a takeover prompt recorded as a paste counts as delivered", (t) => {
  const f = fixture(t);
  f.env.FAKE_HERDR_PASTE_PROMPT = "1";
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /^terminal: /);
});

test("a different takeover prompt recorded as a paste is still named as different content", (t) => {
  const f = fixture(t);
  const wrapper = path.join(f.dir, "different-paste.mjs");
  fs.writeFileSync(wrapper, `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (args[0] === "agent" && args[1] === "prompt") args[3] = ${JSON.stringify(TAKEOVER_HEAD)} + "截斷的接手指令";
const result = spawnSync(process.execPath, [${JSON.stringify(fakeHerdr)}, ...args], { encoding: "utf8" });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.status);
`);
  fs.chmodSync(wrapper, 0o755);
  Object.assign(f.env, { HERDR_BIN: wrapper, FAKE_HERDR_PASTE_PROMPT: "1" });
  const result = f.run("--dir", f.task);
  assert.equal(result.code, 1);
  assert.match(result.out, /新 session 收到的接手指令與送出內容不同（可能被截斷）/);
});

test("unreadable transcript is reported as unconfirmed, not as not delivered", (t) => {
  const f = fixture(t, { transcripts: false });
  const result = f.run("--dir", f.task);
  assert.equal(result.code, 1);
  assert.match(result.out, /讀不到新 session 的 transcript，無法確認是否送達/);
  assert.ok(!result.out.includes("新 session 沒收到接手指令"));
});

test("a different takeover prompt is reported as delivered with different content", (t) => {
  const f = fixture(t);
  const wrapper = path.join(f.dir, "different-prompt.mjs");
  fs.writeFileSync(wrapper, `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (args[0] === "agent" && args[1] === "prompt") args[3] = ${JSON.stringify(TAKEOVER_HEAD)} + "截斷的接手指令";
const result = spawnSync(process.execPath, [${JSON.stringify(fakeHerdr)}, ...args], { encoding: "utf8" });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.status);
`);
  fs.chmodSync(wrapper, 0o755);
  f.env.HERDR_BIN = wrapper;
  const result = f.run("--dir", f.task);
  assert.equal(result.code, 1);
  assert.match(result.out, /新 session 收到的接手指令與送出內容不同（可能被截斷）/);
  assert.ok(!result.out.includes("新 session 沒收到接手指令"));
  assert.equal(newPanes(f).length, 1);
});

test("接手指令帶上交接文件，說明是滾動還是正式交接", async () => {
  const { takeoverText } = await import("../skills/worktree-console/scripts/commander-open.mjs");
  assert.match(takeoverText("/t", "任務｜總指揮 v2", null, "/n/handoff-rolling.md"), /接手前先讀交接文件 \/n\/handoff-rolling\.md（hook 每回合自動更新的滾動交接/);
  assert.match(takeoverText("/t", "任務｜總指揮 v2", null, "/n/handoff-v7.md"), /接手前先讀交接文件 \/n\/handoff-v7\.md（上一任寫的正式交接/);
  assert.doesNotMatch(takeoverText("/t", "任務｜總指揮 v2"), /交接文件/);
});

// Another task's commander opens in that task's workspace, not in the caller's, and continues its generation.
function otherTask(t, { readmePane = "w8:p4", livePane = true, workspace = true } = {}) {
  const f = fixture(t);
  const notes = path.join(f.dir, "notes");
  const home = path.join(f.dir, "home-dir");
  fs.mkdirSync(notes, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(notes, "README.md"), `home: ${home}｜現任總指揮：結帳｜總指揮 v8（herdr ${readmePane}，session aaaa1111；接 v7）\n任務：結帳\nstate: ${f.task}\n`);
  const state = f.state();
  if (workspace) state.workspaces.push({ workspace_id: "w8", label: "結帳" });
  if (livePane) state.panes.push({ pane_id: readmePane, tab_id: "w8:t1", workspace_id: "w8", cwd: home, foreground_cwd: home, label: "結帳｜總指揮 v8" });
  fs.writeFileSync(path.join(f.dir, "herdr", "state.json"), JSON.stringify(state));
  // The notes README points at a state folder (task-state.json), as real tasks do; that is how it is found without --notes.
  const state0 = makeTask(t).root;
  fs.writeFileSync(path.join(notes, "README.md"), fs.readFileSync(path.join(notes, "README.md"), "utf8").replace(`state: ${f.task}`, `state: ${state0}`));
  f.env.WORKTREE_CONSOLE_NOTES_CANDIDATES = notes;
  return { ...f, task: state0, notes, home };
}

test("別的任務的總指揮開在那個任務總指揮的工作區，代數接 README 第 1 行（v8 → v9），名稱用 README 的現任總指揮名", (t) => {
  const f = otherTask(t);
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 結帳｜總指揮 v9\n/);
  const create = f.calls().find((c) => c[0] === "tab" && c[1] === "create");
  assert.equal(create[create.indexOf("--workspace") + 1], "w8", "not the caller's w1");
  assert.equal(create[create.indexOf("--cwd") + 1], f.home);
  const [prompt] = f.sends().filter((s) => s.via === "prompt");
  assert.ok(prompt.text.includes(path.join(f.notes, "README.md")), "the successor is told which README line 1 to update");
});

test("README 指的總指揮分頁已關但工作區還在：仍開在那個工作區；工作區也不在就拒絕，不退回呼叫者的工作區", (t) => {
  const gone = otherTask(t, { livePane: false });
  assert.equal(gone.run("--dir", gone.task).code, 0);
  const create = gone.calls().find((c) => c[0] === "tab" && c[1] === "create");
  assert.equal(create[create.indexOf("--workspace") + 1], "w8");
  const lost = otherTask(t, { livePane: false, workspace: false });
  const res = lost.run("--dir", lost.task);
  assert.equal(res.code, 1);
  assert.match(res.out, /找總指揮的工作區/);
  assert.equal(lost.calls().some((c) => c[0] === "tab" && c[1] === "create"), false);
});

test("登記檔綁著該任務、登記成中控台且還活著的分頁優先於 README 第 1 行；後來綁上的 worker 不算", (t) => {
  const f = otherTask(t);
  const state = f.state();
  state.workspaces.push({ workspace_id: "w2", label: "另一區" });
  state.panes.push({ pane_id: "w2:p3", tab_id: "w2:t3", workspace_id: "w2", cwd: f.cwd, foreground_cwd: f.cwd, label: "結帳｜總指揮 v8" });
  fs.writeFileSync(path.join(f.dir, "herdr", "state.json"), JSON.stringify(state));
  fs.mkdirSync(f.registry, { recursive: true });
  const bind = (name, handle, at) => fs.writeFileSync(path.join(f.registry, name), JSON.stringify({ host: "herdr", handle, scope: { socket_path: f.env.HERDR_SOCKET_PATH, session: f.env.HERDR_SESSION }, task: f.task, session_id: "s", at }));
  fs.mkdirSync(path.join(f.dir, "console"), { recursive: true });
  fs.writeFileSync(path.join(f.dir, "console", "consoles.json"), JSON.stringify(["w2:p3"]));
  bind("bound.json", "w2:p3", Date.now() / 1000 - 60);
  // A worker bound later to the same task is a registry member too, and never decides where the commander opens.
  state.panes.push({ pane_id: "w3:p9", tab_id: "w3:t9", workspace_id: "w3", cwd: f.cwd, foreground_cwd: f.cwd, label: "worker" });
  fs.writeFileSync(path.join(f.dir, "herdr", "state.json"), JSON.stringify(state));
  bind("worker.json", "w3:p9", Date.now() / 1000);
  assert.equal(f.run("--dir", f.task).code, 0);
  const create = f.calls().find((c) => c[0] === "tab" && c[1] === "create");
  assert.equal(create[create.indexOf("--workspace") + 1], "w2");
});

test("呼叫者自己就是這個任務的總指揮（開下一任、額度接力）時，照舊開在呼叫者旁邊與呼叫者的 cwd", (t) => {
  const f = otherTask(t);
  fs.mkdirSync(f.registry, { recursive: true });
  fs.writeFileSync(path.join(f.registry, "self.json"), JSON.stringify({ host: "herdr", handle: "w1:p1", scope: { socket_path: f.env.HERDR_SOCKET_PATH, session: f.env.HERDR_SESSION }, task: f.task, session_id: "s", at: Date.now() / 1000 }));
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 結帳｜總指揮 v9\n/, "the generation still continues README line 1");
  const create = f.calls().find((c) => c[0] === "tab" && c[1] === "create");
  assert.deepEqual([create[create.indexOf("--workspace") + 1], create[create.indexOf("--cwd") + 1]], ["w1", f.cwd]);
});

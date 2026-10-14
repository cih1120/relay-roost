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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const consoleScript = path.join(root, "skills", "worktree-console", "scripts", "console.mjs");
const fakeHerdr = path.join(root, "test", "fixtures", "worktree-console", "fake-herdr.mjs");
const TITLE = "把結帳占用提示做完整並驗收";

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
  return { dir, task, cwd, env, registry, run, state, calls, sends, bindingFile };
}

const newPanes = (f) => f.state().panes.filter((p) => p.pane_id !== "w1:p1" && !/^w1:p5\d$/.test(p.pane_id));

test("opens a named tab, binds the task and sends the takeover instruction", (t) => {
  const f = fixture(t);
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  const [pane] = newPanes(f);
  const name = "把結帳占用提｜總指揮 v1";
  assert.match(res.out, new RegExp(`^terminal: ${pane.pane_id}\\nname: ${name}\\n$`));
  assert.equal(pane.label, name);
  assert.equal(pane.cwd, f.cwd);
  const create = f.calls().find((c) => c[0] === "tab" && c[1] === "create");
  assert.ok(create.includes("--no-focus") && create.includes("--workspace") && create.includes("w1"));
  const start = f.calls().find((c) => c[0] === "agent" && c[1] === "start");
  assert.deepEqual(start.slice(start.indexOf("--") + 1), ["-n", name, "--model", "opus[1m]", "--effort", "high"]);
  const binding = JSON.parse(fs.readFileSync(f.bindingFile(pane.pane_id), "utf8"));
  assert.equal(binding.task, f.task);
  assert.equal(binding.handle, pane.pane_id);
  const [prompt] = f.sends().filter((s) => s.via === "prompt");
  assert.equal(prompt.pane, pane.pane_id);
  assert.ok(prompt.text.startsWith(`${TAKEOVER_HEAD}你是這個任務的總指揮：載入 commander skill，照它的 Takeover 接手：`));
  assert.ok(prompt.text.includes(`task-bind ${f.task}`) && prompt.text.includes("task digest"));
  assert.ok(prompt.registryHandles.includes(pane.pane_id), "the pane is bound before it reads the instruction");
});

test("generation follows the highest existing commander tab", (t) => {
  const f = fixture(t, { labels: ["把結帳占用提｜總指揮 v2", "把結帳占用提｜總指揮 v7", "別的任務｜總指揮 v9", "把結帳占用提｜總指揮 v3（已交接）"] });
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /name: 把結帳占用提｜總指揮 v8\n/);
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
  fs.mkdirSync(f.registry, { recursive: true });
  fs.writeFileSync(file, '{"stale":true}\n');
  const res = f.run("--dir", f.task);
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(fs.readFileSync(file, "utf8"), '{"stale":true}\n');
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

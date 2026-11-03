import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, read } from "./fixtures/task-cli.mjs";

const notesFor = (task) => {
  const notes = path.join(task.home, "notes");
  fs.mkdirSync(notes);
  task.env.COMMANDER_REGISTRY_DIR = path.join(task.home, "registry");
  return notes;
};
const capture = (root) => Object.fromEntries(["task-state.json", "board.md", "pending-hannah.md", ".console/events.json"].map((name) => {
  const file = path.join(root, name);
  return [name, fs.existsSync(file) ? [read(file), fs.statSync(file).mtimeMs] : null];
}));
const reconcile = (task, notes) => {
  const result = cli(task, ["reconcile", "--notes", notes, "--json"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.json;
};
test("snapshot reads without changing the task folder", (t) => {
  const task = makeTask(t);
  const before = capture(task.root);
  const state = task.state();
  const result = cli(task, ["snapshot", "--json"]);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(result.json.state, state);
  assert.equal(cli(task, ["snapshot", "--header"]).stdout.trim(), `taskId=${state.taskId} revision=${state.revision} generatedAt=${state.updatedAt}`);
  assert.match(cli(task, ["snapshot"]).stdout, /open leaves: 2/);
  assert.deepEqual(capture(task.root), before);
});
test("reconcile reports a pending run result without collecting it", (t) => {
  const task = makeTask(t);
  const notes = notesFor(task);
  const started = cli(task, ["run", "start", "--item", "leaf-a", "--executor", "local:task-cli", "--mode", "independent"]);
  assert.equal(started.status, 0, started.stdout);
  const run = task.state().runs[0];
  fs.writeFileSync(path.join(task.root, "runs", run.id, "result.json"), "{}");
  const before = capture(task.root);
  assert.ok(reconcile(task, notes).findings.some((f) => f.kind === "pending-result" && f.ref === run.id));
  assert.deepEqual(capture(task.root), before);
  assert.equal(task.state().runs[0].status, "running");
});
test("reconcile lists missing evidence and unfiled notes reports", (t) => {
  const task = makeTask(t);
  const notes = notesFor(task);
  const dir = path.join(notes, "lines", "a");
  fs.mkdirSync(dir, { recursive: true });
  const filed = path.join(dir, "report-filed.md");
  const unfiled = path.join(dir, "report-new.md");
  fs.writeFileSync(filed, "已有報告");
  fs.writeFileSync(unfiled, "尚未登記");
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "missing.md", "--reviewer", "commander"]).status, 0);
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-b", "--evidence", filed, "--reviewer", "commander"]).status, 0);
  const findings = reconcile(task, notes).findings;
  assert.equal(findings.filter((f) => f.kind === "missing-evidence").length, 1);
  assert.deepEqual(findings.filter((f) => f.kind === "unfiled-report").map((f) => f.ref), [unfiled]);
});
test("reconcile catches notes that say accepted while the panel waits", (t) => {
  const task = makeTask(t);
  const notes = notesFor(task);
  const report = cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "missing.md", "--reviewer", "commander"]).json.result.id;
  fs.writeFileSync(path.join(notes, "decision-notes.md"), `# 決策\n${report.slice(0, 8)} 已收\n`);
  const finding = reconcile(task, notes).findings.find((f) => f.kind === "notes-say-accepted");
  assert.match(finding.ref, /decision-notes.md:2:/);
  assert.equal(task.state().reports[0].acceptance.status, "pending");
});
test("reconcile flags a README commander session the registry does not know", (t) => {
  const task = makeTask(t);
  const notes = notesFor(task);
  fs.mkdirSync(task.env.COMMANDER_REGISTRY_DIR);
  fs.writeFileSync(path.join(notes, "README.md"), "# 筆記\n現任總指揮 session：session-new（接手）\n");
  assert.ok(reconcile(task, notes).findings.some((f) => f.kind === "readme-commander"));
  fs.writeFileSync(path.join(task.env.COMMANDER_REGISTRY_DIR, "entry.json"), JSON.stringify({ task: task.root, session_id: "session-new" }));
  assert.ok(!reconcile(task, notes).findings.some((f) => f.kind === "readme-commander"));
});
test("reconcile writes nothing", (t) => {
  const task = makeTask(t);
  const notes = notesFor(task);
  const before = capture(task.root);
  const revision = task.state().revision;
  assert.deepEqual(reconcile(task, notes).findings, []);
  assert.deepEqual(capture(task.root), before);
  assert.equal(task.state().revision, revision);
  assert.deepEqual(fs.readdirSync(notes), []);
  assert.equal(cli(task, ["reconcile", "--notes", path.join(notes, "missing")]).status, 1);
});

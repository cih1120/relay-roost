import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { idleStopText, nothingToWatch, watchVerdict } from "../skills/worktree-console/scripts/watch-rearm.mjs";

const rows = (...kinds) => [{ sessions: kinds.map((kind, i) => ({ paneKey: `p${i}`, agent: {}, status: { kind } })) }];

test("a settled task with only finished sessions lets a timed-out watcher stop", (t) => {
  const task = makeTask(t);
  assert.equal(nothingToWatch(task.root, rows("done", "idle")), true);
});

test("a run in flight or an inbox message keeps the watcher armed; a report left to accept is listed instead", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "codex:w1", "--id", "run-1"]).status, 0);
  assert.equal(nothingToWatch(task.root, []), false, "run running");
  assert.equal(cli(task, ["run", "submit", "--id", "run-1", "--executor", "codex:w1", "--outcome", "success", "--evidence", "r.md", "--reviewer", "總指揮"]).status, 0);
  const report = task.state().reports.at(-1);
  const verdict = watchVerdict(task.root, []);
  assert.equal(verdict.idle, true, "a pending report is work to do now, not something to watch");
  assert.deepEqual(verdict.toAccept.map((entry) => entry.id), [report.id]);
  assert.ok(idleStopText([], verdict.toAccept).endsWith(`（${report.id}）`));
  assert.equal(cli(task, ["report", "accept", "--id", report.id, "--by", "總指揮"]).status, 0, "accept");
  assert.equal(nothingToWatch(task.root, []), true);
  fs.mkdirSync(path.join(task.root, ".console", "inbox"), { recursive: true });
  fs.writeFileSync(path.join(task.root, ".console", "inbox", "m1.json"), JSON.stringify({ id: "m1", line: "x", text: "好了", createdAt: "2026-11-10T00:00:00Z", delivered: null, attempts: [] }));
  assert.equal(nothingToWatch(task.root, []), false, "inbox message");
});

test("a session still working or waiting keeps it armed; the commander's own pane does not", (t) => {
  const task = makeTask(t);
  for (const kind of ["busy", "waiting", "permission", "anomaly"]) assert.equal(nothingToWatch(task.root, rows("done", kind)), false, kind);
  assert.equal(nothingToWatch(task.root, rows("busy"), (x) => x.paneKey === "p0"), true);
});

test("no task, a Markdown task or an unreadable state keeps today's re-arm", (t) => {
  assert.equal(nothingToWatch(null, []), false);
  const task = makeTask(t, { upgraded: false });
  assert.equal(nothingToWatch(task.root, []), false, "core state has no runs to judge by");
  fs.writeFileSync(path.join(task.root, "task-state.json"), "{");
  assert.equal(nothingToWatch(task.root, []), false);
});

// A real commander woke 70 times over a five-day holiday: two runs still said running (their workers had stopped on
// an error) and every pending report waited on Morgan, so the task never counted as quiet.
function holiday(t) {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "codex:w1", "--id", "run-gone"]).status, 0);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-b", "--executor", "codex:w2", "--id", "run-still"]).status, 0);
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.runs.find((run) => run.id === "run-gone").hostIds = { pane: "w9:p1" };
  state.runs.find((run) => run.id === "run-still").hostIds = { pane: "w9:p2" };
  fs.writeFileSync(file, JSON.stringify(state));
  const worker = [{ sessions: [{ paneKey: "p2", handle: "w9:p2", agent: { stateStartedAt: 1000 }, status: { kind: "done" } }] }];
  return { task, worker };
}

test("a run whose host pane is gone, or looked the same at two timeouts, does not keep the watcher armed and is listed", (t) => {
  const { task, worker } = holiday(t);
  const panes = new Set(["w9:p2"]);
  const first = watchVerdict(task.root, worker, { panes, previous: {} });
  assert.equal(first.idle, false, "run-still has not been seen twice yet");
  assert.deepEqual(first.signatures, { "run-gone": "gone", "run-still": "done@1000" });
  assert.deepEqual(first.stalled.map((run) => [run.id, run.why]), [["run-gone", "執行分頁已不在"]]);
  const second = watchVerdict(task.root, worker, { panes, previous: first.signatures });
  assert.equal(second.idle, true);
  assert.deepEqual(second.stalled.map((run) => run.id), ["run-gone", "run-still"]);
  const text = idleStopText(second.stalled);
  assert.match(text, /^\[watch\] idle-stop：/);
  assert.match(text, /run abort --id <run> --reason <理由> 或 task run submit/);
  assert.match(text, /- 工作 leaf-b（run-still）：執行分頁兩輪沒有變化/);
  const moved = [{ sessions: [{ ...worker[0].sessions[0], agent: { stateStartedAt: 2000 } }] }];
  assert.equal(watchVerdict(task.root, moved, { panes, previous: first.signatures }).idle, false, "the worker moved");
  assert.equal(nothingToWatch(task.root, worker), false, "without pane facts every active run still counts");
});

test("a runner pane without an agent, or the commander's own pane, never counts as unchanged", (t) => {
  const { task } = holiday(t);
  const panes = new Set(["w9:p1", "w9:p2"]);
  const shell = [{ sessions: [{ paneKey: "p2", handle: "w9:p2", status: { kind: "idle" } }] }];
  const first = watchVerdict(task.root, shell, { panes, selfHandle: "w9:p1" });
  assert.deepEqual(first.signatures, {});
  assert.equal(watchVerdict(task.root, shell, { panes, selfHandle: "w9:p1", previous: first.signatures }).idle, false);
  fs.writeFileSync(path.join(task.root, "task-state.json"), "{");
  assert.equal(watchVerdict(task.root, shell, { panes }).signatures, null, "unreadable: keep the saved signatures");
});

test("a pending report never keeps the watcher armed; only the ones not waiting on the owner are listed", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "codex:w1", "--id", "run-1"]).status, 0);
  assert.equal(cli(task, ["run", "submit", "--id", "run-1", "--executor", "codex:w1", "--outcome", "success", "--evidence", "r.md", "--reviewer", "owner"]).status, 0);
  assert.equal(nothingToWatch(task.root, []), true);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-b", "--executor", "codex:w1", "--id", "run-2"]).status, 0);
  assert.equal(cli(task, ["run", "submit", "--id", "run-2", "--executor", "codex:w1", "--outcome", "partial", "--evidence", "r.md"]).status, 0);
  const verdict = watchVerdict(task.root, []);
  assert.equal(verdict.idle, true, "a partial report without a reviewer kept the watcher re-arming all night");
  assert.deepEqual(verdict.toAccept.map((entry) => entry.id), task.state().reports.slice(1).map((entry) => entry.id));
});

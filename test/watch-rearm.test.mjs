import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { nothingToWatch } from "../skills/worktree-console/scripts/watch-rearm.mjs";

const rows = (...kinds) => [{ sessions: kinds.map((kind, i) => ({ paneKey: `p${i}`, agent: {}, status: { kind } })) }];

test("a settled task with only finished sessions lets a timed-out watcher stop", (t) => {
  const task = makeTask(t);
  assert.equal(nothingToWatch(task.root, rows("done", "idle")), true);
});

test("a run in flight, a report awaiting acceptance or an inbox message keeps the watcher armed", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "codex:w1", "--id", "run-1"]).status, 0);
  assert.equal(nothingToWatch(task.root, []), false, "run running");
  assert.equal(cli(task, ["run", "submit", "--id", "run-1", "--executor", "codex:w1", "--outcome", "success", "--evidence", "r.md", "--reviewer", "總指揮"]).status, 0);
  assert.equal(nothingToWatch(task.root, []), false, "report pending acceptance");
  const report = task.state().reports.at(-1);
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

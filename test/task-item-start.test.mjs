import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import fs from "node:fs";
import path from "node:path";
import { validateTaskState as validateCore } from "../skills/worktree-console/scripts/task-core-schema.mjs";
import { validateTaskState as validateFork } from "../skills/worktree-console/scripts/task-schema.mjs";
import { applyTaskOperation } from "../skills/worktree-console/scripts/task-core-commands.mjs";

const leaf = (task, id = "leaf-a") => task.state().items.find((item) => item.id === id);

test("item start moves a queued leaf to doing without recording a run", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  const started = cli(task, ["item", "start", "--id", "leaf-a", "--next", "改完測試"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const state = task.state();
  assert.equal(state.revision, before + 1);
  assert.deepEqual([leaf(task).status, leaf(task).nextAction], ["doing", "改完測試"]);
  assert.deepEqual(state.runs, []);
  assert.equal(leaf(task, "leaf-b").status, "queued");
});

test("item start without --next keeps the next action", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a"]).status, 0);
  assert.deepEqual([leaf(task).status, leaf(task).nextAction], ["doing", "執行工作"]);
});

test("item start --undo restores the status and next action from before the start", (t) => {
  const task = makeTask(t);
  cli(task, ["item", "start", "--id", "leaf-a", "--next", "改完測試"]);
  const undone = cli(task, ["item", "start", "--id", "leaf-a", "--undo"]);
  assert.equal(undone.status, 0, undone.stdout + undone.stderr);
  assert.deepEqual([leaf(task).status, leaf(task).nextAction], ["queued", "執行工作"]);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "NOT_SELF_STARTED");
});

test("item start works on a reduced (core) task", (t) => {
  const task = makeTask(t, { upgraded: false });
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--next", "核心路徑"]).status, 0);
  assert.deepEqual([leaf(task).status, leaf(task).nextAction], ["doing", "核心路徑"]);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).status, 0);
  assert.equal(leaf(task).status, "queued");
});

test("item start refuses a group, a started leaf, a cancelled leaf and an unknown id", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--id", "grp", "--title", "群組", "--group"]).status, 0);
  const group = cli(task, ["item", "start", "--id", "grp"]);
  assert.equal(group.status, 1);
  assert.equal(group.json.code, "ITEM_START");
  cli(task, ["item", "start", "--id", "leaf-a"]);
  const again = cli(task, ["item", "start", "--id", "leaf-a"]);
  assert.equal(again.json.code, "ITEM_START");
  assert.match(again.json.message, /doing/);
  cli(task, ["item", "cancel", "--id", "leaf-b", "--reason", "x"]);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-b"]).json.code, "ITEM_START");
  assert.equal(cli(task, ["item", "start", "--id", "nope"]).json.code, "NOT_FOUND");
});

test("item start refuses a leaf with an active run", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  const revision = task.state().revision;
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a"]).json.code, "RUN_ACTIVE");
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "RUN_ACTIVE");
  assert.equal(task.state().revision, revision);
});

test("item start --undo refuses a leaf that was never self-started or has since changed", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-b", "--undo"]).json.code, "NOT_SELF_STARTED");
  cli(task, ["item", "start", "--id", "leaf-a"]);
  cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "x", "--reviewer", "Morgan"]);
  assert.equal(leaf(task).status, "review");
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "STATUS_CHANGED");
  cli(task, ["item", "cancel", "--id", "leaf-a", "--reason", "x"]);
  cli(task, ["item", "reopen", "--id", "leaf-a", "--reason", "重來"]);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "NOT_SELF_STARTED");
});

test("run start takes over a self-started leaf and run abort returns it to doing", (t) => {
  const task = makeTask(t);
  cli(task, ["item", "start", "--id", "leaf-a", "--next", "自己先做"]);
  const run = cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1", "--next", "等 worker"]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(task.state().runs[0].previousStatus, "doing");
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "RUN_ACTIVE");
  assert.equal(cli(task, ["run", "abort", "--id", "r1", "--reason", "worker 失聯"]).status, 0);
  assert.deepEqual([leaf(task).status, leaf(task).nextAction], ["doing", "自己先做"]);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "NOT_SELF_STARTED");
});

test("item start 拒絕真正已驗收完成的 leaf", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "結果", "--reviewer", "Morgan"]).status, 0);
  const report = task.state().reports[0];
  assert.equal(cli(task, ["report", "accept", "--id", report.id, "--by", "Morgan"]).status, 0);
  assert.equal(leaf(task).status, "done");
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a"]).json.code, "ITEM_START");
  assert.equal(leaf(task).status, "done");
});

for (const upgraded of [false, true]) test(`${upgraded ? "fork" : "reduced"} validator 拒絕損壞的 selfStarted`, (t) => {
  const task = makeTask(t, { upgraded });
  cli(task, ["item", "start", "--id", "leaf-a"]);
  const validate = upgraded ? validateFork : validateCore;
  const state = task.state();
  const item = state.items.find((entry) => entry.id === "leaf-a");
  const marker = item.selfStarted;
  for (const bad of [null, [], "壞資料", {}, { ...marker, previousStatus: "done" }, { ...marker, previousStatus: "todo" }, { ...marker, previousStatus: "doing" }, { ...marker, attemptId: "" }, { ...marker, previousNextAction: null }, { ...marker, previousNextAction: "" }]) {
    item.selfStarted = bad;
    assert.equal(validate(state).ok, false, JSON.stringify(bad));
  }
});

test("item start --undo 自身拒絕復原成非 queued", (t) => {
  const task = makeTask(t);
  cli(task, ["item", "start", "--id", "leaf-a"]);
  for (const previousStatus of ["done", "todo"]) {
    const state = task.state();
    state.items[0].selfStarted.previousStatus = previousStatus;
    assert.throws(() => applyTaskOperation(task.root, state, "item start", { id: "leaf-a", undo: true }, new Date().toISOString()), { code: "NOT_SELF_STARTED" }, previousStatus);
    assert.equal(state.items[0].status, "doing");
  }
});

for (const upgraded of [false, true]) test(`${upgraded ? "fork" : "reduced"} 舊 attempt marker 合法但 undo 拒絕`, (t) => {
  const task = makeTask(t, { upgraded });
  const file = path.join(task.root, "task-state.json");
  cli(task, ["item", "start", "--id", "leaf-a"]);
  const started = task.state();
  started.items[0].selfStarted.attemptId = "old-attempt";
  fs.writeFileSync(file, JSON.stringify(started));
  assert.equal((upgraded ? validateFork : validateCore)(started).ok, true);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--undo"]).json.code, "NOT_SELF_STARTED");
  assert.equal(leaf(task).status, "doing");
});

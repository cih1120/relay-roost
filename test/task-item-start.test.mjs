import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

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

test("item start refuses a group, a started leaf, a done leaf and an unknown id", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--id", "grp", "--title", "群組"]).status, 0);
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

import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, read } from "./fixtures/task-cli.mjs";
import { renderDigest } from "../skills/worktree-console/scripts/task-digest.mjs";

const item = (task, id) => task.state().items.find((entry) => entry.id === id);

test("item wait records who it waits on and resume restores the earlier status and next action", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "start", "--id", "leaf-a", "--next", "寫第一版"]).status, 0);
  const waited = cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan 選版面", "--until", "2099-01-01T09:00:00+08:00"]);
  assert.equal(waited.status, 0, waited.stdout);
  let leaf = item(task, "leaf-a");
  assert.deepEqual([leaf.status, leaf.waitingOn, leaf.nextAction, leaf.revisitAt], ["waiting", "Morgan 選版面", "等 Morgan 選版面", "2099-01-01T09:00:00+08:00"]);
  const resumed = cli(task, ["item", "resume", "--id", "leaf-a"]);
  assert.equal(resumed.status, 0, resumed.stdout);
  leaf = item(task, "leaf-a");
  assert.deepEqual([leaf.status, leaf.nextAction, leaf.waitingOn, leaf.revisitAt, leaf.paused], ["doing", "寫第一版", undefined, undefined, undefined]);
});

test("waiting twice keeps the status from before the first wait", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "總指揮"]).status, 0);
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan", "--next", "等本人回覆版面"]).status, 0);
  assert.equal(item(task, "leaf-a").nextAction, "等本人回覆版面");
  assert.equal(cli(task, ["item", "resume", "--id", "leaf-a", "--next", "照選定的做"]).status, 0);
  assert.deepEqual([item(task, "leaf-a").status, item(task, "leaf-a").nextAction], ["queued", "照選定的做"]);
});

test("item park keeps the full reason and resume brings the item back", (t) => {
  const task = makeTask(t);
  const reason = "等 1234 收尾後再決定要不要改 Codex 端的 demo skill";
  const parked = cli(task, ["item", "park", "--id", "leaf-b", "--reason", reason]);
  assert.equal(parked.status, 0, parked.stdout);
  const leaf = item(task, "leaf-b");
  assert.equal(leaf.status, "parked");
  assert.equal(leaf.parkedReason, reason);
  assert.ok(leaf.nextAction.startsWith("停泊："));
  assert.equal(cli(task, ["item", "resume", "--id", "leaf-b"]).status, 0);
  assert.deepEqual([item(task, "leaf-b").status, item(task, "leaf-b").parkedReason], ["queued", undefined]);
});

test("wait, park and resume refuse finished items and resume refuses an item that is not paused", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "cancel", "--id", "leaf-a", "--reason", "不做了"]).status, 0);
  const before = task.state();
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan"]).json.code, "ITEM_FINISHED");
  assert.equal(cli(task, ["item", "park", "--id", "leaf-a", "--reason", "x"]).json.code, "ITEM_FINISHED");
  assert.equal(cli(task, ["item", "resume", "--id", "leaf-b"]).json.code, "NOT_PAUSED");
  assert.deepEqual(task.state(), before);
});

test("--blocked-by sets dependencies and --clear-blocked removes them; a cycle is refused", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-b", "--blocked-by", "leaf-a"]).status, 0);
  assert.deepEqual(item(task, "leaf-b").blockedBy, ["leaf-a"]);
  const before = task.state();
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--blocked-by", "leaf-b"]).status, 1);
  assert.deepEqual(task.state(), before);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-b", "--clear-blocked"]).status, 0);
  assert.deepEqual(item(task, "leaf-b").blockedBy, []);
});

function lineTask(t) {
  const task = makeTask(t);
  assert.equal(cli(task, ["line", "add", "--id", "l1", "--label", "接手面板"]).status, 0);
  for (const id of ["leaf-a", "leaf-b"]) assert.equal(cli(task, ["item", "update", "--id", id, "--line", "l1"]).status, 0);
  return task;
}

test("line close previews by default and writes nothing", (t) => {
  const task = lineTask(t);
  assert.equal(cli(task, ["item", "cancel", "--id", "leaf-a", "--reason", "併入"]).status, 0);
  assert.equal(cli(task, ["item", "cancel", "--id", "leaf-b", "--reason", "併入"]).status, 0);
  const file = path.join(task.root, "task-state.json");
  const before = read(file);
  const preview = cli(task, ["line", "close", "--id", "l1"]);
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(preview.json.preview, true);
  assert.deepEqual(preview.json.blockers, []);
  assert.equal(read(file), before);
});

test("line close refuses while a leaf is open or a report waits for acceptance, even with --yes", (t) => {
  const task = lineTask(t);
  assert.equal(cli(task, ["item", "cancel", "--id", "leaf-a", "--reason", "併入"]).status, 0);
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-b", "--evidence", "lines/l1/report.md", "--reviewer", "commander"]).status, 0);
  const before = task.state();
  const refused = cli(task, ["line", "close", "--id", "l1", "--yes"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.json.code, "LINE_OPEN");
  assert.match(refused.json.message, /工作 leaf-b/);
  assert.deepEqual(task.state(), before);
});

test("line close --yes closes a finished line; the digest and board drop it and count it", (t) => {
  const task = lineTask(t);
  for (const id of ["leaf-a", "leaf-b"]) assert.equal(cli(task, ["item", "cancel", "--id", id, "--reason", "併入"]).status, 0);
  const closed = cli(task, ["line", "close", "--id", "l1", "--yes"]);
  assert.equal(closed.status, 0, closed.stdout);
  const line = task.state().lines[0];
  assert.equal(line.status, "closed");
  assert.ok(line.closedAt);
  assert.doesNotMatch(renderDigest(task.state(), { dir: task.root }), /接手面板/);
  assert.doesNotMatch(read(path.join(task.root, "board.md")), /接手面板/);
  assert.equal(cli(task, ["line", "reopen", "--id", "l1"]).status, 0);
  assert.equal(task.state().lines[0].status, undefined);
});

test("report ack --settled --preview lists what it would ack and writes nothing", (t) => {
  const task = makeTask(t);
  const submitted = cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "lines/a/report.md", "--reviewer", "commander"]);
  assert.equal(cli(task, ["report", "reject", "--id", submitted.json.result.id, "--by", "commander", "--reason", "缺截圖"]).status, 0);
  const second = cli(task, ["report", "submit", "--item", "leaf-b", "--evidence", "lines/b/report.md", "--reviewer", "commander"]);
  const state = JSON.parse(fs.readFileSync(path.join(task.root, "task-state.json"), "utf8"));
  state.reports.find((report) => report.id === submitted.json.result.id).ack = false;
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(state));
  const before = read(path.join(task.root, "task-state.json"));
  const preview = cli(task, ["report", "ack", "--settled", "--preview"]);
  assert.equal(preview.status, 0, preview.stdout);
  assert.deepEqual(preview.json.wouldAck.map((row) => row.id), [submitted.json.result.id]);
  assert.ok(!preview.json.wouldAck.some((row) => row.id === second.json.result.id));
  assert.equal(read(path.join(task.root, "task-state.json")), before);
});

test("wait and park refuse an item whose run is still out", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
  const before = task.state();
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan"]).json.code, "RUN_ACTIVE");
  assert.equal(cli(task, ["item", "park", "--id", "leaf-a", "--reason", "x"]).json.code, "RUN_ACTIVE");
  assert.deepEqual(task.state(), before);
});

test("resume removes only the reminder the pause set; a later revisitAt stays", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan", "--until", "2099-01-01T09:00:00+08:00"]).status, 0);
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.items.find((entry) => entry.id === "leaf-a").revisitAt = "2099-02-01T09:00:00+08:00";
  fs.writeFileSync(file, JSON.stringify(state));
  assert.equal(cli(task, ["item", "resume", "--id", "leaf-a"]).status, 0);
  assert.equal(item(task, "leaf-a").revisitAt, "2099-02-01T09:00:00+08:00");
});

test("resume of a pause saved before until became a timestamp removes its reminder", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan", "--until", "2099-01-01T09:00:00+08:00"]).status, 0);
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.items.find((entry) => entry.id === "leaf-a").paused.until = true;
  fs.writeFileSync(file, JSON.stringify(state));
  assert.equal(cli(task, ["item", "resume", "--id", "leaf-a"]).status, 0);
  assert.equal(item(task, "leaf-a").revisitAt, undefined);
});

test("line close refuses while a run on the line is still out", (t) => {
  const task = lineTask(t);
  assert.equal(cli(task, ["item", "cancel", "--id", "leaf-b", "--reason", "併入"]).status, 0);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
  const refused = cli(task, ["line", "close", "--id", "l1", "--yes"]);
  assert.equal(refused.json.code, "LINE_OPEN");
  assert.match(refused.json.message, /未完成：工作 leaf-a.*未收回 run/);
});

import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { makeTask, cli, read } from "./fixtures/task-cli.mjs";

const pending = (task) => read(path.join(task.root, "pending-hannah.md"));

test("task rename changes the task title and records an event", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  assert.equal(cli(task, ["rename", "--title", "新的任務名稱"]).status, 0);
  const state = task.state();
  assert.equal(state.title, "新的任務名稱");
  assert.equal(state.revision, before + 1);
  assert.equal(state.events.at(-1).command, "rename");
});

test("task rename over the 30-cell limit fails without a revision", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const result = cli(task, ["rename", "--title", "中".repeat(16)]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "INVALID_STATE");
  assert.match(result.json.message, /30/);
  assert.deepEqual(task.state(), before);
});

test("question ask then answer round-trips and moves through the pending view", (t) => {
  const task = makeTask(t);
  const asked = cli(task, ["question", "ask", "--text", "要先修哪一段", "--option", "登入", "--option", "結帳", "--recommend", "登入", "--item", "leaf-a", "--source", "chat 2026-10-12", "--id", "q1"]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const question = task.state().questions[0];
  assert.deepEqual([question.status, question.options, question.recommendation, question.affectedItemIds, question.sourceRef], ["open", ["登入", "結帳"], "登入", ["leaf-a"], "chat 2026-10-12"]);
  assert.match(pending(task), /要先修哪一段（q1）/);
  const answered = cli(task, ["question", "answer", "--id", "q1", "--answer", "先登入"]);
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.deepEqual([task.state().questions[0].status, task.state().questions[0].answer], ["answered", "先登入"]);
  assert.doesNotMatch(pending(task), /要先修哪一段/);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "again"]).json.code, "QUESTION_CLOSED");
});

test("question ask works with only the text and rejects an over-limit option", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--text", "只有題目"]).status, 0);
  const before = task.state().revision;
  const bad = cli(task, ["question", "ask", "--text", "題目", "--option", "中".repeat(13)]);
  assert.equal(bad.json.code, "INVALID_STATE");
  assert.equal(task.state().revision, before);
});

test("decision record by flags supersedes an older decision", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["decision", "record", "--text", "先用方案 A", "--source", "chat 10-12", "--id", "d1"]).status, 0);
  assert.equal(cli(task, ["decision", "record", "--text", "改用方案 B", "--source", "chat 10-13", "--supersedes", "d1", "--id", "d2"]).status, 0);
  const state = task.state();
  assert.deepEqual(state.decisions.map((entry) => entry.id), ["d1", "d2"]);
  assert.deepEqual(state.decisions[1].supersedes, ["d1"]);
});

test("authorization record, use and revoke", (t) => {
  const task = makeTask(t);
  const recorded = cli(task, ["authorization", "record", "--text", "可以 commit", "--source", "chat 10-12", "--expires", "2099-01-01T00:00:00Z", "--id", "a1"]);
  assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
  let auth = task.state().authorizations[0];
  assert.deepEqual([auth.status, auth.expiresAt, auth.sourceRef, auth.scope], ["active", "2099-01-01T00:00:00Z", "chat 10-12", "task"]);
  assert.equal(cli(task, ["authorization", "record", "--text", "沒有來源"]).status, 1);
  assert.equal(cli(task, ["authorization", "use", "--id", "a1"]).status, 0);
  assert.equal(task.state().authorizations[0].status, "used");
  assert.equal(cli(task, ["authorization", "revoke", "--id", "a1"]).json.code, "AUTH_CLOSED");
  assert.equal(cli(task, ["authorization", "use", "--id", "a1"]).json.code, "AUTH_CLOSED");
  assert.equal(cli(task, ["authorization", "record", "--text", "可以 push", "--source", "chat", "--id", "a2"]).status, 0);
  assert.equal(cli(task, ["authorization", "revoke", "--id", "a2", "--reason", "改變主意"]).status, 0);
  auth = task.state().authorizations[1];
  assert.deepEqual([auth.status, auth.closedReason], ["revoked", "改變主意"]);
  assert.ok(auth.closedAt);
  const before = task.state().revision;
  assert.equal(cli(task, ["authorization", "use", "--id", "a2"]).json.code, "AUTH_CLOSED");
  assert.equal(task.state().revision, before);
});

test("an expired authorization cannot be used", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["authorization", "record", "--text", "短期授權", "--source", "chat", "--expires", "2020-01-01T00:00:00Z", "--id", "a1"]).status, 0);
  assert.equal(cli(task, ["authorization", "use", "--id", "a1"]).json.code, "AUTH_EXPIRED");
  assert.equal(task.state().authorizations[0].status, "active");
});

test("line add and item bind then unbind", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["line", "add", "--label", "登入線", "--worktree", "/tmp/wt-login", "--id", "l1"]).status, 0);
  assert.equal(cli(task, ["line", "add", "--label", "無 worktree", "--id", "l2"]).status, 0);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--line", "l1"]).status, 0);
  assert.equal(task.state().items[0].lineId, "l1");
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--line", "ghost"]).json.code, "NOT_FOUND");
  assert.equal(task.state().items[0].lineId, "l1");
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--no-line", "--next", "改做別的"]).status, 0);
  const item = task.state().items[0];
  assert.equal(item.lineId, undefined);
  assert.equal(item.nextAction, "改做別的");
  assert.equal(cli(task, ["line", "add", "--label", "超過十二個字的工作線名稱"]).json.code, "INVALID_STATE");
});

test("every owner-facing command refuses on a reduced state and names task-upgrade", (t) => {
  const task = makeTask(t, { upgraded: false });
  const before = task.state().revision;
  const calls = [["rename", "--title", "x"], ["question", "ask", "--text", "x"], ["question", "answer", "--id", "q", "--answer", "x"], ["decision", "record", "--text", "x", "--source", "s"],
    ["authorization", "record", "--text", "x", "--source", "s"], ["authorization", "use", "--id", "a"], ["authorization", "revoke", "--id", "a"], ["line", "add", "--label", "x"],
    ["item", "update", "--id", "leaf-a", "--line", "l1"], ["item", "update", "--id", "leaf-a", "--no-line"]];
  for (const args of calls) {
    const result = cli(task, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.json.code, "UPGRADE_REQUIRED", args.join(" "));
    assert.match(result.json.message, /task-upgrade/);
  }
  assert.equal(task.state().revision, before);
});

import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";

function asked(t) {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--id", "q1", "--text", "版面先做哪個", "--item", "leaf-a", ...cardFlags(0)]).status, 0);
  return task;
}
const item = (task, id) => task.state().items.find((entry) => entry.id === id);

test("an answer with --item --next moves the item in the same revision and records what it applied", (t) => {
  const task = asked(t);
  const before = task.state().revision;
  const answered = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--next", "改作品頁版面"]);
  assert.equal(answered.status, 0, answered.stdout);
  const state = task.state();
  assert.equal(state.revision, before + 1);
  assert.equal(item(task, "leaf-a").nextAction, "改作品頁版面");
  assert.deepEqual(state.questions[0].applied, [{ command: "item update", id: "leaf-a" }]);
});

test("--resume brings a waiting item back and --decision records a decision citing the question", (t) => {
  const task = asked(t);
  assert.equal(cli(task, ["item", "wait", "--id", "leaf-a", "--on", "Morgan"]).status, 0);
  const answered = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--resume", "--decision", "版面先做作品頁"]);
  assert.equal(answered.status, 0, answered.stdout);
  const state = task.state();
  assert.equal(item(task, "leaf-a").status, "queued");
  const decision = state.decisions.at(-1);
  assert.deepEqual([decision.text, decision.sourceRef, decision.affectedItemIds], ["版面先做作品頁", "question:q1", ["leaf-a"]]);
  assert.deepEqual(state.questions[0].applied.map((entry) => entry.command), ["item resume", "decision record"]);
});

test("--wait-on puts the item on a new wait as part of the answer", (t) => {
  const task = asked(t);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "等設計稿", "--item", "leaf-a", "--wait-on", "設計稿"]).status, 0);
  assert.deepEqual([item(task, "leaf-a").status, item(task, "leaf-a").waitingOn], ["waiting", "設計稿"]);
});

test("a failing item change keeps the question open and writes nothing", (t) => {
  const task = asked(t);
  const before = task.state();
  const refused = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--resume"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.json.code, "NOT_PAUSED");
  assert.deepEqual(task.state(), before);
});

test("item flags without --item are refused", (t) => {
  const task = asked(t);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "好", "--next", "做"]).json.code, "INVALID_COMMAND");
});

test("resending the same answer is a replay: no new revision, no second change", (t) => {
  const task = asked(t);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--next", "改作品頁版面"]).status, 0);
  const before = task.state();
  const again = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--next", "改作品頁版面"]);
  assert.equal(again.status, 0, again.stdout);
  assert.equal(again.json.replay, true);
  assert.equal(again.json.revision, before.revision);
  assert.deepEqual(task.state(), before);
  const changed = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--resume"]);
  assert.equal(changed.json.code, "QUESTION_CLOSED");
  assert.deepEqual(task.state(), before);
  const other = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做面板"]);
  assert.equal(other.json.code, "QUESTION_CLOSED");
});

test("a resend of the same answer that changes another item or another value is refused, not replayed", (t) => {
  const task = asked(t);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--next", "改作品頁版面"]).status, 0);
  const before = task.state();
  for (const flags of [["--item", "leaf-b", "--next", "改作品頁版面"], ["--item", "leaf-a", "--next", "改首頁"]]) {
    const resent = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", ...flags]);
    assert.equal(resent.json.code, "QUESTION_CLOSED", resent.stdout);
    assert.deepEqual(task.state(), before);
  }
});

test("an answer given as JSON is replayed by the equivalent flags whatever its key order", (t) => {
  const task = asked(t);
  const file = path.join(task.home, "answer.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "c-json", expectedRevision: task.state().revision, actor: { host: "local", id: "task-cli" },
    data: { operations: [{ data: { changes: { nextAction: "改作品頁版面" }, id: "leaf-a" }, command: "item update" }], answer: "先做作品頁", id: "q1" } }));
  assert.equal(cli(task, ["question", "answer", "--file", file]).status, 0);
  const again = cli(task, ["question", "answer", "--id", "q1", "--answer", "先做作品頁", "--item", "leaf-a", "--next", "改作品頁版面"]);
  assert.equal(again.json.replay, true, again.stdout);
});

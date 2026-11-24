import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

const group = (task, id, title) => assert.equal(cli(task, ["item", "add", "--id", id, "--title", title, "--group"]).status, 0);
const leaf = (task, id, parent, extra = []) => {
  const added = cli(task, ["item", "add", "--id", id, "--parent", parent, "--title", `工作 ${id}`, "--criterion", "ok", "--next", "做", ...extra]);
  assert.equal(added.status, 0, added.stdout + added.stderr);
};
const submit = (task, id, reviewer = "Morgan") => assert.equal(cli(task, ["report", "submit", "--item", id, "--evidence", `${id}.md`, "--reviewer", reviewer]).status, 0);

test("整輪驗收：只收大項底下等 Morgan 驗的現行報告，同一筆交易，記 via panel", (t) => {
  const task = makeTask(t);
  group(task, "g", "第三十八版");
  for (const id of ["a", "b", "c", "d"]) leaf(task, id, "g");
  submit(task, "a"); submit(task, "b"); submit(task, "c", "commander");
  const before = task.state().revision;
  const changed = cli(task, ["report", "accept", "--round", "g", "--by", "Morgan", "--via", "panel", "--expect", task.state().reports[0].id]);
  assert.equal(changed.status, 1);
  assert.match(changed.stdout + changed.stderr, /ROUND_CHANGED/);
  const accepted = cli(task, ["report", "accept", "--round", "g", "--by", "Morgan", "--via", "panel", "--expect", task.state().reports.filter((r) => ["a", "b"].includes(r.itemId)).map((r) => r.id).join(",")]);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  const state = task.state();
  assert.equal(state.revision, before + 1, "one transaction");
  const at = (id) => state.items.find((item) => item.id === id);
  assert.deepEqual(["a", "b", "c", "d"].map((id) => at(id).status), ["done", "done", "review", "queued"]);
  for (const report of state.reports.filter((entry) => ["a", "b"].includes(entry.itemId))) assert.deepEqual([report.acceptance.status, report.acceptance.by, report.acceptance.via], ["accepted", "Morgan", "panel"]);
  const again = cli(task, ["report", "accept", "--round", "g", "--by", "Morgan"]);
  assert.equal(again.status, 1);
  assert.match(again.stdout + again.stderr, /NOTHING_TO_ACCEPT/);
  assert.equal(cli(task, ["report", "accept", "--round", "g", "--id", "x", "--by", "Morgan"]).status, 1);
});

test("面板退回記 via panel；via 只接受 panel", (t) => {
  const task = makeTask(t);
  group(task, "g", "大項"); leaf(task, "a", "g"); submit(task, "a");
  const id = task.state().reports[0].id;
  assert.equal(cli(task, ["report", "reject", "--id", id, "--by", "Morgan", "--reason", "Morgan 在面板退回", "--via", "bogus"]).status, 1);
  const rejected = cli(task, ["report", "reject", "--id", id, "--by", "Morgan", "--reason", "Morgan 在面板退回", "--via", "panel"]);
  assert.equal(rejected.status, 0, rejected.stdout + rejected.stderr);
  assert.deepEqual([task.state().reports[0].acceptance.status, task.state().reports[0].acceptance.via], ["rejected", "panel"]);
});

test("item close：verifier 是 commander 的小事一道指令結案；Morgan 驗的、有外派的、證據不像連結的都拒絕", (t) => {
  const task = makeTask(t);
  group(task, "g", "大項");
  leaf(task, "small", "g", ["--verifier", "commander"]);
  leaf(task, "hers", "g");
  leaf(task, "busy", "g", ["--verifier", "commander"]);
  assert.equal(cli(task, ["run", "start", "--item", "busy", "--id", "run-busy"]).status, 0);
  const closed = cli(task, ["item", "close", "--id", "small", "--evidence", "https://gitlab.example/mr/185", "--summary", "MR 狀態已對齊"]);
  assert.equal(closed.status, 0, closed.stdout + closed.stderr);
  const state = task.state();
  const small = state.items.find((item) => item.id === "small");
  const report = state.reports.find((entry) => entry.itemId === "small");
  assert.equal(small.status, "done");
  assert.deepEqual([report.acceptance.status, report.acceptance.by, report.summary, report.evidence[0]], ["accepted", "總指揮", "MR 狀態已對齊", "https://gitlab.example/mr/185"]);
  for (const [id, evidence] of [["hers", "abc1234"], ["busy", "abc1234"]]) {
    const refused = cli(task, ["item", "close", "--id", id, "--evidence", evidence]);
    assert.equal(refused.status, 1);
    assert.match(refused.stdout + refused.stderr, /CLOSE_NEEDS_REVIEW/);
  }
  leaf(task, "small2", "g", ["--verifier", "commander"]);
  const bad = cli(task, ["item", "close", "--id", "small2", "--evidence", "做完了"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout + bad.stderr, /--evidence 要是 commit/);
  assert.equal(cli(task, ["item", "close", "--id", "small2", "--evidence", "0123abc"]).status, 0);
});

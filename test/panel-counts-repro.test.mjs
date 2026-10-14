import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { makeTask, cli, consoleScript } from "./fixtures/task-cli.mjs";
import { readTaskFolder } from "../skills/worktree-console/scripts/task-board.mjs";
import { taskBoardModel } from "../skills/worktree-console/scripts/task-view.mjs";
import { taskStateView } from "../skills/worktree-console/scripts/task-core-generated.mjs";

function startedTask(t, mode = "independent") {
  const task = makeTask(t, { leaves: [] });
  const command = (...args) => {
    const result = cli(task, args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.json;
  };
  const console = (...args) => {
    const result = spawnSync(process.execPath, [consoleScript, ...args], {
      env: task.env, encoding: "utf8", timeout: 30000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  console("task-mode", "enable", "--todo-graph");
  console("task-bind", task.root);
  command("line", "add", "--id", "line-1", "--label", "重現工作線");
  command("item", "add", "--id", "leaf", "--title", "重現項目", "--criterion", "人工驗收");
  command("item", "update", "--id", "leaf", "--line", "line-1");
  command("run", "start", "--item", "leaf", "--id", "run-1", "--executor", "codex:w1", "--mode", mode);
  const model = () => taskBoardModel({ folder: readTaskFolder(task.root) });
  const board = () => console("board");
  const submit = () => {
    command("run", "submit", "--id", "run-1", "--executor", "codex:w1", "--outcome", "success", "--evidence", "result.txt", "--reviewer", "Morgan");
    const report = task.state().reports.find(report => report.itemId === "leaf");
    assert.equal(report.acceptance.status, "pending");
    assert.equal(report.ack, false);
    assert.equal(model().unacked, 1);
    assert.match(board(), /✶ 1 份回報未核對/);
    return report.id;
  };
  return { ...task, command, model, board, submit };
}

test("已登記工作線且獨立 Codex run 執行中，board 的 worker 數應為一", t => {
  const task = startedTask(t);
  assert.equal(task.state().runs[0].status, "running");
  assert.equal(task.state().items[0].lineId, "line-1");
  const model = task.model();
  assert.deepEqual(model.buckets.lines.map(line => [line.name, line.state, line.executor]), [["重現工作線", "working", "w1"]]);
  assert.deepEqual(model.buckets.runs.map(run => run.state), ["running"]);
  const board = task.board();
  t.diagnostic(board);
  assert.match(board, /本任務：總指揮＋1 個 worker/);
});

test("待驗收 run 回報直接 accept 後，board 未核對數應由一降至零", t => {
  const task = startedTask(t);
  const id = task.submit();
  task.command("report", "accept", "--id", id, "--by", "Morgan");
  assert.equal(task.state().reports[0].acceptance.status, "accepted");
  assert.equal(task.state().reports[0].ack, true);
  assert.equal(task.state().items[0].status, "done");
  const board = task.board();
  t.diagnostic(board);
  assert.doesNotMatch(board, /✶ \d+ 份回報未核對/);
  assert.equal(task.model().unacked, 0);
});

test("待驗收 run 回報先 ack 再 accept，board 未核對數歸零且項目完成", t => {
  const task = startedTask(t);
  const id = task.submit();
  task.command("report", "ack", "--id", id);
  assert.equal(task.state().items[0].status, "review");
  assert.equal(task.model().unacked, 0);
  assert.doesNotMatch(task.board(), /✶ \d+ 份回報未核對/);
  task.command("report", "accept", "--id", id, "--by", "Morgan");
  assert.equal(task.state().items[0].status, "done");
  assert.equal(task.state().reports[0].ack, true);
  assert.equal(task.model().unacked, 0);
  assert.doesNotMatch(task.board(), /✶ \d+ 份回報未核對/);
});

test("獨立 run 的 executor 對應已計入 session 時不重複，pane handle 不冒充 session 身分", t => {
  const task = startedTask(t);
  const folder = readTaskFolder(task.root);
  for (const view of [folder.view, taskStateView(folder.state)]) {
    const session = { handle: "pane-worker", paneKey: "pane-worker", agent: { sessionId: "w1" }, status: { kind: "busy" } };
    assert.equal(taskBoardModel({ folder: { ...folder, view }, sessions: [session] }).workers, 1);
    assert.equal(taskBoardModel({ folder: { ...folder, view }, sessions: [{ ...session, handle: "w1", agent: { sessionId: "other" } }] }).workers, 2);
    assert.equal(taskBoardModel({ folder: { ...folder, view }, sessions: [session], self: { handle: session.handle } }).workers, 1);
  }
});

test("run 已交付完成後不再計入 worker", t => {
  const task = startedTask(t);
  task.submit();
  assert.equal(task.state().runs[0].status, "completed");
  assert.equal(task.model().workers, 0);
  assert.match(task.board(), /本任務：總指揮＋0 個 worker/);
});

test("執行中的 session-bound run 不額外計入 worker", t => {
  const task = startedTask(t, "session-bound");
  assert.equal(task.state().runs[0].status, "running");
  assert.equal(task.model().workers, 0);
  assert.match(task.board(), /本任務：總指揮＋0 個 worker/);
});

for (const ack of [false, true]) {
  test(`reject 保留原本${ack ? "已" : "未"}核對狀態`, t => {
    const task = startedTask(t);
    const id = task.submit();
    if (ack) task.command("report", "ack", "--id", id);
    task.command("report", "reject", "--id", id, "--by", "Morgan", "--reason", "缺少邊界結果");
    assert.equal(task.state().reports[0].acceptance.status, "rejected");
    assert.equal(task.state().reports[0].ack, ack);
    assert.equal(task.state().items[0].status, "blocked");
    assert.equal(task.model().unacked, ack ? 0 : 1);
  });
}

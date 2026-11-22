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
  command("item", "add", "--id", "leaf", "--group-title", "重現大項", "--title", "重現項目", "--criterion", "人工驗收", "--next", "執行重現");
  command("item", "update", "--id", "leaf", "--line", "line-1");
  command("run", "start", "--item", "leaf", "--id", "run-1", "--executor", "codex:w1", "--mode", mode);
  const model = () => taskBoardModel({ folder: readTaskFolder(task.root) });
  const board = () => console("board");
  const submit = () => {
    command("run", "submit", "--id", "run-1", "--executor", "codex:w1", "--outcome", "success", "--evidence", "result.txt", "--reviewer", "owner");
    const report = task.state().reports.find(report => report.itemId === "leaf");
    assert.equal(report.acceptance.status, "pending");
    assert.equal(report.ack, false);
    assert.equal(model().unacked, 1);
    assert.match(board(), /✶ 1 份回報未核對/);
    return report.id;
  };
  const leafItem = () => task.state().items.find(item => item.id === "leaf");
  return { ...task, command, model, board, submit, leafItem };
}

test("已登記工作線且獨立 Codex run 執行中，board 的 worker 數應為一", t => {
  const task = startedTask(t);
  assert.equal(task.state().runs[0].status, "running");
  assert.equal(task.leafItem().lineId, "line-1");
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
  task.command("report", "accept", "--id", id, "--by", "owner");
  assert.equal(task.state().reports[0].acceptance.status, "accepted");
  assert.equal(task.state().reports[0].ack, true);
  assert.equal(task.leafItem().status, "done");
  const board = task.board();
  t.diagnostic(board);
  assert.doesNotMatch(board, /✶ \d+ 份回報未核對/);
  assert.equal(task.model().unacked, 0);
});

test("待驗收 run 回報先 ack 再 accept，board 未核對數歸零且項目完成", t => {
  const task = startedTask(t);
  const id = task.submit();
  task.command("report", "ack", "--id", id);
  assert.equal(task.leafItem().status, "review");
  assert.equal(task.model().unacked, 0);
  assert.doesNotMatch(task.board(), /✶ \d+ 份回報未核對/);
  task.command("report", "accept", "--id", id, "--by", "owner");
  assert.equal(task.leafItem().status, "done");
  assert.equal(task.state().reports[0].ack, true);
  assert.equal(task.model().unacked, 0);
  assert.doesNotMatch(task.board(), /✶ \d+ 份回報未核對/);
});

const workerSession = (handle, sessionId) => ({
  handle, paneKey: handle, agent: { sessionId }, status: { kind: "busy" },
});

for (const { title, hostIds, sessions, self, workers, secondRunner } of [
  { title: "runner pane 對應已計入 session 時只算一個 worker", hostIds: { pane: "pane-runner", ownerPane: "pane-commander" }, sessions: [workerSession("pane-runner", "real-session")], workers: 1 },
  { title: "runner pane 沒有對應 session 時仍算一個 worker", hostIds: { pane: "pane-runner", ownerPane: "pane-commander" }, sessions: [], workers: 1 },
  { title: "未 launch 的 run 即使來源 pane session 已計入仍加一個 worker", hostIds: { pane: "pane-source" }, sessions: [workerSession("pane-source", "source-session")], workers: 2 },
  { title: "未 launch 的 run 來源為總指揮自己的 pane 時只計入 run", hostIds: { pane: "pane-commander" }, sessions: [workerSession("pane-commander", "commander-session")], self: { handle: "pane-commander" }, workers: 1 },
  { title: "launch receipt 尚未合併時來源 pane session 與 run 分別計入 worker", hostIds: { pane: "pane-owner", ownerPane: "pane-owner" }, sessions: [workerSession("pane-owner", "owner-session")], workers: 2 },
  { title: "兩個 runner pane 各自對應 session 時只算兩個 worker", hostIds: { pane: "pane-runner", ownerPane: "pane-commander" }, sessions: [workerSession("pane-runner", "real-session"), workerSession("pane-runner-2", "real-session-2")], workers: 2, secondRunner: true },
  { title: "其他 pane 的 session id 恰等於 executor 別名時仍加一個 worker", hostIds: { pane: "pane-runner", ownerPane: "pane-commander" }, sessions: [workerSession("pane-other", "w1")], workers: 2 },
  { title: "在 owner pane 啟動的 run 與無關 session 合計兩個 worker", hostIds: { pane: "pane-commander", ownerPane: "pane-commander" }, sessions: [workerSession("pane-commander", "w1")], workers: 2 },
  { title: "沒有 hostIds 的 run 與無關 session 合計兩個 worker", sessions: [workerSession("pane-other", "w1")], workers: 2 },
]) {
  test(title, t => {
    const task = startedTask(t);
    if (secondRunner) {
      task.command("item", "add", "--id", "leaf-2", "--parent", task.leafItem().parentId, "--title", "第二個項目", "--criterion", "人工驗收", "--next", "執行重現");
      task.command("run", "start", "--item", "leaf-2", "--id", "run-2", "--executor", "codex:w2", "--mode", "independent");
    }
    const folder = readTaskFolder(task.root);
    // Use the persisted hostIds shape; launch receipts replace pane while retaining ownerPane.
    const state = { ...folder.state, runs: folder.state.runs.map((run, index) => {
      const row = { ...run };
      if (hostIds) row.hostIds = { ...hostIds, pane: index ? "pane-runner-2" : hostIds.pane };
      else delete row.hostIds;
      return row;
    }) };
    for (const view of [folder.view, taskStateView(state)]) {
      assert.equal(taskBoardModel({ folder: { ...folder, state, view }, sessions, self }).workers, workers);
    }
  });
}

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
  test(`reject 即核對（之前${ack ? "已" : "未"}核對）`, t => {
    const task = startedTask(t);
    const id = task.submit();
    if (ack) task.command("report", "ack", "--id", id);
    task.command("report", "reject", "--id", id, "--by", "owner", "--reason", "缺少邊界結果");
    assert.equal(task.state().reports[0].acceptance.status, "rejected");
    assert.equal(task.state().reports[0].ack, true);
    assert.equal(task.leafItem().status, "blocked");
    assert.equal(task.model().unacked, 0);
  });
}

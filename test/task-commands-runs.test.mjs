import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { protectOwnerRuns, activeRun } from "../skills/worktree-console/scripts/task-runs.mjs";
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from "../skills/worktree-console/scripts/task-schema.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";

test("launch 拒絕生成證據且不留下 run 或 request，工作線證據仍可啟動", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const runs = fs.existsSync(path.join(task.root, "runs")) ? fs.readdirSync(path.join(task.root, "runs")) : null;
  const start = (evidence) => executeTaskCommand(task.root, "run start", {
    commandId: evidence, expectedRevision: task.state().revision, actor: { host: "t", id: "t" },
    data: { id: "launch-run", itemId: "leaf-a", executor: { host: "t", id: "t" }, mode: "independent",
      launch: { cwd: task.root, argv: [process.execPath, "-e", "process.exit(0)"],
        report: { evidence: [evidence], review: { reviewer: "使用者", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" } } } },
  });
  assert.throws(() => start("board.md"), { code: "GENERATED_EVIDENCE", message: "「board.md」是生成文件，不可作為證據；請提供報告檔，例如 lines/ 下的報告。" });
  assert.deepEqual(task.state(), before);
  assert.deepEqual(fs.existsSync(path.join(task.root, "runs")) ? fs.readdirSync(path.join(task.root, "runs")) : null, runs);
  start("lines/a/report.md");
  assert.equal(task.state().runs[0].status, "running");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(task.root, "runs/launch-run/request.json"))).launch.report.evidence, ["lines/a/report.md"]);
});

for (const [title, config, evidence] of [
  ["非字串 pendingPath 跳過檢視", { pendingPath: 7 }, "pending-owner.md"],
  ["含 NUL 的 boardPath 不阻擋工作線報告", { boardPath: "bad\u0000.md" }, "lines/a/report.md"],
]) {
  test(title, (t) => {
    const task = makeTask(t);
    fs.writeFileSync(path.join(task.root, ".console/config.json"), JSON.stringify(config));
    const result = cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", evidence, "--reviewer", "owner"]);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.json.result.status, "review");
    assert.deepEqual(task.state().reports[0].evidence, [evidence]);
  });
}


for (const kind of ["report", "run"]) {
  for (const view of ["board.md", "pending-owner.md", "decisions.md", "renamed-board.md", "renamed-pending.md", "renamed-decisions.md", "absolute", "BOARD.MD", "pending-hannah.md"]) {
    test(`${kind} 拒絕生成文件證據：${view}`, (t) => {
      const task = makeTask(t);
      if (view === "pending-hannah.md") fs.writeFileSync(path.join(task.root, ".console/config.json"), JSON.stringify({ pendingPath: "renamed-pending.md" }));
      if (view.startsWith("renamed-")) {
        const key = { "renamed-board.md": "boardPath", "renamed-pending.md": "pendingPath", "renamed-decisions.md": "decisionsPath" }[view];
        fs.writeFileSync(path.join(task.root, ".console/config.json"), JSON.stringify({ [key]: view }));
      }
      if (kind === "run") assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "generated-run"]).status, 0);
      const before = task.state();
      const evidence = view === "absolute" ? path.join(task.root, "board.md") : view;
      const args = kind === "run" ? ["run", "submit", "--id", "generated-run"] : ["report", "submit", "--item", "leaf-a"];
      const result = cli(task, [...args, "--evidence", evidence, "--reviewer", "owner"]);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(result.json.code, "GENERATED_EVIDENCE");
      assert.match(result.json.message, /生成.*lines\//);
      assert.deepEqual(task.state(), before);
      assert.equal(fs.existsSync(path.join(task.root, "runs/generated-run/result.json")), false);
    });
  }
}

test("報告檔仍可提交，既有看板證據仍可讀取與核對", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "lines/a/report.md", "--reviewer", "owner"]).status, 0);
  const state = task.state();
  state.reports[0].evidence = ["board.md"];
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(state));
  assert.equal(task.state().reports[0].evidence[0], "board.md");
  const result = cli(task, ["report", "ack", "--id", state.reports[0].id]);
  assert.notEqual(result.status, 1, result.stdout + result.stderr);
  assert.equal(task.state().reports[0].ack, true);
  assert.equal(task.state().revision, state.revision + 1);
});

for (const kind of ["report", "run"]) {
  test(`${kind} 接受工作線報告與遠端證據`, (t) => {
    for (const evidence of ["lines/a/report.md", "https://example.com/board.md"]) {
      const task = makeTask(t);
      if (kind === "run") assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r"]).status, 0);
      const args = kind === "run" ? ["run", "submit", "--id", "r"] : ["report", "submit", "--item", "leaf-a"];
      const result = cli(task, [...args, "--evidence", evidence, "--reviewer", "owner"]);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(task.state().reports[0].evidence, [evidence]);
    }
  });
}
test("run start by flags then submit by flags", (t) => {
  const task = makeTask(t);
  const started = cli(task, ["run", "start", "--item", "leaf-a", "--label", "子任務一", "--executor", "codex:worker-1", "--mode", "independent", "--next", "等 worker-1 回報", "--id", "run-1"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  let state = task.state();
  const item = state.items.find((entry) => entry.id === "leaf-a");
  assert.deepEqual([item.status, item.nextAction], ["doing", "等 worker-1 回報"]);
  assert.deepEqual(state.runs[0].executor, { host: "codex", id: "worker-1" });
  assert.equal(state.runs[0].label, "子任務一");
  const submitted = cli(task, ["run", "submit", "--id", "run-1", "--executor", "codex:worker-1", "--outcome", "success", "--evidence", "result.txt", "--reviewer", "owner"]);
  assert.equal(submitted.status, 0, submitted.stdout + submitted.stderr);
  state = task.state();
  assert.equal(state.runs[0].status, "completed");
  assert.equal(state.items.find((entry) => entry.id === "leaf-a").status, "review");
  assert.deepEqual(state.reports[0].evidence, ["result.txt"]);
});

test("run start by --file envelope keeps working", (t) => {
  const task = makeTask(t);
  const file = path.join(task.home, "start.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "c1", expectedRevision: task.state().revision, actor: { host: "t", id: "t" }, data: { id: "run-f", itemId: "leaf-a", executor: { host: "t", id: "t" }, mode: "independent" } }));
  assert.equal(cli(task, ["run", "start", "--file", file]).status, 0);
  assert.equal(task.state().runs[0].id, "run-f");
});

test("run abort returns the item to its previous status and records an event", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "w1", "--id", "r1"]).status, 0);
  const before = task.state();
  assert.equal(before.items[0].status, "doing");
  const aborted = cli(task, ["run", "abort", "--id", "r1", "--reason", "worker 失聯"]);
  assert.equal(aborted.status, 0, aborted.stdout + aborted.stderr);
  const state = task.state();
  assert.equal(state.revision, before.revision + 1);
  const item = state.items.find((entry) => entry.id === "leaf-a");
  assert.deepEqual([item.status, item.nextAction], ["queued", "執行工作"]);
  assert.equal(state.runs[0].status, "aborted");
  assert.equal(state.runs[0].abortReason, "worker 失聯");
  assert.ok(state.runs[0].endedAt);
  assert.equal(state.events.at(-1).command, "run abort");
  assert.equal(state.events.at(-1).result.id, "r1");
  // history is kept and the finished run can neither be aborted again nor submitted
  assert.equal(cli(task, ["run", "abort", "--id", "r1", "--reason", "再一次"]).json.code, "RUN_FINISHED");
  assert.equal(cli(task, ["run", "submit", "--id", "r1", "--evidence", "x"]).json.code, "RUN_FINISHED");
  // a new run can start on the same attempt once the old one is aborted
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "w2", "--id", "r2"]).status, 0);
});

test("run abort of an unknown id fails without a revision", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  const result = cli(task, ["run", "abort", "--id", "nope", "--reason", "x"]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "NOT_FOUND");
  assert.equal(task.state().revision, before);
});

test("a flag-started run with no process identity stays running across reads and owner protection", async (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "subagent:a1", "--id", "r1"]).status, 0);
  const run = task.state().runs[0];
  assert.equal(run.hostIds.pid, undefined);
  for (let i = 0; i < 2; i++) assert.equal(executeTaskCommand(task.root, "read").state.runs[0].status, "running");
  const host = { inspectRun: async () => "unknown", notify: async () => {} };
  await protectOwnerRuns(task.root, run.owner, host);
  assert.equal(task.state().runs[0].status, "running");
  assert.equal(cli(task, ["read"]).status, 0);
  assert.equal(task.state().runs[0].status, "running");
});

test("the run status list names which statuses are terminal", () => {
  assert.deepEqual([...RUN_STATUSES].sort(), ["aborted", "completed", "interrupted", "running", "unknown"]);
  assert.deepEqual([...TERMINAL_RUN_STATUSES].sort(), ["aborted", "completed"]);
  for (const status of RUN_STATUSES) assert.equal(activeRun({ status }), !TERMINAL_RUN_STATUSES.includes(status));
});

test("run commands refuse on a reduced state and name task-upgrade", (t) => {
  const task = makeTask(t, { upgraded: false });
  const before = task.state().revision;
  for (const args of [["run", "start", "--item", "leaf-a"], ["run", "submit", "--id", "r"], ["run", "abort", "--id", "r", "--reason", "x"]]) {
    const result = cli(task, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.json.message, /task-upgrade/);
  }
  assert.equal(task.state().revision, before);
});

test("flag submit of a run started with a custom executor needs the matching --executor", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "codex:w1", "--id", "r1"]).status, 0);
  const before = task.state().revision;
  const refused = cli(task, ["run", "submit", "--id", "r1", "--evidence", "x", "--reviewer", "owner"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.json.code, "EXECUTOR_MISMATCH");
  assert.equal(task.state().revision, before);
  assert.equal(cli(task, ["run", "submit", "--id", "r1", "--executor", "codex:w2", "--evidence", "x", "--reviewer", "owner"]).json.code, "EXECUTOR_MISMATCH");
  assert.equal(cli(task, ["run", "submit", "--id", "r1", "--executor", "codex:w1", "--evidence", "x", "--reviewer", "owner"]).status, 0);
  assert.equal(task.state().runs[0].status, "completed");
});

test("flag submit defaults the executor only for runs started as the CLI default", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
  assert.equal(cli(task, ["run", "submit", "--id", "r1", "--evidence", "x", "--reviewer", "owner"]).status, 0);
});

test("run submit by --file with a wrong actor is still EXECUTOR_MISMATCH", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--executor", "codex:w1", "--id", "r1"]).status, 0);
  const file = path.join(task.home, "submit.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "s1", expectedRevision: task.state().revision, actor: { host: "x", id: "y" }, data: { id: "r1", outcome: "success", evidence: [] } }));
  assert.equal(cli(task, ["run", "submit", "--file", file]).json.code, "EXECUTOR_MISMATCH");
});

test("run start refused by validation leaves no revision and no orphan request file", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  const result = cli(task, ["run", "start", "--item", "leaf-a", "--id", "r-bad", "--mode", "bogus"]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "INVALID_STATE");
  assert.equal(task.state().revision, before);
  assert.equal(fs.existsSync(path.join(task.root, "runs", "r-bad")), false);
});

test("run start keeps an over-wide --label clipped with its full wording", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r-wide", "--label", "測試治理 Fable 複審"]).status, 0);
  const run = task.state().runs.find((entry) => entry.id === "r-wide");
  assert.equal(run.labelFull, "測試治理 Fable 複審");
  assert.equal(run.label, "測試治理 Fa…");
});

test("abort after the item was reopened leaves the item alone", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  cli(task, ["item", "cancel", "--id", "leaf-a", "--reason", "x"]);
  cli(task, ["item", "reopen", "--id", "leaf-a", "--reason", "重來"]);
  const item = task.state().items[0];
  assert.equal(cli(task, ["run", "abort", "--id", "r1", "--reason", "舊的"]).status, 0);
  assert.deepEqual(task.state().items[0], item);
});

test("abort after a report was submitted leaves the item alone", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "x", "--reviewer", "owner"]);
  const item = task.state().items[0];
  assert.equal(item.status, "review");
  assert.equal(cli(task, ["run", "abort", "--id", "r1", "--reason", "晚了"]).status, 0);
  assert.deepEqual(task.state().items[0], item);
});

test("abort then start again works and restores from the item's current state", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  cli(task, ["run", "abort", "--id", "r1", "--reason", "a"]);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r2"]).status, 0);
  assert.equal(task.state().runs[1].previousStatus, "queued");
  assert.equal(cli(task, ["run", "abort", "--id", "r2", "--reason", "b"]).status, 0);
  assert.equal(task.state().items[0].status, "queued");
});

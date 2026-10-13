import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTask, cli, consoleScript } from "./fixtures/task-cli.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";

const digest = (task, extra = []) => {
  const run = spawnSync(process.execPath, [consoleScript, "task", "digest", "--dir", task.root, ...extra], { encoding: "utf8", env: task.env, timeout: 30000, killSignal: "SIGKILL" });
  return { status: run.status, out: run.stdout.trimEnd(), lines: run.stdout.trimEnd().split("\n") };
};
const patch = (task, change) => {
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  change(state);
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
};
const openLeaves = (task) => cli(task, ["read"]).json.state.items.filter((item) => item.kind === "leaf" && !["done", "cancelled"].includes(item.status)).length;

/** Every section populated, built with the real commands; waiting, parked, unknown runs and passed dates have no command, so those are patched in. */
function fullTask(t) {
  const ids = ["doing-1", "review-1", "block-1", "wait-1", "park-1", "run-1", "unk-1", "done-1", "cancel-1", ...Array.from({ length: 30 }, (_, i) => `q-${String(i).padStart(2, "0")}`)];
  const task = makeTask(t, { leaves: ids });
  const ok = (args) => assert.equal(cli(task, args).status, 0, args.join(" "));
  ok(["line", "add", "--label", "主線", "--id", "line-1"]);
  ok(["item", "update", "--id", "doing-1", "--line", "line-1"]);
  ok(["item", "start", "--id", "doing-1", "--next", "寫完 digest"]);
  ok(["report", "submit", "--item", "review-1", "--evidence", "a.txt", "--reviewer", "Morgan"]);
  ok(["report", "submit", "--item", "block-1", "--evidence", "b.txt", "--reviewer", "Morgan"]);
  const blockedReport = task.state().reports.find((report) => report.itemId === "block-1");
  ok(["report", "reject", "--id", blockedReport.id, "--by", "Morgan", "--reason", "不完整"]);
  ok(["run", "start", "--item", "run-1", "--id", "run-aaaa", "--executor", "codex:w1", "--next", "等 w1 回報"]);
  ok(["run", "start", "--item", "unk-1", "--id", "run-bbbb", "--executor", "codex:w2"]);
  ok(["question", "ask", "--text", "要不要分兩個 MR", "--option", "要", "--option", "不要", "--id", "question-1"]);
  ok(["authorization", "record", "--text", "可以推 s1 分支", "--source", "chat", "--expires", "2099-01-01T00:00:00Z", "--id", "auth-1"]);
  ok(["report", "submit", "--item", "done-1", "--evidence", "c.txt", "--reviewer", "Morgan"]);
  ok(["report", "accept", "--id", task.state().reports.find((report) => report.itemId === "done-1").id, "--by", "Morgan"]);
  ok(["report", "ack", "--id", task.state().reports.find((report) => report.itemId === "done-1").id]);
  ok(["item", "cancel", "--id", "cancel-1", "--reason", "不做"]);
  patch(task, (state) => {
    const item = (id) => state.items.find((entry) => entry.id === id);
    item("wait-1").status = "waiting"; item("wait-1").nextAction = "等後端回覆";
    item("park-1").status = "parked"; item("park-1").nextAction = "之後再說";
    item("q-00").dueAt = "2020-01-01T00:00:00Z";
    state.runs.find((run) => run.id === "run-bbbb").status = "unknown";
    state.runs.find((run) => run.id === "run-bbbb").nextAction = "核對 pane";
  });
  return task;
}

test("digest on a full state shows every section on one screen and the first line matches task read", (t) => {
  const task = fullTask(t);
  const { status, lines, out } = digest(task);
  assert.equal(status, 0, out);
  assert.equal(lines[0], `open leaves: ${openLeaves(task)}`);
  assert.equal(openLeaves(task), 37);
  assert.ok(lines.length <= 45, `${lines.length} lines\n${out}`);
  for (const section of ["## lines", "## doing", "## review", "## blocked", "## waiting", "## queued", "## parked", "## runs not finished", "## reports not accepted", "## open questions", "## active authorisations", "## dueAt / revisitAt"]) {
    assert.ok(lines.some((line) => line.startsWith(section)), section);
  }
  for (const line of lines) assert.ok(displayWidth(line) <= 100, line);
  assert.match(out, /寫完 digest/);
  assert.match(out, /run-bbbb .*unknown/);
  assert.match(out, /expires 2099-01-01/);
  assert.doesNotMatch(out, /done-1|cancel-1/);
});

test("digest prints the remaining count and a command that lists the rest of an over-budget group", (t) => {
  const task = fullTask(t);
  const { lines } = digest(task);
  const more = lines.find((line) => /\+\d+ more:/.test(line));
  assert.ok(more, lines.join("\n"));
  const rest = Number(more.match(/\+(\d+) more/)[1]);
  const shown = lines.slice(lines.findIndex((line) => line.startsWith("## queued")) + 1).findIndex((line) => line.includes("more:"));
  assert.equal(shown + rest, 30);
  const full = digest(task, ["--section", "queued"]);
  assert.equal(full.status, 0);
  assert.equal(full.lines.filter((line) => line.startsWith("  q-")).length, 30);
});

test("digest rejects an unknown section name", (t) => {
  const task = fullTask(t);
  const bad = cli(task, ["digest", "--section", "nope"]);
  assert.equal(bad.status, 1);
  assert.equal(bad.json.code, "INVALID_COMMAND");
});

test("digest on a reduced state prints only the item sections", (t) => {
  const task = makeTask(t, { upgraded: false, leaves: ["a", "b", "c"] });
  assert.equal(cli(task, ["item", "start", "--id", "a", "--next", "核心路徑"]).status, 0);
  const { status, lines, out } = digest(task);
  assert.equal(status, 0, out);
  assert.equal(lines[0], "open leaves: 3");
  assert.deepEqual(lines.filter((line) => line.startsWith("## ")), ["## doing (1)", "## queued (2)"]);
  assert.doesNotMatch(out, /lines|runs|questions|authorisations/);
});

test("digest 補收未提交的 durable 結果，與正式 read 一致", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
  assert.throws(() => executeTaskCommand(task.root, "run submit", {
    commandId: "durable-submit", expectedRevision: task.state().revision,
    actor: { host: "local", id: "task-cli" },
    data: { id: "r1", outcome: "success", evidence: [], review: { reviewer: "Morgan", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" } },
  }, { fault(point, file) { if (point === "beforeRename" && file.endsWith("task-state.json")) throw new Error("模擬中斷"); } }), /模擬中斷/);
  assert.equal(task.state().runs[0].status, "running");
  const result = digest(task);
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /## review/);
  assert.doesNotMatch(result.out, /## runs not finished/);
  assert.equal(cli(task, ["read"]).json.state.runs[0].status, "completed");
});

test("digest 拒絕缺 startedAt 的 full state，不印摘要", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  patch(task, (state) => { delete state.runs[0].startedAt; });
  const result = digest(task);
  assert.equal(result.status, 1, result.out);
  assert.equal(JSON.parse(result.out).code, "INVALID_STATE");
  assert.doesNotMatch(result.out, /open leaves/);
});

test("digest 回報 durable 補收失敗，不印摘要", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  fs.writeFileSync(path.join(task.root, "runs/r1/result.json"), "{}");
  const result = digest(task);
  assert.equal(result.status, 2, result.out);
  assert.doesNotMatch(result.out, /open leaves/);
});

test("digest 長路徑與空白引號路徑的提示每列不超過 100 格，複製可執行", (t) => {
  for (const name of ["my task's folder", `${"很長路徑".repeat(20)} task's folder`]) {
    const task = makeTask(t, { leaves: Array.from({ length: 60 }, (_, i) => `q-${i}`) });
    const root = path.join(task.home, name);
    fs.renameSync(task.root, root);
    task.root = root;
    const { status, lines, out } = digest(task);
    assert.equal(status, 0, out);
    assert.ok(lines.length <= 45, out);
    for (const line of lines) assert.ok(displayWidth(line) <= 100, line);
    const index = lines.findIndex((line) => line.includes("more:"));
    assert.ok(index >= 0, out);
    const rest = Number(lines[index].match(/\+(\d+) more/)[1]);
    let command = lines[index].split("more:")[1].trim();
    if (!command) command = lines[index + 1];
    let next = index + (lines[index].endsWith("more:") ? 2 : 1);
    while (command.endsWith("\\")) command += `\n${lines[next++]}`;
    const bin = path.join(task.home, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "console.mjs"), `#!/bin/sh\nexec '${process.execPath}' '${consoleScript}' "$@"\n`, { mode: 0o755 });
    const run = spawnSync("/bin/sh", ["-c", command], { env: { ...task.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8", timeout: 30000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(run.stdout.split("\n").filter((line) => line.startsWith("  q-")).length, 60);
    assert.equal(lines.slice(3, index).length + rest, 60);
  }
});

test("digest 重開後仍列未核對歷史報告，已驗收且核對者隱藏", (t) => {
  const task = makeTask(t);
  for (const id of ["leaf-a", "leaf-b"]) {
    assert.equal(cli(task, ["report", "submit", "--item", id, "--evidence", "結果", "--reviewer", "Morgan"]).status, 0);
    const report = task.state().reports.find((entry) => entry.itemId === id);
    assert.equal(cli(task, ["report", "accept", "--id", report.id, "--by", "Morgan"]).status, 0);
    if (id === "leaf-b") assert.equal(cli(task, ["report", "ack", "--id", report.id]).status, 0);
    assert.equal(cli(task, ["item", "reopen", "--id", id, "--reason", "重做"]).status, 0);
  }
  const result = digest(task, ["--section", "reports"]);
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /leaf-a.*history.*not acked/);
  assert.doesNotMatch(result.out, /leaf-b/);
});

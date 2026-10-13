import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTask, cli, consoleScript } from "./fixtures/task-cli.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";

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
  for (const line of lines.filter((entry) => !entry.includes("console.mjs task digest"))) assert.ok(displayWidth(line) <= 100, line);
  assert.match(out, /寫完 digest/);
  assert.match(out, /run-bbbb .*unknown/);
  assert.match(out, /expires 2099-01-01/);
  assert.doesNotMatch(out, /done-1|cancel-1/);
});

test("digest prints the remaining count and a command that lists the rest of an over-budget group", (t) => {
  const task = fullTask(t);
  const { lines } = digest(task);
  const more = lines.find((line) => /\+\d+ more: .*--section queued/.test(line));
  assert.ok(more, lines.join("\n"));
  const rest = Number(more.match(/\+(\d+) more/)[1]);
  const shown = lines.slice(lines.findIndex((line) => line.startsWith("## queued")) + 1).findIndex((line) => line.includes("more:"));
  assert.equal(shown + rest, 30);
  const command = more.split("more: ")[1];
  const full = digest(task, ["--section", "queued"]);
  assert.equal(full.status, 0);
  assert.equal(command, `console.mjs task digest --dir ${task.root} --section queued`);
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

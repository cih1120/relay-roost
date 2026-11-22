import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, cli, consoleScript } from "./fixtures/task-cli.mjs";
import { TASK_HELP } from "../skills/worktree-console/scripts/task-help.mjs";
import { FORK_COMMANDS } from "../skills/worktree-console/scripts/task-fork-commands.mjs";
import { DIGEST_COMMANDS } from "../skills/worktree-console/scripts/task-digest.mjs";
import { RECONCILE_COMMANDS } from "../skills/worktree-console/scripts/task-reconcile.mjs";
import { OUTWARD_COMMANDS } from "../skills/worktree-console/scripts/task-outward.mjs";

const store = fileURLToPath(new URL("../skills/worktree-console/scripts/task-store.mjs", import.meta.url));

test("task --help and task help work without a bound task and list every operation", (t) => {
  const task = makeTask(t);
  for (const args of [["task", "--help"], ["task", "help"], ["task", "item", "add", "-h"]]) {
    const run = spawnSync(process.execPath, [consoleScript, ...args], { encoding: "utf8", env: { ...task.env, WORKTREE_CONSOLE_TASKS_DIR: path.join(task.home, "none") } });
    assert.equal(run.status, 0, args.join(" ") + run.stdout + run.stderr);
    assert.equal(run.stdout.trim(), TASK_HELP.trim());
  }
  const core = ["read", "validate", "item add", "item update", "item start", "item move", "item cancel", "item reopen", "report submit", "report ack", "report accept", "report reject", "run start", "run submit", "run launch", "question answer", "decision record", "claim reconcile"];
  for (const op of [...core, ...FORK_COMMANDS, ...Object.keys(DIGEST_COMMANDS), ...Object.keys(RECONCILE_COMMANDS), ...Object.keys(OUTWARD_COMMANDS)]) assert.ok(TASK_HELP.includes(op), op);
  for (const command of ["commander-say --text status|continue", "commander-recommend --id"]) assert.ok(TASK_HELP.includes(command), command);
});

// Holds the task's transaction lock from another live process for `ms`, and resolves once it holds it.
function holdLock(root, ms) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { withTaskLock } from ${JSON.stringify(store)}; withTaskLock(${JSON.stringify(root)}, () => { process.stdout.write("held\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms}); });`]);
  return new Promise((resolve, reject) => { child.stdout.on("data", () => resolve(child)); child.on("error", reject); child.on("exit", (code) => reject(new Error(`holder exited ${code}`))); });
}
const add = (task, id, env = {}) => spawnSync(process.execPath, [consoleScript, "task", "item", "add", "--title", id, "--id", id, "--group", "--dir", task.root], { encoding: "utf8", env: { ...task.env, ...env } });

test("a command waiting on a live transaction retries and goes through once it is released", async (t) => {
  const task = makeTask(t);
  const holder = await holdLock(task.root, 400);
  const run = add(task, "after-wait", { TASK_LOCK_RETRY_MS: "300" });
  holder.kill();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.ok(task.state().items.some((item) => item.id === "after-wait"));
});

test("a live transaction held past the retries still fails LOCKED", async (t) => {
  const task = makeTask(t);
  const holder = await holdLock(task.root, 5000);
  try {
    const run = add(task, "never", { TASK_LOCK_RETRY_MS: "100" });
    assert.equal(run.status, 1);
    assert.equal(JSON.parse(run.stdout.trim().split("\n").at(-1)).code, "LOCKED");
  } finally { holder.kill(); }
});

test("a lock of unknown identity is refused at once, never retried", (t) => {
  const task = makeTask(t);
  fs.mkdirSync(path.join(task.root, ".console"), { recursive: true });
  fs.writeFileSync(path.join(task.root, ".console", "transaction.lock"), "{}");
  const started = Date.now();
  const run = add(task, "never", { TASK_LOCK_RETRY_MS: "2000" });
  assert.equal(JSON.parse(run.stdout.trim().split("\n").at(-1)).code, "LOCKED");
  assert.ok(Date.now() - started < 1500, "no retry wait");
});

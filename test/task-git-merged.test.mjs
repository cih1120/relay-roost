import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";

const leafOf = (state) => state.items.find((item) => item.id === "leaf");
const actor = { host: "synthetic", id: "測試執行者" };
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const review = () => ({ reviewer: "使用者", revisitAt: new Date(Date.now() + 86400000).toISOString(), nextAction: "請核對結果" });

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-git-merged-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = new Date().toISOString();
  const state = { schemaVersion: 1, taskId: "synthetic-git", revision: 0, title: "合併驗收任務", timezone: "Asia/Taipei", createdAt: now, updatedAt: now, items: [], questions: [], decisions: [], authorizations: [], lines: [], runs: [], reports: [], claims: [], events: [] };
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(state));
  let serial = 0;
  const cmd = (command, data) => executeTaskCommand(root, command, { commandId: `command-${++serial}`, expectedRevision: readTask(root).revision, actor, data });
  cmd("item add", { id: "group", kind: "group", title: "合併大項", order: 0, nextAction: "完成小項", sourceRef: "spec.md" });
  const leaf = (policy) => cmd("item add", { id: "leaf", kind: "leaf", parentId: "group", title: "合併進 integ", order: 0, nextAction: "合併到 integ", sourceRef: "spec.md", completionPolicy: policy });
  const submit = (id, evidence = [], extra = {}) => cmd("report submit", { id, itemId: "leaf", outcome: "success", evidence, ...extra });
  return { root, cmd, leaf, submit };
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, timeout: 30000 });
  assert.equal(result.status, 0, `git ${args.join(" ")}：${result.stderr}`);
  return result.stdout.trim();
}

// A repository with an integ branch and an unmerged feature commit; the tests merge it themselves.
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-git-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-b", "main");
  fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  git(dir, "branch", "integ");
  git(dir, "checkout", "-b", "feature", "main");
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "feature");
  const feature = git(dir, "rev-parse", "HEAD");
  return { dir, base, feature };
}
const mergeIntoInteg = (r) => { git(r.dir, "checkout", "integ"); git(r.dir, "merge", "--no-ff", "feature", "-m", "merge feature"); };
const squashIntoInteg = (r) => { git(r.dir, "checkout", "integ"); git(r.dir, "merge", "--squash", "feature"); git(r.dir, "commit", "-m", "squash feature"); return git(r.dir, "rev-parse", "HEAD"); };
const policy = (r, extra = {}) => [{ criterion: "feature 已進 integ", target: `${r.dir}#integ`, evidenceType: "report", verifier: "git-merged", expectedCommit: r.feature, ...extra }];

test("an unmerged commit is refused and the item is blocked", (t) => {
  const task = setup(t);
  const r = repo(t);
  task.leaf(policy(r));
  task.submit("r1");
  const state = readTask(task.root, validateTaskState);
  assert.equal(leafOf(state).status, "blocked");
  assert.deepEqual(state.reports[0].unmetCriteria, ["feature 已進 integ"]);
  assert.equal(leafOf(state).nextAction, "補足報告中的完成條件");
});

test("a merged commit completes the item", (t) => {
  const task = setup(t);
  const r = repo(t);
  mergeIntoInteg(r);
  task.leaf(policy(r));
  const result = task.submit("r1");
  const state = readTask(task.root, validateTaskState);
  assert.equal(result.result.status, "done");
  assert.equal(leafOf(state).status, "done");
  assert.equal(state.reports[0].acceptance.status, "accepted");
  assert.deepEqual(state.reports[0].unmetCriteria, []);
});

test("a squash merge completes only with the named squash commit whose patch matches", (t) => {
  const task = setup(t);
  const r = repo(t);
  const squash = squashIntoInteg(r);
  task.leaf(policy(r, { strategy: "squash" }));
  task.submit("r1", [`git:${squash}`]);
  const state = readTask(task.root, validateTaskState);
  assert.equal(leafOf(state).status, "done");
  assert.equal(state.reports[0].acceptance.status, "accepted");
});

test("a squash commit with a different patch stays unmet", (t) => {
  const task = setup(t);
  const r = repo(t);
  squashIntoInteg(r);
  fs.writeFileSync(path.join(r.dir, "unrelated.txt"), "unrelated\n");
  git(r.dir, "add", ".");
  git(r.dir, "commit", "-m", "unrelated");
  const unrelated = git(r.dir, "rev-parse", "HEAD");
  task.leaf(policy(r, { strategy: "squash" }));
  task.submit("r1", [`git:${unrelated}`]);
  const state = readTask(task.root, validateTaskState);
  assert.equal(leafOf(state).status, "blocked");
  assert.deepEqual(state.reports[0].unmetCriteria, ["feature 已進 integ"]);
});

test("accept re-checks: a branch reset after submit blocks acceptance", (t) => {
  const task = setup(t);
  const r = repo(t);
  mergeIntoInteg(r);
  task.leaf([...policy(r), { criterion: "人工確認", target: "result.txt", evidenceType: "semantic", verifier: "Morgan" }]);
  task.submit("r1", [], { review: review() });
  assert.equal(leafOf(readTask(task.root, validateTaskState)).status, "review");
  git(r.dir, "checkout", "main");
  git(r.dir, "branch", "-f", "integ", r.base);
  assert.throws(() => task.cmd("report accept", { id: "r1", by: "owner" }), { code: "UNMET_CRITERIA" });
  const state = readTask(task.root, validateTaskState);
  assert.equal(leafOf(state).status, "review");
  assert.equal(state.reports[0].acceptance.status, "pending");
});

test("a squash merge onto an integ that moved on after the fork point still completes", (t) => {
  const task = setup(t);
  const r = repo(t);
  git(r.dir, "checkout", "integ");
  fs.writeFileSync(path.join(r.dir, "other.txt"), "other\n");
  git(r.dir, "add", ".");
  git(r.dir, "commit", "-m", "other work on integ");
  const squash = squashIntoInteg(r);
  task.leaf(policy(r, { strategy: "squash" }));
  task.submit("r1", [`git:${squash}`]);
  assert.equal(leafOf(readTask(task.root, validateTaskState)).status, "done");
});

test("a named squash commit that is not on the branch stays unmet even when its patch matches", (t) => {
  const task = setup(t);
  const r = repo(t);
  git(r.dir, "checkout", "-b", "elsewhere", "main");
  git(r.dir, "merge", "--squash", "feature");
  git(r.dir, "commit", "-m", "squash feature elsewhere");
  const squash = git(r.dir, "rev-parse", "HEAD");
  task.leaf(policy(r, { strategy: "squash" }));
  task.submit("r1", [`git:${squash}`]);
  const state = readTask(task.root, validateTaskState);
  assert.equal(leafOf(state).status, "blocked");
  assert.deepEqual(state.reports[0].unmetCriteria, ["feature 已進 integ"]);
});

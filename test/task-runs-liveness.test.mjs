import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { runAlerts, runLiveness } from "../skills/worktree-console/scripts/task-runs.mjs";

const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-run-test-bin-"));
fs.writeFileSync(path.join(fakeBin, "ps"), "#!/bin/sh\nprintf 'Mon Nov 24 00:00:00 2026\\n'\n");
fs.chmodSync(path.join(fakeBin, "ps"), 0o755);
process.env.PATH = `${fakeBin}:${process.env.PATH}`;
process.on("exit", () => fs.rmSync(fakeBin, { recursive: true, force: true }));

const run = (overrides = {}) => ({ id: "r1", itemId: "leaf-a", executor: { host: "codex", id: "worker" },
  startedAt: "2026-11-24T10:00:00.000Z", status: "unknown", launch: { argv: ["runner"] }, hostIds: { pane: "pane-1" }, ...overrides });

test("run liveness classifies terminal and known live states", () => {
  const state = { runs: [], events: [] };
  assert.deepEqual(runLiveness(run({ status: "running" }), state), { state: "running", word: "外派中", lastSeenAt: null });
  assert.equal(runLiveness(run({ status: "interrupted" }), state).state, "interrupted");
  assert.equal(runLiveness(run({ status: "completed" }), state).state, "done");
  assert.equal(runLiveness(run({ status: "aborted" }), state).state, "done");
});

test("unknown run marked only by a launch it never had, or with a fresh executor event, is still 外派中", () => {
  const started = run({ launch: undefined, launchPhase: "unknown" });
  assert.deepEqual(runLiveness(started, { events: [] }), { state: "running", word: "外派中", lastSeenAt: null });
  assert.equal(runLiveness(run({ launch: undefined }), { events: [] }).state, "missing", "a session-bound run the host could not inspect stays unknown");
  const own = run({ launch: undefined, owner: { host: "codex", id: "worker" } });
  assert.equal(runLiveness(own, { events: [{ actor: { host: "codex", id: "worker" }, occurredAt: "2026-11-24T10:05:00.000Z" }] }).state, "missing", "an owner running its own work proves nothing");
  const eventTime = "2026-11-24T10:05:00.000Z";
  const state = { events: [
    { actor: { host: "codex", id: "someone-else" }, occurredAt: "2026-11-24T10:06:00.000Z" },
    { actor: { host: "codex", id: "worker" }, occurredAt: "2026-11-24T09:59:59.000Z" },
    { actor: { host: "codex", id: "worker" }, occurredAt: eventTime },
  ] };
  assert.deepEqual(runLiveness(run(), state), { state: "running", word: "外派中", lastSeenAt: Date.parse(eventTime) });
});

test("unknown launched run is gone only when supplied handles omit its pane", () => {
  const current = run();
  assert.equal(runLiveness(current, { events: [] }, { liveHandles: new Set() }).state, "gone");
  assert.equal(runLiveness(current, { events: [] }, { liveHandles: ["pane-1"] }).state, "missing");
  assert.deepEqual(runAlerts({ items: [{ id: "leaf-a", title: "工作" }], events: [], runs: [current] }), [
    { id: "r1", itemId: "leaf-a", title: "工作", status: "unknown", nextAction: undefined, owner: undefined, hostIds: { pane: "pane-1" } },
  ]);
  const activeWithoutLaunch = run({ id: "r2", launch: undefined, launchPhase: "unknown" });
  assert.equal(runAlerts({ items: [], events: [], runs: [activeWithoutLaunch] }).length, 0);
});

test("run launch refuses a run without runner instructions without changing state", (t) => {
  const task = makeTask(t);
  const started = cli(task, ["run", "start", "--item", "leaf-a", "--id", "no-launch"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const before = task.state();
  const refused = cli(task, ["run", "launch", "--id", "no-launch"]);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.equal(refused.json.code, "LAUNCH_REQUIRED");
  assert.equal(refused.json.message, "這個外派開始時沒有帶 runner 指令，不需要 run launch；worker 交件用 run submit。狀態沒有改。");
  assert.deepEqual(task.state(), before);
});

test("沒記分頁的外派不算「無分頁」；CLI 共用身分的寫入不算外派還活著；digest 只列真的查不到的", async () => {
  assert.equal(runLiveness(run({ hostIds: {} }), { events: [] }, { liveHandles: new Set(["other"]) }).state, "missing");
  const cliRun = run({ executor: { host: "local", id: "task-cli" } });
  assert.equal(runLiveness(cliRun, { events: [{ actor: { host: "local", id: "task-cli" }, occurredAt: "2026-11-24T11:00:00.000Z" }] }).state, "missing");
  const { renderDigest } = await import("../skills/worktree-console/scripts/task-digest.mjs");
  const state = { title: "t", revision: 1, createdAt: "2026-11-24T00:00:00.000Z", items: [{ id: "leaf-a", kind: "leaf", title: "工作", status: "doing", order: 0, nextAction: "x" }],
    events: [], reports: [], questions: [], lines: [], claims: [],
    runs: [run({ id: "alive", launch: undefined, launchPhase: "unknown", nextAction: "看外派分頁還在不在" }), run({ id: "lost-1", nextAction: "看外派分頁還在不在" })] };
  const digest = renderDigest(state, { dir: "/t", now: Date.parse("2026-11-24T12:00:00Z") });
  const alerts = digest.split("## ")[1];
  assert.match(alerts, /lost-1 \[要處理\]/);
  assert.doesNotMatch(alerts, /alive/);
});

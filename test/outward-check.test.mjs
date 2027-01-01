import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";
import { bindTask } from "../skills/worktree-console/scripts/task-home.mjs";

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "outward-check.mjs");
const PANE = "w1:p1";
const idFor = (session, toolUseId) => createHash("sha256").update(`${session}${toolUseId}`).digest("hex").slice(0, 12);

// A fork task, a registered commander pane bound to it, and the switch on unless a test says otherwise.
function commander(t, { enabled = true } = {}) {
  const task = makeTask(t);
  const env = { ...task.env, HERDR_PANE_ID: PANE, HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", CLAUDE_CODE_SESSION_ID: "",
    COMMANDER_REGISTRY_DIR: path.join(task.home, "registry"), COMMANDER_RECEIPTS_DIR: path.join(task.home, "receipts"), AUTO_HANDOFF_HOME: path.join(task.home, "handoff") };
  fs.mkdirSync(env.AUTO_HANDOFF_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.AUTO_HANDOFF_HOME, "config.json"), JSON.stringify({ outwardCheck: { enabled } }));
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify([PANE]));
  bindTask(task.root, env);
  const run = (command, input) => {
    const result = spawnSync(process.execPath, [hook, command], { input: JSON.stringify({ session_id: "s1", ...input }), env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
    assert.equal(result.status, 0, result.stderr);
    return { out: result.stdout.trim() ? JSON.parse(result.stdout) : null, stderr: result.stderr };
  };
  const ledger = () => path.join(task.root, ".console", "outward");
  const entries = () => fs.existsSync(ledger()) ? fs.readdirSync(ledger()).filter((name) => name.endsWith(".json")) : [];
  return { ...task, env, run, ledger, entries };
}

const push = (toolUseId = "toolu_1", command = "git push origin main", response = { stdout: "done" }) => ({ tool_name: "Bash", tool_use_id: toolUseId, tool_input: { command }, tool_response: response });
const hookId = idFor("s1", "toolu_1");

function transcript(t, root) {
  const file = path.join(root, "transcript.jsonl");
  const at = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(file, `${JSON.stringify({ type: "user", timestamp: at, message: { role: "user", content: [{ type: "text", text: "把 feature 推上去" }] } })}\n`);
  return file;
}

test("a successful push is recorded only when enabled", (t) => {
  const on = commander(t);
  on.run("post-tool-use", push());
  assert.deepEqual(on.entries(), [`${hookId}.json`]);
  const entry = JSON.parse(fs.readFileSync(path.join(on.ledger(), `${hookId}.json`), "utf8"));
  assert.deepEqual([entry.id, entry.command, entry.session, entry.settled], [hookId, "git push origin main", "s1", null]);
  const listed = cli(on, ["outward", "list"]);
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  assert.deepEqual(listed.json.actions.map((action) => action.id), [hookId]);

  const off = commander(t, { enabled: false });
  off.run("post-tool-use", push());
  assert.deepEqual(off.entries(), []);
});

test("a failed push or --dry-run records nothing", (t) => {
  const task = commander(t);
  task.run("post-tool-use", push("toolu_failed", "git push origin main", { is_error: true }));
  task.run("post-tool-use", push("toolu_error", "git push origin main", { error: "rejected" }));
  task.run("post-tool-use", push("toolu_dry", "git push --dry-run origin main"));
  task.run("post-tool-use", push("toolu_merge", "gh pr merge 12", { is_error: true }));
  assert.deepEqual(task.entries(), []);
});

test("Stop blocks once until the action is settled with an existing item", (t) => {
  const task = commander(t);
  const transcriptPath = transcript(t, task.home);
  task.run("post-tool-use", push());
  // An unrelated panel write is not a settlement.
  assert.equal(cli(task, ["question", "ask", "--text", "要不要接著部署", ...cardFlags(0)]).status, 0);
  const blocked = task.run("stop", { transcript_path: transcriptPath });
  assert.equal(blocked.out.decision, "block");
  assert.match(blocked.out.reason, new RegExp(hookId));
  assert.match(blocked.out.reason, /task outward settle/);
  assert.equal(task.run("stop", { transcript_path: transcriptPath, stop_hook_active: true }).out, null);
  const settled = cli(task, ["outward", "settle", "--id", hookId, "--item", "leaf-a"]);
  assert.equal(settled.status, 0, settled.stdout + settled.stderr);
  const entry = JSON.parse(fs.readFileSync(path.join(task.ledger(), `${hookId}.json`), "utf8"));
  assert.deepEqual(entry.settled.ref, { type: "item", id: "leaf-a" });
  assert.equal(task.run("stop", { transcript_path: transcriptPath }).out, null);
});

test("settle refuses an id that is not in the task", (t) => {
  const task = commander(t);
  task.run("post-tool-use", push());
  const item = cli(task, ["outward", "settle", "--id", hookId, "--item", "no-such-item"]);
  assert.equal(item.status, 1);
  assert.equal(item.json.code, "NOT_FOUND");
  assert.equal(JSON.parse(fs.readFileSync(path.join(task.ledger(), `${hookId}.json`), "utf8")).settled, null);
  const action = cli(task, ["outward", "settle", "--id", "0123456789ab", "--none", "不是任務項目"]);
  assert.equal(action.status, 1);
  assert.equal(action.json.code, "NOT_FOUND");
});

test("disabled means no hook output at all", (t) => {
  const task = commander(t, { enabled: false });
  const transcriptPath = transcript(t, task.home);
  task.run("post-tool-use", push());
  const stop = task.run("stop", { transcript_path: transcriptPath });
  assert.equal(stop.out, null);
  assert.deepEqual(task.entries(), []);
});

test("a background task notification is not a user prompt", async () => {
  const { lastPromptAt } = await import("../hooks/outward-check.mjs");
  const prompt = { type: "user", timestamp: "2026-11-04T01:00:00Z", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: "push 吧" } };
  const notice = { type: "user", timestamp: "2026-11-04T01:05:00Z", origin: { kind: "task-notification" }, promptSource: "system", message: { role: "user", content: "<task-notification>done</task-notification>" } };
  const peer = { type: "user", timestamp: "2026-11-04T01:06:00Z", origin: { kind: "peer" }, promptSource: "system", message: { role: "user", content: "FYI" } };
  assert.equal(lastPromptAt([prompt, notice, peer]), Date.parse(prompt.timestamp));
});

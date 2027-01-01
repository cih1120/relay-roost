#!/usr/bin/env node
// Stand-in for the herdr CLI: live state in $FAKE_HERDR_DIR/state.json, every call in calls.log, sends in sends.jsonl.
// Like the real one, pane send-text and send-keys print nothing when they succeed.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { launchTaskRun } from "../../../skills/worktree-console/scripts/task-runs.mjs";

const dir = process.env.FAKE_HERDR_DIR;
const args = process.argv.slice(2);
const cmd = args.slice(0, 2).join(" ");
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const stateFile = path.join(dir, "state.json");
const load = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
const save = (s) => {
  const temporary = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(s, null, 2));
  fs.renameSync(temporary, stateFile);
};
const screenFile = (pane) => path.join(dir, `screen-${pane.replace(/:/g, "_")}.txt`);

fs.appendFileSync(path.join(dir, "calls.log"), `${JSON.stringify(args)}\n`);

function ok(result) {
  process.stdout.write(JSON.stringify({ id: "fake", result }));
  process.exit(0);
}

function error(code) {
  process.stderr.write(JSON.stringify({ id: "fake", error: { code, message: code } }));
  process.exit(1);
}

if (process.env.FAKE_HERDR_FAIL) error("server_unavailable");
if (cmd === "api snapshot" && process.env.FAKE_HERDR_FAIL_SNAPSHOT_FLAG && fs.existsSync(process.env.FAKE_HERDR_FAIL_SNAPSHOT_FLAG)) error("server_unavailable");
const state = load();
state.seq ??= 100;
const agentOf = (target) => state.agents.find((a) => a.pane_id === target || a.name === target);

function newPane(workspace, cwd, label) {
  state.seq += 1;
  const pane = { pane_id: `${workspace}:p${state.seq}`, tab_id: `${workspace}:t${state.seq}`, workspace_id: workspace, cwd, foreground_cwd: cwd, label };
  state.panes.push(pane);
  return pane;
}

// A prompt lands in the session's transcript as a user turn followed by a finished reply, like a real quick turn.
function converse(agent, text) {
  const tdir = process.env.FAKE_HERDR_TRANSCRIPTS;
  if (!tdir || !agent.agent_session) return;
  const file = path.join(tdir, "fake-project", `${agent.agent_session.value}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ts = new Date().toISOString();
  // FAKE_HERDR_PASTE_PROMPT: a long prompt lands the way Claude Code records a paste.
  const content = process.env.FAKE_HERDR_PASTE_PROMPT ? `\n\n<pasted_content id="c63d">\n${text}\n</pasted_content id="c63d">\n` : text;
  const lines = [
    { type: "user", timestamp: ts, sessionId: agent.agent_session.value, message: { role: "user", content } },
    { type: "assistant", timestamp: ts, message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "依交棒說明：好的。" }] } },
  ];
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

// Like the real snapshot, tab labels live in tabs[]; panes carry only their tab_id.
const tabsOf = () => [...new Map(state.panes.map((p) => [p.tab_id, { tab_id: p.tab_id, workspace_id: p.workspace_id, label: p.label }])).values()];
if (cmd === "api snapshot") ok({ type: "session_snapshot", snapshot: { panes: state.panes, tabs: tabsOf(), agents: state.agents, workspaces: state.workspaces ?? [] } });
if (cmd === "pane process-info") {
  const file = path.join(dir, `process-${args[3].replace(/:/g, "_")}.json`);
  if (!fs.existsSync(file)) error("unsupported");
  ok({ type: "pane_process_info", process_info: JSON.parse(fs.readFileSync(file, "utf8")) });
}
if (cmd === "pane read") {
  const file = screenFile(args[2]);
  if (!state.panes.some((p) => p.pane_id === args[2])) error("pane_not_found");
  process.stdout.write(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "❯\n");
  process.exit(0);
}
if (cmd === "pane send-text") {
  if (process.env.FAKE_HERDR_SEND_FAIL) error("pane_not_found");
  fs.appendFileSync(path.join(dir, "sends.jsonl"), `${JSON.stringify({ via: "send-text", pane: args[2], text: args[3] })}\n`);
  if (process.env.FAKE_HERDR_RUN_SHELL === "1") {
    state.shellCommands ??= {};
    state.shellCommands[args[2]] = args[3];
    save(state);
  }
  process.exit(0);
}
if (cmd === "pane send-keys") {
  if (process.env.FAKE_HERDR_SEND_FAIL) error("pane_not_found");
  fs.appendFileSync(path.join(dir, "sends.jsonl"), `${JSON.stringify({ via: "send-keys", pane: args[2], keys: args.slice(3) })}\n`);
  const agent = agentOf(args[2]);
  if (agent && agent.agent_status === "blocked" && process.env.FAKE_HERDR_UNBLOCK) {
    agent.agent_status = "working";
    save(state);
  }
  if (process.env.FAKE_HERDR_RUN_SHELL === "1" && args[3] === "Enter" && state.shellCommands?.[args[2]]) {
    const child = spawn("/bin/sh", ["-c", state.shellCommands[args[2]]], { detached: true, stdio: "ignore" });
    state.shellPids ??= {};
    state.shellPids[args[2]] = child.pid;
    delete state.shellCommands[args[2]];
    save(state);
    child.unref();
  }
  process.exit(0);
}
if (cmd === "pane close") {
  if (process.env.FAKE_HERDR_CLOSE_RUN_REQUEST) {
    const { root, receipt } = JSON.parse(fs.readFileSync(process.env.FAKE_HERDR_CLOSE_RUN_REQUEST, "utf8"));
    await launchTaskRun(root, "run", { launch: async () => receipt, inspect: async () => receipt });
  }
  state.panes = state.panes.filter((p) => p.pane_id !== args[2]);
  state.agents = state.agents.filter((a) => a.pane_id !== args[2]);
  save(state);
  const group = state.shellPids?.[args[2]];
  if (group) {
    try { process.kill(-group, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    delete state.shellPids[args[2]];
    save(state);
  }
  ok({ type: "ok" });
}
if (cmd === "tab get") {
  const pane = state.panes.find((p) => p.tab_id === args[2]);
  if (!pane) error("not_found");
  ok({ tab: { tab_id: pane.tab_id, label: pane.label } });
}
if (cmd === "tab rename") {
  if (process.env.FAKE_HERDR_RENAME_FAIL) error("rename_failed");
  const panes = state.panes.filter((p) => p.tab_id === args[2]);
  if (!panes.length) error("not_found");
  for (const pane of panes) pane.label = args[3];
  save(state);
  ok({ tab: { tab_id: args[2], label: args[3] } });
}
if (cmd === "tab create") {
  const pane = newPane(opt("--workspace") ?? "w1", opt("--cwd"), opt("--label"));
  save(state);
  if (process.env.FAKE_HERDR_CLAIM_CREATED_TASK) {
    fs.writeFileSync(path.join(process.env.COMMANDER_REGISTRY_DIR, "claimed-new-pane.json"), JSON.stringify({
      host: "herdr", handle: pane.pane_id, task: process.env.FAKE_HERDR_CLAIM_CREATED_TASK,
      scope: { socket_path: process.env.HERDR_SOCKET_PATH, session: process.env.HERDR_SESSION },
      session_id: null, at: new Date().toISOString(),
    }));
  }
  ok({ type: "tab_created", tab: { tab_id: pane.tab_id }, root_pane: pane });
}
if (cmd === "workspace create") {
  state.seq += 1;
  const ws = `w${state.seq}`;
  (state.workspaces ??= []).push({ workspace_id: ws, label: opt("--label") });
  const pane = newPane(ws, opt("--cwd"), opt("--label"));
  save(state);
  ok({ type: "workspace_created", workspace: { workspace_id: ws }, root_pane: pane });
}
if (cmd === "agent start") {
  const pane = opt("--pane");
  if (process.env.FAKE_HERDR_START_FAIL) error("agent_not_ready");
  const p = state.panes.find((x) => x.pane_id === pane);
  const kind = opt("--kind") ?? "claude";
  const argv = args.includes("--") ? args.slice(args.indexOf("--") + 1) : [];
  const resumed = (argv[0] === "--resume" || argv[0] === "-r") && !process.env.FAKE_HERDR_RESUME_LOST ? argv[1] : null;
  const agent = { agent: kind, name: args[2], pane_id: pane, cwd: p?.cwd, agent_status: "idle", agent_session: { kind: "id", value: resumed ?? `sess-${pane.replace(/:/g, "-")}` }, argv };
  state.agents.push(agent);
  save(state);
  if (process.env.FAKE_HERDR_CLAIM_STARTED_TASK) {
    fs.writeFileSync(path.join(process.env.COMMANDER_REGISTRY_DIR, "claimed-new-pane.json"), JSON.stringify({
      host: "herdr", handle: pane, task: process.env.FAKE_HERDR_CLAIM_STARTED_TASK,
      scope: { socket_path: process.env.HERDR_SOCKET_PATH, session: process.env.HERDR_SESSION },
      session_id: agent.agent_session.value, at: new Date().toISOString(),
    }));
  }
  ok({ type: "agent_started", agent });
}
// FAKE_HERDR_STALE_SESSION keeps the old identity, the way the real server once stayed on a replaced session.
if (cmd === "pane report-agent-session") {
  const pane = args[2];
  const id = opt("--agent-session-id");
  if (!pane || !id || !opt("--source") || !opt("--agent")) error("invalid_params");
  if (!process.env.FAKE_HERDR_STALE_SESSION) {
    const agent = agentOf(pane);
    if (agent) agent.agent_session = { kind: "id", value: id };
    else state.agents.push({ agent: opt("--agent"), pane_id: pane, agent_status: "idle", agent_session: { kind: "id", value: id } });
    save(state);
  }
  ok({ type: "agent_session_reported" });
}
if (cmd === "agent wait") ok({ type: "agent_waited", agent: agentOf(args[2]) });
if (cmd === "agent get") {
  const agent = agentOf(args[2]);
  if (!agent) error("agent_not_found");
  ok({ type: "agent_info", agent });
}
if (cmd === "agent prompt") {
  const agent = agentOf(args[2]);
  if (!agent) error("agent_not_found");
  if (agent.agent_status === "blocked") error("agent_blocked");
  const text = args[3];
  // The registry as it stands when the prompt lands, so a test can tell whether a pane was bound before it read the prompt.
  const registryDir = process.env.COMMANDER_REGISTRY_DIR;
  const registryHandles = registryDir && fs.existsSync(registryDir) ? fs.readdirSync(registryDir).filter((n) => n.endsWith(".json")).map((n) => { try { return JSON.parse(fs.readFileSync(path.join(registryDir, n), "utf8")).handle; } catch { return null; } }) : [];
  fs.appendFileSync(path.join(dir, "sends.jsonl"), `${JSON.stringify({ via: "prompt", pane: agent.pane_id, text, registryHandles })}\n`);
  if (text.startsWith("/goal ")) {
    fs.writeFileSync(screenFile(agent.pane_id), process.env.FAKE_HERDR_PASTE ? "❯ [Pasted text #1 +3 lines]\n  paste again to expand\n" : "⎿ Goal set: …\n❯\n");
  } else converse(agent, text);
  if (process.env.FAKE_HERDR_ECHO_PROMPT) fs.writeFileSync(screenFile(agent.pane_id), `❯ ${text}\n收到\n${"─".repeat(40)}\n❯ \n${"─".repeat(40)}\n`);
  agent.agent_status = process.env.FAKE_HERDR_TRANSCRIPTS ? "done" : "working";
  save(state);
  ok({ type: "agent_prompted", agent });
}
error("unsupported");

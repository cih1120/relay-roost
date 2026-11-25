import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scopeName } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { handoffTask, prepareHandoff, recordHandoff, acceptHandoff } from "../skills/worktree-console/scripts/task-claims.mjs";
import { launchTaskRun, protectOwnerRuns, inspectLocalRun } from "../skills/worktree-console/scripts/task-runs.mjs";
import { beginTaskHandoff, closeTaskSource } from "../skills/worktree-console/scripts/task-handoff.mjs";
import { readTaskFolder } from "../skills/worktree-console/scripts/task-board.mjs";
import { taskBoardModel, taskBoardText } from "../skills/worktree-console/scripts/task-view.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";

const owner = { host: "herdr", id: "source-session" };
const successor = { host: "herdr", id: "next-session" };
const executor = { host: "external", id: "runner-session" };
async function waitForProcessExit(pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const observed = spawnSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
    if (observed.status === 1 || observed.status === 0 && observed.stdout.trim().startsWith("Z")) return;
    assert.equal(observed.status, 0, observed.stderr);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`背景程序 ${pid} 未結束`);
}

function setup(t, beforeCleanup = async () => {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-m2-")));
  t.after(async () => {
    await beforeCleanup();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify({ schemaVersion: 1, taskId: "task-m2", revision: 0, title: "交棒保護", timezone: "Asia/Taipei", createdAt: now, updatedAt: now, items: [], questions: [], decisions: [], authorizations: [], lines: [], runs: [], reports: [], claims: [], events: [] }));
  let serial = 0;
  const command = (name, data, actor = owner) => executeTaskCommand(root, name, { commandId: `test-${++serial}`, expectedRevision: readTask(root).revision, actor, data });
  command("item add", { id: "group", kind: "group", title: "交棒大項", order: 0, nextAction: "依各小項執行", sourceRef: "spec.md" });
  command("item add", { id: "leaf", kind: "leaf", parentId: "group", title: "驗證交棒", order: 0, nextAction: "執行工作", sourceRef: "spec.md", completionPolicy: [{ criterion: "符合規格", target: "result.txt", evidenceType: "semantic", verifier: "Morgan" }] });
  const request = { owner, role: "commander", sourceGeneration: 0, requestId: "shared-handoff", reason: "接續任務" };
  const start = (mode = "session-bound") => command("run start", { id: "run", itemId: "leaf", mode, owner, executor: mode === "independent" ? executor : owner, hostIds: { pane: "old:pane", session: owner.id, socket: "/tmp/synthetic.sock", scope: "test" } });
  return { root, command, request, start };
}
function confirmed(root, request) {
  const prepared = prepareHandoff(root, request);
  recordHandoff(root, prepared.claim.id, owner, { phase: "launched", successor });
  acceptHandoff(root, prepared.claim.id, successor);
  return prepared.claim.id;
}

// Run notices go to the task inbox for the commander's watcher; they are never typed into a pane.
const inboxTexts = (root) => { const dir = path.join(root, ".console", "inbox"); return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")).text) : []; };
const typedNotices = (host) => (fs.existsSync(path.join(host, "sends.jsonl")) ? fs.readFileSync(path.join(host, "sends.jsonl"), "utf8").trim().split("\n").map(JSON.parse) : []).filter((entry) => /執行中斷|外派查不到/.test(entry.text));

test("M2 relay 與 auto-handoff 並行只產生一個 successor", async (t) => {
  const { root, request } = setup(t);
  let launches = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const host = { async launch(claim) { launches++; assert.equal(readTask(root).claims[0].handoffRequest.id, claim.handoffRequest.id); await gate; return { successor, confirmed: true }; }, async inspect() { return null; } };
  const relay = handoffTask(root, request, host);
  const auto = await handoffTask(root, { ...request, requestId: "auto-request" }, host);
  assert.equal(auto.claim.phase, "unknown");
  release();
  const result = await relay;
  assert.equal(launches, 1);
  assert.equal(result.claim.phase, "confirmed");
  assert.deepEqual(readTask(root).claims.map((claim) => claim.successor), [successor]);
});

test("M2 不明 launch 只查原請求，不再啟動", async (t) => {
  const { root, request } = setup(t);
  let launches = 0;
  const inspected = [];
  const host = { async launch() { launches++; throw new Error("回覆遺失"); }, async inspect(claim) { inspected.push(claim.handoffRequest.id); return null; } };
  await handoffTask(root, request, host);
  await handoffTask(root, { ...request, requestId: "manual-request" }, host);
  assert.equal(launches, 1);
  assert.deepEqual(inspected, ["shared-handoff"]);
  assert.equal(readTask(root).claims[0].nextAction, "核對原交棒請求");
});

test("M2 新 owner 確認後拒絕舊 owner 改隊列", (t) => {
  const { root, command, request } = setup(t);
  confirmed(root, request);
  assert.throws(() => command("item update", { id: "leaf", changes: { nextAction: "舊指令" } }), { code: "OWNER_RETIRED" });
  command("item update", { id: "leaf", changes: { nextAction: "新指令" } }, successor);
  assert.equal(readTask(root).items.find((item) => item.id === "leaf").nextAction, "新指令");
});

test("M2 獨立 run 在 owner 換代後仍可提交 M1 報告", (t) => {
  const { root, command, request, start } = setup(t);
  start("independent");
  const durable = JSON.parse(fs.readFileSync(path.join(root, "runs/run/request.json"), "utf8"));
  assert.deepEqual(durable.owner, owner);
  assert.equal(durable.attemptId, readTask(root).items.find((item) => item.id === "leaf").attemptId);
  confirmed(root, request);
  const result = command("run submit", { id: "run", outcome: "success", evidence: [], review: { reviewer: "使用者", revisitAt: new Date(Date.now() + 60000).toISOString(), nextAction: "核對結果" } }, executor);
  assert.equal(result.result.status, "review");
  assert.equal(readTask(root).runs[0].status, "completed");
  assert.equal(readTask(root).reports[0].history, false);
});

test("M2 session-bound run 存活時保留舊 pane", async (t) => {
  const { root, start } = setup(t);
  start();
  const context = beginTaskHandoff(root, owner, "relay", {});
  let closed = false;
  const protection = await closeTaskSource(context, { inspectRun: async () => "live", notify: async () => {}, close: async () => { closed = true; } });
  assert.equal(closed, false);
  assert.equal(protection.keepPane, true);
  assert.deepEqual(protection.retained, ["run"]);
  assert.equal(protection.reason, "原 pane 仍持有未收回工作");
});

test("M2 宿主缺 pane 或 session 換代不能把存活 runner 判死", async (t) => {
  const { root, command } = setup(t);
  const socket = "/tmp/m2-inspection.sock";
  const scope = "m2-inspection";
  const original = { socket: process.env.HERDR_SOCKET_PATH, scope: process.env.HERDR_SESSION };
  process.env.HERDR_SOCKET_PATH = socket;
  process.env.HERDR_SESSION = scope;
  t.after(() => {
    if (original.socket === undefined) delete process.env.HERDR_SOCKET_PATH; else process.env.HERDR_SOCKET_PATH = original.socket;
    if (original.scope === undefined) delete process.env.HERDR_SESSION; else process.env.HERDR_SESSION = original.scope;
  });
  const processStart = spawnSync("ps", ["-p", String(process.pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).stdout.trim();
  command("run start", { id: "run", itemId: "leaf", mode: "session-bound", owner, executor: owner,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope, pid: process.pid, processStart } });
  for (const snapshot of [
    { panes: [], agents: [] },
    { panes: [{ pane_id: "old:pane" }], agents: [] },
    { panes: [{ pane_id: "old:pane" }], agents: [{ pane_id: "old:pane", agent_session: { value: "other-session" } }] },
  ]) {
    const protection = await protectOwnerRuns(root, owner, { inspectRun: (run) => inspectLocalRun(run, snapshot), notify: async () => {} });
    assert.equal(protection.keepPane, true);
    assert.equal(readTask(root).runs[0].status, "unknown");
  }
});

test("M2 relay 殺死 session-bound run 時立即通知且首屏顯示中斷", async (t) => {
  const { root, start } = setup(t);
  start();
  const notified = [];
  const protection = await protectOwnerRuns(root, owner, { inspectRun: async () => "dead", notify: async (notice) => { notified.push(notice); } });
  assert.equal(protection.keepPane, false);
  assert.deepEqual(notified, [{ runId: "run", status: "interrupted", nextAction: "核對日誌並重開工作" }]);
  const view = taskBoardModel({ folder: readTaskFolder(root) });
  assert.equal(view.runAlerts[0].status, "interrupted");
  const firstScreen = taskBoardText(view, 80).slice(0, 5).join("\n");
  assert.ok(firstScreen.includes("執行中斷"));
  assert.ok(firstScreen.includes(view.runAlerts[0].nextAction));
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /執行中斷.*核對日誌並重開工作/);
});

test("M2 重播同一交棒請求不再執行宿主操作", async (t) => {
  const { root, request } = setup(t);
  let operations = 0;
  const host = { async launch() { operations++; return { successor, confirmed: true }; }, async inspect() { operations++; throw new Error("不應呼叫"); } };
  await handoffTask(root, request, host);
  const before = readTask(root);
  const replay = await handoffTask(root, request, host);
  assert.equal(replay.replay, true);
  assert.equal(operations, 1);
  assert.deepEqual(readTask(root), before);
});

test("M2 confirmed 後中斷可恢復來源保護且不重開 successor", async (t) => {
  const { root, start, request } = setup(t);
  start();
  confirmed(root, request);
  const context = beginTaskHandoff(root, owner, request.requestId, {});
  assert.equal(context.launch, false);
  const notices = [];
  let closes = 0;
  const host = { inspectRun: async () => "dead", notify: async (notice) => notices.push(notice), close: async () => { closes++; } };
  await closeTaskSource(context, host);
  assert.equal(readTask(root).claims[0].sourceProtection.phase, "completed");
  assert.equal(readTask(root).runs[0].status, "interrupted");
  assert.equal(notices.length, 1);
  await closeTaskSource(beginTaskHandoff(root, owner, request.requestId, {}), host);
  assert.equal(closes, 1);
  assert.equal(readTask(root).claims.length, 1);
});

test("M2 異常已落盤但通知未送達時 confirmed 重播補送", async (t) => {
  const { root, start, request } = setup(t);
  start();
  confirmed(root, request);
  const context = beginTaskHandoff(root, owner, request.requestId, {});
  await closeTaskSource(context, { inspectRun: async () => "dead", notify: async () => { throw new Error("通知前中斷"); }, close: async () => {} });
  assert.equal(readTask(root).runs[0].status, "interrupted");
  const notices = [];
  await closeTaskSource(context, { inspectRun: async () => "dead", notify: async (notice) => notices.push(notice), close: async () => {} });
  assert.deepEqual(notices, [{ runId: "run", status: "interrupted", nextAction: "核對日誌並重開工作" }]);
  assert.equal(readTask(root).claims[0].sourceProtection.phase, "completed");
});

test("M2 無法核實 run 時標記 unknown、下一步並保留 pane", async (t) => {
  const { root, start } = setup(t);
  start();
  const context = beginTaskHandoff(root, owner, "relay", {});
  const protection = await closeTaskSource(context, { inspectRun: async () => { throw new Error("宿主失聯"); }, notify: async () => {}, close: async () => assert.fail("不可關閉") });
  assert.equal(protection.keepPane, true);
  assert.equal(readTask(root).runs[0].status, "unknown");
  assert.equal(readTask(root).runs[0].nextAction, "看外派分頁還在不在");
  assert.equal(taskBoardModel({ folder: readTaskFolder(root) }).runAlerts[0].status, "unknown");
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /外派查不到.*看外派分頁還在不在/);
});

test("M2 run 啟動前保存 request，不明啟動不再呼叫 launcher", async (t) => {
  const { root, command } = setup(t);
  const review = { reviewer: "Morgan", revisitAt: new Date(Date.now() + 86_400_000).toISOString(), nextAction: "核對完成證據" };
  command("run start", { id: "run", itemId: "leaf", mode: "independent", owner, executor, hostIds: { pane: "old:pane", session: owner.id, socket: "/tmp/synthetic.sock", scope: "test" }, launch: { argv: ["true"], cwd: root, report: { evidence: [], review } } });
  let launches = 0;
  const host = { async launch(run) { launches++; assert.equal(JSON.parse(fs.readFileSync(path.join(root, "runs/run/request.json"))).id, run.id); throw new Error("不明啟動"); }, async inspect(run) { assert.equal(run.id, "run"); return null; } };
  await launchTaskRun(root, "run", host);
  await launchTaskRun(root, "run", host);
  assert.equal(launches, 1);
  assert.equal(readTask(root).runs[0].status, "unknown");
});

test("M2 沒帶 runner 指令的外派拒絕 run launch，狀態不變", async (t) => {
  const { root, start } = setup(t);
  start("independent");
  const before = readTask(root);
  await assert.rejects(launchTaskRun(root, "run", { async launch() { assert.fail("不可啟動"); } }), (error) => error.code === "LAUNCH_REQUIRED");
  assert.deepEqual(readTask(root), before);
});

for (const mode of ["live", "dead", "unknown", "recovery", "dispatch-initial", "dispatch-recovery", "dispatch-unknown", "ambiguous"]) test(`M2 真正 Stop hook：${mode}`, async (t) => {
  const { root, command } = setup(t);
  const host = path.join(root, "host");
  const registry = path.join(root, "registry");
  const projects = path.join(root, "projects");
  const home = path.join(root, "handoff");
  fs.mkdirSync(host); fs.mkdirSync(registry);
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const pid = mode === "dead" ? Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout) : process.pid;
  const processStart = spawnSync("ps", ["-p", String(process.pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).stdout.trim();
  if (!mode.startsWith("dispatch-") && mode !== "ambiguous") command("run start", { id: "run", itemId: "leaf", mode: "session-bound", owner, executor: owner,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", ...(["live", "dead"].includes(mode) ? { pid, processStart } : {}) },
    // fake-herdr's pane close runs `run launch`, which only accepts runs that carry a runner.
    ...(mode === "dead" ? { launch: { argv: ["true"], cwd: root, report: { evidence: [], review: { reviewer: "Morgan", revisitAt: new Date(Date.now() + 86_400_000).toISOString(), nextAction: "核對完成證據" } } } } : {}) });
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({
    panes: [{ pane_id: "old:pane", tab_id: "old:tab", workspace_id: "w1", cwd: root, foreground_cwd: root, label: "驗收交棒" }],
    agents: [{ pane_id: "old:pane", agent: "claude", name: "source", cwd: root, agent_status: "idle", agent_session: { kind: "id", value: owner.id } }],
    workspaces: [{ workspace_id: "w1" }],
  }));
  fs.writeFileSync(path.join(registry, "source.json"), JSON.stringify({ host: "herdr", handle: "old:pane", task: root,
    scope: { socket_path: socket, session: "test" }, session_id: owner.id, at: new Date().toISOString() }));
  const transcript = path.join(root, "source.jsonl");
  fs.writeFileSync(transcript, JSON.stringify({ type: "user", uuid: "manual", entrypoint: "cli", message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } }) + "\n");
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: "old:pane", HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test",
    HERDR_BIN: fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url)), FAKE_HERDR_DIR: host,
    COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"), CLAUDE_PROJECTS_DIR: projects,
    FAKE_HERDR_TRANSCRIPTS: projects, AUTO_HANDOFF_HOME: home, WORKTREE_CONSOLE_HOME: path.join(root, "console"),
    AUTO_HANDOFF_POLL_MS: "10", AUTO_HANDOFF_DELIVER_MS: "1000", AUTO_HANDOFF_READY_MS: "1000" };
  if (mode.startsWith("dispatch-") || mode === "ambiguous") {
    const tool = path.join(root, "dispatch_runtime.py");
    fs.writeFileSync(tool, `import json, sys\nfrom pathlib import Path\ns=json.loads(Path(${JSON.stringify(path.join(root, "task-state.json"))}).read_text())\nlate=any(c.get("sourceProtection",{}).get("phase")=="closing" for c in s["claims"])\nif late and "${mode}" == "dispatch-unknown": sys.exit(2)\nprint(json.dumps([{"session_id": "${owner.id}", "state":"live", "pid":4242}] if late and "${mode}" != "ambiguous" else []))\nsys.exit(3 if late and "${mode}" != "ambiguous" else 0)\n`);
    env.AUTO_HANDOFF_DISPATCH_RUNTIME = tool;
    env.TMPDIR = root;
  }
  const stop = () => spawnSync(process.execPath, [fileURLToPath(new URL("../hooks/auto-handoff.mjs", import.meta.url)), "stop"], {
    env, encoding: "utf8", input: JSON.stringify({ session_id: owner.id, transcript_path: transcript, cwd: root }) });
  const first = stop();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).decision, "block");
  const note = path.join(home, "scopes", scopeName(root), "notes", `${owner.id}.md`);
  fs.mkdirSync(path.dirname(note), { recursive: true }); fs.writeFileSync(note, "# 交棒\n\n保留原工作。\n");
  if (mode === "recovery" || mode === "dispatch-recovery" || mode === "ambiguous") {
    const stateFile = path.join(home, "scopes", scopeName(root), "sessions", `${owner.id}.json`);
    const st = JSON.parse(fs.readFileSync(stateFile));
    st.done = mode !== "ambiguous";
    fs.writeFileSync(stateFile, JSON.stringify(st));
    const prepared = prepareHandoff(root, { owner, role: "commander", sourceGeneration: 0, requestId: `handoff:${owner.id}`,
      hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", successorPane: "next:pane" } });
    if (mode !== "ambiguous") {
    recordHandoff(root, prepared.claim.id, owner, { phase: "launched", successor });
    acceptHandoff(root, prepared.claim.id, successor);
    const state = JSON.parse(fs.readFileSync(path.join(host, "state.json")));
    state.panes.push({ pane_id: "next:pane", tab_id: "next:tab", workspace_id: "w1", cwd: root });
    state.agents.push({ pane_id: "next:pane", agent_status: "idle", agent_session: { kind: "id", value: successor.id } });
    fs.writeFileSync(path.join(host, "state.json"), JSON.stringify(state));
    }
  }
  if (mode === "dead") {
    const closeRequest = path.join(root, "close-run.json");
    const ids = await isolatedSource(t, root, { ...env, FAKE_HERDR_CLOSE_RUN_REQUEST: closeRequest,
      M2_SOURCE_STOP_INPUT: JSON.stringify({ session_id: owner.id, transcript_path: transcript, cwd: root }) });
    const start = spawnSync("ps", ["-p", String(ids.childPid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).stdout.trim();
    fs.writeFileSync(closeRequest, JSON.stringify({ root, receipt: { verified: true, hostIds: { pid: ids.childPid, processStart: start } } }));
    const state = JSON.parse(fs.readFileSync(path.join(host, "state.json")));
    state.shellPids = { "old:pane": ids.sourcePid };
    fs.writeFileSync(path.join(host, "state.json"), JSON.stringify(state));
    fs.writeFileSync(path.join(root, "close-source"), "");
    // The handoff's own completion comes first (it has its own budget); the exit waits then only measure the kill.
    const event = path.join(home, "scopes", scopeName(root), "events", `${owner.id}.json`);
    const deadline = Date.now() + 10000;
    while ((!fs.existsSync(event) || JSON.parse(fs.readFileSync(event)).status !== "done") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(JSON.parse(fs.readFileSync(event)).status, "done", fs.readFileSync(event, "utf8"));
    await waitForProcessExit(ids.sourcePid);
    await waitForProcessExit(ids.childPid);
    assert.deepEqual(typedNotices(host), []);
    assert.ok(inboxTexts(root).some((text) => /執行中斷/.test(text)));
  } else {
    const second = stop();
    assert.equal(second.status, 0, second.stderr);
    if (mode === "ambiguous") {
      assert.match(JSON.parse(second.stdout).systemMessage, /交棒結果未確認/);
      assert.match(JSON.parse(second.stdout).systemMessage, /交接旗標保留/);
      assert.match(JSON.parse(second.stdout).systemMessage, /rmdir '/);
      assert.equal(fs.existsSync(path.join(root, "claude-dispatch-running", `.handoff-${owner.id}`)), true);
      assert.equal(JSON.parse(fs.readFileSync(path.join(host, "state.json"))).panes.length, 1);
      const initialized = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
      assert.equal(initialized.status, 0, initialized.stderr);
      const flag = path.join(root, "claude-dispatch-running", `.handoff-${owner.id}`);
      fs.rmdirSync(flag);
      const goal = path.join(root, "goal.txt");
      fs.mkdirSync(env.COMMANDER_RECEIPTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(env.COMMANDER_RECEIPTS_DIR, "interview.handed-off"),
        `handoff-receipt doc=${JSON.stringify(path.join(root, "lines", "interview", "handoff.md"))} worktree=${JSON.stringify(root)} gen=1\n`);
      fs.writeFileSync(goal, "/goal 接續任務");
      const interview = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)),
        "handoff", "--path", root, "--from", "old:pane", "--file", goal], { env, encoding: "utf8" });
      assert.equal(interview.status, 1, interview.stderr);
      assert.match(interview.stdout, /原交棒結果未確認/);
      assert.match(interview.stdout, /rmdir '/);
      assert.equal(fs.existsSync(flag), true);
      assert.equal(JSON.parse(fs.readFileSync(path.join(host, "state.json"))).panes.length, 1);
      return;
    }
    assert.match(JSON.parse(second.stdout).systemMessage, /保留舊分頁/);
  }
  const state = readTask(root);
  if (mode.startsWith("dispatch-")) {
    assert.equal(state.claims[0].phase, "confirmed");
    assert.equal(state.claims[0].sourceProtection.dispatchBlocked, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(host, "state.json"))).panes.some(p => p.pane_id === "old:pane"), true);
    assert.equal(fs.existsSync(path.join(root, "claude-dispatch-running", `.handoff-${owner.id}`)), true);
    return;
  }
  assert.equal(state.claims[0].phase, "confirmed");
  assert.equal(state.runs[0].status, { live: "running", dead: "interrupted", unknown: "unknown", recovery: "unknown" }[mode]);
  const hostState = JSON.parse(fs.readFileSync(path.join(host, "state.json")));
  assert.equal(hostState.panes.some((pane) => pane.pane_id === "old:pane"), mode !== "dead");
  assert.equal(hostState.agents.length, mode === "dead" ? 1 : 2);
  if (mode !== "live") {
    const view = taskBoardModel({ folder: readTaskFolder(root) });
    assert.equal(view.runAlerts[0].status, state.runs[0].status);
    assert.match(taskBoardText(view, 80).join("\n"), mode === "dead" ? /執行中斷/ : /外派查不到/);
  }
  const event = JSON.parse(fs.readFileSync(path.join(home, "scopes", scopeName(root), "events", `${owner.id}.json`)));
  assert.equal(event.oldPaneKept, mode !== "dead");
  assert.deepEqual(event.retainedRuns, mode === "dead" ? [] : ["run"]);
  if (mode === "recovery") {
    const calls = fs.readFileSync(path.join(host, "calls.log"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(calls.some((call) => call[0] === "tab" && call[1] === "create" || call[0] === "agent" && call[1] === "start"), false);
    assert.equal(state.claims[0].sourceProtection.phase, "retained");
  }
});

for (const explicit of [false, true]) test(`M2 CLI dispatch ${explicit ? "明確" : "省略"}目錄的獨立 runner 重播啟動在交付前與舊 pane 關閉後維持同一工作`, async (t) => {
  let runnerPid;
  let shellPid;
  const { root, request } = setup(t, async () => {
    if (!shellPid) return;
    try { process.kill(-shellPid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    if (runnerPid) await waitForProcessExit(runnerPid);
    await waitForProcessExit(shellPid);
  });
  const host = path.join(root, "host");
  fs.mkdirSync(host);
  const fake = fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url));
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({
    panes: [{ pane_id: "old:pane", tab_id: "old:tab", workspace_id: "w1", cwd: root, foreground_cwd: root }],
    agents: [{ pane_id: "old:pane", agent: "claude", name: "source", cwd: root, agent_status: "idle", agent_session: { kind: "id", value: owner.id } }],
    workspaces: [{ workspace_id: "w1" }],
  }));
  const gate = path.join(root, "deliver");
  const startFile = path.join(root, "launch.json");
  fs.writeFileSync(startFile, JSON.stringify({ commandId: "dispatch-start", expectedRevision: readTask(root).revision, actor: owner, data: {
    id: "dispatch", itemId: "leaf", owner, executor, mode: "independent",
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test" },
    launch: { cwd: root, argv: [process.execPath, "-e", `const fs=require('node:fs'); const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(gate)})){clearInterval(timer);fs.writeFileSync(${JSON.stringify(path.join(root, "result.txt"))},'交付結果');process.exit(0)}},20);setTimeout(()=>process.exit(1),10000);`],
      report: { evidence: ["result.txt"], review: { reviewer: "使用者", revisitAt: new Date(Date.now() + 60000).toISOString(), nextAction: "核對結果" } } },
  } }));
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: "old:pane", HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test", HERDR_BIN: fake,
    FAKE_HERDR_DIR: host, FAKE_HERDR_RUN_SHELL: "1", WORKTREE_CONSOLE_HOME: path.join(root, "console"), COMMANDER_REGISTRY_DIR: path.join(root, "registry") };
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "fork-task-mode.json"), JSON.stringify({ enabled: true, task: root }));
  if (!explicit) {
    const bound = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)), "task-bind", root], { env, encoding: "utf8" });
    assert.equal(bound.status, 0, bound.stdout + bound.stderr);
  }
  const started = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)), "task", "run", "start", ...(explicit ? [`--dir=${root}`] : []), `--file=${startFile}`], { env, encoding: "utf8" });
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const launch = JSON.parse(started.stdout).launch;
  shellPid = JSON.parse(fs.readFileSync(path.join(host, "state.json"))).shellPids[launch.hostIds.pane];
  assert.equal(launch.launchPhase, "launched");
  runnerPid = launch.hostIds.pid;
  assert.ok(Number.isInteger(runnerPid));
  assert.notEqual(launch.hostIds.pane, "old:pane");
  const replayFile = path.join(root, "replay.json");
  fs.writeFileSync(replayFile, JSON.stringify({ data: { id: "dispatch" } }));
  const replayLaunch = (paneCount) => {
    const replay = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)),
      "task", "run", "launch", ...(explicit ? [`--dir=${root}`] : []), `--file=${replayFile}`], { env, encoding: "utf8" });
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    const run = JSON.parse(replay.stdout).result;
    assert.equal(run.status, "running");
    assert.equal(run.hostIds.pid, runnerPid);
    assert.equal(run.hostIds.pane, launch.hostIds.pane);
    assert.equal(JSON.parse(fs.readFileSync(path.join(host, "state.json"))).panes.length, paneCount);
    const calls = fs.readFileSync(path.join(host, "calls.log"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(calls.filter((call) => call[0] === "tab" && call[1] === "create").length, 1);
  };
  replayLaunch(2);
  confirmed(root, request);
  const closed = spawnSync(fake, ["pane", "close", "old:pane"], { env, encoding: "utf8" });
  assert.equal(closed.status, 0, closed.stderr);
  replayLaunch(1);
  fs.writeFileSync(gate, "");
  const deadline = Date.now() + 5000;
  while (readTask(root).runs[0].status !== "completed" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  await waitForProcessExit(runnerPid);
  await waitForProcessExit(shellPid);
  runnerPid = undefined;
  shellPid = undefined;
  const state = readTask(root);
  assert.equal(state.runs[0].status, "completed");
  assert.equal(state.reports[0].history, false);
  assert.equal(state.items.find((item) => item.id === "leaf").status, "review");
  assert.equal(fs.readFileSync(path.join(root, "result.txt"), "utf8"), "交付結果");
  assert.equal(JSON.parse(fs.readFileSync(path.join(host, "state.json"))).panes.length, 1);
});

async function isolatedSource(t, root, env) {
  const log = fs.openSync(path.join(root, "source.log"), "w");
  const source = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/worktree-console/m2-source.mjs", import.meta.url)), root, String(process.pid)], { env, detached: true, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  source.unref();
  const ready = path.join(root, "source-ready.json");
  // Registered before any wait or assertion so pass, fail and a missed readiness all reach it. The group is killed even when its
  // leader is already gone, because a leader that died alone leaves the child running; macOS answers EPERM when only zombies remain.
  t.after(async () => {
    try { process.kill(-source.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH" && error.code !== "EPERM") throw error; }
    const childPid = fs.existsSync(ready) ? JSON.parse(fs.readFileSync(ready)).childPid : null;
    if (childPid) try { process.kill(childPid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    await waitForProcessExit(source.pid);
    if (childPid) await waitForProcessExit(childPid);
  });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(fs.existsSync(ready), "來源程序須啟動 child");
  return JSON.parse(fs.readFileSync(ready));
}

test("M2 來源程序在測試程序消失後自行結束，不留下 detached 程序", async (t) => {
  const { root } = setup(t);
  const parent = spawn(process.execPath, ["-e", "setTimeout(() => {}, 100)"], { stdio: "ignore" });
  const exited = new Promise((resolve) => parent.once("exit", resolve));
  const source = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/worktree-console/m2-source.mjs", import.meta.url)), root, String(parent.pid)], { env: process.env, detached: true, stdio: "ignore" });
  source.unref();
  t.after(() => { try { process.kill(-source.pid, "SIGKILL"); } catch {} });
  await exited;
  await waitForProcessExit(source.pid);
  const ready = path.join(root, "source-ready.json");
  if (fs.existsSync(ready)) await waitForProcessExit(JSON.parse(fs.readFileSync(ready)).childPid);
});

test("M2 fake pane close 確實終止來源程序群組與 child", async (t) => {
  const { root } = setup(t);
  const host = path.join(root, "host");
  fs.mkdirSync(host);
  const env = { ...process.env, FAKE_HERDR_DIR: host };
  const ids = await isolatedSource(t, root, env);
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({ panes: [{ pane_id: "old:pane" }], agents: [], shellPids: { "old:pane": ids.sourcePid } }));
  const closed = spawnSync(fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url)), ["pane", "close", "old:pane"], { env, encoding: "utf8" });
  assert.equal(closed.status, 0, closed.stderr);
  await waitForProcessExit(ids.sourcePid);
  await waitForProcessExit(ids.childPid);
});

for (const mode of ["death", "rebind"]) test(mode === "death" ? "M2 關 pane 殺死來源 hook 與 child 後由存活端保存並通知" : "M2 外部保護拒絕關閉已改綁其他任務的同 session pane", async (t) => {
  const { root, request, command } = setup(t);
  const host = path.join(root, "host");
  const registry = path.join(root, "registry");
  fs.mkdirSync(host); fs.mkdirSync(registry);
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const fake = fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url));
  const closeRequest = path.join(root, "close-run.json");
  const otherTask = path.join(root, "other-task");
  if (mode === "rebind") fs.mkdirSync(otherTask);
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: "old:pane", HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test",
    HERDR_BIN: fake, FAKE_HERDR_DIR: host, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"),
    ...(mode === "death" ? { FAKE_HERDR_CLOSE_RUN_REQUEST: closeRequest } : {}) };
  const ids = await isolatedSource(t, root, env);
  const processStart = spawnSync("ps", ["-p", String(ids.childPid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).stdout.trim();
  // The launch receipt arrives after the close preflight, while the child is still alive.
  const exitedPid = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  command("run start", { id: "run", itemId: "leaf", mode: "session-bound", owner, executor: owner,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", pid: exitedPid, processStart }, launch: { argv: ["true"], cwd: root, report: { evidence: [], review: { reviewer: "Morgan", revisitAt: new Date(Date.now() + 86_400_000).toISOString(), nextAction: "核對完成證據" } } } });
  const prepared = prepareHandoff(root, { ...request, hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", successorPane: "next:pane" } });
  recordHandoff(root, prepared.claim.id, owner, { phase: "launched", successor });
  acceptHandoff(root, prepared.claim.id, successor);
  fs.writeFileSync(closeRequest, JSON.stringify({ root, receipt: { verified: true,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", pid: ids.childPid, processStart } } }));
  // rebind: the same session's pane was bound to another task by the time the source worker would close it.
  fs.writeFileSync(path.join(registry, "source.json"), JSON.stringify({ host: "herdr", handle: "old:pane", task: mode === "rebind" ? otherTask : root,
    scope: { socket_path: socket, session: "test" }, session_id: owner.id, at: new Date().toISOString() }));
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({
    panes: ["old:pane", "next:pane"].map((pane_id) => ({ pane_id, cwd: root, tab_id: pane_id, workspace_id: "w1" })),
    agents: [{ pane_id: "old:pane", agent_session: { kind: "id", value: owner.id } }, { pane_id: "next:pane", agent_session: { kind: "id", value: successor.id }, agent_status: "idle" }],
    shellPids: { "old:pane": ids.sourcePid },
  }));
  fs.writeFileSync(path.join(root, "close-source"), "");
  try { await waitForProcessExit(ids.sourcePid); }
  catch (error) { assert.fail(`${error.message}\n${fs.readFileSync(path.join(root, "source.log"), "utf8")}\n${fs.readFileSync(path.join(host, "calls.log"), "utf8")}`); }
  if (mode === "rebind") {
    const state = JSON.parse(fs.readFileSync(path.join(host, "state.json")));
    assert.equal(state.panes.some((pane) => pane.pane_id === "old:pane"), true);
    assert.equal(spawnSync("ps", ["-p", String(ids.childPid), "-o", "stat="], { encoding: "utf8" }).status, 0);
    assert.equal(readTask(root).claims[0].sourceProtection.phase, "closing");
    return;
  }
  try { await waitForProcessExit(ids.childPid); }
  catch (error) { assert.fail(`${error.message}\n${fs.readFileSync(path.join(root, "source.log"), "utf8")}`); }
  const deadline = Date.now() + 10000;
  while (readTask(root).claims[0].sourceProtection?.phase !== "completed" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(readTask(root).claims[0].sourceProtection?.phase, "completed");
  assert.equal(readTask(root).runs[0].status, "interrupted");
  assert.equal(taskBoardModel({ folder: readTaskFolder(root) }).runAlerts[0].status, "interrupted");
  assert.deepEqual(typedNotices(host), []);
  assert.ok(inboxTexts(root).some((text) => /執行中斷.*\n下一步：核對日誌並重開工作/.test(text)));
});

for (const phase of ["closing", "notifying", "source-notifying", "completed"]) test(phase === "completed" ? "M2 通知失敗後 CLI 補收結果與驗收，恢復交棒不再通知" : `M2 產品入口恢復原 claim：${phase}，普通 Stop 不重送失敗通知`, async (t) => {
  const { root, command } = setup(t);
  const host = path.join(root, "host");
  const registry = path.join(root, "registry");
  fs.mkdirSync(host); fs.mkdirSync(registry);
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const sourcePresent = phase === "source-notifying";
  const actor = sourcePresent ? owner : successor;
  const pane = sourcePresent ? "old:pane" : "next:pane";
  const deadPid = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  command("run start", { id: "run", itemId: "leaf", mode: "session-bound", owner, executor: owner,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", pid: deadPid, processStart: "已退出" } });
  const prepared = prepareHandoff(root, { owner, role: "commander", sourceGeneration: 0, requestId: `handoff:${owner.id}`,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", successorPane: "next:pane" } });
  recordHandoff(root, prepared.claim.id, owner, { phase: "launched", successor });
  acceptHandoff(root, prepared.claim.id, successor);
  const state = readTask(root);
  state.claims[0].sourceProtection = { phase: phase === "closing" ? "closing" : "notifying" };
  if (phase === "closing") state.claims[0].sourceWorker = { pid: deadPid, stamp: "已退出" };
  if (phase !== "closing") {
    state.runs[0].status = "interrupted";
    state.runs[0].nextAction = "核對日誌並重開工作";
    state.runs[0].pendingNotice = { runId: "run", status: "interrupted", nextAction: "核對日誌並重開工作" };
  }
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(state));
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({
    panes: (sourcePresent ? ["old:pane", "next:pane"] : ["next:pane"]).map((pane_id) => ({ pane_id, tab_id: pane_id, cwd: root, foreground_cwd: root, workspace_id: "w1" })),
    agents: (sourcePresent ? [owner, successor] : [successor]).map((identity) => ({ pane_id: identity.id === owner.id ? "old:pane" : "next:pane", agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: identity.id } })),
  }));
  fs.writeFileSync(path.join(registry, "actor.json"), JSON.stringify({ host: "herdr", handle: pane, task: root,
    scope: { socket_path: socket, session: "test" }, session_id: actor.id, at: new Date().toISOString() }));
  const home = path.join(root, "handoff");
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: pane, HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test",
    HERDR_BIN: fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url)), FAKE_HERDR_DIR: host,
    COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"), AUTO_HANDOFF_HOME: home,
    WORKTREE_CONSOLE_HOME: path.join(root, "console") };
  const goal = path.join(root, "goal.txt");
  fs.writeFileSync(goal, "/goal 接續原任務");
  if (phase !== "closing") {
    // An inbox that cannot be written is what makes the notice fail now.
    fs.mkdirSync(path.join(root, ".console"), { recursive: true });
    fs.writeFileSync(path.join(root, ".console", "inbox"), "");
    const failed = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)),
      "handoff", "--path", root, "--from", "old:pane", "--file", goal], { env, encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout + failed.stderr, /原交棒通知未送達/);
    assert.equal(readTask(root).claims[0].sourceProtection.phase, "notifying");
    assert.ok(readTask(root).runs[0].pendingNotice);
    if (phase === "completed") {
      const submission = path.join(root, "submit.json");
      fs.writeFileSync(submission, JSON.stringify({ commandId: "補收結果", expectedRevision: readTask(root).revision, actor: owner, data: {
        id: "run", reportId: "補收報告", outcome: "success", evidence: [], review: { reviewer: "使用者", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" },
      } }));
      const submitted = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)), "task", "run", "submit", `--dir=${root}`, `--file=${submission}`], { env, encoding: "utf8" });
      assert.equal(submitted.status, 0, submitted.stdout + submitted.stderr);
      assert.equal(readTask(root).runs[0].pendingNotice, undefined);
      const acceptance = path.join(root, "accept.json");
      fs.writeFileSync(acceptance, JSON.stringify({ commandId: "驗收補收結果", expectedRevision: readTask(root).revision, actor: successor, data: { id: "補收報告", by: "owner" } }));
      const accepted = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)), "task", "report", "accept", `--dir=${root}`, `--file=${acceptance}`], { env, encoding: "utf8" });
      assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
      assert.equal(readTask(root).items.find((item) => item.id === "leaf").status, "done");
    }
    fs.rmSync(path.join(root, ".console", "inbox"));
  }
  if (sourcePresent) {
    const transcript = path.join(root, "source.jsonl");
    fs.writeFileSync(transcript, JSON.stringify({ type: "user", uuid: "consumed", entrypoint: "cli", message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } }) + "\n");
    const sessionFile = path.join(home, "scopes", scopeName(root), "sessions", `${owner.id}.json`);
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ done: true, consumed: "consumed", pending: { since: Date.now(), manual: true } }));
    const stopped = spawnSync(process.execPath, [fileURLToPath(new URL("../hooks/auto-handoff.mjs", import.meta.url)), "stop"],
      { env, encoding: "utf8", input: JSON.stringify({ session_id: owner.id, transcript_path: transcript, cwd: root }) });
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.deepEqual([typedNotices(host), inboxTexts(root)], [[], []], "普通 Stop 不可補送失敗通知");
    assert.equal(readTask(root).claims[0].sourceProtection.phase, "notifying");
  }
  const replay = spawnSync(process.execPath, [fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url)),
    "handoff", "--path", root, "--from", "old:pane", "--file", goal], { env, encoding: "utf8" });
  assert.equal(replay.status, 0, replay.stdout + replay.stderr);
  const recovered = readTask(root);
  assert.equal(recovered.claims[0].id, prepared.claim.id);
  assert.equal(recovered.claims.length, 1);
  assert.equal(recovered.claims[0].sourceProtection.phase, "completed");
  assert.equal(recovered.runs[0].status, phase === "completed" ? "completed" : "interrupted");
  assert.equal(recovered.runs[0].pendingNotice, undefined);
  assert.deepEqual(typedNotices(host), []);
  assert.equal(inboxTexts(root).filter((text) => /執行中斷/.test(text)).length, phase === "completed" ? 0 : 1);
  const calls = fs.readFileSync(path.join(host, "calls.log"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.some((call) => call[0] === "tab" && call[1] === "create" || call[0] === "agent" && call[1] === "start"), false);
});

for (const explicit of [false, true]) test(`M2 CLI ${explicit ? "明確" : "省略"}目錄啟動後死亡並交棒標記中斷，重播 launch 不讓舊回條復活`, async (t) => {
  const { root } = setup(t);
  const host = path.join(root, "host");
  const registry = path.join(root, "registry");
  fs.mkdirSync(host); fs.mkdirSync(registry);
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const fake = fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url));
  const consoleFile = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: "old:pane", HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test",
    HERDR_BIN: fake, FAKE_HERDR_DIR: host, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"),
    WORKTREE_CONSOLE_HOME: path.join(root, "console"), AUTO_HANDOFF_HOME: path.join(root, "handoff") };
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "fork-task-mode.json"), JSON.stringify({ enabled: true, task: root }));
  const directoryArgs = explicit ? [`--dir=${root}`] : [];
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({
    panes: ["old:pane", "next:pane"].map((pane_id) => ({ pane_id, tab_id: pane_id, cwd: root, foreground_cwd: root, workspace_id: "w1" })),
    agents: [owner, successor].map((identity) => ({ pane_id: identity.id === owner.id ? "old:pane" : "next:pane", agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: identity.id } })),
  }));
  fs.writeFileSync(path.join(registry, "source.json"), JSON.stringify({ host: "herdr", handle: "old:pane", task: root,
    scope: { socket_path: socket, session: "test" }, session_id: owner.id, at: new Date().toISOString() }));
  const payloadFile = path.join(root, "payload.pid");
  let runnerPid;
  t.after(async () => {
    for (const pid of [runnerPid, fs.existsSync(payloadFile) ? Number(fs.readFileSync(payloadFile)) : null].filter(Boolean)) {
      try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      await waitForProcessExit(pid);
    }
  });
  const file = path.join(root, "start.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "啟動死亡案例", expectedRevision: readTask(root).revision, actor: owner, data: {
    id: "run", itemId: "leaf", mode: "session-bound", owner, executor: owner,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test" },
    launch: { cwd: root, argv: [process.execPath, "-e", `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(payloadFile + ".tmp")},String(process.pid));fs.renameSync(${JSON.stringify(payloadFile + ".tmp")},${JSON.stringify(payloadFile)});setInterval(()=>{},1000)`],
      report: { evidence: [], review: { reviewer: "使用者", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" } } },
  } }));
  const started = spawnSync(process.execPath, [consoleFile, "task", "run", "start", ...directoryArgs, `--file=${file}`], { env, encoding: "utf8" });
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const launch = JSON.parse(started.stdout).launch;
  assert.equal(launch.status, "running");
  runnerPid = launch.hostIds.pid;
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(payloadFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(fs.existsSync(payloadFile), "真正 runner 須啟動工作程序");
  const replayFile = path.join(root, "replay.json");
  fs.writeFileSync(replayFile, JSON.stringify({ data: { id: "run" } }));
  const liveReplay = spawnSync(process.execPath, [consoleFile, "task", "run", "launch", ...directoryArgs, `--file=${replayFile}`], { env, encoding: "utf8" });
  assert.equal(liveReplay.status, 0, liveReplay.stdout + liveReplay.stderr);
  assert.equal(JSON.parse(liveReplay.stdout).result.status, "running");
  assert.equal(JSON.parse(liveReplay.stdout).result.hostIds.pid, runnerPid);
  process.kill(runnerPid, "SIGKILL");
  await waitForProcessExit(runnerPid);
  process.kill(Number(fs.readFileSync(payloadFile)), "SIGKILL");
  const prepared = prepareHandoff(root, { owner, role: "commander", sourceGeneration: 0, requestId: `handoff:${owner.id}`,
    hostIds: { pane: "old:pane", session: owner.id, socket, scope: "test", successorPane: "next:pane" } });
  recordHandoff(root, prepared.claim.id, owner, { phase: "launched", successor });
  acceptHandoff(root, prepared.claim.id, successor);
  fs.writeFileSync(path.join(registry, "successor.json"), JSON.stringify({ host: "herdr", handle: "next:pane", task: root,
    scope: { socket_path: socket, session: "test" }, session_id: successor.id, at: new Date().toISOString() }));
  const goal = path.join(root, "goal.txt");
  fs.writeFileSync(goal, "/goal 接續原任務");
  const recovered = spawnSync(process.execPath, [consoleFile, "handoff", "--path", root, "--from", "old:pane", "--file", goal],
    { env: { ...env, HERDR_PANE_ID: "next:pane" }, encoding: "utf8" });
  assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  assert.equal(readTask(root).runs[0].status, "interrupted");
  fs.writeFileSync(file, JSON.stringify({ data: { id: "run" } }));
  const replay = spawnSync(process.execPath, [consoleFile, "task", "run", "launch", ...directoryArgs, `--file=${file}`], { env, encoding: "utf8" });
  assert.equal(replay.status, 0, replay.stdout + replay.stderr);
  assert.equal(JSON.parse(replay.stdout).result.status, "interrupted");
  assert.equal(readTask(root).runs[0].nextAction, "核對日誌並重開工作");
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /執行中斷/);
});

// A commander that took over outside the mod (doc relay, manual session, resume) is not the recorded successor.
const stranger = { host: "herdr", id: "stranger-session" };
function brokenChain(t) {
  const task = setup(t);
  const { root, request } = task;
  confirmed(root, request);
  const host = path.join(root, "host");
  const registry = path.join(root, "registry");
  fs.mkdirSync(host); fs.mkdirSync(registry);
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const panes = [];
  const live = (pane, identity) => {
    panes.push({ pane, identity });
    fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({
      panes: panes.map(({ pane: pane_id }) => ({ pane_id, tab_id: pane_id, cwd: root, foreground_cwd: root, workspace_id: "w1" })),
      agents: panes.map(({ pane: pane_id, identity: { id } }) => ({ pane_id, agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: id } })),
    }));
  };
  const bind = (pane, boundTask = root, session = panes.find((entry) => entry.pane === pane)?.identity.id ?? stranger.id) => fs.writeFileSync(path.join(registry, `${pane.replace(/:/g, "_")}.json`), JSON.stringify({ host: "herdr", handle: pane, task: boundTask,
    scope: { socket_path: socket, session: "test" }, session_id: session, at: Date.now() / 1000 }));
  const saved = Object.fromEntries(["HERDR_BIN", "FAKE_HERDR_DIR", "HERDR_SOCKET_PATH", "HERDR_SESSION", "COMMANDER_REGISTRY_DIR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { HERDR_BIN: fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url)), FAKE_HERDR_DIR: host,
    HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test", COMMANDER_REGISTRY_DIR: registry });
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const ids = (pane, identity) => ({ pane, session: identity.id, socket, scope: "test" });
  const begin = (pane, identity) => beginTaskHandoff(root, identity, `handoff:${identity.id}`, ids(pane, identity));
  return { ...task, live, bind, begin };
}

test("M2 同 pane 舊登記 session 與新 live session 不得接管", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  live("new:pane", stranger);
  for (const session of [owner.id, null]) {
    bind("new:pane", root, session);
    assert.throws(() => begin("new:pane", stranger), { code: "OWNER_MISMATCH" });
    assert.equal(readTask(root).claims.length, 1);
  }
});

test("M2 現任已換人尚未 adoption，舊 successor 不得 relay", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  live("next:pane", successor);
  bind("next:pane", root, stranger.id);
  live("new:pane", stranger);
  bind("new:pane");
  assert.throws(() => begin("next:pane", successor), { code: "OWNER_MISMATCH" });
  assert.equal(readTask(root).claims.length, 1);
  assert.equal(begin("new:pane", stranger).claim.generation, 1);
});

test("M2 證明後換綁定，鎖內不得保留下一代交棒", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  live("new:pane", stranger);
  bind("new:pane");
  const read = fs.readFileSync;
  let changed = false;
  t.mock.method(fs, "readFileSync", function (file, ...args) {
    if (!changed && file === path.join(root, "task-state.json") && fs.existsSync(path.join(root, ".console/transaction.lock"))) {
      changed = true;
      bind("new:pane", path.join(root, "other-task"));
    }
    return read.call(this, file, ...args);
  });
  assert.throws(() => begin("new:pane", stranger), { code: "OWNER_MISMATCH" });
  assert.equal(changed, true, "取得交易鎖時已換綁定");
  assert.equal(readTask(root).claims.length, 1);
});

test("bound commander adopts a chain broken outside the mod", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  live("new:pane", stranger);
  bind("new:pane");
  const context = begin("new:pane", stranger);
  assert.equal(context.launch, true);
  assert.equal(context.claim.generation, 1);
  assert.equal(context.claim.phase, "launching");
  assert.deepEqual(context.claim.owner, stranger);
  const third = { host: "herdr", id: "third-session" };
  recordHandoff(root, context.claim.id, stranger, { phase: "launched", successor: third });
  acceptHandoff(root, context.claim.id, third);
  live("third:pane", third);
  bind("third:pane");
  const relay = begin("third:pane", third);
  assert.equal(relay.claim.generation, 2);
  assert.equal(relay.claim.adoptedFrom, undefined);
});

test("an unbound former commander is still refused", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  live("new:pane", stranger);
  assert.throws(() => begin("new:pane", stranger), { code: "OWNER_MISMATCH" }, "沒綁定的 pane");
  bind("new:pane", path.join(root, "other-task"));
  assert.throws(() => begin("new:pane", stranger), { code: "OWNER_MISMATCH" }, "綁到其他任務的 pane");
  bind("new:pane");
  bind("dead:pane");
  assert.throws(() => begin("dead:pane", stranger), { code: "OWNER_MISMATCH" }, "session 不在宣稱的 pane");
  assert.throws(() => begin("new:pane", { host: "herdr", id: "impostor" }), { code: "OWNER_MISMATCH" }, "pane 裡活著的是別的 session");
  assert.throws(() => beginTaskHandoff(root, stranger, "handoff:x", { pane: "new:pane", session: stranger.id, socket: "/other.sock", scope: "test" }), { code: "OWNER_MISMATCH" }, "其他 herdr server");
  const context = begin("new:pane", stranger);
  const third = { host: "herdr", id: "third-session" };
  recordHandoff(root, context.claim.id, stranger, { phase: "launched", successor: third });
  acceptHandoff(root, context.claim.id, third);
  live("next:pane", successor);
  bind("next:pane");
  assert.throws(() => begin("next:pane", successor), { code: "GENERATION_CONFLICT" }, "被接管的原 successor");
  assert.equal(readTask(root).claims.length, 2);
});

test("adopted claim records where the chain was adopted from", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  live("new:pane", stranger);
  bind("new:pane");
  const context = begin("new:pane", stranger);
  assert.deepEqual(context.claim.adoptedFrom, successor);
  assert.deepEqual(readTask(root).claims.find((claim) => claim.generation === 1).adoptedFrom, successor);
  assert.deepEqual(validateTaskState(readTask(root)), { ok: true, errors: [] });
  const replay = begin("new:pane", stranger);
  assert.equal(replay.launch, false);
  assert.equal(replay.claim.id, context.claim.id);
});

test("no second launching claim", (t) => {
  const { root, live, bind, begin } = brokenChain(t);
  const rival = { host: "herdr", id: "rival-session" };
  live("new:pane", stranger);
  live("rival:pane", rival);
  bind("new:pane");
  bind("rival:pane");
  assert.equal(begin("new:pane", stranger).launch, true);
  assert.throws(() => begin("rival:pane", rival), { code: "OWNER_MISMATCH" });
  assert.throws(() => prepareHandoff(root, { owner: rival, role: "commander", sourceGeneration: 2, requestId: "handoff:rival", adopt: true }), { code: "GENERATION_CONFLICT" });
  assert.deepEqual(readTask(root).claims.filter((claim) => claim.phase === "launching").map((claim) => claim.owner), [stranger]);
});

test("handoff prepare 指令不能自稱接管", (t) => {
  const { root } = brokenChain(t);
  assert.throws(() => prepareHandoff(root, { owner: stranger, role: "commander", sourceGeneration: 1, requestId: "handoff:x", adopt: true, adoptedFrom: successor }), { code: "GENERATION_CONFLICT" });
  assert.equal(readTask(root).claims.length, 1);
});

test.after(() => {
  const mine = spawnSync("ps", ["-eo", "pid,command"], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes("m2-source") && line.trimEnd().endsWith(` ${process.pid}`));
  assert.deepEqual(mine, [], "本檔啟動的 m2-source 不得殘留");
});

import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scopeName } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { claimKey, prepareHandoff, recordHandoff } from "../skills/worktree-console/scripts/task-claims.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";
import { CACHE_HANDOFF_TEXT, COMMANDER_SUCCESSOR_ARGS } from "../hooks/auto-handoff.mjs";

const HOOK = fileURLToPath(new URL("../hooks/auto-handoff.mjs", import.meta.url));
const CONSOLE = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url));
const stale = { host: "herdr", id: "stale-commander" };
const commander = { pane: "w1:cmd", session: "commander-session" };
const workers = { a: { pane: "w1:wa", session: "worker-a" }, b: { pane: "w1:wb", session: "worker-b" } };
// The launcher's receipt scope: sha256 of Python json.dumps([realpath(socket), session, ""]).
const receiptScope = (socket) => createHash("sha256").update(`[${[socket, "test", ""].map((v) => JSON.stringify(v)).join(", ")}]`).digest("hex");

// A commander claim left unconfirmed by an earlier handoff (generation 6), a notes folder whose README names the state
// folder, the current commander bound to the state folder, and two workers launched on their own lines with receipts.
function world(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-claim-role-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  const notes = path.join(root, "notes");
  const host = path.join(root, "host");
  const registry = path.join(root, "registry");
  const receipts = path.join(root, "receipts");
  const projects = path.join(root, "projects");
  for (const dir of [state, host, registry, path.join(receipts, "spawned"), path.join(notes, "lines", "a"), path.join(notes, "lines", "b"), path.join(root, "wt-a"), path.join(root, "wt-b")]) fs.mkdirSync(dir, { recursive: true });
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(state, "task-state.json"), JSON.stringify({ schemaVersion: 1, taskId: "task-claim-role", revision: 0, title: "交棒分流", timezone: "Asia/Taipei", createdAt: now, updatedAt: now, items: [], questions: [], decisions: [], authorizations: [], lines: [], runs: [], reports: [], claims: [], events: [] }));
  executeTaskCommand(state, "item add", { commandId: "seed-group", expectedRevision: 0, actor: stale, data: { id: "group", kind: "group", title: "交棒大項", order: 0, nextAction: "依各小項執行", sourceRef: "spec.md" } });
  executeTaskCommand(state, "item add", { commandId: "seed", expectedRevision: 1, actor: stale, data: { id: "leaf", kind: "leaf", parentId: "group", title: "交棒", order: 0, nextAction: "執行工作", sourceRef: "spec.md", completionPolicy: [{ criterion: "符合規格", target: "result.txt", evidenceType: "semantic", verifier: "Morgan" }] } });
  const prepared = prepareHandoff(state, { owner: stale, role: "commander", sourceGeneration: 0, requestId: `handoff:${stale.id}`,
    hostIds: { pane: "w1:p24", session: stale.id, socket, scope: "test" } });
  recordHandoff(state, prepared.claim.id, stale, { phase: "unknown", hostIds: { successorPane: "w1:p25" } });
  const saved = readTask(state);
  const claim = saved.claims[0];
  Object.assign(claim, { id: claimKey(saved.taskId, "commander", 6), generation: 6 });
  claim.handoffRequest.sourceGeneration = 6;
  fs.writeFileSync(path.join(state, "task-state.json"), JSON.stringify(saved));
  assert.deepEqual(validateTaskState(readTask(state)), { ok: true, errors: [] });
  fs.writeFileSync(path.join(notes, "README.md"), `# 交棒分流\n\n待辦正本：魔改版任務 ${state}\n`);
  const bind = (name, handle, task, session, at) => fs.writeFileSync(path.join(registry, `${name}.json`), JSON.stringify({ host: "herdr", handle, task,
    scope: { socket_path: socket, session: "test" }, session_id: session, at }));
  bind("notes", "w1:old", notes, "old-commander", Date.now() / 1000 - 3600);
  bind("commander", commander.pane, state, commander.session, Date.now() / 1000);
  for (const [line, w] of Object.entries(workers)) {
    fs.writeFileSync(path.join(receipts, "spawned", `${line}.receipt`), `handoff-receipt mode=branch gen=1 title="worker v1" handle=${w.pane} worktree=${path.join(root, `wt-${line}`)} doc=${path.join(notes, "lines", line, "handoff-v1.md")} backup=- host=herdr parent=${commander.pane} scope=${receiptScope(socket)} tab=w1:t${line} workspace=w1 session=${w.session}\n`);
  }
  const pane = (id, cwd, label) => ({ pane_id: id, tab_id: `${id}-tab`, workspace_id: "w1", cwd, foreground_cwd: cwd, label });
  const agent = (id, session) => ({ pane_id: id, agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: session } });
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({ seq: 100,
    panes: [pane(commander.pane, root, "總指揮"), pane(workers.a.pane, path.join(root, "wt-a"), "worker a"), pane(workers.b.pane, path.join(root, "wt-b"), "worker b")],
    agents: [agent(commander.pane, commander.session), agent(workers.a.pane, workers.a.session), agent(workers.b.pane, workers.b.session)],
    workspaces: [{ workspace_id: "w1" }] }));
  const consoleHome = path.join(root, "console");
  fs.mkdirSync(consoleHome);
  fs.writeFileSync(path.join(consoleHome, "consoles.json"), JSON.stringify([commander.pane]));
  // The watcher's cache handoff delegates the commander's scope to each worker it is handing.
  const authority = { selfHandle: commander.pane, sessionId: commander.session, socketPath: socket, socketSession: "test" };
  const keepalive = path.join(consoleHome, "scopes", scopeName(state), "keepalive.json");
  fs.mkdirSync(path.dirname(keepalive), { recursive: true });
  fs.writeFileSync(keepalive, JSON.stringify(Object.fromEntries(Object.values(workers).map((w) => [w.pane, { phase: "handing", handle: w.pane, sessionId: w.session, handAt: Date.now(), authority }]))));
  const home = path.join(root, "handoff");
  const env = (self) => ({ ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: self.pane, HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test",
    CLAUDE_CODE_SESSION_ID: self.session, HERDR_BIN: FAKE, FAKE_HERDR_DIR: host, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: receipts,
    CLAUDE_PROJECTS_DIR: projects, FAKE_HERDR_TRANSCRIPTS: projects, AUTO_HANDOFF_HOME: home, WORKTREE_CONSOLE_HOME: consoleHome,
    AUTO_HANDOFF_POLL_MS: "10", AUTO_HANDOFF_DELIVER_MS: "1000", AUTO_HANDOFF_READY_MS: "1000" });
  const transcript = (self, entry) => {
    const file = path.join(root, `${self.session}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: "user", uuid: `${self.session}-trigger`, entrypoint: "cli", ...entry }) + "\n");
    return file;
  };
  // The real Stop flow twice: the first asks for the note, the second (note written) hands off.
  const stop = (self, file, cwd) => spawnSync(process.execPath, [HOOK, "stop"], { env: env(self), encoding: "utf8",
    input: JSON.stringify({ session_id: self.session, transcript_path: file, cwd }) });
  const handOff = (self, file, cwd) => {
    const first = stop(self, file, cwd);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(JSON.parse(first.stdout).decision, "block", first.stdout);
    const note = path.join(home, "scopes", scopeName(state), "notes", `${self.session}.md`);
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, "# 交棒\n\n照工作線繼續。\n");
    const second = stop(self, file, cwd);
    assert.equal(second.status, 0, second.stderr);
    return second;
  };
  const calls = () => fs.existsSync(path.join(host, "calls.log")) ? fs.readFileSync(path.join(host, "calls.log"), "utf8").trim().split("\n").map(JSON.parse) : [];
  const hostState = () => JSON.parse(fs.readFileSync(path.join(host, "state.json"), "utf8"));
  const sends = () => fs.existsSync(path.join(host, "sends.jsonl")) ? fs.readFileSync(path.join(host, "sends.jsonl"), "utf8").trim().split("\n").map(JSON.parse) : [];
  return { root, state, notes, registry, consoleHome, socket, staleClaim: readTask(state).claims[0], env, transcript, stop, handOff, calls, hostState, sends };
}

const tabCreates = (calls) => calls.filter((call) => call[0] === "tab" && call[1] === "create").length;

test("worker 的快取交棒走自己工作線的 claim，不碰總指揮未決 claim 與其他工作線", async (t) => {
  const w = world(t);
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);

  const claims = readTask(w.state).claims;
  assert.deepEqual(claims.find((claim) => claim.role === "commander"), w.staleClaim, "總指揮 generation 6 原樣保留");
  assert.deepEqual(claims.map((claim) => claim.role).sort(), ["commander", "worker:a"], "只認領 worker a 自己的工作線");
  const own = claims.find((claim) => claim.role === "worker:a");
  assert.equal(own.generation, 0);
  assert.equal(own.phase, "confirmed");
  assert.deepEqual(own.owner, { host: "herdr", id: workers.a.session });
  assert.equal(own.hostIds.pane, workers.a.pane);

  assert.equal(tabCreates(w.calls()), 1, "只開一個接手分頁");
  const successorPane = own.hostIds.successorPane;
  const started = w.hostState().agents.find((agent) => agent.pane_id === successorPane);
  assert.deepEqual(own.successor, { host: "herdr", id: started.agent_session.value });
  assert.equal(started.argv.includes(COMMANDER_SUCCESSOR_ARGS[1]), false, "worker 接手者不帶總指揮專用 model 參數");
  const prompt = w.sends().find((entry) => entry.pane === successorPane).text;
  assert.doesNotMatch(prompt, /task-bind|中控台/, "worker 接手者不接中控台／watcher");
  const bound = fs.readdirSync(w.registry).map((name) => JSON.parse(fs.readFileSync(path.join(w.registry, name), "utf8")).handle);
  assert.equal(bound.includes(successorPane), false, "worker 接手者不綁定任務");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.consoleHome, "consoles.json"), "utf8")), [commander.pane]);

  assert.equal(own.sourceProtection.phase, "completed", "來源保護以委任範圍關閉舊 worker pane");
  assert.equal(w.hostState().panes.some((pane) => pane.pane_id === workers.a.pane), false);
  assert.equal(w.hostState().panes.some((pane) => pane.pane_id === workers.b.pane), true);

  const replay = w.stop(workers.a, file, path.join(w.root, "wt-a"));
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(tabCreates(w.calls()), 1, "重播不再開分頁");
  assert.equal(readTask(w.state).claims.length, 2);

  // The successor continues the same line; a worker relayed onto the line by the launcher adopts it.
  const { handoffRole, beginSourceHandoff } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const saved = Object.fromEntries(["COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { COMMANDER_REGISTRY_DIR: w.registry, COMMANDER_RECEIPTS_DIR: path.join(w.root, "receipts") });
  t.after(() => Object.assign(process.env, saved));
  const ids = (pane, session) => ({ pane, session, socket: w.socket, scope: "test" });
  assert.equal(handoffRole(w.state, own.successor, ids(successorPane, own.successor.id)), "worker:a");
  const relayed = { pane: "w1:wa2", session: "worker-a2" };
  fs.writeFileSync(path.join(w.root, "receipts", "spawned", "a2.receipt"), fs.readFileSync(path.join(w.root, "receipts", "spawned", "a.receipt"), "utf8")
    .replace("gen=1", "gen=2").replace(`handle=${workers.a.pane}`, `handle=${relayed.pane}`).replace(`session=${workers.a.session}`, `session=${relayed.session}`));
  const authority = { selfHandle: commander.pane, sessionId: commander.session, socketPath: w.socket, socketSession: "test" };
  const adopted = beginSourceHandoff(w.state, { host: "herdr", id: relayed.session }, `handoff:${relayed.session}`, ids(relayed.pane, relayed.session), authority);
  assert.equal(adopted.launch, true);
  assert.equal(adopted.claim.role, "worker:a");
  assert.equal(adopted.claim.generation, 1);
  assert.deepEqual(adopted.claim.adoptedFrom, own.successor);
  assert.deepEqual(adopted.claim.hostIds.actor, authority);
  assert.equal(handoffRole(w.state, own.successor, ids(successorPane, own.successor.id)), null, "被接管的接手者不再代表該線");
});

test("被手動綁定並登記成中控台的 worker 仍以普通 worker 交棒", async (t) => {
  const w = world(t);
  fs.writeFileSync(path.join(w.registry, "worker-a.json"), JSON.stringify({ host: "herdr", handle: workers.a.pane, task: w.state,
    scope: { socket_path: w.socket, session: "test" }, session_id: workers.a.session, at: Date.now() / 1000 }));
  fs.writeFileSync(path.join(w.consoleHome, "consoles.json"), JSON.stringify([commander.pane, workers.a.pane]));
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const own = readTask(w.state).claims.find((claim) => claim.role === "worker:a");
  assert.equal(own.phase, "confirmed");
  const successorPane = own.hostIds.successorPane;
  assert.equal(w.hostState().agents.find((agent) => agent.pane_id === successorPane).argv.includes(COMMANDER_SUCCESSOR_ARGS[1]), false);
  assert.doesNotMatch(w.sends().find((entry) => entry.pane === successorPane).text, /task-bind|中控台/);
  const bound = fs.readdirSync(w.registry).map((name) => JSON.parse(fs.readFileSync(path.join(w.registry, name), "utf8")).handle);
  assert.equal(bound.includes(successorPane), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.consoleHome, "consoles.json"), "utf8")), [commander.pane, workers.a.pane]);
});

test("總指揮綁定有效但上一代 claim 未決：訊息列出 claim、原來源、目的 pane 與下一步，不開分頁", async (t) => {
  const w = world(t);
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const done = w.handOff(commander, file, w.root);
  const message = JSON.parse(done.stdout).systemMessage;
  assert.match(message, /自動交棒失敗：卡在「認領交棒」/);
  assert.match(message, new RegExp(w.staleClaim.id));
  assert.match(message, /第 6 代/);
  assert.match(message, new RegExp(stale.id));
  assert.match(message, /w1:p24/);
  assert.match(message, /w1:p25/);
  assert.match(message, /下一步：核對原交棒請求/);
  assert.equal(tabCreates(w.calls()), 0);
  assert.deepEqual(readTask(w.state).claims, [w.staleClaim]);
  // A claim requested moments ago may still be launching its successor: never voided, put in front of the owner instead.
  const id = `claim-${w.staleClaim.id.slice(0, 12)}`;
  assert.match(message, new RegExp(`已登記待決題 ${id}`));
  const asked = readTask(w.state).questions.filter((question) => question.id === id);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].status, "open");
  assert.match(asked[0].sourceRef, new RegExp(`claim reconcile .*--id ${w.staleClaim.id} --void`));
  assert.match(asked[0].sourceRef, new RegExp(`authorization record .*--scope ${w.staleClaim.id}`));
});

// The stale claim's handoff asked two hours ago; its successor pane w1:p25 is not in the host snapshot.
function ageStaleClaim(w, hours = 2) {
  const saved = readTask(w.state);
  saved.claims[0].handoffRequest.requestedAt = new Date(Date.now() - hours * 3_600_000).toISOString();
  fs.writeFileSync(path.join(w.state, "task-state.json"), JSON.stringify(saved));
  return saved.claims[0];
}

test("上一代 claim 的目的分頁已不在、現任總指揮核對通過：自動作廢並照常交棒（一個任務 11-26/27 卡住五次的情況）", async (t) => {
  const w = world(t);
  const stale = ageStaleClaim(w);
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const done = w.handOff(commander, file, w.root);
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const claims = readTask(w.state).claims;
  const voided = claims.find((claim) => claim.id === stale.id);
  assert.equal(voided.phase, "void");
  assert.equal(voided.lapsed, "目的分頁已不在，自動作廢");
  assert.deepEqual(voided.voidedBy, { host: "herdr", id: commander.session });
  const next = claims.find((claim) => claim.generation === 7);
  assert.equal(next.supersedes, stale.id);
  assert.equal(next.phase, "confirmed");
  assert.equal(tabCreates(w.calls()), 1);
  assert.equal(readTask(w.state).questions.length, 0, "作廢得掉就不必問使用者");
});

test("目的分頁還在時不自動作廢：擋下、登記一題待決，重跑不重複登記", async (t) => {
  const w = world(t);
  ageStaleClaim(w);
  const host = w.hostState();
  host.panes.push({ pane_id: "w1:p25", tab_id: "w1:p25-tab", workspace_id: "w1", cwd: w.root, foreground_cwd: w.root, label: "接手中" });
  fs.writeFileSync(path.join(w.root, "host", "state.json"), JSON.stringify(host));
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const first = JSON.parse(w.handOff(commander, file, w.root).stdout).systemMessage;
  assert.match(first, /自動交棒失敗：卡在「認領交棒」/);
  assert.match(first, /已登記待決題 claim-/);
  const again = w.stop(commander, file, w.root);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(tabCreates(w.calls()), 0);
  assert.equal(readTask(w.state).claims[0].phase, "unknown");
  assert.equal(readTask(w.state).questions.length, 1);
});

test("不是現任總指揮的 session 不能自動作廢別人的 claim", async (t) => {
  const { beginTaskHandoff } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const w = world(t);
  ageStaleClaim(w);
  const saved = Object.fromEntries(["COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR", "HERDR_BIN", "FAKE_HERDR_DIR", "HERDR_SOCKET_PATH", "HERDR_SESSION"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { COMMANDER_REGISTRY_DIR: w.registry, COMMANDER_RECEIPTS_DIR: path.join(w.root, "receipts"), HERDR_BIN: FAKE, FAKE_HERDR_DIR: path.join(w.root, "host"), HERDR_SOCKET_PATH: w.socket, HERDR_SESSION: "test" });
  t.after(() => { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  const impostor = { host: "herdr", id: "impostor" };
  assert.throws(() => beginTaskHandoff(w.state, impostor, "handoff:impostor", { pane: "w1:x", session: "impostor", socket: w.socket, scope: "test" }), /交棒來源身分不符/);
  assert.equal(readTask(w.state).claims[0].phase, "unknown");
});

test("沒有綁定、回條或工作線交棒紀錄的委任 session 不得認領任何 claim", async (t) => {
  const w = world(t);
  // The worktree still belongs to the task (scope check passes), but the line's receipt names another session.
  const receipt = path.join(w.root, "receipts", "spawned", "a.receipt");
  fs.writeFileSync(receipt, fs.readFileSync(receipt, "utf8").replace(`session=${workers.a.session}`, "session=someone-else"));
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  assert.match(JSON.parse(done.stdout).systemMessage, /自動交棒失敗：卡在「認領交棒」（無法確認交棒來源/);
  assert.equal(tabCreates(w.calls()), 0);
  assert.deepEqual(readTask(w.state).claims, [w.staleClaim]);
});

test("回條的 session、pane 或 herdr 範圍對不上時不認領工作線", async (t) => {
  const { handoffRole } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const w = world(t);
  const ids = (self, extra = {}) => ({ pane: self.pane, session: self.session, socket: w.socket, scope: "test", ...extra });
  const saved = Object.fromEntries(["COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { COMMANDER_REGISTRY_DIR: path.join(w.root, "registry"), COMMANDER_RECEIPTS_DIR: path.join(w.root, "receipts") });
  t.after(() => Object.assign(process.env, saved));
  const as = (self, extra) => handoffRole(w.state, { host: "herdr", id: self.session }, ids(self, extra));
  assert.equal(as(workers.a), "worker:a");
  assert.equal(as(workers.b), "worker:b");
  assert.equal(as(commander), "commander");
  assert.equal(as({ pane: workers.b.pane, session: workers.a.session }), null, "pane 不符");
  assert.equal(as({ pane: workers.a.pane, session: "impostor" }), null, "session 不符");
  assert.equal(as(workers.a, { scope: "other" }), null, "herdr session 範圍不符");
  fs.writeFileSync(path.join(w.registry, "reused.json"), JSON.stringify({ host: "herdr", handle: "w1:reused", task: w.state,
    scope: { socket_path: w.socket, session: "test" }, session_id: "gone-session", at: Date.now() / 1000 }));
  assert.equal(as({ pane: "w1:reused", session: "fresh-session" }), null, "同 pane 舊 session 的綁定不算");
});

test("工作線交棒鏈的 successor 也要 pane 與 herdr 範圍相符", async (t) => {
  const { handoffRole } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const w = world(t);
  const saved = Object.fromEntries(["COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { COMMANDER_REGISTRY_DIR: w.registry, COMMANDER_RECEIPTS_DIR: path.join(w.root, "receipts") });
  t.after(() => Object.assign(process.env, saved));
  const source = { host: "herdr", id: workers.a.session };
  const next = { host: "herdr", id: "next-a" };
  const prepared = prepareHandoff(w.state, { owner: source, role: "worker:a", sourceGeneration: 0, requestId: "handoff:a",
    hostIds: { pane: workers.a.pane, session: source.id, socket: w.socket, scope: "test", successorPane: "w1:next" } });
  recordHandoff(w.state, prepared.claim.id, source, { phase: "launched", successor: next });
  executeTaskCommand(w.state, "handoff accept", { commandId: "accept-a", expectedRevision: readTask(w.state).revision, actor: next, data: { id: prepared.claim.id } });
  const as = (extra) => handoffRole(w.state, next, { pane: "w1:next", session: next.id, socket: w.socket, scope: "test", ...extra });
  assert.equal(as(), "worker:a");
  assert.equal(as({ pane: "w1:elsewhere" }), null, "pane 不符");
  assert.equal(as({ scope: "other" }), null, "herdr session 範圍不符");
  assert.equal(as({ socket: path.join(w.root, "other.sock") }), null, "socket 不符");
});

test("訪談轉執行從 worker 來源交棒時走該線 claim，不撞總指揮未決 claim", async (t) => {
  const w = world(t);
  const goal = path.join(w.root, "goal.txt");
  fs.writeFileSync(goal, "/goal 接續工作線 a");
  const initialized = spawnSync("git", ["init", "-q", path.join(w.root, "wt-a")], { encoding: "utf8" });
  assert.equal(initialized.status, 0, initialized.stderr);
  // A real successor registers through SessionStart; the fake host's next pane and session are fixed.
  const log = path.join(w.root, "log");
  fs.mkdirSync(log);
  const today = new Date();
  const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  fs.writeFileSync(path.join(log, `${day}.jsonl`), [[workers.a.pane, workers.a.session], ["w1:p101", "sess-w1-p101"]]
    .map(([handle, sessionId]) => JSON.stringify({ ts: today.toISOString(), event: "session", role: "child", handle, sessionId })).join("\n") + "\n");
  const res = spawnSync(process.execPath, [CONSOLE, "handoff", "--path", path.join(w.root, "wt-a"), "--from", workers.a.pane, "--file", goal],
    { env: { ...w.env(commander), SEND_CHECK_MS: "0", WORKTREE_CONSOLE_LOG_DIR: log }, encoding: "utf8" });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const claims = readTask(w.state).claims;
  assert.deepEqual(claims.find((claim) => claim.role === "commander"), w.staleClaim);
  const own = claims.find((claim) => claim.role === "worker:a");
  assert.ok(own, res.stdout + res.stderr);
  assert.deepEqual(own.owner, { host: "herdr", id: workers.a.session });
  assert.equal(own.phase, "confirmed");
  assert.equal(own.sourceProtection.phase, "completed");
  assert.equal(w.hostState().panes.some((pane) => pane.pane_id === workers.a.pane), false, "訪談來源分頁已關");
  assert.equal(tabCreates(w.calls()), 1);
});

test("現任總指揮就是那筆未確認交棒的接手者（原來源沒來得及確認就停了）：直接確認並接下一代", async (t) => {
  const w = world(t);
  const saved = readTask(w.state);
  Object.assign(saved.claims[0].hostIds, { successorPane: commander.pane });
  saved.claims[0].handoffRequest.requestedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  fs.writeFileSync(path.join(w.state, "task-state.json"), JSON.stringify(saved));
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const done = w.handOff(commander, file, w.root);
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const claims = readTask(w.state).claims;
  const old = claims.find((claim) => claim.generation === 6);
  assert.equal(old.phase, "confirmed");
  assert.deepEqual(old.successor, { host: "herdr", id: commander.session });
  assert.equal(old.reconciled.action, "confirm");
  assert.equal(claims.find((claim) => claim.generation === 7).phase, "confirmed");
  assert.equal(readTask(w.state).questions.length, 0);
});

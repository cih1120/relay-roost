import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { claimCard } from "../skills/worktree-console/scripts/task-handoff.mjs";
import { scopeName } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { claimKey, prepareHandoff, recordHandoff } from "../skills/worktree-console/scripts/task-claims.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";
import { CACHE_HANDOFF_TEXT } from "../hooks/auto-handoff.mjs";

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
  for (const arg of ["opus[1m]", "--settings"]) assert.equal(started.argv.includes(arg), false, `worker 接手者不帶總指揮專用參數 ${arg}`);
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
  const { argv } = w.hostState().agents.find((agent) => agent.pane_id === successorPane);
  for (const arg of ["opus[1m]", "--settings"]) assert.equal(argv.includes(arg), false);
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
  // A claim requested moments ago may still be launching its successor: never voided, and never a question for the owner.
  assert.match(message, /剛送出、接手者可能還在啟動，30 分鐘內不作廢/);
  assert.doesNotMatch(message, /authorization record/);
  assert.equal(readTask(w.state).questions.length, 0);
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

// The commander voids an unconfirmed commander handoff itself; no question for the owner.
test("目的分頁還在時不自動作廢：擋下、印出作廢指令給總指揮，不登記待決", async (t) => {
  const w = world(t);
  ageStaleClaim(w);
  const host = w.hostState();
  host.panes.push({ pane_id: "w1:p25", tab_id: "w1:p25-tab", workspace_id: "w1", cwd: w.root, foreground_cwd: w.root, label: "接手中" });
  fs.writeFileSync(path.join(w.root, "host", "state.json"), JSON.stringify(host));
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const first = JSON.parse(w.handOff(commander, file, w.root).stdout).systemMessage;
  assert.match(first, /自動交棒失敗：卡在「認領交棒」/);
  const id = w.staleClaim.id;
  assert.match(first, new RegExp(`不問 使用者：.*authorization record .*--scope ${id} .*claim reconcile .*--id ${id} --void`));
  assert.doesNotMatch(first, /已登記待決題/);
  const again = w.stop(commander, file, w.root);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(tabCreates(w.calls()), 0);
  assert.equal(readTask(w.state).claims[0].phase, "unknown");
  assert.equal(readTask(w.state).questions.length, 0);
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

// Such a worker used to be refused here and kept running past its limit.
test("沒有綁定、回條或工作線交棒紀錄的委任 session 不認領任何 claim，在同一個資料夾自己交棒", async (t) => {
  const w = world(t);
  // The worktree still belongs to the task (scope check passes), but the line's receipt names another session.
  const receipt = path.join(w.root, "receipts", "spawned", "a.receipt");
  fs.writeFileSync(receipt, fs.readFileSync(receipt, "utf8").replace(`session=${workers.a.session}`, "session=someone-else"));
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  assert.equal(tabCreates(w.calls()), 1);
  assert.deepEqual(readTask(w.state).claims, [w.staleClaim]);
  const create = w.calls().find((call) => call[0] === "tab" && call[1] === "create");
  assert.equal(create[create.indexOf("--cwd") + 1], path.join(w.root, "wt-a"));
  const sent = w.sends().find((entry) => entry.text.startsWith("接手交棒："));
  assert.doesNotMatch(sent.text, /task-bind|中控台/);
  const log = path.join(w.root, "handoff", "scopes", scopeName(w.state), "handoff-failures.jsonl");
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line).status), ["unclaimed"]);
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

// A `cd` into a subfolder moved the session's cwd, the Stop hook opened the successor
// there, and the scope check refused the move away from the pane's own folder.
test("總指揮的 shell cwd 漂到子資料夾時，接手分頁開在舊分頁的資料夾，交棒照常完成", async (t) => {
  const w = world(t);
  ageStaleClaim(w);
  const drifted = path.join(w.root, "lines", "draft-plan");
  fs.mkdirSync(drifted, { recursive: true });
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const done = w.handOff(commander, file, drifted);
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const create = w.calls().find((call) => call[0] === "tab" && call[1] === "create");
  assert.equal(create[create.indexOf("--cwd") + 1], w.root);
  assert.equal(readTask(w.state).claims.find((claim) => claim.generation === 7)?.phase, "confirmed");
});

// The takeover prompt reached the successor as a paste (`\n\n<pasted_content …>…`), the
// delivery check compared whole text, and the handoff failed while the successor was already working.
test("接手指令以貼上內容送達時，送達檢查照樣認得並完成交棒", async (t) => {
  const w = world(t);
  process.env.FAKE_HERDR_PASTE_PROMPT = "1";
  t.after(() => { delete process.env.FAKE_HERDR_PASTE_PROMPT; });
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  assert.equal(readTask(w.state).claims.find((claim) => claim.role === "worker:a")?.phase, "confirmed");
});

test("deliveredInstruction 認得貼上包裝與接在後面打的字，不認別的指令", async () => {
  const { deliveredInstruction } = await import("../skills/worktree-console/scripts/task-claims.mjs");
  const instruction = "接手交棒：先完整讀 /x/handoff-v3.md ，照做。";
  const user = (content) => ({ type: "user", message: { role: "user", content } });
  assert.equal(deliveredInstruction([user(instruction)], instruction), true);
  assert.equal(deliveredInstruction([user(`\n\n<pasted_content id="c63d">\n${instruction}\n</pasted_content id="c63d">\n`)], instruction), true);
  assert.equal(deliveredInstruction([user([{ type: "text", text: `${instruction}\n\n順便看一下 CI` }])], instruction), true);
  assert.equal(deliveredInstruction([user("接手交棒：先完整讀 /x/handoff-v2.md ，照做。")], instruction), false);
  assert.equal(deliveredInstruction([{ ...user(instruction), isMeta: true }], instruction), false);
});

// The successor of the stale generation-6 claim is still in its pane w1:p25 and its transcript holds the takeover prompt
// (pasted, naming a renamed note rather than the source session): the claim is confirmed on that evidence.
function lateSuccessor(w) {
  const instruction = "接手交棒：先完整讀 /notes/handoff-v4.md ，第一則回覆先引用進度。";
  const saved = readTask(w.state);
  const claim = saved.claims[0];
  claim.handoffRequest.requestedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  claim.hostIds.promptHash = createHash("sha256").update(instruction).digest("hex");
  fs.writeFileSync(path.join(w.state, "task-state.json"), JSON.stringify(saved));
  const host = w.hostState();
  host.panes.push({ pane_id: "w1:p25", tab_id: "w1:p25-tab", workspace_id: "w1", cwd: w.root, foreground_cwd: w.root, label: "接手中" });
  host.agents.push({ pane_id: "w1:p25", agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: "late-successor" } });
  fs.writeFileSync(path.join(w.root, "host", "state.json"), JSON.stringify(host));
  const transcript = path.join(w.root, "projects", "late", "late-successor.jsonl");
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ type: "user", sessionId: "late-successor", timestamp: new Date(Date.now() - 3_600_000).toISOString(),
    message: { role: "user", content: `\n\n<pasted_content id="c63d">\n${instruction}\n</pasted_content id="c63d">\n` } }) + "\n");
  return { claim, transcript };
}

test("送達沒確認的總指揮交棒，接手者 transcript 晚到：下一次交棒自動以 transcript 確認並照常交棒", async (t) => {
  const w = world(t);
  const { claim, transcript } = lateSuccessor(w);
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  const done = w.handOff(commander, file, w.root);
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const claims = readTask(w.state).claims;
  const old = claims.find((entry) => entry.id === claim.id);
  assert.equal(old.phase, "confirmed");
  assert.deepEqual(old.successor, { host: "herdr", id: "late-successor" });
  assert.equal(old.reconciled.action, "confirm");
  assert.equal(old.reconciled.evidence, transcript);
  assert.equal(claims.find((entry) => entry.generation === 7)?.phase, "confirmed");
  assert.equal(readTask(w.state).questions.length, 0);
});

test("接手時（takeover）也以晚到的 transcript 確認總指揮未確認交棒", async (t) => {
  const { settleCommanderClaims } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const w = world(t);
  const { claim } = lateSuccessor(w);
  const env = w.env(commander);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); });
  const settled = settleCommanderClaims(w.state, { host: "herdr", id: commander.session }, commander.pane, w.hostState(), env);
  assert.deepEqual(settled.map((entry) => [entry.claim.id, entry.action]), [[claim.id, "confirm"]]);
  assert.deepEqual(readTask(w.state).claims[0].successor, { host: "herdr", id: "late-successor" });
});

// A worker that ran task-bind, whose launch receipt was a doc relay
// (worktree=-), was taken for the commander and refused on the commander chain's unconfirmed generation.
function boundWorker(w, { docReceipt = true } = {}) {
  fs.writeFileSync(path.join(w.registry, "worker-a.json"), JSON.stringify({ host: "herdr", handle: workers.a.pane, task: w.state,
    scope: { socket_path: w.socket, session: "test" }, session_id: workers.a.session, at: Date.now() / 1000 }));
  fs.mkdirSync(path.join(w.state, ".console"), { recursive: true });
  fs.writeFileSync(path.join(w.state, ".console", "takeovers.json"), JSON.stringify([{ gen: 5, session: commander.session, pane: commander.pane, socket: w.socket, scope: "test", at: new Date(Date.now() - 3_600_000).toISOString() }]));
  const receipt = path.join(w.root, "receipts", "spawned", "a.receipt");
  if (docReceipt) fs.writeFileSync(receipt, fs.readFileSync(receipt, "utf8").replace("mode=branch gen=1", "mode=doc gen=-").replace(/worktree=\S+/, "worktree=-"));
  else fs.rmSync(receipt);
}

test("綁了任務、回條是只寫文件的 worker：以回條認出工作線，不走總指揮鏈", async (t) => {
  const w = world(t);
  boundWorker(w);
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const claims = readTask(w.state).claims;
  assert.deepEqual(claims.find((claim) => claim.role === "commander"), w.staleClaim);
  assert.equal(claims.find((claim) => claim.role === "worker:a")?.phase, "confirmed");
  const successorPane = claims.find((claim) => claim.role === "worker:a").hostIds.successorPane;
  assert.doesNotMatch(w.sends().find((entry) => entry.pane === successorPane).text, /task-bind|中控台/);
});

test("只有綁定、不是最新一代接手紀錄的 session 不是總指揮；最新接手者與上一代交棒的目的分頁才是", async (t) => {
  const { handoffRole } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const w = world(t);
  boundWorker(w, { docReceipt: false });
  const saved = Object.fromEntries(["COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { COMMANDER_REGISTRY_DIR: w.registry, COMMANDER_RECEIPTS_DIR: path.join(w.root, "receipts") });
  t.after(() => Object.assign(process.env, saved));
  const as = (self) => handoffRole(w.state, { host: "herdr", id: self.session }, { pane: self.pane, session: self.session, socket: w.socket, scope: "test" });
  assert.equal(as(workers.a), null, "綁定但不是現任總指揮");
  assert.equal(as(commander), "commander");
  // A successor the last commander handoff launched has not run takeover yet; it still continues the commander chain.
  const fresh = { pane: "w1:p25", session: "fresh-commander" };
  fs.writeFileSync(path.join(w.registry, "fresh.json"), JSON.stringify({ host: "herdr", handle: fresh.pane, task: w.state,
    scope: { socket_path: w.socket, session: "test" }, session_id: fresh.session, at: Date.now() / 1000 }));
  assert.equal(as(fresh), "commander");
  // Once someone took over after that handoff, the predecessor left in its pane is not the commander, nor is a reused pane.
  const takeovers = path.join(w.state, ".console", "takeovers.json");
  fs.writeFileSync(takeovers, JSON.stringify([...JSON.parse(fs.readFileSync(takeovers, "utf8")), { gen: 6, session: "manual", pane: "w1:manual", socket: w.socket, scope: "test", at: new Date(Date.now() + 1000).toISOString() }]));
  assert.equal(as(fresh), null, "被更新的接手紀錄取代");
  assert.equal(as(commander), null, "舊的最新一代也被取代");
  fs.writeFileSync(takeovers, "{");
  assert.equal(as(commander), null, "接手紀錄讀不懂就不算總指揮");
  const { unclaimedSource } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  assert.equal(unclaimedSource(w.state, { host: "herdr", id: commander.session }, { pane: commander.pane, session: commander.session, socket: w.socket, scope: "test" }), false, "綁定的 session 不退回無 claim 交棒");
});

test("只寫文件的回條之後同一條線有更新的回條換了人：舊 session 不再代表該線", async (t) => {
  const { handoffRole } = await import("../skills/worktree-console/scripts/task-handoff.mjs");
  const w = world(t);
  boundWorker(w);
  const saved = Object.fromEntries(["COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { COMMANDER_REGISTRY_DIR: w.registry, COMMANDER_RECEIPTS_DIR: path.join(w.root, "receipts") });
  t.after(() => Object.assign(process.env, saved));
  const as = (self) => handoffRole(w.state, { host: "herdr", id: self.session }, { pane: self.pane, session: self.session, socket: w.socket, scope: "test" });
  assert.equal(as(workers.a), "worker:a");
  const receipt = path.join(w.root, "receipts", "spawned", "a.receipt");
  const next = path.join(w.root, "receipts", "spawned", "a-next.receipt");
  fs.writeFileSync(next, fs.readFileSync(receipt, "utf8").replace(`handle=${workers.a.pane}`, "handle=w1:wa3").replace(`session=${workers.a.session}`, "session=worker-a3"));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(next, later, later);
  assert.equal(as(workers.a), null);
  assert.equal(as({ pane: "w1:wa3", session: "worker-a3" }), "worker:a");
});

// A bound session could be a commander that has not run takeover yet: it is refused, never demoted to a plain worker.
test("綁了任務、對不上工作線也不是現任總指揮：拒絕認領，不撞總指揮未決 claim，也不降級成一般交棒", async (t) => {
  const w = world(t);
  boundWorker(w, { docReceipt: false });
  const file = w.transcript(workers.a, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(workers.a, file, path.join(w.root, "wt-a"));
  const message = JSON.parse(done.stdout).systemMessage;
  assert.match(message, /自動交棒失敗：卡在「認領交棒」（無法確認交棒來源是本任務現任總指揮/);
  assert.doesNotMatch(message, /總指揮第 6 代/);
  assert.deepEqual(readTask(w.state).claims, [w.staleClaim]);
  assert.equal(tabCreates(w.calls()), 0);
});

// The delivery check of worker a's handoff missed its successor (claim unknown, no successor recorded): when that successor
// hands off in turn, it confirms its own arrival from its transcript and continues the line instead of falling off it.
test("送達沒確認的 worker 接手者自己交棒：先以自己的 transcript 確認上一代，再接該線下一代", async (t) => {
  const w = world(t);
  const source = { host: "herdr", id: workers.a.session };
  const successor = { pane: "w1:wa2", session: "worker-a2" };
  const instruction = "接手交棒：先完整讀 /notes/lines/a/handoff-v2.md ，照做。";
  const prepared = prepareHandoff(w.state, { owner: source, role: "worker:a", sourceGeneration: 0, requestId: "handoff:a",
    hostIds: { pane: workers.a.pane, session: source.id, socket: w.socket, scope: "test", promptHash: createHash("sha256").update(instruction).digest("hex"), actor: { selfHandle: commander.pane, sessionId: commander.session, socketPath: w.socket, socketSession: "test" } } });
  recordHandoff(w.state, prepared.claim.id, source, { phase: "unknown", hostIds: { successorPane: successor.pane } });
  const host = w.hostState();
  host.panes = host.panes.filter((pane) => pane.pane_id !== workers.a.pane);
  host.agents = host.agents.filter((agent) => agent.pane_id !== workers.a.pane);
  host.panes.push({ pane_id: successor.pane, tab_id: "w1:wa2-tab", workspace_id: "w1", cwd: path.join(w.root, "wt-a"), foreground_cwd: path.join(w.root, "wt-a"), label: "worker a v2" });
  host.agents.push({ pane_id: successor.pane, agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: successor.session } });
  fs.writeFileSync(path.join(w.root, "host", "state.json"), JSON.stringify(host));
  const arrived = path.join(w.root, "projects", "wa2", `${successor.session}.jsonl`);
  fs.mkdirSync(path.dirname(arrived), { recursive: true });
  fs.writeFileSync(arrived, JSON.stringify({ type: "user", sessionId: successor.session, timestamp: new Date(Date.now() + 1000).toISOString(),
    message: { role: "user", content: `\n\n<pasted_content id="c63d">\n${instruction}\n</pasted_content id="c63d">\n` } }) + "\n");
  const keepalive = path.join(w.consoleHome, "scopes", scopeName(w.state), "keepalive.json");
  const state = JSON.parse(fs.readFileSync(keepalive, "utf8"));
  state[successor.pane] = { ...state[workers.a.pane], handle: successor.pane, sessionId: successor.session, handAt: Date.now() };
  fs.writeFileSync(keepalive, JSON.stringify(state));
  const file = w.transcript(successor, { message: { role: "user", content: CACHE_HANDOFF_TEXT } });
  const done = w.handOff(successor, file, path.join(w.root, "wt-a"));
  assert.doesNotMatch(done.stdout, /自動交棒失敗/, done.stdout);
  const line = readTask(w.state).claims.filter((claim) => claim.role === "worker:a").sort((a, b) => a.generation - b.generation);
  assert.deepEqual(line.map((claim) => [claim.generation, claim.phase]), [[0, "confirmed"], [1, "confirmed"]]);
  assert.deepEqual(line[0].successor, { host: "herdr", id: successor.session });
  assert.equal(line[0].reconciled.evidence, arrived);
  assert.deepEqual(line[1].owner, { host: "herdr", id: successor.session });
});

test("同一個 session 的每次交棒失敗都追加一筆，不只留最後一筆", async (t) => {
  const w = world(t);
  ageStaleClaim(w);
  const host = w.hostState();
  host.panes.push({ pane_id: "w1:p25", tab_id: "w1:p25-tab", workspace_id: "w1", cwd: w.root, foreground_cwd: w.root, label: "接手中" });
  fs.writeFileSync(path.join(w.root, "host", "state.json"), JSON.stringify(host));
  const file = w.transcript(commander, { message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } });
  w.handOff(commander, file, w.root);
  // A second manual trigger in the same session: the first failure's record is kept, the second is appended.
  fs.appendFileSync(file, JSON.stringify({ type: "user", uuid: `${commander.session}-trigger-2`, entrypoint: "cli", message: { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" } }) + "\n");
  w.handOff(commander, file, w.root);
  const log = path.join(w.root, "handoff", "scopes", scopeName(w.state), "handoff-failures.jsonl");
  const rows = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.session, commander.session);
    assert.equal(row.status, "failed");
    assert.equal(row.step, "認領交棒");
    assert.match(row.detail, /交棒來源身分不符/);
    assert.equal(row.oldHandle, commander.pane);
    assert.ok(Number.isFinite(Date.parse(row.at)));
  }
});

// 額度擋下接班，舊分頁以為有人接手就停了，外派沒有人接。
test("額度擋下接班：負責外派的 worker 被告知沒有人接、run 仍是它的，總指揮收到急件；沒有外派的只提示", (t) => {
  const w = world(t);
  const quota = path.join(w.root, "quota.json");
  fs.writeFileSync(quota, JSON.stringify({ at: Math.floor(Date.now() / 1000), five_hour: 91 }));
  process.env.WORKTREE_CONSOLE_RATE_LIMITS = quota;
  t.after(() => { delete process.env.WORKTREE_CONSOLE_RATE_LIMITS; });
  const saved = readTask(w.state);
  executeTaskCommand(w.state, "run start", { commandId: "run-a", expectedRevision: saved.revision, actor: stale, data: { id: "run-a", itemId: "leaf", label: "清理文件", executor: { host: "claude", id: "a" }, mode: "independent" } });
  // A dispatch run named like line b belongs to its dispatcher, not to that line's worker.
  executeTaskCommand(w.state, "item add", { commandId: "seed-2", expectedRevision: readTask(w.state).revision, actor: stale, data: { id: "leaf-2", kind: "leaf", parentId: "group", title: "查資料", order: 1, nextAction: "查", sourceRef: "spec.md", completionPolicy: [{ criterion: "符合規格", target: "result.txt", evidenceType: "semantic", verifier: "使用者" }] } });
  executeTaskCommand(w.state, "run start", { commandId: "run-b", expectedRevision: readTask(w.state).revision, actor: stale, data: { id: "run-b", itemId: "leaf-2", label: "查資料", executor: { host: "dispatch", id: "b" }, mode: "independent" } });
  const hold = (self, line) => w.handOff(self, w.transcript(self, { message: { role: "user", content: CACHE_HANDOFF_TEXT } }), path.join(w.root, `wt-${line}`));
  const held = JSON.parse(hold(workers.a, "a").stdout);
  assert.equal(held.decision, "block");
  assert.match(held.reason, /沒有人接班：外派「清理文件」（run-a）仍由你負責/);
  const inbox = path.join(w.state, ".console", "inbox");
  const messages = fs.readdirSync(inbox).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(inbox, name), "utf8")));
  assert.deepEqual(messages.map(({ line, urgent, delivered }) => [line, urgent, delivered]), [["a", true, null]]);
  assert.match(messages[0].text, /沒有開接班對話.*run-a/);
  const other = JSON.parse(hold(workers.b, "b").stdout);
  assert.equal(other.decision, undefined);
  assert.match(other.systemMessage, /不開接班對話/);
  assert.equal(fs.readdirSync(inbox).filter((name) => name.endsWith(".json")).length, 1);
  assert.equal(tabCreates(w.calls()), 0);
});

test("交棒題目卡的時間用這台機器的當地時間", (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  process.env.TZ = "America/New_York";
  const card = claimCard({ role: "commander", generation: 2, phase: "active", handoffRequest: { requestedAt: "2026-11-01T18:02:00Z" } });
  assert.match(card.situation, /^11-01 13:02 請求交棒/);
});

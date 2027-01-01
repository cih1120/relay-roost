import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCoreTask } from "../skills/worktree-console/scripts/task-core-home.mjs";
import { adoptRex, callHost, launchEnv, unsentText } from "../skills/worktree-console/scripts/rex.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = path.join(root, "test/fixtures/worktree-console");
const scripts = path.join(root, "skills/worktree-console/scripts");
const SELF = "block:0a1b2c3d-1111-4222-8333-444455556672";
const OTHER = "block:0a1b2c3d-1111-4222-8333-444455556673";

// A commander in a plain Rex tab (REX_BLOCK only) and one herdr worker, w1:p1, on the default herdr server.
function world(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-rex-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ["herdr", "rex", "home", "registry", "receipts/spawned", "notes", "projects/p"]) fs.mkdirSync(path.join(dir, name), { recursive: true });
  const socket = path.join(dir, "home/.config/herdr/herdr.sock");
  const base = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FAKE_|CLAUDE_CODE_|AUTO_HANDOFF_)/.test(key))),
    HOME: path.join(dir, "home"), HERDR_BIN: path.join(fixtures, "fake-herdr.mjs"), FAKE_HERDR_DIR: path.join(dir, "herdr"),
    REX_BIN: path.join(fixtures, "fake-rex.mjs"), FAKE_REX_DIR: path.join(dir, "rex"),
    COMMANDER_REGISTRY_DIR: path.join(dir, "registry"), COMMANDER_RECEIPTS_DIR: path.join(dir, "receipts"),
    WORKTREE_CONSOLE_HOME: path.join(dir, "console"), WORKTREE_CONSOLE_TASKS_DIR: path.join(dir, "tasks"), CLAUDE_PROJECTS_DIR: path.join(dir, "projects"),
    AUTO_HANDOFF_HOME: path.join(dir, "handoff"), AUTO_HANDOFF_DISPATCH_RUNTIME: "", TAKEOVER_PANEL_WAIT_MS: "0", XDG_CONFIG_HOME: "",
  };
  const rex = { ...base, REX_BLOCK: SELF, CLAUDE_CODE_SESSION_ID: "rex-session" };
  const herdr = { ...base, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: socket, CLAUDE_CODE_SESSION_ID: "worker-session" };
  const file = (name) => path.join(dir, name);
  const put = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  put("herdr/state.json", { panes: [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: dir, label: "工作線" }], agents: [{ agent: "claude", pane_id: "w1:p1", cwd: dir, agent_status: "done", agent_session: { kind: "id", value: "worker-session" } }] });
  put("rex/state.json", { blocks: { [SELF]: { window: "window:1", label: "Window 1", state: "idle", session: "rex-session", cwd: dir } } });
  const task = createCoreTask("搬到 Rex", { env: base, bind: (folder) => folder });
  const run = (env, ...args) => spawnSync(process.execPath, [path.join(scripts, "console.mjs"), ...args], { cwd: dir, env, encoding: "utf8" });
  const lines = (name) => { try { return fs.readFileSync(file(name), "utf8").trim().split("\n").map((line) => JSON.parse(line)); } catch { return []; } };
  const block = (patch, id = SELF) => { const state = JSON.parse(fs.readFileSync(file("rex/state.json"), "utf8")); state.blocks[id] = { ...state.blocks[id], ...patch }; put("rex/state.json", state); };
  const host = (...args) => callHost(args, { env: adoptRex({ ...rex }) });
  return { dir, task, rex, herdr, socket, file, put, run, lines, block, host, takeover: (env = rex) => run(env, "takeover", "--dir", task, "--name", "改版") };
}
// callHost reads the binaries from this process's environment.
function inProcess(t, f) {
  const saved = { ...process.env };
  Object.assign(process.env, { REX_BIN: f.rex.REX_BIN, FAKE_REX_DIR: f.rex.FAKE_REX_DIR, FAKE_HERDR_DIR: f.rex.FAKE_HERDR_DIR });
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; });
}
const snapshot = (f) => JSON.parse(f.host("api", "snapshot").stdout).result.snapshot;
const agentOf = (f, id = SELF) => snapshot(f).agents.find((agent) => agent.pane_id === id);

test("a plain Rex shell is named as a pane of the default herdr server; herdr and Orca tabs keep their own names", () => {
  const adopted = adoptRex({ REX_BLOCK: SELF, HOME: "/h" });
  assert.deepEqual([adopted.HERDR_ENV, adopted.HERDR_PANE_ID, adopted.HERDR_SOCKET_PATH], ["1", SELF, "/h/.config/herdr/herdr.sock"]);
  assert.deepEqual(launchEnv(adopted), { REX_BLOCK: SELF, HOME: "/h" });
  const herdr = { REX_BLOCK: SELF, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/s" };
  assert.deepEqual(adoptRex({ ...herdr }), herdr);
  assert.deepEqual(launchEnv(herdr), herdr);
  assert.deepEqual(adoptRex({ REX_BLOCK: SELF, ORCA_TERMINAL_HANDLE: "term_1" }), { REX_BLOCK: SELF, ORCA_TERMINAL_HANDLE: "term_1" });
  assert.deepEqual(adoptRex({ REX_BLOCK: SELF, TMUX: "/tmp/tmux-1/default,1,0" }), { REX_BLOCK: SELF, TMUX: "/tmp/tmux-1/default,1,0" }, "tmux inside Rex is not a Rex tab");
  assert.deepEqual(adoptRex({ REX_BLOCK: "not a block" }), { REX_BLOCK: "not a block" });
});

test("the snapshot lists the Rex tab beside herdr's panes with Rex's own state and session", (t) => {
  const f = world(t); inProcess(t, f);
  for (const state of ["idle", "working", "blocked", "done"]) {
    f.block({ state });
    assert.equal(agentOf(f).agent_status, state);
  }
  assert.equal(agentOf(f).agent_session.value, "rex-session");
  assert.deepEqual(snapshot(f).panes.map((pane) => pane.pane_id), ["w1:p1", SELF]);
  assert.equal(snapshot(f).tabs.find((tab) => tab.tab_id === "window:1").label, "Window 1");
});

test("a tab Rex cannot read is unknown, a tab Rex says is gone is absent, a shell has no agent", (t) => {
  const f = world(t); inProcess(t, f);
  f.block({ unreadable: true });
  assert.equal(agentOf(f).agent_status, "unknown");
  assert.equal(agentOf(f).agent_session, undefined);
  f.put("rex/state.json", { down: true, blocks: {} });
  assert.equal(agentOf(f).agent_status, "unknown");
  f.put("rex/state.json", { blocks: {} });
  assert.deepEqual(snapshot(f).panes.map((pane) => pane.pane_id), ["w1:p1"]);
  f.put("rex/state.json", { blocks: { [SELF]: { window: "window:1", label: "x", cwd: f.dir } } });
  assert.ok(snapshot(f).panes.some((pane) => pane.pane_id === SELF));
  assert.equal(agentOf(f), undefined);
  f.block({ foreground: "claude" });
  assert.equal(agentOf(f).agent_status, "unknown");
});

test("a finished turn with only background work left reads as done, a running turn as working", (t) => {
  const f = world(t); inProcess(t, f);
  const state = () => JSON.parse(f.host("agent", "get", SELF).stdout).result.agent.agent_status;
  f.block({ state: "working", msg: "1 shell still running" });
  assert.equal(state(), "done");
  f.block({ state: "working", msg: "Check the server is still running" });
  assert.equal(state(), "working");
  f.block({ state: "working", msg: null });
  assert.equal(state(), "working");
});

test("a prompt is pasted and entered, and refused at a menu, a permission prompt or an unread state", (t) => {
  const f = world(t); inProcess(t, f);
  assert.equal(f.host("agent", "prompt", SELF, "第一行\n第二行").status, 0);
  assert.deepEqual(f.lines("rex/sends.jsonl"), [{ via: "paste", block: SELF, text: "第一行\n第二行" }, { via: "key", block: SELF, keys: ["enter"] }]);
  f.block({ state: "blocked", kind: "question" });
  assert.match(f.host("agent", "prompt", SELF, "x").stderr, /agent_blocked/);
  f.block({ state: null });
  assert.match(f.host("agent", "prompt", SELF, "x").stderr, /agent_unknown/);
  assert.equal(f.lines("rex/sends.jsonl").length, 2);
});

test("one unread answer, or a shell in front of leftover records, is unknown and never typed into", (t) => {
  const f = world(t); inProcess(t, f);
  for (const patch of [{ failing: "program_status" }, { failing: "process" }, { foreground: "zsh" }]) {
    f.block({ failing: null, foreground: null, ...patch });
    assert.deepEqual([agentOf(f).agent_status, agentOf(f).agent_session], ["unknown", undefined], JSON.stringify(patch));
    assert.match(f.host("agent", "prompt", SELF, "rm x").stderr, /agent_unknown/);
  }
  assert.deepEqual(f.lines("rex/sends.jsonl"), []);
});

test("a menu that opens while the text is pasted does not get Enter", (t) => {
  const f = world(t); inProcess(t, f);
  f.block({ blockedAfterPaste: true });
  assert.match(f.host("agent", "prompt", SELF, "x").stderr, /agent_blocked/);
  assert.deepEqual(f.lines("rex/sends.jsonl").map((row) => row.via), ["paste"]);
});

test("reading the screen leaves the scrollback out", (t) => {
  const f = world(t); inProcess(t, f);
  f.block({ rows: 2, screen: "捲走的\n畫面一\n畫面二" });
  assert.equal(f.host("pane", "read", SELF, "--source", "visible").stdout, "畫面一\n畫面二\n");
});

test("takeover from a plain Rex tab binds, renames the tab, and reports the same counts before and after", (t) => {
  const f = world(t);
  assert.equal(f.run(f.rex, "task-upgrade", "--dir", f.task).status, 0);
  const added = f.run(f.rex, "task", "item", "add", "--dir", f.task, "--group-title", "改版", "--title", "一件事", "--criterion", "做完", "--next", "開始");
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const result = f.takeover();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /身分核對：ok（登記檔 rex-session、herdr rex-session、本 session rex-session）/);
  assert.match(result.stdout, /帶過來的：ok（接手前後都是 未答問題 0、未完成項目 2、項目總數 2/);
  assert.equal(JSON.parse(fs.readFileSync(f.file("rex/state.json"))).blocks[SELF].label, "改版｜總指揮 v1");
  const [entry] = fs.readdirSync(f.file("registry")).map((name) => JSON.parse(fs.readFileSync(path.join(f.file("registry"), name))));
  assert.deepEqual([entry.handle, entry.scope.socket_path, entry.scope.session, entry.session_id], [SELF, f.socket, "", "rex-session"]);
});

test("the receipt says when a Rex commander compacts later than a commander should", (t) => {
  const f = world(t);
  assert.match(f.takeover({ ...f.rex, CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" }).stdout, /壓縮上限：略過（本 session 的上限是 400k，比總指揮的 300k 晚壓縮/);
  assert.match(f.takeover({ ...f.rex, CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000" }).stdout, /壓縮上限：ok/);
});

test("a Rex tab whose session is not this one is not made commander", (t) => {
  const f = world(t);
  f.block({ session: "someone-else" });
  const result = f.takeover();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /身分核對：失敗/);
});

test("with no panel polling the first message to the owner names the command to type", (t) => {
  const f = world(t);
  const first = f.takeover().stdout.split("給 使用者 的第一則")[1];
  assert.match(first, /請你打：\/reload-plugins（這個分頁 90 秒內沒有面板輪詢/);
});

test("taking over from a commander still open in herdr: it is named, and its watcher cannot come back", (t) => {
  const f = world(t);
  assert.equal(f.takeover(f.herdr).status, 0);
  const moved = f.takeover();
  assert.equal(moved.status, 0, moved.stdout + moved.stderr);
  assert.match(moved.stdout, /前一任 v1（w1:p1，分頁還開著，但已不是總指揮）/);
  const watch = spawnSync(process.execPath, [path.join(scripts, "watch.mjs"), "--takeover"], { cwd: f.dir, env: { ...f.herdr, WATCH_TIMEOUT_MS: "50", WATCH_INTERVAL_MS: "10" }, encoding: "utf8", timeout: 20_000 });
  assert.equal(watch.status, 1, watch.stdout);
  assert.match(watch.stdout, /總指揮已由 v2 在 Rex 接手，本 session 不是現任/);
});

test("after /clear the Rex commander's own tab can hang its watcher again", (t) => {
  const f = world(t);
  f.takeover();
  f.block({ session: "after-clear" });
  const watch = spawnSync(process.execPath, [path.join(scripts, "watch.mjs"), "--takeover"], { cwd: f.dir, env: { ...f.rex, CLAUDE_CODE_SESSION_ID: "after-clear", WATCH_TIMEOUT_MS: "50", WATCH_INTERVAL_MS: "10" }, encoding: "utf8", timeout: 20_000 });
  assert.doesNotMatch(watch.stdout, /不是現任/);
});

test("the Rex commander's watcher stops the older one although the two tabs speak different languages", async (t) => {
  const f = world(t);
  f.takeover(f.herdr);
  const watch = (env, ms) => spawn(process.execPath, [path.join(scripts, "watch.mjs"), "--takeover"], { cwd: f.dir, env: { ...env, WATCH_TIMEOUT_MS: String(ms), WATCH_INTERVAL_MS: "50" }, stdio: ["ignore", "pipe", "pipe"] });
  const older = watch({ ...f.herdr, LC_ALL: "en_US.UTF-8" }, 20_000);
  t.after(() => older.kill());
  const ended = new Promise((resolve) => older.once("exit", () => resolve("stopped")));
  const locks = () => fs.readdirSync(f.dir, { recursive: true }).filter((name) => path.basename(name) === "watcher.json");
  while (!locks().length) await new Promise((resolve) => setTimeout(resolve, 50));
  f.takeover();
  const newer = watch({ ...f.rex, LC_ALL: "zh_TW.UTF-8" }, 100);
  t.after(() => newer.kill());
  assert.equal(await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 8000, "still running"))]), "stopped");
  if (newer.exitCode === null) await new Promise((resolve) => newer.once("exit", resolve));
});

test("a herdr worker's notify reaches the Rex commander, and its watcher hands it over once idle", async (t) => {
  const f = world(t);
  f.takeover();
  const sent = f.run(f.herdr, "notify", "--dir", f.task, "--line", "線一", "--text", "做完了");
  assert.equal(sent.status, 0, sent.stdout);
  assert.match(sent.stdout, new RegExp(SELF));
  f.block({ state: "blocked", kind: "question" });
  const child = spawn(process.execPath, [path.join(scripts, "watch.mjs"), "--takeover"], { cwd: f.dir, env: { ...f.rex, WATCH_INTERVAL_MS: "50" } });
  t.after(() => child.kill("SIGKILL"));
  let out = "";
  child.stdout.on("data", (data) => { out += data; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.doesNotMatch(out, /做完了/, "a menu is open in the commander's tab");
  f.block({ state: "done", kind: undefined });
  await closed;
  assert.match(out, /\[收件匣\].*做完了/s);
});

test("a commander in Rex never opens a successor, without AUTO_HANDOFF_OFF; the owner's own request only writes the note", (t) => {
  const f = world(t);
  f.takeover();
  fs.mkdirSync(f.file("handoff"), { recursive: true });
  f.put("handoff/config.json", { enabled: true, ratio: 0.4 });
  const transcript = f.file("projects/p/rex-session.jsonl");
  const at = new Date().toISOString();
  const row = (type, message) => JSON.stringify({ type, timestamp: at, sessionId: "rex-session", message });
  const heavy = row("assistant", { role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", usage: { input_tokens: 900_000, output_tokens: 1 }, content: [{ type: "text", text: "好" }] });
  const stop = () => spawnSync(process.execPath, [path.join(root, "hooks/auto-handoff.mjs"), "stop"], { cwd: f.dir, env: f.rex, encoding: "utf8", input: JSON.stringify({ session_id: "rex-session", transcript_path: transcript, cwd: f.dir }) });
  const opened = () => f.lines("herdr/calls.log").some((args) => ["create", "start"].includes(args[1]));
  fs.writeFileSync(transcript, `${row("user", { role: "user", content: "做事" })}\n${heavy}\n`);
  assert.equal(stop().stdout, "");
  fs.appendFileSync(transcript, `${row("user", { role: "user", content: "<command-name>/worktree-console:handoff</command-name>" })}\n${heavy}\n`);
  assert.match(stop().stdout, /"decision":"block"/);
  stop();
  assert.match(stop().stdout, /Rex 裡的總指揮不換代，不自動開接班對話/);
  assert.equal(opened(), false);
  const next = f.run(f.rex, "commander-open", "--dir", f.task);
  assert.equal(next.status, 1);
  assert.match(next.stdout, /Rex 裡的總指揮不換代/);
  const beside = f.run(f.herdr, "commander-open", "--dir", f.task);
  assert.match(beside.stdout, new RegExp(`總指揮在 Rex 分頁 ${SELF}，不另開`));
  assert.equal(opened(), false);
});

const RULE = "─".repeat(20);
const box = (text) => `❯ 舊的一句\n${RULE}\n❯ ${text}\n${RULE}\n  狀態列`;

// A session the owner opened by hand in Rex, past the limit, with its note already asked for.
function handOpened(t, { background = false, queued = [], title = { type: "custom-title", customTitle: "手沖咖啡誌 v11" }, ...block } = {}) {
  const f = world(t);
  f.block({ screen: box(""), ...block });
  fs.mkdirSync(f.file("handoff"), { recursive: true });
  f.put("handoff/config.json", { enabled: true, ratio: 0.4 });
  const transcript = f.file("projects/p/rex-session.jsonl");
  const row = (type, message) => JSON.stringify({ type, timestamp: new Date().toISOString(), sessionId: "rex-session", message });
  const work = background ? [{ type: "tool_use", id: "bg1", name: "Bash", input: { command: "sleep 900", description: "長工作", run_in_background: true } }] : [];
  fs.writeFileSync(transcript, `${row("user", { role: "user", content: "做事" })}\n${JSON.stringify({ sessionId: "rex-session", ...title })}\n${row("assistant", { role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", usage: { input_tokens: 900_000, output_tokens: 1 }, content: [...work, { type: "text", text: "好" }] })}\n${queued.map((operation) => `${JSON.stringify({ type: "queue-operation", operation })}\n`).join("")}`);
  const env = { ...f.rex, AUTO_HANDOFF_POLL_MS: "20", AUTO_HANDOFF_DELIVER_MS: "400" };
  const stop = () => spawnSync(process.execPath, [path.join(root, "hooks/auto-handoff.mjs"), "stop"], { cwd: f.dir, env, encoding: "utf8", input: JSON.stringify({ session_id: "rex-session", transcript_path: transcript, cwd: f.dir, permission_mode: "auto" }) });
  const asked = JSON.parse(stop().stdout);
  assert.equal(asked.decision, "block");
  const note = f.file("handoff/notes/rex-session.md");
  fs.mkdirSync(path.dirname(note), { recursive: true });
  fs.writeFileSync(note, "# 交棒\n");
  const rexState = () => JSON.parse(fs.readFileSync(f.file("rex/state.json"), "utf8"));
  const gone = async () => { for (let i = 0; i < 100; i++) { if (!rexState().blocks[SELF]) return true; await new Promise((r) => setTimeout(r, 30)); } return false; };
  const herdrOpened = () => f.lines("herdr/calls.log").some((args) => ["create", "start"].includes(args[1]));
  return { f, stop, note, rexState, gone, herdrOpened, event: () => JSON.parse(fs.readFileSync(f.file("handoff/events/rex-session.json"), "utf8")) };
}

test("a hand-opened Rex session past the limit is followed by one in a Rex tab beside it, never in herdr", async (t) => {
  const h = handOpened(t);
  h.stop();
  const [opened] = h.rexState().opened;
  assert.equal(opened.beside, SELF);
  assert.equal(opened.focus, false);
  assert.deepEqual(opened.command.slice(0, -1), ["claude", "-n", "手沖咖啡誌 v12", "--permission-mode", "auto"]);
  assert.ok(opened.command.at(-1).includes(h.note));
  assert.equal(await h.gone(), true);
  assert.equal(h.event().status, "done");
  assert.equal(h.herdrOpened(), false);
});

test("a Rex tab nobody named passes on what Claude calls the conversation, a named one its own label", (t) => {
  const title = { type: "ai-title", aiTitle: "購物車頁" };
  for (const [label, name] of [["Window 1a2b3c4d", "購物車頁 v2"], ["文件整理", "文件整理 v2"]]) {
    const h = handOpened(t, { title, label });
    h.stop();
    assert.equal(h.rexState().opened[0].command[2], name);
    assert.equal(h.event().namingErrors, undefined);
  }
});

test("the old Rex tab stays while background work runs or unsent words sit in its box, and says why", async (t) => {
  for (const [options, why] of [[{ background: true }, /還有 1 件背景工作在跑/], [{ screen: box("打到一半") }, /還沒送出的字/], [{ screen: "" }, /讀不到輸入框/], [{ queued: ["enqueue", "dequeue", "enqueue"] }, /又送來的訊息還沒處理/]]) {
    const h = handOpened(t, options);
    assert.match(h.stop().stdout, why);
    await new Promise((r) => setTimeout(r, 300));
    const { blocks, opened } = h.rexState();
    assert.equal(opened.length, 1);
    assert.equal(blocks[SELF].label, "手沖咖啡誌 v11（已交接）");
    assert.equal(h.event().oldPaneKept, true);
  }
});

test("a Rex successor that cannot open or never got its instruction leaves the old tab alone and says so", async (t) => {
  for (const [patch, step] of [[{ refuseNew: true }, /卡在「開新分頁」/], [{ silent: true }, /卡在「確認接手指令送達」/]]) {
    const h = handOpened(t);
    h.f.put("rex/state.json", { ...h.rexState(), ...patch });
    assert.match(h.stop().stdout, step);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(h.rexState().blocks[SELF]);
    assert.equal(h.herdrOpened(), false);
    assert.equal(h.event().status, "failed");
  }
});

test("unsent text is told from Claude's greyed suggestion, whatever colour it has", (t) => {
  const f = world(t); inProcess(t, f);
  const read = (text) => { f.block({ screen: box(text) }); return unsentText(SELF); };
  assert.equal(read(""), "empty");
  assert.equal(read("\x1b[2m搬結帳模組\x1b[0m"), "empty");
  assert.equal(read("\x1b[38;5;2m綠字\x1b[0m"), "typed");
  assert.equal(read("\x1b[2m\x1b[0m\n  第二行"), "typed");
});

test("the console can tell whether a Rex tab's shell is in front", (t) => {
  const f = world(t); inProcess(t, f);
  f.block({ session: null, state: null, foreground: "node" });
  const ask = () => f.host("pane", "process-info", "--pane", SELF);
  assert.equal(JSON.parse(ask().stdout).result.process_info.foreground_processes[0].name, "node");
  f.block({ foreground: "zsh" });
  assert.equal(JSON.parse(ask().stdout).result.process_info.foreground_processes[0].name, "zsh");
});

test("without a registered Rex tab, herdr's snapshot passes through untouched and Rex is never asked", (t) => {
  const f = world(t); inProcess(t, f);
  f.put("rex/state.json", { blocks: { [OTHER]: { window: "window:2", label: "別人的", state: "idle", session: "other-session", cwd: f.dir } } });
  const res = callHost(["api", "snapshot"], { env: f.herdr });
  assert.deepEqual(JSON.parse(res.stdout).result.snapshot.panes.map((pane) => pane.pane_id), ["w1:p1"]);
});

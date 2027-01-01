import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCoreTask } from "../skills/worktree-console/scripts/task-core-home.mjs";
import { registryKey } from "../skills/worktree-console/scripts/task-home.mjs";
import { processStamp, readCommanderScope, scopeStatePath } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { TAKEOVER_HEAD } from "../hooks/auto-handoff.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "skills/worktree-console/scripts/console.mjs");
function fixture(t, { shared = false, labels = [] } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-takeover-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const herdr = path.join(dir, "herdr"), registry = path.join(dir, "registry"), notes = path.join(dir, "notes");
  for (const folder of [herdr, notes]) fs.mkdirSync(folder);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HERDR_|AUTO_HANDOFF_|FAKE_HERDR|CLAUDE_CODE_SESSION_ID)/.test(key))), HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", HERDR_BIN: path.join(root, "test/fixtures/worktree-console/fake-herdr.mjs"), FAKE_HERDR_DIR: herdr, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(dir, "receipts"), WORKTREE_CONSOLE_HOME: path.join(dir, "console"), WORKTREE_CONSOLE_TASKS_DIR: path.join(dir, "tasks"), CLAUDE_PROJECTS_DIR: path.join(dir, "projects"), CLAUDE_CODE_SESSION_ID: "session-one", TAKEOVER_PANEL_WAIT_MS: "0" };
  const task = createCoreTask("接手測試", { env, bind: (folder) => folder });
  const panes = [{ pane_id: "w1:p1", tab_id: "w1:t1", label: "原分頁", cwd: dir }];
  if (shared) panes.push({ pane_id: "w1:p2", tab_id: "w1:t1", label: "原分頁", cwd: dir });
  labels.forEach((label, i) => panes.push({ pane_id: `w1:p${i + 50}`, tab_id: `w1:t${i + 50}`, label, cwd: dir }));
  const stateFile = path.join(herdr, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ panes, agents: [] }));
  const run = (...args) => spawnSync(process.execPath, [script, "takeover", "--dir", task, "--name", "測試", ...args], { env, encoding: "utf8" });
  const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const receipts = () => fs.readFileSync(path.join(task, ".console/takeovers.json"), "utf8");
  const binding = path.join(registry, `${registryKey(env)}.json`);
  return { dir, task, env, notes, run, state, receipts, binding, herdr };
}
function success(result) { assert.equal(result.status, 0, result.stdout + result.stderr); }
test("takeover binds, names the tab and prints a receipt with the next generation", (t) => {
  const f = fixture(t, { labels: ["測試｜總指揮 v7"] });
  const result = f.run(); success(result);
  assert.equal(JSON.parse(fs.readFileSync(f.binding)).task, f.task);
  assert.equal(f.state().panes[0].label, "測試｜總指揮 v8");
  assert.match(result.stdout, /takeover-receipt: gen=8 pane=w1:p1 session=session-one ok=10\/11 owner=2 status=incomplete/);
  assert.match(result.stdout, /現況：ok/);
});
test("離座時接手收據的第一則只貼接手那段、不貼 task status", (t) => {
  const f = fixture(t);
  assert.match(f.run().stdout, /給 使用者 的第一則（原樣貼，接著貼 task status）/);
  fs.mkdirSync(f.env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true }));
  assert.match(f.run().stdout, /給 使用者 的第一則（本人離座中：只貼這段、不貼 task status，本人打「回座」時 hook 會附上狀況）/);
});
test("rerun in the same session keeps the generation and changes nothing", (t) => {
  const f = fixture(t); success(f.run());
  const receipts = f.receipts(), binding = fs.readFileSync(f.binding, "utf8"), state = f.state();
  success(f.run());
  assert.equal(f.receipts(), receipts); assert.equal(fs.readFileSync(f.binding, "utf8"), binding); assert.deepEqual(f.state(), state);
});
test("a second session gets the next generation (lock + takeovers.json)", (t) => {
  const f = fixture(t); success(f.run()); f.env.CLAUDE_CODE_SESSION_ID = "session-two"; success(f.run());
  assert.deepEqual(JSON.parse(f.receipts()).map((r) => [r.gen, r.session]), [[1, "session-one"], [2, "session-two"]]);
});
test("shared tab is not renamed", (t) => {
  const f = fixture(t, { shared: true }); const result = f.run(); success(result);
  assert.match(result.stdout, /分頁名稱：略過（共用分頁）/); assert.equal(f.state().panes[0].label, "原分頁");
});
test("README with an unknown first line is left untouched", (t) => {
  const f = fixture(t); const file = path.join(f.notes, "README.md"); const text = "# 原始筆記\n現任總指揮 session：舊\n"; fs.writeFileSync(file, text);
  const result = f.run("--notes", f.notes); success(result); assert.match(result.stdout, /第 1 行格式不符/); assert.equal(fs.readFileSync(file, "utf8"), text);
});
test("README lines 1-2 are rewritten and every other line is kept", (t) => {
  const f = fixture(t); const file = path.join(f.notes, "README.md"); const tail = "\r\n任務：其他\r\n原文  \r\n";
  fs.writeFileSync(file, `home: /x｜現任總指揮：舊｜總指揮 v59\r\n現任總指揮 session：舊\r\n${tail}`);
  success(f.run("--notes", f.notes)); const text = fs.readFileSync(file, "utf8");
  assert.ok(text.startsWith("home: /x｜現任總指揮：測試｜總指揮 v60\r\n現任總指揮 session：session-one（v60，pane w1:p1，")); assert.ok(text.endsWith(tail));
  const time = fs.statSync(file).mtimeMs; success(f.run("--notes", f.notes)); assert.equal(fs.readFileSync(file, "utf8"), text); assert.equal(fs.statSync(file).mtimeMs, time);
});
test("predecessor tabs are listed, never closed", (t) => {
  const f = fixture(t, { labels: ["測試｜總指揮 v2（已交接）", "測試｜總指揮 v3", "其他｜總指揮 v9"] }); const result = f.run(); success(result);
  assert.match(result.stdout, /保留：測試｜總指揮 v2（已交接）（w1:p50）/); assert.match(result.stdout, /保留：測試｜總指揮 v3（w1:p51）/); assert.equal(f.state().panes.length, 4);
  const calls = fs.readFileSync(path.join(f.herdr, "calls.log"), "utf8").trim().split("\n").map(JSON.parse); assert.ok(!calls.some((args) => args.includes("close")));
});
test("--launch spawns claude -n with the takeover prompt", (t) => {
  const f = fixture(t); const output = path.join(f.dir, "argv.json"), bin = path.join(f.dir, "claude.mjs");
  fs.writeFileSync(bin, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)));\nprocess.exit(7);\n`); fs.chmodSync(bin, 0o755); f.env.WTC_CLAUDE_BIN = bin;
  const result = f.run("--launch"); assert.equal(result.status, 7, result.stdout + result.stderr);
  const args = JSON.parse(fs.readFileSync(output)); assert.deepEqual(args.slice(0, 8), ["-n", "測試｜總指揮 v1", "--model", "opus[1m]", "--effort", "high", "--settings", '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"300000","AUTO_HANDOFF_OFF":"1"}}']); assert.ok(args[8].startsWith(TAKEOVER_HEAD)); assert.ok(args[8].includes(f.task)); assert.equal(f.state().panes[0].label, "原分頁"); assert.equal(fs.existsSync(path.join(f.task, ".console/takeovers.json")), false); assert.match(result.stdout, /takeover-receipt:/); assert.doesNotMatch(result.stdout, /- watcher：|- 現況：/);
});

// One pane can run several Claude sessions in a row; herdr then still names the first one (seen on a real commander).
test("takeover reports this session to herdr when herdr still names an older one", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.herdr, "state.json"), JSON.stringify({ ...f.state(), agents: [{ agent: "claude", pane_id: "w1:p1", agent_status: "idle", agent_session: { kind: "id", value: "session-old" } }] }));
  const result = f.run(); success(result);
  assert.match(result.stdout, /身分核對：ok（登記檔 session-one、herdr session-one、本 session session-one）/);
  assert.equal(f.state().agents[0].agent_session.value, "session-one");
});
test("an entry for the same task naming an older session is rebound", (t) => {
  const f = fixture(t); success(f.run());
  f.env.CLAUDE_CODE_SESSION_ID = "session-two"; success(f.run());
  assert.equal(JSON.parse(fs.readFileSync(f.binding)).session_id, "session-two");
});
test("herdr that keeps the old session fails the identity step, prints the three ids and leaves the README alone", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.herdr, "state.json"), JSON.stringify({ ...f.state(), agents: [{ agent: "claude", pane_id: "w1:p1", agent_status: "idle", agent_session: { kind: "id", value: "session-old" } }] }));
  f.env.FAKE_HERDR_STALE_SESSION = "1";
  const file = path.join(f.notes, "README.md"); const text = "home: /x｜現任總指揮：舊｜總指揮 v59\n現任總指揮 session：舊\n"; fs.writeFileSync(file, text);
  const result = f.run("--notes", f.notes);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /身分核對：失敗（身分不一致：登記檔 session-one、herdr session-old、本 session session-one）/);
  assert.match(result.stdout, /筆記 README：略過（身分未核對，不宣告新任）/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});
test("identity prints the three ids and --sync aligns them", (t) => {
  const f = fixture(t); success(f.run());
  f.env.CLAUDE_CODE_SESSION_ID = "session-new";
  const identity = (...args) => spawnSync(process.execPath, [script, "identity", ...args], { env: f.env, encoding: "utf8" });
  const check = identity();
  assert.equal(check.status, 1);
  assert.match(check.stdout, /現在：登記檔 session-one、herdr session-one、本 session session-new/);
  assert.match(check.stdout, /identity --sync/);
  const synced = identity("--sync"); success(synced);
  assert.match(synced.stdout, /已同步：登記檔 session-new、herdr session-new、本 session session-new/);
  assert.equal(identity().status, 0);
});

test("an older commander rerunning takeover does not announce itself over a newer one", (t) => {
  const f = fixture(t); const file = path.join(f.notes, "README.md");
  fs.writeFileSync(file, "home: /x｜現任總指揮：舊｜總指揮 v59\n現任總指揮 session：舊\n");
  success(f.run("--notes", f.notes));
  f.env.CLAUDE_CODE_SESSION_ID = "session-two";
  success(f.run("--notes", f.notes));
  const newer = fs.readFileSync(file, "utf8");
  assert.match(newer, /總指揮 v61\n現任總指揮 session：session-two/);
  f.env.CLAUDE_CODE_SESSION_ID = "session-one";
  const older = f.run("--notes", f.notes);
  assert.equal(older.status, 1, older.stdout);
  assert.match(older.stdout, /筆記 README：失敗（已有較新的總指揮 v61，不改 README）/);
  assert.equal(fs.readFileSync(file, "utf8"), newer);
});
test("--launch leaves the notes README to the new session", (t) => {
  const f = fixture(t); const output = path.join(f.dir, "argv.json"), bin = path.join(f.dir, "claude.mjs");
  fs.writeFileSync(bin, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(output)}, "[]");\n`); fs.chmodSync(bin, 0o755); f.env.WTC_CLAUDE_BIN = bin;
  const file = path.join(f.notes, "README.md"); const text = "home: /x｜現任總指揮：舊｜總指揮 v59\n現任總指揮 session：舊\n"; fs.writeFileSync(file, text);
  const result = f.run("--launch", "--notes", f.notes); success(result);
  assert.match(result.stdout, /筆記 README：略過（新 session 接手時由它的 takeover 寫入）/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});
test("a rerun with a new --name keeps the generation and renames", (t) => {
  const f = fixture(t); success(f.run());
  const renamed = spawnSync(process.execPath, [script, "takeover", "--dir", f.task, "--name", "新名"], { env: f.env, encoding: "utf8" }); success(renamed);
  assert.equal(f.state().panes[0].label, "新名｜總指揮 v1");
  assert.deepEqual(JSON.parse(f.receipts()).map((r) => [r.gen, r.name]), [[1, "新名｜總指揮 v1"]]);
});
test("a Markdown task's generation lock left by a killed run is reclaimed", (t) => {
  const f = fixture(t);
  const md = path.join(f.dir, "md-task"); fs.mkdirSync(path.join(md, ".console"), { recursive: true });
  fs.writeFileSync(path.join(md, "board.md"), "## 待辦\n"); fs.writeFileSync(path.join(md, "README.md"), "# md\n");
  fs.writeFileSync(path.join(md, ".console", "takeover.lock"), JSON.stringify({ pid: 999999, start: "gone", token: "dead" }));
  const result = spawnSync(process.execPath, [script, "takeover", "--dir", md, "--name", "md"], { env: f.env, encoding: "utf8" });
  assert.match(result.stdout, /代數：ok/, result.stdout);
  assert.equal(fs.existsSync(path.join(md, ".console", "takeover.lock")), false);
});
test("a watcher lock whose pid now belongs to another process is not a running watcher", (t) => {
  const f = fixture(t); success(f.run());
  const file = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", { key: f.task });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, stamp: "another start", token: "x", scope: f.task }));
  assert.match(f.run().stdout, /watcher：要你做：在背景執行/);
});

test("--launch names the new session with the generation its own takeover then takes", (t) => {
  const f = fixture(t, { labels: ["測試｜總指揮 v4"] }); const output = path.join(f.dir, "argv.json"), bin = path.join(f.dir, "claude.mjs");
  fs.writeFileSync(bin, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)));\n`); fs.chmodSync(bin, 0o755); f.env.WTC_CLAUDE_BIN = bin;
  f.env.CLAUDE_CODE_SESSION_ID = "";
  success(f.run("--launch"));
  assert.equal(JSON.parse(fs.readFileSync(output))[1], "測試｜總指揮 v5");
  f.env.CLAUDE_CODE_SESSION_ID = "launched-session";
  const own = f.run(); success(own);
  assert.match(own.stdout, /takeover-receipt: gen=5 /);
  assert.equal(f.state().panes[0].label, "測試｜總指揮 v5");
});
test("two takeovers reclaiming the same dead Markdown lock never both hold it", (t) => {
  const f = fixture(t);
  const md = path.join(f.dir, "md-race"); fs.mkdirSync(path.join(md, ".console"), { recursive: true });
  fs.writeFileSync(path.join(md, "board.md"), "## 待辦\n"); fs.writeFileSync(path.join(md, "README.md"), "# md\n");
  fs.writeFileSync(path.join(md, ".console", "takeover.lock"), JSON.stringify({ pid: 999999, start: "gone", token: "dead" }));
  const runs = ["s-a", "s-b"].map((session) => spawn(process.execPath, [script, "takeover", "--dir", md, "--name", "md"], { env: { ...f.env, CLAUDE_CODE_SESSION_ID: session } }));
  return Promise.all(runs.map((child) => new Promise((resolve) => {
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; }); child.stderr.on("data", (chunk) => { out += chunk; });
    child.on("close", () => resolve(out));
  }))).then((outs) => {
    const log = path.join(md, ".console", "takeovers.json");
    const gens = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, "utf8")).map((r) => r.gen).sort() : [];
    // Each may meet the other's claim and step back, so nobody winning is allowed, but only for that reason.
    if (!gens.length) for (const out of outs) assert.match(out, /另一個 takeover 正在分配代數/);
    assert.equal(new Set(gens).size, gens.length, `duplicate generations ${gens}`);
    assert.equal(fs.existsSync(path.join(md, ".console", "takeover.lock")), false);
  });
});

// What makes a takeover complete beyond the script's own steps: the watcher, the Claude session name and the panel.
function finish(f, { panel = true, title = "測試｜總指揮 v1" } = {}) {
  const scope = readCommanderScope({ env: f.env, selfHandle: "w1:p1", sessionId: "session-one" });
  const file = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "focus.json", scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ modsAt: Date.now(), modsPanes: { [panel === true ? "w1:p1" : panel || "w1:p77"]: Date.now() } }));
  const watcher = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "watcher.json", scope);
  fs.mkdirSync(path.dirname(watcher), { recursive: true });
  fs.writeFileSync(watcher, JSON.stringify({ pid: process.pid, stamp: processStamp(process.pid) }));
  const transcript = path.join(f.env.CLAUDE_PROJECTS_DIR, "here", "session-one.jsonl");
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ type: "custom-title", sessionId: "session-one", customTitle: title }) + "\n");
}
test("no poll from this pane's mod asks the owner for /reload-plugins, apart from the rows that hold the status", (t) => {
  const f = fixture(t); success(f.run());
  finish(f, { panel: "w1:p8" });
  const result = f.run(); success(result);
  assert.match(result.stdout, /請 使用者 做（只有本人能打，不算進 status）：\n- 面板：\/reload-plugins.*目前在輪詢的是同任務的別的分頁/);
  assert.doesNotMatch(result.stdout, /- 面板：要你做/);
  assert.match(result.stdout, /owner=1 status=complete/);
});
const focusOf = (f, session = f.env.CLAUDE_CODE_SESSION_ID) => {
  const result = spawnSync(process.execPath, [script, "focus", "--session", session], { env: f.env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout.trim().split("\n").at(-1));
};
test("a fresh takeover without the console skill registers the pane, completes and gets the band", (t) => {
  const f = fixture(t);
  assert.equal(focusOf(f).active, false, "not a console before the takeover");
  success(f.run());
  finish(f, { panel: "w1:p77" });
  const result = f.run(); success(result);
  assert.match(result.stdout, /- 面板：ok（已登記為中控台；這個分頁的 mod 有在輪詢/);
  assert.match(result.stdout, /ok=13\/13 owner=0 status=complete/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "utf8")).includes("w1:p1"));
  assert.equal(focusOf(f).active, true);
  // The watcher and board register a console through isConsoleSession: the receipt is enough there too.
  const isConsole = (session) => spawnSync(process.execPath, ["--input-type=module", "-e", `import { isConsoleSession } from ${JSON.stringify(path.join(root, "skills/worktree-console/scripts/log.mjs"))}; process.stdout.write(String(isConsoleSession(${JSON.stringify(session)})))`], { env: f.env, encoding: "utf8" }).stdout;
  assert.equal(isConsole("session-one"), "true");
  assert.equal(isConsole("spare-session"), "false");
});
test("a pane bound to the task without a takeover receipt, or another session in the commander's pane, gets no band", (t) => {
  const f = fixture(t);
  const bind = spawnSync(process.execPath, [script, "task-bind", f.task], { env: { ...f.env, HERDR_PANE_ID: "w1:p2" }, encoding: "utf8" });
  success(bind);
  assert.equal(focusOf({ env: { ...f.env, HERDR_PANE_ID: "w1:p2", CLAUDE_CODE_SESSION_ID: "worker" } }).active, false);
  success(f.run());
  assert.equal(focusOf(f).active, true);
  assert.equal(focusOf(f, "spare-session").active, false);
});
test("a predecessor resumed in its old pane after a newer takeover gets no receipt-based band", (t) => {
  const f = fixture(t);
  success(f.run());
  const other = { ...f.env, HERDR_PANE_ID: "w1:p9", CLAUDE_CODE_SESSION_ID: "session-two" };
  fs.writeFileSync(path.join(f.herdr, "state.json"), JSON.stringify({ ...f.state(), panes: [...f.state().panes, { pane_id: "w1:p9", tab_id: "w1:t9", label: "新分頁", cwd: f.dir }] }));
  success(spawnSync(process.execPath, [script, "takeover", "--dir", f.task, "--name", "測試"], { env: other, encoding: "utf8" }));
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  fs.rmSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "focus.json"), { force: true });
  assert.equal(focusOf(f).active, false, "gen 1 is not the commander any more");
  assert.equal(focusOf({ env: other }).active, true);
});
test("watcher running, session renamed and the panel polled make a complete takeover", (t) => {
  const f = fixture(t); success(f.run());
  finish(f);
  const result = f.run(); success(result);
  assert.match(result.stdout, /- 面板：ok（本分頁最近有面板輪詢/);
  assert.match(result.stdout, /- Claude session 名稱：ok/);
  assert.match(result.stdout, /- watcher：ok/);
  assert.match(result.stdout, /ok=13\/13 owner=0 status=complete/);
});
test("a stale item untouched since this generation's receipt holds the takeover until it is disposed of", (t) => {
  const f = fixture(t);
  const task = (...args) => spawnSync(process.execPath, [script, "task", ...args, "--dir", f.task], { env: f.env, encoding: "utf8" });
  const group = task("item", "add", "--group", "--title", "面板", "--id", "group-1");
  assert.equal(group.status, 0, group.stdout + group.stderr);
  const added = task("item", "add", "--parent", "group-1", "--title", "驗收面板", "--criterion", "畫面正確", "--next", "等 Morgan reload 後驗", "--id", "wait-1");
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const envelope = path.join(f.dir, "revisit.json");
  fs.writeFileSync(envelope, JSON.stringify({ commandId: "revisit-1", expectedRevision: JSON.parse(fs.readFileSync(path.join(f.task, "task-state.json"), "utf8")).revision, actor: { host: "local", id: "task-cli" },
    data: { id: "wait-1", changes: { revisitAt: new Date(Date.now() - 60_000).toISOString() } } }));
  const past = task("item", "update", "--file", envelope);
  assert.equal(past.status, 0, past.stdout + past.stderr);
  success(f.run());
  finish(f);
  const held = f.run(); success(held);
  assert.match(held.stdout, /- 過時項目：要你做：.*task sweep --dir .*逐項處置（1 項：回頭日已過 1/);
  assert.match(held.stdout, /status=incomplete/);
  const sweep = task("sweep");
  assert.equal(sweep.status, 0, sweep.stderr);
  assert.match(sweep.stdout, /- \[回頭日已過\] 驗收面板（wait-1）· 0 天沒動\n    item park --id wait-1 --reason/);
  const parked = task("item", "cancel", "--id", "wait-1", "--reason", "不做了");
  assert.equal(parked.status, 0, parked.stdout + parked.stderr);
  const done = f.run(); success(done);
  assert.match(done.stdout, /- 過時項目：ok/);
  assert.match(done.stdout, /status=complete/);
});
test("a session named otherwise is renamed by this pane's mod at turn end, not by the owner", (t) => {
  const f = fixture(t); success(f.run());
  finish(f, { title: "別的名字" });
  const result = f.run(); success(result);
  assert.match(result.stdout, /- Claude session 名稱：ok（這輪結束時面板 mod 自動改名為 測試｜總指揮 v1；沒改成就打 \/rename 測試｜總指揮 v1）/);
  assert.doesNotMatch(result.stdout, /請你打：\/rename/);
  const request = JSON.parse(fs.readFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "renames", "session-one.json"), "utf8"));
  assert.equal(request.title, "測試｜總指揮 v1");
});
test("a tab the launcher already named with the next generation keeps that number", (t) => {
  const f = fixture(t, { labels: ["測試｜總指揮 v2"] });
  fs.writeFileSync(path.join(f.notes, "README.md"), "現任總指揮：測試｜總指揮 v3（claude｜herdr w1:p9）\n");
  const file = path.join(f.herdr, "state.json"), state = f.state();
  state.panes[0].label = "測試｜總指揮 v4";
  fs.writeFileSync(file, JSON.stringify(state));
  const result = f.run("--notes", f.notes); success(result);
  assert.match(result.stdout, /takeover-receipt: gen=4 /);
  assert.equal(f.state().panes[0].label, "測試｜總指揮 v4");
});
test("a new session in a tab still named for the recorded generation takes the next one", (t) => {
  const f = fixture(t); success(f.run());
  f.env.CLAUDE_CODE_SESSION_ID = "session-two";
  const result = f.run(); success(result);
  assert.match(result.stdout, /takeover-receipt: gen=2 /);
});
test("a rerun drops the rename request an earlier run left once the session already has its name", (t) => {
  const f = fixture(t); success(f.run());
  finish(f);
  const request = path.join(f.env.WORKTREE_CONSOLE_HOME, "renames", "session-one.json");
  fs.mkdirSync(path.dirname(request), { recursive: true });
  fs.writeFileSync(request, JSON.stringify({ title: "測試｜總指揮 v2" }));
  success(f.run());
  assert.equal(fs.existsSync(request), false);
});
test("without this pane's mod polling, /rename stays the owner's to type", (t) => {
  const f = fixture(t); success(f.run());
  finish(f, { title: "別的名字", panel: "w1:p77" });
  assert.match(f.run().stdout, /請 使用者 做（只有本人能打，不算進 status）：\n(?:- .*\n)*- Claude session 名稱：\/rename 測試｜總指揮 v1/);
  assert.equal(fs.existsSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "renames", "session-one.json")), false);
});
test("--locate lists notes folders whose home is here, with their state folder and newest handoff, and changes nothing", (t) => {
  const f = fixture(t);
  const home = path.join(f.dir, "my repo");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(f.notes, "README.md"), `home: ${home}｜現任總指揮：測試｜總指揮 v4\n待辦正本：魔改版任務 ${f.task}（說明）\n`);
  for (const n of [2, 3]) fs.writeFileSync(path.join(f.notes, `handoff-v${n}.md`), "x");
  fs.mkdirSync(path.join(f.env.COMMANDER_RECEIPTS_DIR, "spawned"), { recursive: true });
  fs.writeFileSync(path.join(f.env.COMMANDER_RECEIPTS_DIR, "spawned", "w.receipt"), `handoff-receipt mode=worker gen=1 handle=w1:p5 worktree=${JSON.stringify(home)} doc=${JSON.stringify(path.join(f.notes, "lines", "a", "handoff-v1.md"))} host=herdr\n`);
  const result = spawnSync(process.execPath, [script, "takeover", "--locate"], { env: f.env, encoding: "utf8", cwd: home });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`筆記：${f.notes}`), result.stdout);
  assert.ok(result.stdout.includes(`正本：${f.task}`));
  assert.ok(result.stdout.includes(`最新交接：${path.join(f.notes, "handoff-v3.md")}`));
  assert.ok(result.stdout.includes(`takeover --dir ${f.task} --notes ${f.notes}`));
  assert.equal(fs.existsSync(f.binding), false, "nothing bound");
  const elsewhere = spawnSync(process.execPath, [script, "takeover", "--locate"], { env: f.env, encoding: "utf8", cwd: f.dir });
  assert.equal(elsewhere.status, 1);
  assert.match(elsewhere.stdout, /找不到/);
});

// A fork task state holding one commander claim at generation 3 whose handoff asked two hours ago and was never confirmed.
function claimedTask(f, { successorPane = "w1:p25", role = "commander", hoursAgo = 2 } = {}) {
  const now = new Date().toISOString(), asked = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const owner = { host: "herdr", id: "old-commander" };
  fs.writeFileSync(path.join(f.task, "task-state.json"), JSON.stringify({ schemaVersion: 1, taskId: "takeover-claims", revision: 0, title: "接手測試", timezone: "Asia/Taipei", createdAt: now, updatedAt: now,
    items: [], questions: [], decisions: [], authorizations: [], lines: [], runs: [], reports: [], events: [],
    claims: [{ id: "c".repeat(64), role, generation: 3, owner, successor: null, phase: "unknown", nextAction: "核對原交棒請求",
      hostIds: { pane: "w1:p9", session: owner.id, socket: "/fixture/herdr.sock", scope: "fixture", successorPane, launchLabel: "h-cccccccccc" },
      handoffRequest: { id: "handoff:old-commander", reason: "接續任務", requestedAt: asked, sourceGeneration: 3 } }] }));
  return JSON.parse(fs.readFileSync(path.join(f.task, "task-state.json"), "utf8")).claims[0];
}
const stateOf = (f) => JSON.parse(fs.readFileSync(path.join(f.task, "task-state.json"), "utf8"));
test("an unconfirmed handoff whose successor pane is gone is voided by the verified commander and the row reads 0", (t) => {
  const f = fixture(t);
  const claim = claimedTask(f);
  const result = f.run(); success(result);
  assert.match(result.stdout, /- 未確認交棒：ok（0 筆，已自動作廢 1 筆目的分頁已不在的）/);
  const after = stateOf(f).claims.find((entry) => entry.id === claim.id);
  assert.equal(after.phase, "void");
  assert.equal(after.lapsed, "目的分頁已不在，自動作廢");
  assert.deepEqual(after.voidedBy, { host: "herdr", id: "session-one" });
});
test("an unconfirmed commander handoff whose successor pane is still open holds the takeover and prints the commands that void it, no question", (t) => {
  const f = fixture(t, { labels: ["別的分頁"] });
  const claim = claimedTask(f, { successorPane: "w1:p50" });
  const result = f.run(); success(result);
  assert.match(result.stdout, /- 未確認交棒：1 筆；要你做：照下列指令作廢（claim cccccccccccc（commander 第 3 代，目的 pane w1:p50）→ 自己作廢、不問 使用者：/);
  assert.match(result.stdout, new RegExp(`authorization record --dir .* --scope ${claim.id} .*claim reconcile --dir .* --id ${claim.id} --void --authorization <授權 id>`));
  assert.match(result.stdout, /status=incomplete/);
  assert.equal(stateOf(f).claims[0].phase, "unknown", "沒作廢前照樣擋著");
  assert.equal(stateOf(f).questions.length, 0);
  const task = (...args) => spawnSync(process.execPath, [script, "task", ...args, "--dir", f.task], { env: f.env, encoding: "utf8" });
  const auth = task("authorization", "record", "--scope", claim.id, "--text", "作廢未確認的總指揮交棒", "--source", "外掛常設規則：未確認的總指揮交棒由總指揮自己作廢，不問擁有者");
  success(auth);
  const authId = stateOf(f).authorizations.at(-1).id;
  success(task("claim", "reconcile", "--id", claim.id, "--void", "--authorization", authId, "--reason", "接手時未確認"));
  assert.equal(stateOf(f).claims[0].phase, "void");
  const again = f.run(); success(again);
  assert.match(again.stdout, /- 未確認交棒：ok（0 筆）/);
  assert.equal(stateOf(f).questions.length, 0);
});
test("the handoff that launched this very pane is confirmed by its verified commander, not asked about", (t) => {
  const f = fixture(t);
  claimedTask(f, { successorPane: "w1:p1" });
  const result = f.run(); success(result);
  assert.match(result.stdout, /- 未確認交棒：ok（0 筆，已確認 1 筆接到本分頁的）/);
  const claim = stateOf(f).claims[0];
  assert.equal(claim.phase, "confirmed");
  assert.deepEqual(claim.successor, { host: "herdr", id: "session-one" });
  assert.equal(stateOf(f).questions.length, 0);
});
test("a handoff requested minutes ago is still being confirmed: no void, no question, no hold", (t) => {
  const f = fixture(t, { labels: ["別的分頁"] });
  claimedTask(f, { successorPane: "w1:p50", hoursAgo: 0.1 });
  const result = f.run(); success(result);
  assert.match(result.stdout, /- 未確認交棒：ok（0 筆，另 1 筆剛送出、還在確認/);
  assert.equal(stateOf(f).claims[0].phase, "unknown");
  assert.equal(stateOf(f).questions.length, 0);
});
test("a worker chain's claim is left to its own lapse, not voided by the takeover", (t) => {
  const f = fixture(t);
  claimedTask(f, { role: "worker:a" });
  const result = f.run(); success(result);
  assert.equal(stateOf(f).claims[0].phase, "unknown");
  assert.match(result.stdout, /- 未確認交棒：1 筆；.*worker:a 第 3 代/);
});
// The card replaces commander.md, `console.mjs prompt` and the start-up steps.
test("takeover prints the commander card with real paths, small enough to replace the start-up reads", (t) => {
  const f = fixture(t);
  const result = f.run(); success(result);
  const start = result.stdout.indexOf("# 綁定任務的總指揮（接手卡）");
  const end = result.stdout.indexOf("給 使用者 的第一則");
  assert.ok(start >= 0 && end > start, result.stdout);
  const card = result.stdout.slice(start, end);
  assert.ok(card.length <= 3000, `card ${card.length} chars`);
  assert.ok(result.stdout.length <= 5000, `takeover ${result.stdout.length} chars`);
  assert.doesNotMatch(card, /<base>|<任務>/);
  assert.ok(card.includes(`${path.join(root, "skills/worktree-console/scripts/watch.mjs")} --takeover`), card);
  assert.ok(card.includes(`task status --dir ${f.task}`), card);
  assert.ok(card.includes(`用到才讀（都在 \`${path.join(root, "skills/worktree-console/references")}/\`）`), card);
  assert.match(card, /\| `herdr\.md` \|/);
  assert.doesNotMatch(card, /自訂中控台規則/);
  fs.mkdirSync(f.env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "prompt.md"), "# 我的中控台\n\n## 中控台\n\n每輪先看部署頁。\n\n## 需求訪談\n\n開票前先問。\n");
  const custom = f.run().stdout;
  assert.match(custom, /自訂中控台規則（prompt\.md〈中控台〉）：\n每輪先看部署頁。\n/);
  assert.doesNotMatch(custom, /開票前先問/);
});

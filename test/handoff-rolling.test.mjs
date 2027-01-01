import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { handoffFolder, latestHandoff, rollingNote } from "../hooks/handoff-rolling.mjs";

const HOOK = fileURLToPath(new URL("../hooks/auto-handoff.mjs", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url));
const self = { pane: "w1:cmd", session: "commander-session" };

// A fork task state folder, a notes folder whose README names it, and this pane bound to the state folder as its console.
function world(t, { bound = true, registered = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-rolling-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state"), notes = path.join(root, "notes"), registry = path.join(root, "registry"), host = path.join(root, "host"), consoleHome = path.join(root, "console");
  for (const dir of [state, notes, registry, host, consoleHome, path.join(root, "receipts")]) fs.mkdirSync(dir, { recursive: true });
  const socket = path.join(root, "herdr.sock");
  fs.writeFileSync(socket, "");
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(state, "task-state.json"), JSON.stringify({ schemaVersion: 1, taskId: "rolling", revision: 0, title: "滾動", timezone: "Asia/Taipei", createdAt: now, updatedAt: now, items: [], questions: [], decisions: [], authorizations: [], lines: [], runs: [], reports: [], claims: [], events: [] }));
  executeTaskCommand(state, "item add", { commandId: "g", expectedRevision: 0, actor: { host: "local", id: "t" }, data: { id: "group", kind: "group", title: "大項", order: 0, nextAction: "做", sourceRef: "spec.md" } });
  fs.writeFileSync(path.join(notes, "README.md"), `# 滾動\n\n待辦正本：魔改版任務 ${state}\n`);
  fs.writeFileSync(path.join(notes, "handoff-v3.md"), "# v3\n");
  const bind = (name, handle, task, session) => fs.writeFileSync(path.join(registry, `${name}.json`), JSON.stringify({ host: "herdr", handle, task, scope: { socket_path: socket, session: "test" }, session_id: session, at: Date.now() / 1000 }));
  bind("notes", "w1:old", notes, "old-commander");
  if (bound) bind("cmd", self.pane, state, self.session);
  fs.writeFileSync(path.join(consoleHome, "consoles.json"), JSON.stringify(registered ? [self.pane] : []));
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({ panes: [{ pane_id: self.pane, tab_id: "t1", workspace_id: "w1", cwd: root }], agents: [{ pane_id: self.pane, agent: "claude", agent_status: "idle", agent_session: { kind: "id", value: self.session } }] }));
  const transcript = path.join(root, `${self.session}.jsonl`);
  const lines = [
    { type: "user", uuid: "u1", entrypoint: "cli", message: { role: "user", content: "先把面板改好" } },
    { type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "text", text: "好，開始改。" }, { type: "tool_use", id: "bg1", name: "Bash", input: { command: "npm test", run_in_background: true, description: "跑測試" } }] } },
    { type: "queue-operation", operation: "enqueue", content: "我先去洗澡了 你就繼續唄" },
    { type: "assistant", uuid: "a2", message: { role: "assistant", content: [{ type: "text", text: "收到，測試在背景跑。" }] } },
  ];
  fs.writeFileSync(transcript, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: self.pane, HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: socket, HERDR_SESSION: "test", CLAUDE_CODE_SESSION_ID: self.session,
    HERDR_BIN: FAKE, FAKE_HERDR_DIR: host, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"), WORKTREE_CONSOLE_HOME: consoleHome, AUTO_HANDOFF_HOME: path.join(root, "handoff") };
  const stop = () => spawnSync(process.execPath, [HOOK, "stop"], { env, encoding: "utf8", input: JSON.stringify({ session_id: self.session, transcript_path: transcript, cwd: root }) });
  return { root, state, notes, registry, env, transcript, stop };
}

test("綁定任務的總指揮每次停下都在筆記資料夾更新 handoff-rolling.md，不經模型、不擋停止", (t) => {
  const w = world(t);
  const res = w.stop();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "", "滾動交接不對模型或使用者說話");
  const file = path.join(w.notes, "handoff-rolling.md");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^# 滾動交接/);
  assert.match(text, /revision 1/);
  assert.match(text, /## 使用者 最後一句原話\n\n我先去洗澡了 你就繼續唄/, "排隊送進來的原話也算");
  assert.match(text, /- Bash：跑測試（bg1）/);
  assert.match(text, /### 助理\n\n收到，測試在背景跑。/);
  assert.equal(fs.existsSync(path.join(w.state, "handoff-rolling.md")), false, "不寫進狀態資料夾");
  assert.deepEqual(fs.readdirSync(w.notes).filter((name) => name.includes(".tmp")), []);
});

test("沒綁任務或沒登記成中控台的 session 不寫滾動交接", (t) => {
  for (const options of [{ bound: false }, { registered: false }]) {
    const w = world(t, options);
    assert.equal(w.stop().status, 0);
    assert.equal(fs.existsSync(path.join(w.notes, "handoff-rolling.md")), false, JSON.stringify(options));
    assert.equal(fs.existsSync(path.join(w.state, "handoff-rolling.md")), false, JSON.stringify(options));
  }
});

test("handoffFolder 選筆記資料夾；latestHandoff 取正式與滾動交接較新的那份", (t) => {
  const w = world(t);
  assert.equal(handoffFolder(w.state, w.env), w.notes);
  const formal = path.join(w.notes, "handoff-v3.md"), rolling = path.join(w.notes, "handoff-rolling.md");
  fs.writeFileSync(rolling, "# 滾動\n");
  fs.utimesSync(formal, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  assert.deepEqual([latestHandoff(w.notes).kind, latestHandoff(w.notes).file], ["rolling", rolling]);
  fs.utimesSync(rolling, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  assert.deepEqual([latestHandoff(w.notes).kind, latestHandoff(w.notes).file], ["formal", formal]);
  assert.equal(latestHandoff(path.join(w.root, "registry")), null);
});

test("排隊送進來的背景任務通知不算 使用者 的原話", () => {
  const entries = [
    { type: "user", uuid: "u1", entrypoint: "cli", message: { role: "user", content: "照這樣改" } },
    { type: "queue-operation", operation: "enqueue", content: "<task-notification>\n<task-id>b1</task-id>\n</task-notification>" },
  ];
  const text = rollingNote({ entries, cwd: os.tmpdir(), task: "/nonexistent", session: "s" });
  assert.match(text, /## 使用者 最後一句原話\n\n照這樣改\n/);
});

test("rollingNote 讀不到任務狀態時照樣產出", () => {
  const text = rollingNote({ entries: [], cwd: os.tmpdir(), task: "/nonexistent", session: "s" });
  assert.match(text, /讀不到任務狀態/);
  assert.match(text, /## 使用者 最後一句原話\n\n（找不到）/);
});

test("正式交接寫在最後一回合時優先於隨後才更新的滾動交接；更早的正式交接讓位", (t) => {
  const w = world(t);
  const formal = path.join(w.notes, "handoff-v3.md"), rolling = path.join(w.notes, "handoff-rolling.md");
  const turn = new Date(Date.now() - 300_000);
  fs.writeFileSync(rolling, `# 滾動交接\n<!-- turn-start: ${turn.toISOString()} -->\n`);
  fs.utimesSync(formal, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  assert.equal(latestHandoff(w.notes).kind, "formal", "最後一回合裡寫的正式交接");
  fs.utimesSync(formal, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
  assert.equal(latestHandoff(w.notes).kind, "rolling", "之後又做了幾回合");
});

test("Stop hook 的真實順序：這回合寫了正式交接，接著滾動交接更新，開下一任仍讀正式那份；內容沒變不重寫", (t) => {
  const w = world(t);
  // A second ago: Linux stamps files from a coarser clock than Date, so a file written in the same millisecond can look older than the turn.
  const at = new Date(Date.now() - 1000).toISOString();
  fs.appendFileSync(w.transcript, JSON.stringify({ type: "user", uuid: "u2", timestamp: at, message: { role: "user", content: "寫交接文件" } }) + "\n");
  fs.writeFileSync(path.join(w.notes, "handoff-v4.md"), "# v4\n");
  assert.equal(w.stop().status, 0);
  const rolling = path.join(w.notes, "handoff-rolling.md");
  assert.match(fs.readFileSync(rolling, "utf8"), new RegExp(`<!-- turn-start: ${at.replace(/[.]/g, "\\.")} -->`));
  assert.deepEqual([latestHandoff(w.notes).kind, path.basename(latestHandoff(w.notes).file)], ["formal", "handoff-v4.md"]);
  const mtime = fs.statSync(rolling).mtimeMs;
  assert.equal(w.stop().status, 0);
  assert.equal(fs.statSync(rolling).mtimeMs, mtime, "只有時間不同就不重寫");
});

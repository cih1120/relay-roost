import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readTaskFolder, reportsOf, ackReport, unacked, writeLiveState, freshness } from "../skills/worktree-console/scripts/task-board.mjs";

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-task-board-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, content) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  return { dir, put };
}
const board = `# Board（只有總指揮改）

## 活著的線
| 白話任務名 | worktree | session | HEAD | 狀態 | 下一步 | 卡在什麼 | 最後核對 |
|---|---|---|---|---|---|---|---|
| worktree-console 模組 1 範圍隔離 | ~/Documents/GitHub/_trial/worktree-console-dev | — | dbc8c50＋未 commit | done：357 測試全過（lines/wtc-m1/report-1.md） | 等 Morgan 試用 | Morgan 試用 | 2026-10-07 總指揮 v2 |
| wtc-m2a <!-- line=wtc-m2a --> | 同上 dev worktree | 背景施工 | — | 施工中 | 收回 review、測試 | — | 2026-10-07 |

## 待辦（總指揮，照順序）
1. worktree-console fork 魔改，內容： <!-- id:module status:active line:wtc-m1 -->
   - 步驟一 只看本總指揮的 session
     - 保留原策略
   - 步驟二 最小可用版
2. Herdr 收尾

## 已結
- 舊基準已移除
`;

test("解析真實形狀看板、工作線對照與巢狀待辦 metadata", (t) => {
  const { dir, put } = fixture(t);
  put("README.md", "home: /fixture｜現任總指揮：總指揮 session abc（Herdr w19）｜總指揮 v2\n\n# 任務入口\n");
  put("board.md", board);
  put("lines/wtc-m1/report-1.md", "Status: done");
  put("lines/wtc-m2a/report.md", "Status: partial");
  put("pending-hannah.md", "# 等 Morgan 回答\n## 留或砍\n問題\n## 選方案\n");
  const result = readTaskFolder(dir);
  assert.equal(result.name, "任務入口");
  assert.equal(result.commander, "總指揮 session abc（Herdr w19）");
  assert.deepEqual(result.lines.map((line) => line.line), ["wtc-m1", "wtc-m2a"]);
  assert.equal(result.lines[0].HEAD, "dbc8c50＋未 commit");
  assert.equal(result.lines[0]["卡在什麼"], "Morgan 試用");
  assert.equal(result.boardEditedAt, fs.statSync(path.join(dir, "board.md")).mtimeMs);
  assert.deepEqual(result.pending, ["留或砍", "選方案"]);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.todos[0], { text: "worktree-console fork 魔改，內容：", id: "module", status: "active", line: "wtc-m1", children: [
    { text: "步驟一 只看本總指揮的 session", id: null, status: null, line: null, children: [{ text: "保留原策略", id: null, status: null, line: null, children: [] }] },
    { text: "步驟二 最小可用版", id: null, status: null, line: null, children: [] },
  ] });
  assert.equal(result.todos[1].status, null);
});

test("保留結帳看板變動欄名、原文與非標準順序編號", (t) => {
  const { dir, put } = fixture(t);
  put("board.md", `## 活著的線
| 白話任務名 | 票 | worktree | session | 本機 HEAD／已發布 | 狀態 | 下一步 | 卡在什麼 | 最後核對 |
|---|---|---|---|---|---|---|---|---|
| 總指揮 | — | /fixture | session 44b82036 | — | 已接手 v124 | handoff-v124 | — | 2026-10-07 |

## 待辦（總指揮，照順序）
000a. **10-07 上版**
004d0. **掃碼結帳 v6 核對完成**
`);
  const result = readTaskFolder(dir);
  assert.equal(result.lines[0]["票"], "—");
  assert.equal(result.lines[0]["本機 HEAD／已發布"], "—");
  assert.equal(result.lines[0].line, null);
  assert.deepEqual(result.todos.map((item) => item.text), ["**10-07 上版**", "**掃碼結帳 v6 核對完成**"]);
});

test("整格同名不猜配，任一格明示路徑或隱藏註記才關聯報告", (t) => {
  const { dir, put } = fixture(t);
  put("lines/甲/report.md", "Status: done");
  put("board.md", "## 活著的線\n| 名稱 | 備註 |\n|---|---|\n| 甲 | — |\n| 不同名 | `lines/甲/` |\n| 隱藏 | <!-- line=甲 --> |\n");
  assert.deepEqual(readTaskFolder(dir).lines.map((row) => row.line), [null, "甲", "甲"]);
});

test("缺少檔案回傳空值，無待決問題不產生標題", (t) => {
  const { dir, put } = fixture(t);
  assert.deepEqual(readTaskFolder(dir), { dir, name: path.basename(dir), commander: null, lines: [], todos: [], pending: [], boardEditedAt: null, problems: [] });
  assert.deepEqual(reportsOf(dir), []);
  assert.equal(freshness(dir, 100).stale, true);
  put("pending-hannah.md", "# 等 Morgan 回答\n（無）\n");
  assert.deepEqual(readTaskFolder(dir).pending, []);
});

test("待決檔先讀 pending-owner.md，沒有才退回 pending-hannah.md", (t) => {
  const { dir, put } = fixture(t);
  put("pending-hannah.md", "# 舊\n## 舊問題\n");
  assert.deepEqual(readTaskFolder(dir).pending, ["舊問題"]);
  put("pending-owner.md", "# 新\n## 新問題\n");
  assert.deepEqual(readTaskFolder(dir).pending, ["新問題"]);
});

test("壞表格回報原因且不暴露部分資料列", (t) => {
  const { dir, put } = fixture(t);
  for (const table of ["| 名稱 | 狀態 |\n|---|\n", "| 名稱 | 狀態 |\n|---|---|\n| 正常 | 完成 |\n| 壞列 |\n"]) {
    put("board.md", `## 活著的線\n${table}`);
    const result = readTaskFolder(dir);
    assert.deepEqual(result.lines, []);
    assert.match(result.problems[0], /表格/);
  }
});

test("每條線依 mtime 選最新報告並使用第一個 Status 判斷 done", (t) => {
  const { dir, put } = fixture(t);
  const older = put("lines/甲/report-99.md", "Status: done");
  const newer = put("lines/甲/report-1.md", "# 報告\nStatus: partial\nStatus: done\n");
  put("lines/乙/report-final.md", "Status: done — 等驗收\n");
  put("lines/丙/report.md", "# 無狀態\n");
  put("lines/丁/report.md", "Status:\ndone 是內文，不是狀態\n");
  put("lines/甲/handoff.md", "Status: done");
  fs.utimesSync(older, 100, 100);
  fs.utimesSync(newer, 200, 200);
  const reports = reportsOf(dir);
  const a = reports.find((r) => r.line === "甲");
  assert.equal(a.path, "lines/甲/report-1.md");
  assert.equal(a.status, "partial");
  assert.equal(a.done, false);
  assert.equal(a.mtime, 200000);
  assert.equal(a.hash, createHash("sha256").update(fs.readFileSync(newer)).digest("hex"));
  assert.equal(reports.find((r) => r.line === "乙").done, true);
  assert.equal(reports.find((r) => r.line === "丙").status, null);
  assert.equal(reports.find((r) => r.line === "丁").status, "");
  assert.equal(reports.find((r) => r.line === "丁").done, false);
});

test("核對依內容雜湊清除未核對，重寫與更新報告再次出現", (t) => {
  const { dir, put } = fixture(t);
  put("lines/甲/report.md", "Status: done\n第一版");
  assert.equal(unacked(dir).length, 1);
  ackReport(dir, "lines/甲/report.md");
  assert.deepEqual(unacked(dir), []);
  put("lines/甲/report.md", "Status: done\n第二版");
  assert.equal(unacked(dir)[0].path, "lines/甲/report.md");
  ackReport(dir, "lines/甲/report.md");
  const next = put("lines/甲/report-next.md", "Status: partial\n新報告");
  fs.utimesSync(next, 2000000000, 2000000000);
  assert.equal(unacked(dir)[0].path, "lines/甲/report-next.md");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".console")), ["acked.json"]);
});

test("機械事實未變保留 changedAt，變動重設且觀察時間持續更新", (t) => {
  const { dir, put } = fixture(t);
  const boardFile = put("board.md", board);
  fs.utimesSync(boardFile, 1, 1);
  const facts = { 甲: { session: "abc", alive: true, state: "working", head: "123", dirty: false, report: null } };
  writeLiveState(dir, facts, 2000);
  assert.equal(writeLiveState(dir, { 甲: { ...facts.甲 } }, 3000).lines.甲.changedAt, 2000);
  const changed = writeLiveState(dir, { 甲: { ...facts.甲, dirty: true } }, 4000);
  assert.equal(changed.lines.甲.changedAt, 4000);
  assert.deepEqual(freshness(dir, 4000), { observedAt: 4000, observedAgoMs: 0, boardEditedAt: 1000, boardAgoMs: 3000, unacked: 0, stale: false });
  assert.equal(freshness(dir, 604000).stale, false);
  assert.equal(freshness(dir, 604001).stale, true);
  assert.equal(fs.readFileSync(boardFile, "utf8"), board);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".console")), ["live-state.json"]);
});

test("拒絕越界報告及符號連結寫入並保留使用者檔案", (t) => {
  const { dir, put } = fixture(t);
  const outside = put("outside/report.md", "使用者原文");
  assert.throws(() => ackReport(dir, "outside/report.md"), /lines/);
  assert.throws(() => ackReport(dir, "lines/../outside/report.md"), /lines/);
  fs.mkdirSync(path.join(dir, "lines/甲"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "lines/甲/report.md"));
  assert.throws(() => ackReport(dir, "lines/甲/report.md"), /lines/);
  fs.symlinkSync(path.join(dir, "outside"), path.join(dir, ".console"));
  assert.throws(() => writeLiveState(dir, {}, 1), /實體資料夾/);
  assert.equal(fs.readFileSync(outside, "utf8"), "使用者原文");
  assert.deepEqual(fs.readdirSync(path.join(dir, "outside")), ["report.md"]);
});

test("task-ack 無任務或越界退出 1，合法核對不呼叫終端機", (t) => {
  const { dir, put } = fixture(t);
  const registry = path.join(dir, "registry");
  const receipts = path.join(dir, "receipts");
  fs.mkdirSync(registry);
  fs.mkdirSync(receipts);
  const env = { ...process.env, COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: receipts, CLAUDE_CODE_SESSION_ID: "task-board-fixture", HERDR_PANE_ID: "", ORCA_TERMINAL_HANDLE: "", CLAUDE_HOME: path.join(dir, "claude"), WORKTREE_CONSOLE_HOME: path.join(dir, "console-home"), HERDR_BIN: "/不存在的終端機" };
  const run = (arg) => spawnSync(process.execPath, ["skills/worktree-console/scripts/console.mjs", "task-ack", arg], { env, encoding: "utf8" });
  let result = run("lines/甲/report.md");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /無法解析目前任務/);
  put("registry/self.json", JSON.stringify({ host: "herdr", task: dir, handle: "w1:p1", session_id: env.CLAUDE_CODE_SESSION_ID, scope: { socket_path: "/fixture/socket", session: "" }, at: "2026-10-07T00:00:00Z" }));
  put("outside/report.md", "原文");
  result = run("outside/report.md");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /lines/);
  put("lines/甲/report.md", "Status: done\n");
  result = run("lines/甲/report.md");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /已核對報告/);
  assert.deepEqual(unacked(dir), []);
});

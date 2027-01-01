import "./fixtures/isolate-env.mjs";
import { overviewModel } from "../skills/worktree-console/scripts/overview.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { taskBoardModel, taskBoardText, rekeyBuckets } from "../skills/worktree-console/scripts/task-view.mjs";
import { herdrKey } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { workerSessionFinder } from "../skills/worktree-console/scripts/task-run-worker.mjs";
import { foldPending, pendingForOwner, rowProblems, statusCounts } from "../skills/worktree-console/scripts/question-card.mjs";
import { STATE as STATUS_STATE, NOW as STATUS_NOW } from "./fixtures/task-status/state.mjs";

const now = new Date(2026, 9, 7, 14, 6).getTime();
const session = (line, kind, minutes = 8) => ({ handle: line, cwd: `/work/${line}`, branch: line, status: { kind }, agent: { stateStartedAt: now - minutes * 60000 } });
function fixture(extra = {}) {
  return { folder: { dir: "/task", name: "結帳系統 / 本次改版", pending: [], lines: [
    { line: "wait", worktree: "/work/wait", 白話任務名: "結帳優惠提示", 卡在什麼: "等 使用者 選 tooltip 或 inline" },
    { line: "block", worktree: "/work/block", 白話任務名: "API contract", 卡在什麼: "等後端確認欄位" },
    { line: "busy", worktree: "/work/busy", 白話任務名: "補齊測試", 下一步: "補 empty state 測試" },
    { line: "idle", worktree: "/work/idle", 白話任務名: "會員選單", 下一步: "核對結果" },
    { line: "offline", 白話任務名: "批次權限", 下一步: "確認權限需求" },
    { line: "done", 白話任務名: "匯出格式" },
  ] }, reports: [{ line: "busy", path: "lines/busy/report.md", done: false, hash: "busy" }, { line: "done", path: "lines/done/report.md", done: true, hash: "done" }], unackedPaths: ["lines/busy/report.md", "lines/done/report.md"], sessions: [session("wait", "idle"), session("block", "idle", 18), session("busy", "busy", 1), session("idle", "done", 72)], self: { handle: "console" }, now, ...extra };
}

test("分區依固定順序，空分區省略，未連工作線仍可見", () => {
  const model = taskBoardModel(fixture());
  assert.deepEqual(model.sections.map((s) => s.key), ["waiting", "blocked", "busy", "idle", "offline", "done"]);
  assert.match(taskBoardText(model, 46).join("\n"), /◌ 未連 1\n ◌ 批次權限/);
  assert.equal(taskBoardModel(fixture({ sessions: [], reports: [], unackedPaths: [], folder: { name: "空任務", lines: [] } })).sections.length, 0);
});

test("使用者 卡點歸等你，授權與異常保持獨立狀態", () => {
  const model = taskBoardModel(fixture({ sessions: [...fixture().sessions, session("permission", "permission"), session("waiting", "waiting"), session("anomaly", "anomaly")] }));
  assert.deepEqual(model.sections.find((s) => s.key === "waiting").cards.map((c) => c.name), ["結帳優惠提示", "waiting"]);
  assert.deepEqual(model.sections.find((s) => s.key === "blocked").cards.map((c) => c.name), ["API contract"]);
  assert.equal(model.sections.find((s) => s.key === "permission").cards[0].name, "permission");
  assert.equal(model.sections.find((s) => s.key === "anomaly").cards[0].name, "anomaly");
});

test("卡點只提到 使用者（例如誰叫停）歸卡住，寫明等 使用者 或 pending-owner 才歸等你", () => {
  const rows = [["paused", "使用者 10-06 23:5x 叫停"], ["asks", "使用者（pending-owner.md）"], ["file", "見 pending-hannah.md"], ["wait", "等使用者"]];
  const input = fixture({ sessions: [] });
  input.folder.lines = rows.map(([line, why]) => ({ line, worktree: `/work/${line}`, 白話任務名: line, 卡在什麼: why }));
  const model = taskBoardModel(input);
  assert.deepEqual(model.sections.find((s) => s.key === "waiting").cards.map((c) => c.name), ["asks", "file", "wait"]);
  assert.deepEqual(model.sections.find((s) => s.key === "blocked").cards.map((c) => c.name), ["paused"]);
});

function withOwnerName(name, body) {
  const file = path.join(process.env.WORKTREE_CONSOLE_HOME, "config.json");
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ownerName: name }));
  try { body(); } finally { before === null ? fs.rmSync(file, { force: true }) : fs.writeFileSync(file, before); }
}
const waitingNames = (rows) => {
  const input = fixture({ sessions: [] });
  input.folder.lines = rows.map(([line, why]) => ({ line, worktree: `/work/${line}`, 白話任務名: line, 卡在什麼: why }));
  return (taskBoardModel(input).sections.find((s) => s.key === "waiting")?.cards ?? []).map((c) => c.name);
};

test("設定 ownerName 為 Morgan 後，等 Morgan、Morgan 試用、Morgan（ 都歸等你，預設名字的句子不再算", () => {
  withOwnerName("Morgan", () => {
    assert.deepEqual(waitingNames([["a", "等 Morgan 選方案"], ["b", "Morgan 試用舊版"], ["c", "Morgan（pending-owner.md）"], ["d", "Morgan 10-06 叫停"], ["e", "等使用者"]]), ["a", "b", "c"]);
  });
});

test("預設名字開頭的一般句子（使用者選單、使用者確認畫面）不算等你，名字後空一格才算", () => {
  assert.deepEqual(waitingNames([["a", "使用者選單打不開"], ["b", "使用者確認畫面後才送出"], ["c", "使用者 確認後再合併"]]), ["c"]);
});

test("ownerName 含正規表示式符號時照字面比對，空白值退回使用者", () => {
  withOwnerName("A.+B", () => {
    assert.deepEqual(waitingNames([["a", "等 A.+B"], ["b", "等 AxxB"]]), ["a"]);
  });
  withOwnerName("   ", () => {
    assert.deepEqual(waitingNames([["a", "等使用者"]]), ["a"]);
  });
});

test("舊完成報告不覆蓋即時工作、等待與授權，線完成另行標記", () => {
  for (const kind of ["busy", "waiting", "permission", "anomaly"]) {
    const input = fixture({ sessions: [session("busy", kind)], reports: [{ line: "busy", path: "lines/busy/report.md", done: true, hash: "done" }] });
    input.folder.lines[2].卡在什麼 = "使用者 試用舊版";
    if (kind === "anomaly") input.sessions[0].status.raw = "模型呼叫失敗";
    const model = taskBoardModel(input);
    const card = model.sections.flatMap((s) => s.cards).find((c) => c.line === "busy");
    assert.equal(card.sessionState, kind);
    assert.equal(card.lineState, "done");
    assert.equal(card.state, kind);
    assert.match(card.detail, /使用者 試用舊版/);
    if (kind === "anomaly") assert.match(card.detail, /模型呼叫失敗/);
    assert.match(taskBoardText(model, 80).join("\n"), /補齊測試.*✓/);
    if (kind === "permission") assert.match(taskBoardText(model, 80).join("\n"), /等待授權/);
  }
  const input = fixture({ sessions: [session("busy", "busy")], reports: [{ line: "busy", path: "lines/busy/report.md", done: true }] });
  input.folder.lines[2].白話任務名 = "非常長的中文任務名稱".repeat(4) + " <!-- line=busy -->";
  const model = taskBoardModel(input);
  assert.equal(model.sections.find(section => section.key === "busy").cards[0].name, "非常長的中文任務名稱".repeat(4));
  const output = taskBoardText(model, 36).join("\n");
  assert.match(output, /✳ .* ✓/);
  assert.equal(output.includes("<!--"), false);
});


test("總指揮使用實體任務身分及核實 session，不採 README 自稱身分", () => {
  const input = fixture({ sessions: [{ ...session("console", "idle"), agent: { sessionId: "verified" } }], scope: { identity: { selfHandle: "console", sessionId: "verified" } } });
  input.folder.commander = "標籤 session fake";
  const model = taskBoardModel(input);
  assert.equal(model.key, "/task");
  assert.deepEqual(model.commander, { label: "標籤 session fake", sessionId: "verified", offline: false });
  input.scope.identity.sessionId = "old";
  assert.deepEqual(taskBoardModel(input).commander, { label: "標籤 session fake", sessionId: null, offline: true });
});
test("自己的 session 對到看板列時不成卡片，本視窗顯示該列名稱", () => {
  const model = taskBoardModel(fixture({ self: { handle: "busy" } }));
  assert.equal(model.current, "補齊測試");
  assert.equal(model.sections.some((s) => s.cards.some((c) => c.name === "補齊測試")), false);
});

test("兩條線共用 worktree 時依 receipt 歸線，不因表格順序搶走", () => {
  const input = fixture({ sessions: [session("shared", "busy")] });
  input.folder.lines = [{ line: "first", worktree: "/work/shared", 白話任務名: "第一條" }, { line: "second", worktree: "/work/shared", 白話任務名: "第二條" }];
  input.folder.receipts = [{ task: "/task", doc: "/task/lines/second/handoff.md", worktree: "/work/shared" }];
  const model = taskBoardModel(input);
  assert.deepEqual(model.sections.find((s) => s.key === "busy").cards.map((c) => c.name), ["第二條"]);
  assert.deepEqual(model.sections.find((s) => s.key === "offline").cards.map((c) => c.name), ["第一條"]);
});

test("不在看板列上的報告不論核對與否皆列出，不靠名稱猜配", () => {
  const input = fixture({ reports: [{ line: "gone", path: "lines/gone/report-1.md", done: true, hash: "g" }], unackedPaths: [] });
  const text = taskBoardText(taskBoardModel(input), 46).join("\n");
  assert.match(text, /未歸線報告 1\n   lines\/gone\/report-1.md/);
});

test("看板一小時以上沒改時在第二行註明", () => {
  const model = taskBoardModel(fixture());
  model.freshness = { observedAgoMs: 0, boardAgoMs: 3 * 60 * 60000, stale: false };
  assert.match(taskBoardText(model, 80)[1], /看板 3h0m 前改/);
});

test("每條線標記未核對回報，完成收合保留 ★ 數量", () => {
  const lines = taskBoardText(taskBoardModel(fixture()), 46);
  assert.match(lines.find((l) => l.includes("補齊測試")), /✶1\s+1m\s*$/);
  assert.ok(lines.includes("✓ 完成／已交接 1 ✶1"));
  assert.ok(!lines.some((l) => l.includes("匯出格式")));
});

test("首屏顯示 worker 數、待決定前三題，接著是未核對回報數", () => {
  const input = fixture();
  input.folder.pending = ["第一題", "第二題", "第三題", "第四題"];
  const lines = taskBoardText(taskBoardModel(input), 46);
  assert.deepEqual(lines.slice(1, 6), ["本任務：總指揮＋4 個 worker", "待你決定 4", "1 第一題", "2 第二題", "3 第三題"]);
  assert.equal(lines[6], "✶ 2 份回報未核對");
  assert.equal(taskBoardText(taskBoardModel(fixture()), 46)[2], "✶ 2 份回報未核對");
  assert.equal(taskBoardText(taskBoardModel(fixture({ unackedPaths: [] })), 46)[2], "◊ 等你 1");
});

const cellWidth = (text) => [...text].reduce((n, c) => n + (/[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/u.test(c) ? 2 : 1), 0);
test("46 與 36 格中英混排截斷不溢出，星號與時間欄對齊", () => {
  const input = fixture();
  input.folder.name = "很長的中文任務名稱與英文 task ".repeat(5);
  input.folder.lines[2].白話任務名 = "結帳優惠提示與運費計算很長的名稱".repeat(2);
  input.folder.lines[2].下一步 = "全形標點：，／？".repeat(8);
  for (const width of [46, 36]) {
    const lines = taskBoardText(taskBoardModel(input), width);
    assert.ok(lines.every((l) => cellWidth(l) <= width));
    const card = lines.find((l) => l.startsWith(" ✳ "));
    assert.ok(card.includes("…"));
    assert.equal(cellWidth(card), width);
    assert.match(card, /✶1\s+1m\s*$/);
  }
});

test("過期頁首顯示資料分鐘數，新鮮頁首時鐘靠右", () => {
  const input = fixture();
  input.folder.freshness = { stale: true, observedAgoMs: 17 * 60000 };
  assert.match(taskBoardText(taskBoardModel(input), 46)[0], /資料 17 分前$/);
  const header = taskBoardText(taskBoardModel(fixture()), 46)[0];
  assert.equal(cellWidth(header), 46);
  assert.ok(header.endsWith("14:06"));
});

test("receipt 對應工作線，未列工作線的 session 用分支名，本視窗與機械事實保留", () => {
  const input = fixture({ sessions: [session("receipt", "busy"), session("other", "idle")], self: { handle: "receipt" } });
  input.folder.receipts = [{ task: "/task", doc: "/task/lines/busy/handoff.md", worktree: "/work/receipt" }];
  const model = taskBoardModel(input);
  assert.equal(model.current, "補齊測試");
  assert.equal(model.facts.busy.handle, "receipt");
  assert.equal(model.facts.busy.reportHash, "busy");
  assert.ok(model.sections.find((s) => s.key === "idle").cards.some((c) => c.name === "other"));
  const unnamed = taskBoardModel({ ...input, self: { handle: "other" } });
  assert.equal(unnamed.current, "總指揮");
  assert.equal(unnamed.sections.some((s) => s.cards.some((c) => c.name === "other")), false);
});

function integration(t, registered) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-task-view-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "app"), work = path.join(root, "work"), outside = path.join(root, "outside"), task = path.join(root, "任務"), registry = path.join(root, "registry"), receipts = path.join(root, "receipts");
  for (const dir of [app, registry, path.join(receipts, "spawned"), path.join(task, "lines", "code"), path.join(task, "lines", "offline"), path.join(root, "herdr")]) fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: app, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(app, "a"), "夾具\n");
  git("add", "a"); git("commit", "-qm", "fixture");
  git("worktree", "add", "-q", "-b", "PROJ-1", work);
  git("worktree", "add", "-q", "-b", "PROJ-2", outside);
  fs.writeFileSync(path.join(task, "README.md"), "# 測試任務看板\n");
  fs.writeFileSync(path.join(task, "board.md"), `## 活著的線\n| 工作線 | 白話任務名 | worktree | 卡在什麼 | 下一步 |\n| --- | --- | --- | --- | --- |\n| code <!-- line=code --> | 文字看板施工 | ${work} | — | 核對結果 |\n| offline <!-- line=offline --> | 尚未連線 | — | — | 等待啟動 |\n`);
  fs.writeFileSync(path.join(task, "lines", "code", "report.md"), "Status: partial\n待核對\n");
  const env = { ...process.env, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", CLAUDE_CODE_SESSION_ID: "self", COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: receipts, WORKTREE_CONSOLE_HOME: path.join(root, "console"), WORKTREE_CONSOLE_LOG_DIR: path.join(root, "log"), AUTO_HANDOFF_HOME: path.join(root, "handoff"), CLAUDE_PROJECTS_DIR: path.join(root, "projects"), CLAUDE_HOME: path.join(root, "claude"), HERDR_BIN: path.resolve("test/fixtures/worktree-console/fake-herdr.mjs"), FAKE_HERDR_DIR: path.join(root, "herdr") };
  if (registered) {
    fs.writeFileSync(path.join(registry, "self.json"), JSON.stringify({ host: "herdr", handle: "w1:p1", session_id: "self", task, scope: { socket_path: env.HERDR_SOCKET_PATH, session: "fixture" }, at: new Date().toISOString() }));
    fs.writeFileSync(path.join(receipts, "spawned", "code.receipt"), `handoff-receipt handle=w1:p2 worktree=${JSON.stringify(work)} doc=${JSON.stringify(path.join(task, "lines/code/handoff.md"))} host=herdr mode=worker gen=1\n`);
  }
  const specs = [["w1:p1", app, "self"], ["w1:p2", work, "worker"], ["w2:p1", outside, "outside"]];
  fs.writeFileSync(path.join(env.FAKE_HERDR_DIR, "state.json"), JSON.stringify({ panes: specs.map(([pane_id, cwd]) => ({ pane_id, cwd, foreground_cwd: cwd, workspace_id: pane_id.split(":")[0] })), agents: specs.map(([pane_id, cwd, id]) => ({ pane_id, cwd, agent: "claude", agent_status: "done", agent_session: { kind: "id", value: id } })) }));
  const run = (args) => spawnSync(process.execPath, args, { env, cwd: app, encoding: "utf8" });
  return { root, task, env, run };
}

test("有登記任務的 board 使用任務看板、只顯示範圍內 session 並刷新 live-state", (t) => {
  const f = integration(t, true);
  const result = f.run([path.resolve("skills/worktree-console/scripts/console.mjs"), "board", "--repo", path.join(f.root, "app")]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /測試任務看板/);
  assert.match(result.stdout, /本任務：總指揮＋1 個 worker/);
  assert.match(result.stdout, /文字看板施工/);
  assert.match(result.stdout, /◌ 未連 1/);
  assert.ok(!result.stdout.includes("PROJ-2"));
  const state = JSON.parse(fs.readFileSync(path.join(f.task, ".console/live-state.json"), "utf8"));
  assert.equal(state.lines.code.handle, "w1:p2");
  assert.equal(state.lines.code.alive, true);
  assert.equal(state.lines.offline.alive, false);
  assert.equal(state.observedAt, state.lines.code.changedAt);
  const second = f.run([path.resolve("skills/worktree-console/scripts/console.mjs"), "board", "--repo", path.join(f.root, "app")]);
  assert.equal(second.status, 0, second.stderr);
  const refreshed = JSON.parse(fs.readFileSync(path.join(f.task, ".console/live-state.json"), "utf8"));
  assert.equal(refreshed.lines.code.changedAt, state.lines.code.changedAt);
});

test("focus 已綁定時攜帶任務看板與未連工作線，未綁定時不帶任務欄位", (t) => {
  for (const registered of [true, false]) {
    const f = integration(t, registered);
    const script = path.resolve("skills/worktree-console/scripts/console.mjs");
    const board = f.run([script, "board", "--repo", path.join(f.root, "app")]);
    assert.equal(board.status, 0, board.stderr);
    fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "focus.json"), JSON.stringify({ consoleSessions: ["self"] }));
    fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify(["w1:p1"]));
    const result = f.run([script, "focus", "--session", "self"]);
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.active, true);
    if (!registered) {
      assert.equal(Object.hasOwn(payload, "taskBoard"), false);
      continue;
    }
    const model = payload.taskBoard;
    assert.equal(model.name, "測試任務看板");
    assert.equal(model.key, fs.realpathSync(f.task));
    assert.deepEqual(model.commander, { label: null, sessionId: "self", offline: false });
    assert.equal(model.workers, 1);
    assert.equal(model.current, "總指揮");
    assert.equal(model.unacked, 1);
    assert.equal(model.sections.find((s) => s.key === "offline").cards[0].name, "尚未連線");
    const workerCard = model.sections.flatMap(section => section.cards).find(card => card.line === "code");
    assert.ok(payload.sessions.some(session => session.key === workerCard.key), "任務工作列與 session 卡片必須共用身分");
    assert.equal(payload.sessions.find(session => session.key === workerCard.key).sessionId, "worker");
    assert.equal(model.sections.some((s) => s.cards.some((c) => c.name === "PROJ-2")), false);
    assert.equal(model.sections.every((s) => s.cards.every((c) => !Object.hasOwn(c, "session"))), true);
    const state = JSON.parse(fs.readFileSync(path.join(f.task, ".console/live-state.json"), "utf8"));
    assert.equal(state.lines.code.handle, "w1:p2");
  }
});

test("專注不把已綁定中控台自己的空輸出停下放上帶", (t) => {
  const f = integration(t, true);
  const script = path.resolve("skills/worktree-console/scripts/console.mjs");
  assert.equal(f.run([script, "board", "--repo", path.join(f.root, "app")]).status, 0);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), '["w1:p1"]');
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "focus.json"), JSON.stringify({ consoleSessions: ["self"] }));
  for (const command of [["focus", "--session", "self"], ["focus-later"], ["focus-pick", "w1:p1:w1:p1@new-stop"]]) {
    const result = f.run([script, ...command]);
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.sessions.some(session => session.sessionId === "self"), false, "本視窗不是工作 session 卡片");
    assert.equal(payload.sessions.find(session => session.key === payload.current)?.sessionId, "worker");
    assert.equal(payload.taskBoard.current, "總指揮");
    assert.equal(payload.taskBoard.workers, 1);
  }
});


// A canonical task as readTaskFolder hands it over; group statuses are their own, not their children's.
function canonical(spec) {
  const items = [];
  const node = (entry, parentId, order) => {
    const item = { id: entry.id, title: entry.title ?? entry.id, status: entry.status, kind: entry.children ? "group" : "leaf", order, nextAction: "", ...(parentId ? { parentId } : {}), ...(entry.blockedBy ? { blockedBy: entry.blockedBy } : {}) };
    items.push(item);
    const children = (entry.children ?? []).map((child, i) => node(child, entry.id, i));
    const leaves = children.filter((child) => child.kind === "leaf");
    return { ...item, children, progress: entry.children ? { done: leaves.filter((child) => child.status === "done").length, total: leaves.length, review: 0 } : null };
  };
  const tree = spec.map((entry, i) => node(entry, undefined, i));
  const reports = (spec.reports ?? []);
  return { dir: "/task", name: "正本任務", lines: [], problems: [], view: { taskId: "t", revision: 3, title: "正本任務", tree, timeline: [], reports, pending: [] }, state: { items, createdAt: new Date(now).toISOString() } };
}

test("項目樹整棵放在最需要處理的成員所在分區，子項不離開父項且各自保留狀態符號", () => {
  const folder = canonical([
    { id: "m1", title: "M1", status: "queued", children: [{ id: "a", title: "完成傳播", status: "doing" }, { id: "b", title: "實機檢查", status: "waiting" }, { id: "c", title: "整合檢查", status: "done" }] },
    { id: "m2", title: "M2", status: "queued", children: [{ id: "d", title: "交接回寫", status: "queued" }] },
    { id: "m0", title: "M0", status: "done", children: [{ id: "e", title: "schema", status: "done" }] },
  ]);
  const model = taskBoardModel({ folder, now });
  const rows = (key) => model.sections.find((s) => s.key === key).cards.map((c) => `${c.rails}${c.status}:${c.name}`);
  assert.deepEqual(model.sections.map((s) => s.key), ["waiting", "idle", "done"]);
  assert.deepEqual(rows("waiting"), ["waiting:M1", "├─ doing:完成傳播", "├─ waiting:實機檢查", "╰─ done:整合檢查"]);
  assert.deepEqual(rows("idle"), ["queued:M2", "╰─ queued:交接回寫"]);
  assert.deepEqual(rows("done"), ["done:M0", "╰─ done:schema"]);
  const text = taskBoardText(model, 80).join("\n");
  assert.match(text, /◊ 等你 4\n ◊ M1 1\/3 項 .*\n ├─ ➞ 完成傳播 .*\n ├─ ◊ 實機檢查 .*\n ╰─ ✓ 整合檢查 /);
  assert.doesNotMatch(text, /[◆◇○▶★]/);
});

test("正本任務的看板帶焦點列摘要，數字取自狀況同一個計數", () => {
  const folder = { ...canonical([{ id: "g", status: "doing", children: [{ id: "a", status: "doing" }] }]), state: STATUS_STATE };
  assert.deepEqual(taskBoardModel({ folder, now: STATUS_NOW }).summary, statusCounts(STATUS_STATE, { now: STATUS_NOW }));
});

test("更深的子項累積上層接線，不從 ├─ 重新開始", () => {
  const folder = canonical([{ id: "g", status: "doing", children: [{ id: "a", status: "doing", children: [{ id: "a1", status: "queued" }, { id: "a2", status: "waiting" }] }, { id: "b", status: "queued", children: [{ id: "b1", status: "queued" }] }] }]);
  const cards = taskBoardModel({ folder, now }).sections.flatMap((s) => s.cards);
  assert.deepEqual(cards.map((c) => `${c.rails}${c.name}`), ["g", "├─ a", "│  ├─ a1", "│  ╰─ a2", "╰─ b", "   ╰─ b1"]);
});

test("工作線不列進行中群組裡已取消的子項，只有收進已完成的樹才留著", () => {
  const folder = canonical([
    { id: "live", title: "進行中", status: "queued", children: [{ id: "a", title: "做", status: "doing" }, { id: "x", title: "撤掉", status: "cancelled" }, { id: "b", title: "收尾", status: "queued" }] },
    { id: "ended", title: "結束", status: "done", children: [{ id: "c", title: "做完", status: "done" }, { id: "y", title: "撤掉的提醒", status: "cancelled" }] },
  ]);
  const model = taskBoardModel({ folder, now });
  const rows = (key) => model.sections.find((s) => s.key === key).cards.map((c) => `${c.rails}${c.name}`);
  assert.deepEqual(rows("busy"), ["進行中", "├─ 做", "╰─ 收尾"]);
  assert.deepEqual(rows("done"), ["結束", "├─ 做完", "╰─ 撤掉的提醒"]);
  assert.doesNotMatch(taskBoardText(model, 80).join("\n"), /撤掉(?!的)/);
  assert.deepEqual(model.todos[0].children.map((child) => child.title), ["做", "撤掉", "收尾"], "待辦資料不變，由待辦分頁自己收起");
});

test("Focus 待辦資料帶樹的最急狀態、未核對數、進度與跨群組前置", () => {
  const folder = canonical([
    { id: "m1", title: "M1", status: "queued", children: [{ id: "a", title: "完成傳播", status: "doing" }, { id: "b", title: "整合檢查", status: "queued", blockedBy: ["a"] }] },
    { id: "m2", title: "M2", status: "queued", children: [{ id: "c", title: "runner", status: "queued", blockedBy: ["b", "a2"] }] },
  ]);
  folder.view.reports = [{ id: "r1", itemId: "a", unread: true }, { id: "r0", itemId: "a", unread: false }];
  const [m1, m2] = taskBoardModel({ folder, now }).todos;
  assert.equal(m1.tone, "doing");
  assert.deepEqual(m1.progress, { done: 0, total: 2 });
  assert.equal(m1.children[0].stars, 1);
  assert.deepEqual(m1.children[1].blockers, ["完成傳播"]);
  assert.equal(m2.tone, "queued");
  assert.deepEqual(m2.children[0].blockers, ["整合檢查"]);
});

test("舊 Markdown 任務的待辦也進 Focus 資料，工作線未核對報告標在該項", () => {
  const input = fixture();
  input.folder.todos = [{ id: "x", title: "大項", status: "todo", line: null, children: [{ id: "y", title: "施工", status: "doing", line: "busy", children: [] }, { id: "z", title: "收尾", status: "done", line: "done-line", children: [] }] }];
  const [root] = taskBoardModel(input).todos;
  assert.equal(root.tone, "doing");
  assert.deepEqual(root.progress, { done: 1, total: 2 });
  assert.deepEqual(root.children.map((child) => child.stars), [1, 0]);
});

// ---- 工作線 buckets (待決 rows and 外派 runs) and timeline labels (the demo-aligned panel) ----
import { demoBoard } from "./fixtures/worktree-console/focus-terminal.mjs";
import { forkTaskStateView } from "../skills/worktree-console/scripts/task-generated.mjs";
import { taskStateView } from "../skills/worktree-console/scripts/task-core-generated.mjs";

const bucketsOf = (state, sessions = [], extra = {}) => taskBoardModel({ folder: { dir: "/demo", name: state.title, lines: [], view: state.runs ? forkTaskStateView(state) : taskStateView(state), state, problems: [], ...extra }, sessions, self: { handle: "console" }, now: Date.parse("2026-10-07T08:35:00Z") });
const consoleScript = path.resolve("skills/worktree-console/scripts/console.mjs");
function commandTask(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-view-command-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries({
    ...process.env,
    WORKTREE_CONSOLE_HOME: path.join(home, "home"),
    WORKTREE_CONSOLE_TASKS_DIR: path.join(home, "tasks"),
  }).filter(([key]) => !/^HERDR_|^ORCA_/.test(key)));
  const run = (...args) => spawnSync(process.execPath, [consoleScript, ...args], {
    cwd: home, env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL",
  });
  const created = run("task-new", "面板命令測試");
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const root = JSON.parse(created.stdout).task;
  const task = { root, env, state: () => JSON.parse(fs.readFileSync(path.join(root, "task-state.json"), "utf8")) };
  const command = (...args) => run("task", ...args, "--dir", root);
  const parent = command("item", "add", "--id", "parent", "--title", "父項", "--group");
  assert.equal(parent.status, 0, parent.stdout + parent.stderr);
  const child = command("item", "add", "--id", "child", "--parent", "parent", "--title", "子項", "--criterion", "完成工作");
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const upgraded = run("task-upgrade", "--dir", root);
  assert.equal(upgraded.status, 0, upgraded.stdout + upgraded.stderr);
  const line = command("line", "add", "--label", "父項工作線", "--id", "line-1");
  assert.equal(line.status, 0, line.stdout + line.stderr);
  const bound = command("item", "update", "--id", "parent", "--line", "line-1");
  assert.equal(bound.status, 0, bound.stdout + bound.stderr);
  return { ...task, command };
}
const commandTaskModel = (task) => {
  const state = task.state();
  return taskBoardModel({
    folder: { dir: task.root, name: state.title, lines: [], view: forkTaskStateView(state), state, problems: [] },
    self: { handle: "console" }, now: Date.parse("2026-10-07T08:35:00Z"),
  });
};

test("an upgraded task with a started run shows the todo group as doing, progress counts kept", (t) => {
  const task = commandTask(t);
  const started = task.command("run", "start", "--item", "child", "--id", "run-1", "--executor", "codex:worker-1", "--mode", "independent");
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const model = commandTaskModel(task);
  assert.deepEqual([model.todos[0].tone, model.todos[0].progress], ["doing", { done: 0, total: 1 }]);
});

test("an active run appears in the runs bucket and leaves it once submitted", (t) => {
  const task = commandTask(t);
  assert.equal(task.command("run", "start", "--item", "child", "--id", "run-1", "--executor", "codex:worker-1", "--mode", "independent").status, 0);
  assert.deepEqual(commandTaskModel(task).buckets.runs.map((run) => [run.name, run.state]), [["子項", "running"]]);
  const submitted = task.command("run", "submit", "--id", "run-1", "--executor", "codex:worker-1", "--outcome", "success", "--evidence", "result.txt", "--reviewer", "owner");
  assert.equal(submitted.status, 0, submitted.stdout + submitted.stderr);
  assert.deepEqual(commandTaskModel(task).buckets.runs, []);
});

const leaf = (id, parentId, status, extra = {}) => ({ id, parentId, title: id, status, kind: "leaf", order: 0, nextAction: "依完成條件執行", blockedBy: [], attemptId: `a-${id}`, specRevision: 1, ...extra });
const group = (id, status, extra = {}) => ({ id, title: id, status, kind: "group", order: 0, nextAction: "依完成條件執行", blockedBy: [], attemptId: `a-${id}`, specRevision: 1, ...extra });
const reduced = (items, extra = {}) => ({ taskId: "t", revision: 1, title: "任務", createdAt: "2026-10-07T01:00:00Z", items, reports: [], events: [], ...extra });

test("demo 的範例任務：兩個桶（待決與外派）與待決列照 demo 的內容", () => {
  const { buckets, timelineRows } = demoBoard().taskBoard;
  // fork panel v2 ended its turn without a menu: it is a session that stopped, not a question for the owner.
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["permission", "要看一眼｜Ghostty 安裝版更新｜分頁在等你授權"]]);
  assert.deepEqual(Object.keys(buckets), ["attention", "runs"]);
  assert.deepEqual(buckets.runs.map((run) => [run.name, run.state, run.detail]), [
    ["完成傳播", "running", "結果提交（D3）"], ["整合檢查", "interrupted", "host 中斷 · 待續跑"], ["單次交接 claim", "queued", "待啟動"],
  ]);
  assert.deepEqual(timelineRows.map((row) => `${row.time} ${row.text}`), ["13:10 Herdr tidy · 驗收通過", "13:25 store 交易 · 交付", "13:30 完成傳播 · 開始", "13:35 Ghostty 實機檢查 · 交付", "15:22 Herdr keymap · 驗收通過"]);
});

test("只有 items／reports／events 的精簡狀態：外派與待決是空的（群組名不是題目）", () => {
  const state = reduced([
    group("working", "doing", { order: 0 }), leaf("w1", "working", "doing"), leaf("w2", "working", "done"),
    group("queued", "queued", { order: 1, nextAction: "M1 驗收後" }), leaf("q1", "queued", "queued"),
    group("blocked", "blocked", { order: 2 }), leaf("b1", "blocked", "blocked"),
    group("waiting", "waiting", { order: 3 }), leaf("a1", "waiting", "waiting"),
    group("parked", "parked", { order: 4 }), leaf("p1", "parked", "parked"),
    group("finished", "done", { order: 5 }), leaf("f1", "finished", "done"),
  ]);
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets, { attention: [], runs: [] });
});

test("群組名（「等我」「等別人」）與停著的 session 不算待決：待決只列題目", () => {
  const state = reduced([
    group("等我", "waiting", { order: 0 }), leaf("o1", "等我", "waiting"), leaf("o2", "等我", "parked"),
    group("等別人", "waiting", { order: 1 }), leaf("k1", "等別人", "waiting", { waitingOn: "等 Alex review" }),
    group("work", "doing", { order: 2 }), leaf("w1", "work", "doing"),
  ], { lines: [], questions: [{ id: "q1", text: "問題一", status: "open", affectedItemIds: ["k1"] }, { id: "q2", text: "問題二", status: "open", affectedItemIds: [] }] });
  const session = { handle: "w", paneKey: "w", cwd: "/w/w", branch: "docs-update", status: { kind: "waiting", raw: "" }, agent: { sessionId: "s-w", stateStartedAt: 0 } };
  const { buckets } = bucketsOf(state, [session]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.group, row.name]), [["question", "answer", "要回答｜問題一"], ["question", "answer", "要回答｜問題二"]]);
});

test("待決分三組：要回答、要驗收（使用者 驗收的）、要看一眼（開著選單或授權的分頁、寫著等 使用者 的項目），每列都守列格式", () => {
  const review = (reportId, at, reviewer = "使用者") => ({ review: { reviewer, reportId, requestedAt: at, revisitAt: "2026-10-09T00:00:00Z", nextAction: "核對完成證據" } });
  const state = reduced([
    group("page", "review", { order: 0, title: "訂單明細頁" }), leaf("p1", "page", "review", { title: "第一版", ...review("r1", "2026-10-06T01:00:00Z") }), leaf("p2", "page", "review", { title: "第二版", ...review("r2", "2026-10-06T05:00:00Z") }),
    group("scout", "review", { order: 1, title: "偵察" }), leaf("s1", "scout", "review", { title: "盤點票狀態", ...review("r3", "2026-10-06T02:00:00Z", "總指揮") }),
    group("wait", "waiting", { order: 2, title: "帳戶" }), leaf("h1", "wait", "waiting", { title: "帳號權限", waitingOn: "等 使用者 登入看狀態" }),
  ], {
    lines: [],
    reports: [{ id: "r1", itemId: "p1", attemptId: "a-p1", specRevision: 1, evidence: ["/n/lines/page/report-1.md"] }, { id: "r2", itemId: "p2", attemptId: "a-p2", specRevision: 1, evidence: ["/n/lines/page/report-2.md"], summary: "第二版做完" }, { id: "r3", itemId: "s1", attemptId: "a-s1", specRevision: 1, evidence: ["/n/scout.md"] }],
    questions: [{ id: "q1", status: "open", subject: "修改結帳流程", text: "舊版按鈕要先保留還是直接拿掉？", situation: "新版已在測試站、還有人用舊版", options: ["先保留按鈕", "直接拿掉"], consequences: ["可以切回", "切不回去"], recommendation: "先保留按鈕", ifUnanswered: "照建議做" }],
  });
  const menu = { handle: "m", paneKey: "m", cwd: "/w/m", branch: "zoom-view", status: { kind: "waiting", raw: "", menu: [{ question: "要哪一版？" }] }, agent: { sessionId: "s-m", stateStartedAt: 0 } };
  const idle = { handle: "i", paneKey: "i", cwd: "/w/i", branch: "panel-align-1124", status: { kind: "waiting", raw: "" }, agent: { sessionId: "s-i", stateStartedAt: 0 } };
  const { buckets } = bucketsOf(state, [menu, idle]);
  assert.deepEqual(buckets.attention.map((row) => [row.group, row.name]), [
    ["answer", "要選｜修改結帳流程：舊版按鈕要先保留還是直接拿掉？｜建議 先保留按鈕"],
    ["accept", "要驗收｜第二版｜第二版做完｜2 項一起驗｜等了 31 小時"],
    ["glance", "要看一眼｜zoom-view｜分頁開著選單：要哪一版？"],
    ["glance", "要看一眼｜帳號權限｜等 使用者 登入看狀態"],
  ]);
  for (const row of buckets.attention) assert.deepEqual(rowProblems(row.name), [], row.name);
  assert.deepEqual([buckets.attention[1], buckets.attention[3]].map((row) => [row.under, row.card[1]]), [["訂單明細頁", "大項：訂單明細頁"], ["帳戶", "大項：帳戶"]]);
  assert.deepEqual(buckets.attention[0].card, ["【要你決定】修改結帳流程：舊版按鈕要先保留還是直接拿掉？", "現況：新版已在測試站、還有人用舊版", "要選：", "  a. 先保留按鈕（建議） — 可以切回", "  b. 直接拿掉 — 切不回去", "不回答的話：照建議做"]);
});

test("標題就是問句時，待決列與四段清單只顯示標題，題目卡照舊印全文", () => {
  const subject = "修改結帳流程，舊版按鈕要保留嗎？";
  const state = reduced([group("g", "queued")], { lines: [], questions: [{ id: "q1", status: "open", subject, text: "新版結帳頁上線後，舊版按鈕要先保留還是直接拿掉？", situation: "新版已在測試站", options: ["先保留按鈕"], consequences: ["可以切回"], recommendation: "先保留按鈕", ifUnanswered: "照建議做" }] });
  const [row] = bucketsOf(state, []).buckets.attention;
  assert.equal(row.name, `要選｜${subject}｜建議 先保留按鈕`);
  assert.equal(row.card[0], `【要你決定】${subject}：新版結帳頁上線後，舊版按鈕要先保留還是直接拿掉？`);
  const model = overviewModel({ items: [], attention: [row], evidence: { at: 0, items: {} }, now: 0 });
  assert.equal(model.sections[0].rows[0].name, subject);
});

test("選單的 header 就算是問句，待決列與四段清單仍接著顯示題目", () => {
  const text = "新版的測試都過了，現在更新測試站嗎？";
  const state = reduced([group("g", "queued")], { lines: [], questions: [{ id: "auq-t-0", status: "open", via: "menu", subject: "現在更新嗎？", text, options: ["裝"], consequences: ["立刻換新版"] }] });
  const [row] = bucketsOf(state, []).buckets.attention;
  assert.equal(row.name, `要選｜現在更新嗎？：${text}`);
  const model = overviewModel({ items: [], attention: [row], evidence: { at: 0, items: {} }, now: 0 });
  assert.equal(model.sections[0].rows[0].name, `現在更新嗎？：${text}`);
});

test("列格式規則擋下壞列：第一格不是動作、沒有對象、有內部編號、換行", () => {
  assert.deepEqual(rowProblems("要選｜修改結帳流程：先保留？｜建議 保留"), []);
  assert.match(rowProblems("待回答 等我").join(), /第一格/);
  assert.match(rowProblems("要選｜").join(), /第二格/);
  assert.match(rowProblems("要選｜舊按鈕怎麼辦（3f9a2c1e）").join(), /內部編號「3f9a2c1e」/);
  assert.match(rowProblems("要驗收｜a\nb").join(), /換行/);
});

test("執行順序補上總指揮自己做的子項，外派中、未確認及中斷的工作不重複列", () => {
  const state = reduced([
    group("page", "doing", { title: "訂單頁" }),
    leaf("own", "page", "doing", { title: "確認欄位", nextAction: "比對地址" }),
    leaf("active", "page", "doing"), leaf("missing", "page", "doing"), leaf("paused", "page", "doing"),
  ], {
    lines: [], questions: [],
    runs: ["running", "unknown", "interrupted"].map((status, i) => ({
      id: `r${i}`, status, itemId: ["active", "missing", "paused"][i], executor: { host: "dispatch", id: "worker" },
    })),
  });
  const model = bucketsOf(state);
  assert.deepEqual(model.buckets.runs.map((run) => run.state), ["running", "lost", "interrupted"]);
  assert.deepEqual(model.execution.doing.map((card) => [card.name, card.detail]), [["確認欄位", "比對地址"]]);
  assert.equal(taskBoardModel(fixture()).execution, undefined);
});

test("工作線只預覽分組清單前三筆，保留總數、繼承線名，略過停泊、過期與等人的項目", () => {
  const state = reduced([
    group("second", "queued", { title: "驗證", order: 2 }),
    leaf("late", "second", "queued", { dueAt: "2026-10-06T00:00:00Z" }),
    leaf("第四項", "second", "queued", { order: 2 }),
    leaf("第三項", "second", "queued", { order: 1 }),
    group("first", "queued", { title: "頁面", order: 1, lineId: "L" }),
    leaf("先放著", "first", "parked"), leaf("待確認", "first", "queued", { nextAction: "等 使用者 回覆" }),
    leaf("第二項", "first", "queued", { order: 2, lineId: null }),
    leaf("第一項", "first", "queued", { order: 1 }),
  ], { lines: [{ id: "L", label: "訂單頁" }], runs: [], questions: [] });
  const { buckets, execution } = bucketsOf(state);
  assert.match(buckets.attention[0].name, /待確認/);
  assert.deepEqual([execution.preview, execution.previewUnder], [["第一項", "第二項", "第三項"], ["訂單頁", "頁面", "驗證"]]);
  assert.equal(execution.total, 4);
  assert.match(execution.note, /跨組先後未確認/);
});

test("完整狀態有 lines 與 run 時：外派照列，待決只列題目；線不再是區段", () => {
  const state = reduced([
    group("g", "doing"), leaf("g1", "g", "doing", { lineId: "L1" }), leaf("g2", "g", "queued", { lineId: "L1" }),
    group("h", "doing"), leaf("h1", "h", "doing"),
  ], {
    lines: [{ id: "L1", label: "線一", worktree: "/w/l1", ownerRole: "worker" }, { id: "L2", label: "空線", worktree: "/w/l2", ownerRole: "worker" }],
    runs: [{ id: "r1", itemId: "g1", status: "running", executor: { host: "x", id: "Codex" }, mode: "independent", startedAt: "2026-10-07T08:00:00Z", launchLabel: "第一次" }],
    questions: [{ id: "q1", text: "要不要先合併？", status: "open" }, { id: "q2", text: "已回答", status: "answered" }],
  });
  const { buckets } = bucketsOf(state);
  assert.deepEqual(Object.keys(buckets), ["attention", "runs"]);
  assert.deepEqual(buckets.runs.map((run) => [run.name, run.state, run.detail]), [["g1", "running", "第一次"]]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["question", "要回答｜要不要先合併？"]]);
});

test("外派只列進行中的 run：完成的不列，run 沒有標籤時用項目名，中斷／未確認顯示 nextAction", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing"), leaf("b", "g", "queued")], {
    lines: [], questions: [],
    runs: [
      { id: "done-run", itemId: "a", status: "completed", executor: { host: "x", id: "Codex" }, mode: "independent", startedAt: "2026-10-07T08:00:00Z" },
      { id: "unk", itemId: "a", status: "unknown", executor: { host: "x", id: "Codex" }, mode: "independent", startedAt: "2026-10-07T08:30:00Z", nextAction: "核對原執行身分" },
      { id: "wait", itemId: "b", status: "queued", executor: { host: "x", id: "Codex" }, mode: "independent" },
    ],
  });
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets.runs.map((run) => [run.name, run.state, run.detail]), [["a", "lost", "核對原執行身分"], ["b", "queued", ""]]);
  assert.equal(buckets.runs[1].at, null);
});

test("時間線只列交付、驗收通過、退回、開始、取消、重開，標成「項目名 · 動作」；加入、更新、搬移不列", () => {
  const items = [group("g", "doing"), leaf("a", "g", "doing", { title: "子項 A" })];
  const event = (id, command, resultId, at) => ({ id, revision: 1, command, result: { id: resultId }, entity: { type: "task", id: "t" }, occurredAt: at });
  const state = reduced(items, {
    reports: [{ id: "rp", itemId: "a", attemptId: "a-a", specRevision: 1, outcome: "success", evidence: [], ack: false, acceptance: { status: "pending" }, unmetCriteria: [] }],
    events: [
      event("e1", "item add", "a", "2026-10-07T01:00:00Z"), event("e2", "item update", "a", "2026-10-07T01:01:00Z"), event("e3", "item move", "a", "2026-10-07T01:02:00Z"),
      event("e4", "report submit", "rp", "2026-10-07T02:00:00Z"), event("e5", "report accept", "rp", "2026-10-07T02:10:00Z"), event("e6", "report reject", "rp", "2026-10-07T02:20:00Z"),
      event("e7", "item cancel", "a", "2026-10-07T03:00:00Z"), event("e8", "item reopen", "a", "2026-10-07T03:10:00Z"), event("e9", "report submit", "missing", "2026-10-07T04:00:00Z"),
    ],
  });
  const rows = bucketsOf(state).timelineRows;
  assert.deepEqual(rows.map((row) => row.text), ["子項 A · 交付", "子項 A · 驗收通過", "子項 A · 退回", "子項 A · 取消", "子項 A · 重開"]);
  assert.ok(rows.every((row) => /^\d\d:\d\d$/.test(row.time)));
});

test("buckets 的 session 列（開著選單、授權、異常）改用 focus 的 paneKey@… 鍵，題目與外派的鍵不動", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")], { questions: [{ id: "q1", text: "要不要？", status: "open" }] });
  const session = (handle, kind) => ({ handle, paneKey: handle, cwd: `/w/${handle}`, branch: handle, status: { kind, raw: "" }, agent: { sessionId: `s-${handle}`, stateStartedAt: 0 } });
  const asking = { ...session("ask1", "waiting"), status: { kind: "waiting", raw: "", menu: [{ question: "選哪個？" }] } };
  const { buckets } = bucketsOf(state, [asking, session("perm1", "permission"), session("odd1", "anomaly"), session("idle1", "idle"), session("busy1", "busy")]);
  const keyed = rekeyBuckets(buckets, new Map([["ask1", "ask1@9"], ["odd1", "odd1@kind:q"]]));
  assert.deepEqual(keyed.attention.map((row) => row.key), ["question:q1", "ask1@9", "perm1", "odd1@kind:q"]);
  assert.deepEqual(Object.keys(keyed), ["attention", "runs"]);
  assert.deepEqual(keyed.runs, buckets.runs);
});

test("只有 Markdown 的任務（沒有 canonical state）也帶 buckets：開著選單、授權的 session 進待決框，其餘 session 與沒有 session 的線不列", () => {
  const withKey = (line, kind, minutes) => ({ ...session(line, kind, minutes), paneKey: `pane-${line}`, agent: { sessionId: `s-${line}`, stateStartedAt: now - minutes * 60000 } });
  const asking = { ...withKey("ask", "waiting", 3), status: { kind: "waiting", menu: [{ question: "選哪個？" }] } };
  const input = fixture({ sessions: [withKey("wait", "idle", 18), withKey("busy", "busy", 1), asking, withKey("perm", "permission", 4)] });
  const { buckets } = taskBoardModel(input);
  assert.deepEqual(buckets.attention.map((row) => [row.key, row.kind, row.name, row.sessionId]), [["pane-ask", "waiting", "要看一眼｜ask｜分頁開著選單：選哪個？", "s-ask"], ["pane-perm", "permission", "要看一眼｜perm｜分頁在等你授權", "s-perm"]]);
  assert.deepEqual(Object.keys(buckets), ["attention", "runs"]);
  assert.deepEqual(buckets.runs, []);
});

test("一筆讀不懂的記錄只讓 buckets 變空，文字看板與其他欄位照常", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")], { lines: [], questions: [], runs: [] });
  const view = forkTaskStateView(state);
  state.questions = [null];
  const model = taskBoardModel({ folder: { dir: "/demo", name: "任務", lines: [], view, state, problems: [] }, sessions: [], self: { handle: "console" }, now });
  assert.deepEqual(model.buckets, { attention: [], runs: [] });
  assert.equal(model.todos.length, 1);
  assert.ok(taskBoardText(model, 46).length > 0);
});

test("時間線讀不懂一筆記錄（狀態裡的 reports 有 null）時，時間線變空，看板其他欄位照常", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")], { lines: [], questions: [], runs: [] });
  const view = forkTaskStateView(state);
  view.timeline = [{ id: "e1", revision: 1, command: "report submit", result: { id: "r1" }, entity: { type: "task", id: "t" }, occurredAt: "2026-10-07T02:00:00Z" }];
  state.reports = [null];
  const model = taskBoardModel({ folder: { dir: "/demo", name: "任務", lines: [], view, state, problems: [] }, sessions: [], self: { handle: "console" }, now });
  assert.deepEqual(model.timelineRows, []);
  assert.equal(model.todos.length, 1);
  assert.ok(taskBoardText(model, 46).length > 0);
});

test("a lineless session card counts a leaf unbound with --no-line the same as a never-bound leaf", () => {
  const folder = canonical([{ id: "a", status: "queued" }, { id: "b", status: "done" }]);
  folder.state.items.find((item) => item.id === "a").lineId = null;
  const lonely = { handle: "lone", cwd: "/work/lone", branch: "lone", status: { kind: "idle" }, agent: { stateStartedAt: now } };
  const model = taskBoardModel({ folder, sessions: [lonely], self: { handle: "console" }, now });
  const card = model.sections.flatMap((section) => section.cards).find((candidate) => candidate.session === lonely);
  assert.equal(card.lineState, "unknown");
});

test("項目的變動時間取時間線上最後一筆影響它的事件：群組含子項，略過核對與歷史報告", () => {
  const folder = canonical([
    { id: "g", status: "doing", children: [{ id: "a", status: "doing" }, { id: "b", status: "queued" }] },
    { id: "c", status: "queued" },
  ]);
  folder.view.reports = [{ id: "r1", itemId: "a" }, { id: "r0", itemId: "c", historical: true }];
  const at = (minute) => new Date(now + minute * 60000).toISOString();
  folder.view.timeline = [
    { id: "e1", command: "item add", result: { id: "g" }, occurredAt: at(1) },
    { id: "e2", command: "report submit", result: { id: "r1" }, occurredAt: at(2) },
    { id: "e3", command: "item update", entity: { id: "c" }, occurredAt: at(3) },
    { id: "e4", command: "report ack", result: { id: "r1" }, occurredAt: at(4) },
    { id: "e5", command: "report submit", result: { id: "r0" }, occurredAt: at(5) },
  ];
  const model = taskBoardModel({ folder, now });
  const cardAt = Object.fromEntries(model.sections.flatMap((section) => section.cards).map((card) => [card.name, card.at]));
  assert.deepEqual(cardAt, { g: Date.parse(at(2)), a: Date.parse(at(2)), b: now, c: Date.parse(at(3)) });
  assert.deepEqual(model.todos.map((todo) => todo.at), [Date.parse(at(2)), Date.parse(at(3))]);
});

test("大型任務（數百項、數千筆事件）在數秒內建好看板資料，Focus 輪詢不逾時", () => {
  const groups = Array.from({ length: 40 }, (_, g) => ({ id: `g${g}`, status: "doing", children: Array.from({ length: 15 }, (_, i) => ({ id: `g${g}-${i}`, status: i % 3 ? "queued" : "done" })) }));
  const folder = canonical(groups);
  const leaves = folder.state.items.filter((item) => item.kind === "leaf");
  folder.view.reports = leaves.map((item, i) => ({ id: `r${i}`, itemId: item.id, unread: i % 7 === 0 }));
  // Most items were last touched long ago and the recent events all land on a few, so every old item's last event lies deep in the timeline.
  const touched = (i) => i < leaves.length ? leaves[i] : leaves[i % 5];
  folder.view.timeline = Array.from({ length: 5000 }, (_, i) => ({ id: `e${i}`, command: i % 2 ? "report submit" : "item update", result: { id: i % 2 ? `r${leaves.indexOf(touched(i))}` : touched(i).id }, occurredAt: new Date(now + i * 1000).toISOString() }));
  const started = performance.now();
  const model = taskBoardModel({ folder, now });
  assert.ok(performance.now() - started < 3000, `建模花了 ${Math.round(performance.now() - started)} ms`);
  assert.equal(model.sections.flatMap((section) => section.cards).length, folder.state.items.length);
});

test("看板資料不帶原始時間線，只帶畫面用的時間線列", () => {
  const folder = canonical([{ id: "a", status: "doing" }]);
  folder.view.timeline = [{ id: "e1", command: "item add", result: { id: "a" }, occurredAt: new Date(now).toISOString() }];
  const model = taskBoardModel({ folder, now });
  assert.equal("timeline" in model, false);
  assert.ok(Array.isArray(model.timelineRows));
});

// ---- anomaly rows: a pane the console cannot read is something to glance at, not a card ----
const paneSession = (handle, kind, extra = {}) => ({ handle, paneKey: handle, cwd: `/w/${handle}`, branch: handle, status: { kind, raw: "", ...extra.status }, agent: { sessionId: `s-${handle}`, stateStartedAt: now - 5 * 60000, ...extra.agent } });
const compactState = () => reduced([group("g", "doing"), leaf("a", "g", "doing")], { lines: [], questions: [], runs: [] });
const calm = ["idle", "done", "busy", "weird", "offline"].map((kind) => paneSession(`calm-${kind}`, kind));

test("異常的分頁進待決的「要看一眼」，排在開著選單與授權的列後面；停住與讀不到各有白話原因，且守列格式", () => {
  const asking = paneSession("ask1", "waiting", { status: { menu: [{ question: "選哪個？" }] } });
  const { buckets } = bucketsOf(compactState(), [paneSession("stuck", "anomaly", { status: { raw: "blocked" } }), paneSession("odd", "anomaly", { status: { raw: "模型呼叫失敗" } }), asking, paneSession("perm1", "permission")]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.group, row.name]), [
    ["waiting", "glance", "要看一眼｜ask1｜分頁開著選單：選哪個？"],
    ["permission", "glance", "要看一眼｜perm1｜分頁在等你授權"],
    ["anomaly", "glance", "要看一眼｜stuck｜分頁停住了，讀不出在等什麼"],
    ["anomaly", "glance", "要看一眼｜odd｜讀不到分頁在做什麼"],
  ]);
  assert.deepEqual(buckets.attention.at(-1), { key: "odd", kind: "anomaly", group: "glance", name: "要看一眼｜odd｜讀不到分頁在做什麼", sessionId: "s-odd" });
  for (const row of buckets.attention) assert.deepEqual(rowProblems(row.name), [], row.name);
});

test("只有 Markdown 的任務：異常的分頁同樣進要看一眼，名稱用看板的白話任務名，排在授權後面", () => {
  const withKey = (line, kind, status = {}) => ({ ...session(line, kind), paneKey: `pane-${line}`, status: { kind, ...status }, agent: { sessionId: `s-${line}`, stateStartedAt: now - 60000 } });
  const { buckets } = taskBoardModel(fixture({ sessions: [withKey("busy", "anomaly", { raw: "blocked" }), withKey("wait", "permission"), withKey("idle", "anomaly")] }));
  assert.deepEqual(buckets.attention.map((row) => [row.key, row.kind, row.name]), [
    ["pane-wait", "permission", "要看一眼｜結帳優惠提示｜分頁在等你授權"],
    ["pane-busy", "anomaly", "要看一眼｜補齊測試｜分頁停住了，讀不出在等什麼"],
    ["pane-idle", "anomaly", "要看一眼｜會員選單｜讀不到分頁在做什麼"],
  ]);
  for (const row of buckets.attention) assert.deepEqual(rowProblems(row.name), [], row.name);
});

test("總指揮自己的分頁異常不列，閒置、完成、工作中、不明、未連的 session 在任何路徑都不產生列", () => {
  const mine = paneSession("console", "anomaly");
  assert.deepEqual(bucketsOf(compactState(), [mine, ...calm]).buckets, { attention: [], runs: [] });
  const markdown = fixture({ sessions: [{ ...session("console", "anomaly"), paneKey: "pane-console" }, ...["idle", "done", "busy", "weird"].map((kind) => ({ ...session(kind, kind), paneKey: `pane-${kind}` }))] });
  assert.deepEqual(taskBoardModel(markdown).buckets, { attention: [], runs: [] });
});

test("已封存的 session 狀態異常也不進待決的「要看一眼」（狀態資料路徑）", () => {
  const archived = { ...paneSession("gone", "anomaly", { status: { raw: "blocked" } }), archived: true };
  const { buckets } = bucketsOf(compactState(), [archived, paneSession("odd", "anomaly")]);
  assert.deepEqual(buckets.attention.map((row) => row.key), ["odd"]);
});

test("已封存的 session 狀態異常也不進待決的「要看一眼」（只有 Markdown 的路徑）", () => {
  const withKey = (line, kind, extra = {}) => ({ ...session(line, kind), paneKey: `pane-${line}`, status: { kind }, agent: { sessionId: `s-${line}`, stateStartedAt: now - 60000 }, ...extra });
  const { buckets } = taskBoardModel(fixture({ sessions: [withKey("busy", "anomaly", { archived: true }), withKey("idle", "anomaly")] }));
  assert.deepEqual(buckets.attention.map((row) => row.key), ["pane-idle"]);
});

// ---- 外派的分頁停了多久：只有證明得出來的才帶 stoppedAt ----
const SOCKET = "/fixture/herdr.sock";
function stoppedFixture(t, { session: sessionExtra, run: runExtra, receipt: receiptExtra, claims = [], sessions, identity = {}, receipts, relays, noScope = false, extraSessions = [] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-stopped-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const notes = path.join(root, "notes"), stateDir = path.join(root, "state"), work = path.join(root, "work", "docs");
  for (const dir of [notes, stateDir, work]) fs.mkdirSync(dir, { recursive: true });
  // The commander is bound to the state folder while the receipts name the notes folder; the notes README ties them.
  fs.writeFileSync(path.join(notes, "README.md"), `# 任務\nstate: ${stateDir}\n`);
  fs.writeFileSync(path.join(stateDir, "task-state.json"), "{}");
  const receipt = { host: "herdr", handle: "w1:p2", session: "worker", worktree: work, task: notes, line: "docs", gen: 1, at: now - 2 * 3600000, scope: herdrKey([SOCKET, "fixture", ""]), doc: path.join(notes, "lines", "docs", "handoff.md"), ...receiptExtra };
  const run = { id: "r1", itemId: "a", status: "running", executor: { host: "herdr", id: "docs" }, mode: "independent", startedAt: new Date(now - 3600000).toISOString(), launchLabel: "改文件", hostIds: { pane: "w1:p1" }, ...runExtra };
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")], { lines: [], questions: [], runs: [run], claims });
  const worker = { handle: "w1:p2", paneKey: "w1:p2", cwd: work, branch: "docs", status: { kind: "idle", raw: "" }, agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000 }, ...sessionExtra };
  const commander = { ...paneSession("w1:p1", "idle"), cwd: "/elsewhere/commander" };
  // Every session keeps a real transcript so the background check has something to read; one harmless record counts as no work.
  // A test that wants an unknown transcript passes `transcript: undefined` or a path that does not exist.
  const transcriptOf = (name) => {
    const file = path.join(root, `transcript-${name}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: "summary", summary: "沒有背景工作" })}\n`);
    return file;
  };
  const withTranscript = (session, index) => !session?.agent || "transcript" in session.agent ? session : { ...session, agent: { ...session.agent, transcript: transcriptOf(index) } };
  const model = taskBoardModel({
    folder: { dir: stateDir, name: "任務", lines: [], view: forkTaskStateView(state), state, problems: [], receipts: receipts ?? [receipt], relays: relays?.(root) ?? [] },
    sessions: (sessions ?? [commander, worker, ...extraSessions]).map(withTranscript), self: { handle: "w1:p1" }, now,
    ...(noScope ? {} : { scope: { identity: { selfHandle: "w1:p1", sessionId: "self", socketPath: SOCKET, socketSession: "fixture", ...identity } } }),
  });
  return { model, run: model.buckets.runs[0], receipt, work, root };
}

test("外派中的 run 對得上分身的分頁（收據寫筆記資料夾、任務綁狀態資料夾），分頁停下就帶 stoppedAt；外派中的字樣不變", (t) => {
  for (const [kind, extra] of [["idle", {}], ["done", {}], ["waiting", {}], ["waiting", { agent: { toolName: "AskUserQuestion", state: "done" } }]]) {
    const { run } = stoppedFixture(t, { session: { status: { kind, raw: "" }, ...extra, agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000, ...extra.agent } } });
    assert.equal(run.state, "running", kind);
    assert.equal(run.stoppedAt, now - 30 * 60000, kind);
  }
});

test("stoppedAt 取分頁停下與這個 run 開始的較晚者：重用的分身分頁不會顯示得比 run 還久", (t) => {
  const { run } = stoppedFixture(t, { session: { agent: { sessionId: "worker", stateStartedAt: now - 3 * 3600000 } } });
  assert.equal(run.stoppedAt, now - 3600000);
});

test("分頁在 run 開始前就停下：run 未滿 5 分鐘不帶 stoppedAt（收據可能還沒寫）", (t) => {
  const { run } = stoppedFixture(t, { run: { startedAt: new Date(now - 4 * 60000).toISOString() }, session: { agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000 } } });
  assert.equal("stoppedAt" in run, false);
});

test("分頁在 run 開始前就停下：run 滿 5 分鐘才標 stoppedAt，取 run 開始", (t) => {
  const { run } = stoppedFixture(t, { run: { startedAt: new Date(now - 6 * 60000).toISOString() }, session: { agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000 } } });
  assert.equal(run.stoppedAt, now - 6 * 60000);
});

test("分頁在 run 開始後才停下：run 沒滿 5 分鐘也直接標分頁停下時間", (t) => {
  const { run } = stoppedFixture(t, { run: { startedAt: new Date(now - 60000).toISOString() }, session: { agent: { sessionId: "worker", stateStartedAt: now - 30000 } } });
  assert.equal(run.stoppedAt, now - 30000);
});

for (const [title, options] of [
  ["外派身分是 dispatch（剛好與工作線同名）", { run: { executor: { host: "dispatch", id: "docs" } } }],
  ["收據屬於別的 herdr scope（分頁號只在同一個 socket 內唯一）", { receipt: { scope: herdrKey([SOCKET, "other", ""]) } }],
  ["收據屬於別的 socket", { receipt: { scope: herdrKey(["/other/herdr.sock", "fixture", ""]) } }],
  ["執行者沒有收據", { run: { executor: { host: "herdr", id: "someone-else" } } }],
  ["收據屬於別的任務", { receipt: { task: "/not/this/task" } }],
  ["分頁號被別的 session 在別的資料夾沿用", { session: { cwd: "/w/intruder", agent: { sessionId: "intruder", stateStartedAt: now - 30 * 60000 } } }],
  ["分頁還在工作", { session: { status: { kind: "busy", raw: "" } } }],
  ["分頁開著選單", { session: { status: { kind: "waiting", raw: "", menu: [{ question: "選哪個？" }] } } }],
  ["分頁在等授權", { session: { status: { kind: "permission", raw: "" } } }],
  ["分頁異常", { session: { status: { kind: "anomaly", raw: "" } } }],
  ["分頁狀態不明", { session: { status: { kind: "weird", raw: "" } } }],
  ["沒有停下的時間", { session: { agent: { sessionId: "worker" } } }],
  ["分頁上沒有 agent", { session: { agent: undefined } }],
  ["這個 run 已不是外派中", { run: { status: "unknown", nextAction: "看外派分頁還在不在" } }],
  ["沒有總指揮身分", { noScope: true }],
  ["總指揮身分在別的 socket", { identity: { socketPath: "/other/herdr.sock" } }],
  ["分頁不在這個 herdr（沒有核實的分頁清單）", { sessions: [] }],
  ["收據的分頁正是總指揮自己", { receipt: { handle: "w1:p1", session: "self" }, sessions: [{ ...paneSession("w1:p1", "idle"), cwd: "/w/docs" }] }],
]) {
  test(`沒有證明就不帶 stoppedAt：${title}`, (t) => {
    const { model, run } = stoppedFixture(t, options);
    assert.equal(model.buckets.runs.length, 1, "run 仍然列出");
    assert.equal(run.stoppedAt ?? null, null);
  });
}

test("run 記的 hostIds.pane 是開派者（總指揮）的分頁，就算那個分頁停下了也不拿來當分身停下的證據", (t) => {
  const { run } = stoppedFixture(t, { session: { status: { kind: "busy", raw: "" } }, run: { hostIds: { pane: "w1:p1", ownerPane: "w1:p1" } } });
  assert.equal(run.stoppedAt ?? null, null);
  const orphan = stoppedFixture(t, { run: { executor: { host: "herdr", id: "orphan" }, hostIds: { pane: "w1:p1" } } });
  assert.equal(orphan.run.stoppedAt ?? null, null);
});

const handedOff = (extra = {}) => ({ id: "c2", role: "worker:docs", generation: 2, phase: "confirmed", owner: { host: "herdr", id: "worker" }, successor: { host: "herdr", id: "succ" }, hostIds: { socket: SOCKET, scope: "fixture", successorPane: "w1:p9" }, handoffRequest: { id: "h2", requestedAt: new Date(now - 3600000).toISOString(), sourceGeneration: 2 }, ...extra });
const successor = (extra = {}) => ({ handle: "w1:p9", paneKey: "w1:p9", cwd: "/somewhere/else", branch: "docs-2", status: { kind: "idle", raw: "" }, agent: { sessionId: "succ", stateStartedAt: now - 10 * 60000 }, ...extra });

test("分身交棒後以接手者的分頁為準：舊分頁停著也不算，接手者停下才算", (t) => {
  const stopped = stoppedFixture(t, { claims: [handedOff()], extraSessions: [successor()] });
  assert.equal(stopped.run.stoppedAt, now - 10 * 60000);
  const working = stoppedFixture(t, { claims: [handedOff()], extraSessions: [successor({ status: { kind: "busy", raw: "" } })] });
  assert.equal(working.run.stoppedAt ?? null, null);
  const missing = stoppedFixture(t, { claims: [handedOff()] });
  assert.equal(missing.run.stoppedAt ?? null, null);
});

test("交棒只在確認、同一個 herdr、最新一代且發生在收據之後才改看接手者", (t) => {
  const old = stoppedFixture(t, { claims: [handedOff({ handoffRequest: { id: "h2", requestedAt: new Date(now - 3 * 3600000).toISOString(), sourceGeneration: 2 } })], extraSessions: [successor()] });
  assert.equal(old.run.stoppedAt, now - 30 * 60000, "收據比交棒新，工作線已重開");
  const elsewhere = stoppedFixture(t, { claims: [handedOff({ hostIds: { socket: "/other/herdr.sock", scope: "fixture", successorPane: "w1:p9" } })], extraSessions: [successor()] });
  assert.equal(elsewhere.run.stoppedAt, now - 30 * 60000);
  const newer = stoppedFixture(t, { claims: [handedOff(), handedOff({ id: "c3", generation: 3, hostIds: { socket: SOCKET, scope: "fixture", successorPane: "w1:p8" }, successor: { host: "herdr", id: "third" } })], extraSessions: [successor(), successor({ handle: "w1:p8", paneKey: "w1:p8", agent: { sessionId: "third", stateStartedAt: now - 5 * 60000 } })] });
  assert.equal(newer.run.stoppedAt, now - 5 * 60000);
  const pending = stoppedFixture(t, { claims: [handedOff({ phase: "launching" })], extraSessions: [successor()] });
  assert.equal(pending.run.stoppedAt ?? null, null, "交棒還沒確認，不知道誰是分身");
  const other = stoppedFixture(t, { claims: [handedOff({ role: "worker:someone" })], extraSessions: [successor()] });
  assert.equal(other.run.stoppedAt, now - 30 * 60000);
});

// ---- 分頁自己的背景工作還沒結束：不是真的停下，不能標 stoppedAt ----
const backgroundLaunch = { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "dispatch.sh code", run_in_background: true } }] } };
const backgroundDone = { type: "user", message: { content: "<task-notification><tool-use-id>t1</tool-use-id><status>completed</status></task-notification>" } };
function transcriptFixture(t, records) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-bg-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  return file;
}

test("分頁結束這一輪，但它自己的背景 Bash 還沒回報：不標 stoppedAt", (t) => {
  const transcript = transcriptFixture(t, [backgroundLaunch]);
  const { run } = stoppedFixture(t, { session: { agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000, transcript } } });
  assert.equal(run.stoppedAt ?? null, null);
});

test("分頁的背景 Bash 已經有完成通知：照樣標 stoppedAt", (t) => {
  const transcript = transcriptFixture(t, [backgroundLaunch, backgroundDone]);
  const { run } = stoppedFixture(t, { session: { agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000, transcript } } });
  assert.equal(run.stoppedAt, now - 30 * 60000);
});

test("分頁沒有 transcript 路徑：背景工作不明，不標 stoppedAt", (t) => {
  const { run } = stoppedFixture(t, { session: { agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000, transcript: undefined } } });
  assert.equal(run.stoppedAt ?? null, null);
});

test("分頁的 transcript 路徑不存在：背景工作不明，不標 stoppedAt", (t) => {
  const { run } = stoppedFixture(t, { session: { agent: { sessionId: "worker", stateStartedAt: now - 30 * 60000, transcript: path.join(os.tmpdir(), "wtc-missing", "never.jsonl") } } });
  assert.equal(run.stoppedAt ?? null, null);
});

// ---- 收據與分頁的 session id：任一邊有 id 就得兩邊相符 ----
test("收據有 session，分頁是同一個 worktree 但 session id 不同：不標 stoppedAt", (t) => {
  const { run } = stoppedFixture(t, { session: { agent: { sessionId: "someone-else", stateStartedAt: now - 30 * 60000 } } });
  assert.equal(run.stoppedAt ?? null, null);
});

test("收據沒有 session，分頁有 session id（同一個 worktree）：不標 stoppedAt", (t) => {
  const { run } = stoppedFixture(t, { receipt: { session: undefined } });
  assert.equal(run.stoppedAt ?? null, null);
});

test("收據有 session，分頁沒有 session id（同一個 worktree）：不標 stoppedAt", (t) => {
  const { run } = stoppedFixture(t, { session: { agent: { stateStartedAt: now - 30 * 60000 } } });
  assert.equal(run.stoppedAt ?? null, null);
});

test("兩邊都沒有 session id，只靠同一個 worktree 證明：標 stoppedAt", (t) => {
  const { run } = stoppedFixture(t, { receipt: { session: undefined }, session: { agent: { stateStartedAt: now - 30 * 60000 } } });
  assert.equal(run.stoppedAt, now - 30 * 60000);
});

test("讀不懂的 claim 記錄不讓 buckets 變空：run 照列、只是不帶 stoppedAt", (t) => {
  const { model, run } = stoppedFixture(t, { claims: [null] });
  assert.equal(model.buckets.runs.length, 1);
  assert.equal(run.stoppedAt ?? null, null);
  assert.equal(run.state, "running");
});

// 分身寫了交接文件，啟動回條被只有文件的回條（worktree=-）蓋掉，額度又擋下接班對話。
test("分身的回條被交接文件回條蓋掉：同一個 session 還在那個分頁，停下照樣標 stoppedAt", (t) => {
  const relay = { host: "herdr", handle: "w1:p2", session: "worker", worktree: null, line: "docs", gen: 0, at: now - 3600000, scope: herdrKey([SOCKET, "fixture", ""]) };
  const at = (extra, options = {}) => stoppedFixture(t, { ...options, receipts: [], relays: (root) => [{ ...relay, task: path.join(root, "notes"), ...extra }] }).run.stoppedAt ?? null;
  assert.equal(at({}), now - 30 * 60000);
  assert.equal(at({ session: "someone-else" }), null, "分頁換了 session");
  assert.equal(at({ session: undefined }, { session: { agent: { stateStartedAt: now - 30 * 60000 } } }), null, "沒有 session 不能靠路徑猜");
  assert.equal(at({ handle: "w1:p1" }), null, "總指揮替這條線寫的文件不是分身");
  const launch = { ...relay, worktree: "/w/docs", gen: 2, at: now - 60000 };
  const newer = stoppedFixture(t, { receipts: [], relays: (root) => [{ ...relay, handle: "w1:gone", task: path.join(root, "notes") }] });
  assert.equal(newer.run.stoppedAt, undefined);
  const root = newer.root;
  const find = (relayAt) => workerSessionFinder({ state: {}, folder: { dir: path.join(root, "state"), receipts: [{ ...launch, task: path.join(root, "notes") }], relays: [{ ...relay, handle: "w1:p3", session: "old", at: relayAt, task: path.join(root, "notes") }] },
    identity: { selfHandle: "w1:p1", socketPath: SOCKET, socketSession: "fixture" }, sessions: [{ handle: "w1:p2", cwd: "/w/docs", agent: { sessionId: "worker" } }, { handle: "w1:p3", cwd: "/w/docs", agent: { sessionId: "old" } }], liveHandles: new Set(["w1:p2", "w1:p3"]) })({ status: "running", executor: { host: "herdr", id: "docs" } })?.handle;
  assert.equal(find(now - 3600000), "w1:p2", "啟動回條較新");
  assert.equal(find(now), "w1:p3", "文件回條較新");
});

test("外派資料異常時工作線回報缺口，不能把空清單當成沒有工作", () => {
  const state = compactState();
  const view = forkTaskStateView(state);
  state.runs.push(null);
  const model = taskBoardModel({ folder: { dir: "/demo", lines: [], state, view, problems: [] }, now });
  assert.ok(model.problems.some(problem => problem.includes("外派")));
});

test("收合待決：題目收著等它的項目，在跑的不收；等同一句話的看一眼合成一列，成員寫各自標題", () => {
  const leaf = (id, status, extra = {}) => ({ id, kind: "leaf", title: `${id}的標題`, status, order: 0, attemptId: "a", specRevision: 1, nextAction: "開工", ...extra });
  const state = {
    items: [{ id: "g", kind: "group", title: "大項名稱", status: "doing", order: 0 }, leaf("a", "queued", { parentId: "g" }), leaf("b", "waiting", { parentId: "g", waitingOn: "等 使用者 說繼續" }), leaf("run", "doing"),
      leaf("c", "waiting", { waitingOn: "等 使用者 看文案" }), leaf("d", "waiting", { waitingOn: "等 使用者 看文案" }), leaf("e", "waiting", { waitingOn: "等 使用者 看配色" })],
    reports: [], runs: [], lines: [],
    questions: [{ id: "q", status: "open", text: "可以繼續開工嗎？", subject: "可以繼續開工嗎？", options: [], affectedItemIds: ["b", "a", "run"] }],
  };
  const before = structuredClone(state);
  const all = pendingForOwner(state);
  assert.deepEqual(all.glance.map((row) => row.id), ["b", "c", "d", "e"]);
  const folded = foldPending(state, all);
  assert.deepEqual([...folded.covered], ["b", "a"]);
  assert.deepEqual(folded.answer[0].members, ["b的標題", "a的標題"]);
  assert.deepEqual(folded.answer[0].card.slice(-3), ["等這題的 2 項：", "  b的標題", "  a的標題"]);
  assert.deepEqual(folded.glance.map((row) => [row.id, row.members]), [["c", ["c的標題", "d的標題"]], ["e", undefined]]);
  for (const row of [...folded.answer, ...folded.glance]) assert.deepEqual(rowProblems(row.row), []);
  assert.doesNotMatch(JSON.stringify(folded.answer[0].card), /大項名稱/);
  assert.deepEqual(state, before);
});

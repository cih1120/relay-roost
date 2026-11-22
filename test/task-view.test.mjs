import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { taskBoardModel, taskBoardText, rekeyBuckets } from "../skills/worktree-console/scripts/task-view.mjs";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

const now = new Date(2026, 9, 7, 14, 6).getTime();
const session = (line, kind, minutes = 8) => ({ handle: line, cwd: `/work/${line}`, branch: line, status: { kind }, agent: { stateStartedAt: now - minutes * 60000 } });
function fixture(extra = {}) {
  return { folder: { dir: "/task", name: "結帳系統 / 本次改版", pending: [], lines: [
    { line: "wait", worktree: "/work/wait", 白話任務名: "結帳優惠提示", 卡在什麼: "等 使用者 選 tooltip 或 inline" },
    { line: "block", worktree: "/work/block", 白話任務名: "API contract", 卡在什麼: "等後端確認欄位" },
    { line: "busy", worktree: "/work/busy", 白話任務名: "補齊測試", 下一步: "補 empty state 測試" },
    { line: "idle", worktree: "/work/idle", 白話任務名: "資源選單", 下一步: "核對結果" },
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
  assert.deepEqual(m2.children[0].blockers, ["M1/整合檢查"]);
});

test("舊 Markdown 任務的待辦也進 Focus 資料，工作線未核對報告標在該項", () => {
  const input = fixture();
  input.folder.todos = [{ id: "x", title: "大項", status: "todo", line: null, children: [{ id: "y", title: "施工", status: "doing", line: "busy", children: [] }, { id: "z", title: "收尾", status: "done", line: "done-line", children: [] }] }];
  const [root] = taskBoardModel(input).todos;
  assert.equal(root.tone, "doing");
  assert.deepEqual(root.progress, { done: 1, total: 2 });
  assert.deepEqual(root.children.map((child) => child.stars), [1, 0]);
});

// ---- 工作線 buckets and timeline labels (the demo-aligned panel) ----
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

test("a child item without lineId appears under its parent's line card", () => {
  const state = reduced([
    group("parent", "doing", { lineId: "L1" }),
    leaf("child", "parent", "doing"),
  ], { lines: [{ id: "L1", label: "父項工作線" }], runs: [] });
  const view = {
    taskId: "t",
    revision: 1,
    title: state.title,
    tree: [{ id: "parent", title: "父項", status: "doing", kind: "group", children: [{ id: "child", title: "子項", status: "doing", kind: "leaf", children: [] }] }],
    timeline: [],
    reports: [],
    pending: [],
  };
  const { buckets } = bucketsOf(state, [], { view });
  assert.deepEqual(buckets.lines.map((line) => [line.name, line.state, line.progress]), [["父項工作線", "working", { done: 0, total: 1 }]]);
});

test("an upgraded task with a started run shows the item as doing: line card state working, todo group tone doing, progress counts kept", (t) => {
  const task = commandTask(t);
  const started = task.command("run", "start", "--item", "child", "--id", "run-1", "--executor", "codex:worker-1", "--mode", "independent");
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const model = commandTaskModel(task);
  assert.deepEqual(model.buckets.lines.map((line) => [line.state, line.progress]), [["working", { done: 0, total: 1 }]]);
  assert.deepEqual([model.todos[0].tone, model.todos[0].progress], ["doing", { done: 0, total: 1 }]);
});

test("an active run appears in the runs bucket and leaves it once submitted", (t) => {
  const task = commandTask(t);
  assert.equal(task.command("run", "start", "--item", "child", "--id", "run-1", "--executor", "codex:worker-1", "--mode", "independent").status, 0);
  assert.deepEqual(commandTaskModel(task).buckets.runs.map((run) => [run.name, run.state]), [["子項", "running"]]);
  const submitted = task.command("run", "submit", "--id", "run-1", "--executor", "codex:worker-1", "--outcome", "success", "--evidence", "result.txt", "--reviewer", "Morgan");
  assert.equal(submitted.status, 0, submitted.stdout + submitted.stderr);
  assert.deepEqual(commandTaskModel(task).buckets.runs, []);
});

const leaf = (id, parentId, status, extra = {}) => ({ id, parentId, title: id, status, kind: "leaf", order: 0, nextAction: "依完成條件執行", blockedBy: [], attemptId: `a-${id}`, specRevision: 1, ...extra });
const group = (id, status, extra = {}) => ({ id, title: id, status, kind: "group", order: 0, nextAction: "依完成條件執行", blockedBy: [], attemptId: `a-${id}`, specRevision: 1, ...extra });
const reduced = (items, extra = {}) => ({ taskId: "t", revision: 1, title: "任務", createdAt: "2026-10-07T01:00:00Z", items, reports: [], events: [], ...extra });

test("待驗收工作線保留時間與驗收詳情，依受阻、待驗收、工作中、排隊穩定排序", (t) => {
  const task = makeTask(t, { leaves: ["queued", "review-a", "done", "doing", "blocked", "review-b"] });
  const ok = (args) => {
    const result = cli(task, args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  for (const id of ["queued", "review-a", "doing", "blocked", "review-b"]) {
    ok(["line", "add", "--id", id, "--label", id]);
    ok(["item", "update", "--id", id, "--line", id]);
  }
  ok(["item", "update", "--id", "done", "--line", "review-a"]);
  for (const id of ["review-a", "review-b", "done", "blocked"]) {
    ok(["report", "submit", "--item", id, "--evidence", "結果", "--reviewer", "總指揮", "--next", "驗收整合"]);
  }
  const reportId = (id) => task.state().reports.find(report => report.itemId === id).id;
  ok(["report", "accept", "--id", reportId("done"), "--by", "總指揮"]);
  ok(["report", "reject", "--id", reportId("blocked"), "--by", "總指揮", "--reason", "需修正"]);
  ok(["item", "start", "--id", "doing"]);
  const state = task.state();
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets.lines.map(line => [line.name, line.state]), [
    ["blocked", "blocked"], ["review-a", "review"], ["review-b", "review"], ["doing", "working"], ["queued", "queued"],
  ]);
  const review = buckets.lines[1];
  assert.equal(review.at, Date.parse(state.events.findLast(event => event.command === "report accept").occurredAt));
  assert.equal(review.detail, "待驗收：總指揮；驗收整合");
  assert.deepEqual(review.progress, { done: 1, total: 2 });
  assert.equal(buckets.lines.at(-1).at, null);
});

test("同線進行中優先於待驗收，詳情取進行中子項而非父項或較早的驗收子項", () => {
  const state = reduced([
    group("parent", "queued", { lineId: "mixed", nextAction: "父項摘要" }),
    leaf("review", "parent", "review", { nextAction: "驗收摘要" }),
    leaf("doing", "parent", "doing", { nextAction: "實作摘要" }),
  ], { lines: [{ id: "mixed", label: "混合工作線" }], runs: [] });
  const [line] = bucketsOf(state).buckets.lines;
  assert.equal(line.state, "working");
  assert.equal(line.detail, "實作摘要");
});

test("進行中工作線的子項只有預設下一步時，卡片沿用群組自己寫的下一步", () => {
  const state = reduced([
    group("parent", "doing", { lineId: "busy", nextAction: "完成傳播 · ETA 20 分" }),
    leaf("doing", "parent", "doing", { nextAction: "依完成條件執行" }),
  ], { lines: [{ id: "busy", label: "進行線" }], runs: [] });
  const [line] = bucketsOf(state).buckets.lines;
  assert.equal(line.state, "working");
  assert.equal(line.detail, "完成傳播 · ETA 20 分");
});

for (const [title, next, expected] of [
  ["run start 沒給 --next 的預設文字不蓋掉群組自己寫的下一步", [], "完成傳播 · ETA 20 分"],
  ["run start 明確給的 --next 優先於群組的下一步", ["--next", "某句"], "某句"],
]) {
  test(`派出 run 的工作線：${title}`, (t) => {
    const task = commandTask(t);
    const stated = task.command("item", "update", "--id", "parent", "--next", "完成傳播 · ETA 20 分");
    assert.equal(stated.status, 0, stated.stdout + stated.stderr);
    const started = task.command("run", "start", "--item", "child", "--id", "run-1", "--executor", "codex:worker-1", "--mode", "independent", ...next);
    assert.equal(started.status, 0, started.stdout + started.stderr);
    const [line] = commandTaskModel(task).buckets.lines;
    assert.equal(line.state, "working");
    assert.equal(line.detail, expected);
  });
}

test("受阻葉子優先於進行與待驗收，工作線時間保留最新變更", () => {
  const at = "2026-10-07T08:30:00Z";
  const state = reduced([
    group("parent", "queued", { lineId: "mixed" }),
    leaf("review", "parent", "review", { nextAction: "驗收摘要" }),
    leaf("doing", "parent", "doing", { nextAction: "實作摘要" }),
    leaf("blocked", "parent", "blocked", { nextAction: "等後端確認" }),
  ], { lines: [{ id: "mixed", label: "混合工作線" }], runs: [], events: [{ command: "item update", result: { id: "blocked" }, occurredAt: at }] });
  const [line] = bucketsOf(state).buckets.lines;
  assert.equal(line.state, "blocked");
  assert.equal(line.detail, "等後端確認");
  assert.equal(line.at, Date.parse(at));
});

test("demo 的範例任務：三個桶與待決列照 demo 的內容", () => {
  const { buckets, timelineRows } = demoBoard().taskBoard;
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["waiting", "fork panel v2"], ["permission", "Ghostty 安裝版更新"]]);
  assert.deepEqual(buckets.lines.map((line) => [line.name, line.state, line.executor, line.progress]), [
    ["task-state M1", "working", "Codex", { done: 1, total: 3 }],
    ["M2 在途與交接", "queued", null, { done: 0, total: 5 }],
  ]);
  assert.equal(buckets.lines[1].at, null);
  assert.deepEqual(buckets.sessions.map((s) => [s.name, s.state, s.detail]), [["reviewer（S3）", "idle", "D3 未回"], ["observer（S5）", "unknown", "狀態讀不到"]]);
  assert.deepEqual(buckets.runs.map((run) => [run.name, run.state, run.detail]), [
    ["結果提交（D3）", "running", "完成傳播 · r-M1-03"], ["整合 smoke（D2）", "interrupted", "host 中斷 · 待續跑"], ["claim 核對（D4）", "queued", "待啟動"],
  ]);
  assert.deepEqual(timelineRows.map((row) => `${row.time} ${row.text}`), ["13:10 Herdr tidy · 驗收通過", "13:25 store 交易 · 交付", "13:30 完成傳播 · 開始", "13:35 Ghostty 實機檢查 · 交付", "15:22 Herdr keymap · 驗收通過"]);
});

test("只有 items／reports／events 的精簡狀態：每個頂層群組當一條線，完成、停泊、等你的群組不列，外派與待決是空的", () => {
  const state = reduced([
    group("working", "doing", { order: 0 }), leaf("w1", "working", "doing"), leaf("w2", "working", "done"),
    group("queued", "queued", { order: 1, nextAction: "M1 驗收後" }), leaf("q1", "queued", "queued"),
    group("blocked", "blocked", { order: 2 }), leaf("b1", "blocked", "blocked"),
    group("waiting", "waiting", { order: 3 }), leaf("a1", "waiting", "waiting"),
    group("parked", "parked", { order: 4 }), leaf("p1", "parked", "parked"),
    group("finished", "done", { order: 5 }), leaf("f1", "finished", "done"),
  ]);
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets.lines.map((line) => [line.name, line.state]), [["blocked", "blocked"], ["working", "working"], ["queued", "queued"]]);
  assert.deepEqual(buckets.lines.map((line) => line.executor), [null, null, null]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["question", "waiting"]]);
  assert.deepEqual([buckets.sessions, buckets.runs], [[], []]);
});

test("等你的葉子不藏住整條線：混合群組依其他葉子的狀態列在進行中，不重複進待決", () => {
  const state = reduced([group("mix", "doing"), leaf("m1", "mix", "waiting"), leaf("m2", "mix", "doing"), leaf("m3", "mix", "done")]);
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets.lines.map((line) => [line.name, line.state, line.detail, line.progress]), [["mix", "working", "m2", { done: 1, total: 3 }]]);
  assert.deepEqual(buckets.attention, []);
});

test("整組都在等你的群組自成一列「待回答 群組名」，排在 session 之後、狀態題之前；已有題目或 session 在等的不重複", () => {
  const state = reduced([
    group("only", "waiting", { order: 0 }), leaf("o1", "only", "waiting"), leaf("o2", "only", "waiting"),
    group("asked", "waiting", { order: 1 }), leaf("k1", "asked", "waiting"),
    group("work", "doing", { order: 2 }), leaf("w1", "work", "doing"),
  ], { lines: [], questions: [{ id: "q1", text: "問題一", status: "open", affectedItemIds: ["k1"] }, { id: "q2", text: "問題二", status: "open", affectedItemIds: [] }] });
  const session = { handle: "w", paneKey: "w", cwd: "/w/w", branch: "wait-session", status: { kind: "waiting", raw: "" }, agent: { sessionId: "s-w", stateStartedAt: 0 } };
  const { buckets } = bucketsOf(state, [session]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["waiting", "wait-session"], ["question", "only"], ["question", "問題一"], ["question", "問題二"]]);
  assert.equal(buckets.attention[1].sessionId, null);
  assert.deepEqual(buckets.lines.map((line) => line.name), ["work"]);
});

test("子項全部取消的群組不是一條線，也不進待決", () => {
  const state = reduced([group("dead", "queued"), leaf("d1", "dead", "cancelled"), leaf("d2", "dead", "cancelled"), group("work", "doing", { order: 1 }), leaf("w1", "work", "doing")]);
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets.lines.map((line) => line.name), ["work"]);
  assert.deepEqual(buckets.attention, []);
});

test("完整狀態有 lines 時用線：項目靠 lineId 綁線，沒綁線的群組不列；run 的 executor 掛在線上", () => {
  const state = reduced([
    group("g", "doing"), leaf("g1", "g", "doing", { lineId: "L1" }), leaf("g2", "g", "queued", { lineId: "L1" }),
    group("h", "doing"), leaf("h1", "h", "doing"),
  ], {
    lines: [{ id: "L1", label: "線一", worktree: "/w/l1", ownerRole: "worker" }, { id: "L2", label: "空線", worktree: "/w/l2", ownerRole: "worker" }],
    runs: [{ id: "r1", itemId: "g1", status: "running", executor: { host: "x", id: "Codex" }, mode: "independent", startedAt: "2026-10-07T08:00:00Z", launchLabel: "第一次" }],
    questions: [{ id: "q1", text: "要不要先合併？", status: "open" }, { id: "q2", text: "已回答", status: "answered" }],
  });
  const { buckets } = bucketsOf(state);
  assert.deepEqual(buckets.lines.map((line) => [line.name, line.executor, line.progress]), [["線一", "Codex", { done: 0, total: 2 }]]);
  assert.deepEqual(buckets.runs.map((run) => [run.name, run.state, run.detail]), [["第一次", "running", "g1 · r1"]]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["question", "要不要先合併？"]]);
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
  assert.deepEqual(buckets.runs.map((run) => [run.name, run.state, run.detail]), [["a", "unknown", "核對原執行身分"], ["b", "queued", "b · wait"]]);
  assert.equal(buckets.runs[1].at, null);
});

test("會話列出所有非總指揮的 session（任何狀態），已在待決框或線上的不重複", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")]);
  const session = (handle, kind, raw = "") => ({ handle, paneKey: handle, cwd: `/w/${handle}`, branch: handle, status: { kind, raw }, agent: { sessionId: `s-${handle}`, stateStartedAt: 0 } });
  const { buckets } = bucketsOf(state, [session("console", "busy"), session("idle1", "idle"), session("busy1", "busy"), session("wait1", "waiting"), session("perm1", "permission"), session("odd", "weird")]);
  assert.deepEqual(buckets.sessions.map((s) => [s.name, s.state]), [["idle1", "idle"], ["busy1", "working"], ["odd", "unknown"]]);
  assert.deepEqual(buckets.attention.map((row) => [row.kind, row.name]), [["waiting", "wait1"], ["permission", "perm1"]]);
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

test("buckets 的 session 列改用 focus 的 paneKey@… 鍵，題目與線的鍵不動", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")], { questions: [{ id: "q1", text: "要不要？", status: "open" }] });
  const session = (handle, kind) => ({ handle, paneKey: handle, cwd: `/w/${handle}`, branch: handle, status: { kind, raw: "" }, agent: { sessionId: `s-${handle}`, stateStartedAt: 0 } });
  const { buckets } = bucketsOf(state, [session("wait1", "waiting"), session("perm1", "permission"), session("idle1", "idle"), session("busy1", "busy")]);
  const keyed = rekeyBuckets(buckets, new Map([["wait1", "wait1@9"], ["idle1", "idle1@kind:q"]]));
  assert.deepEqual(keyed.attention.map((row) => row.key), ["wait1@9", "perm1", "question:q1"]);
  assert.deepEqual(keyed.sessions.map((row) => row.key), ["idle1@kind:q", "busy1"]);
  assert.deepEqual(keyed.lines, buckets.lines);
  assert.deepEqual(keyed.runs, buckets.runs);
});

test("只有 Markdown 的任務（沒有 canonical state）也帶 buckets：session 依狀態進待決框或會話，沒有 session 的線進進行中", () => {
  const withKey = (line, kind, minutes) => ({ ...session(line, kind, minutes), paneKey: `pane-${line}`, agent: { sessionId: `s-${line}`, stateStartedAt: now - minutes * 60000 } });
  const input = fixture({ sessions: [withKey("wait", "idle", 18), withKey("busy", "busy", 1), withKey("ask", "waiting", 3), withKey("perm", "permission", 4)] });
  const { buckets } = taskBoardModel(input);
  assert.deepEqual(buckets.attention.map((row) => [row.key, row.kind, row.name, row.sessionId]), [["pane-ask", "waiting", "ask", "s-ask"], ["pane-perm", "permission", "perm", "s-perm"]]);
  assert.deepEqual(buckets.sessions.map((row) => [row.key, row.name, row.state]), [["pane-wait", "結帳優惠提示", "idle"], ["pane-busy", "補齊測試", "working"]]);
  // A line without a live session is listed while unfinished (blocked, or not connected); the finished 匯出格式 is not.
  assert.deepEqual(buckets.lines.map((row) => [row.key, row.name, row.state, row.detail]), [
    ["line:block", "API contract", "blocked", "等後端確認欄位"], ["line:idle", "資源選單", "queued", "核對結果"], ["line:offline", "批次權限", "queued", "確認權限需求"],
  ]);
  assert.deepEqual(buckets.runs, []);
});

test("一筆讀不懂的記錄只讓工作線 buckets 變空，文字看板與其他欄位照常", () => {
  const state = reduced([group("g", "doing"), leaf("a", "g", "doing")], { lines: [], questions: [], runs: [] });
  const view = forkTaskStateView(state);
  state.lines = [null];
  const model = taskBoardModel({ folder: { dir: "/demo", name: "任務", lines: [], view, state, problems: [] }, sessions: [], self: { handle: "console" }, now });
  assert.deepEqual(model.buckets, { attention: [], lines: [], sessions: [], runs: [] });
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
  assert.equal(model.buckets.lines.length, 1);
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

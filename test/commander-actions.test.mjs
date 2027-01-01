import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { commanderAction } from "../skills/worktree-console/scripts/commander-actions.mjs";
import { readCommanderScope, scopeStatePath } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { readKeepalive, writeKeepalive } from "../skills/worktree-console/scripts/lib.mjs";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";

const now = new Date(2026, 9, 7, 14, 0).getTime();
function fixture(t, { taskDir } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-actions-")));
  const env = { COMMANDER_REGISTRY_DIR: path.join(root, "registry"), COMMANDER_RECEIPTS_DIR: path.join(root, "receipts"), HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: path.join(root, "socket"), HERDR_SESSION: "", CLAUDE_CODE_SESSION_ID: "self", WORKTREE_CONSOLE_HOME: path.join(root, "console"), CLAUDE_PROJECTS_DIR: path.join(root, "projects"), WORKTREE_CONSOLE_LOG_DIR: path.join(root, "log") };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } fs.rmSync(root, { recursive: true, force: true }); });
  for (const dir of Object.values(env).filter((v) => v.startsWith(root))) fs.mkdirSync(dir, { recursive: true });
  const task = taskDir ?? path.join(root, "task");
  fs.mkdirSync(task, { recursive: true });
  const registry = path.join(env.COMMANDER_REGISTRY_DIR, "self.json");
  fs.writeFileSync(registry, JSON.stringify({ host: "herdr", handle: "w1:p1", session_id: "self", task, scope: { socket_path: env.HERDR_SOCKET_PATH, session: "" }, at: now }));
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify(["w1:p1"]));
  const transcript = path.join(root, "self.jsonl");
  const model = (at) => fs.writeFileSync(transcript, JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { model: "claude", usage: { input_tokens: 50 } } }) + "\n");
  model(now - 51 * 60000);
  const agent = { paneKey: "w1:p1", sessionId: "self", state: "done", stateStartedAt: now - 50 * 60000, transcript, prompt: "完成工作" };
  const terminal = { handle: "w1:p1", tabId: "w1", leafId: "p1", cwd: root, sessionId: "self", agentAlive: true };
  let snapshots = 0;
  const manager = { selfHandle: () => "w1:p1", snapshot: () => { snapshots++; return { terminals: [terminal], ps: [{ agents: [agent] }] }; }, closeTab: () => assert.fail("不得關閉 pane"), createTab: () => assert.fail("不得建立 pane") };
  const sends = [];
  const deliver = async (handle, text) => { sends.push({ handle, text }); return { verdict: "delivered" }; };
  const run = (kind, extra = {}) => commanderAction(manager, kind, { now, deliver, ...extra });
  return { root, task, registry, terminal, agent, model, manager, sends, run, env, snapshots: () => snapshots };
}

test("worker 與未綁定中控台不能使用任何總指揮操作", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  for (const kind of ["ping", "pin", "handoff", "status", "poll"]) assert.match((await f.run(kind, { pin: true })).reason, /只有綁定本任務的總指揮/);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), '["w1:p1"]');
  fs.unlinkSync(f.registry);
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
});

test("Ping 在快取滿 60 分鐘、忙碌、身分變更或上游送出及交棒時拒絕", async (t) => {
  const f = fixture(t);
  f.model(now - 60 * 60000);
  assert.equal((await f.run("ping")).reason, "快取已過期");
  f.model(now - 30 * 60000);
  f.agent.state = "working";
  assert.equal((await f.run("ping")).reason, "這輪結束後可操作");
  f.agent.state = "done";
  for (const phase of ["sent", "handing"]) {
    writeKeepalive({ "w1:p1": { phase } }, readCommanderScope());
    assert.match((await f.run("ping")).reason, /上游/);
  }
  writeKeepalive({}, readCommanderScope());
  const snapshot = f.manager.snapshot;
  f.manager.snapshot = () => { const result = snapshot(); if (f.snapshots() >= 2) f.terminal.sessionId = "changed"; return result; };
  assert.match((await f.run("ping")).reason, /身分已變更/);
  assert.deepEqual(f.sends, []);
});

test("Ping 只送一次，下一次及同時送出不能重送", async (t) => {
  const f = fixture(t);
  let release;
  const first = f.run("ping", { deliver: async (handle, text) => { f.sends.push({ handle, text }); await new Promise((resolve) => { release = resolve; }); return { verdict: "delivered" }; } });
  assert.equal((await f.run("ping")).reason, "送出中…");
  release();
  assert.equal((await first).ok, true);
  assert.equal((await f.run("ping")).ok, false);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].handle, "w1:p1");
  assert.match(f.sends[0].text, /只回「收到」/);
});

test("Pin 關閉不送，開啟後 focus 輪詢每次停下最多一封，下一個人類回覆後可再保溫", async (t) => {
  const f = fixture(t);
  assert.equal((await f.run("poll")).pin, false);
  assert.equal(f.sends.length, 0);
  assert.equal((await f.run("pin", { pin: true })).pin, true);
  assert.equal((await f.run("poll")).ok, true);
  await f.run("poll");
  assert.equal(f.sends.length, 1);
  writeKeepalive({}, readCommanderScope());
  await f.run("poll");
  assert.equal(f.sends.length, 1);
  f.agent.stateStartedAt -= 60000;
  await f.run("poll");
  assert.equal(f.sends.length, 2);
  await f.run("pin", { pin: false });
  writeKeepalive({}, readCommanderScope());
  f.agent.stateStartedAt -= 60000;
  await f.run("poll");
  assert.equal(f.sends.length, 2);
});

test("Pin 不搶上游已保溫的輪次，也不把保溫回覆當成新一輪", async (t) => {
  const f = fixture(t);
  await f.run("pin", { pin: true });
  writeKeepalive({ "w1:p1": { phase: "kept" } }, readCommanderScope());
  await f.run("poll");
  writeKeepalive({}, readCommanderScope());
  f.agent.prompt = "（中控台自動訊息，不是使用者的新指令）只回「收到」兩個字，不要做任何事，也不要呼叫任何工具。";
  await f.run("poll");
  assert.deepEqual(f.sends, []);
});

test("handoff 編號取最大值加一，只確認確切文件且 mtime 必須更新", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.task, "handoff-v2.md"), "舊文件");
  fs.writeFileSync(path.join(f.task, "handoff-v9.md"), "舊文件");
  const result = await f.run("handoff");
  const doc = path.join(f.task, "handoff-v10.md");
  assert.equal(result.handoff.path, doc);
  assert.equal(result.handoff.state, "sent");
  assert.match(f.sends[0].text, /只寫文件，不開新 session/);
  assert.ok(f.sends[0].text.includes(doc));
  assert.equal((await f.run("status", { now: now + 1 })).handoff.state, "writing");
  fs.writeFileSync(path.join(f.task, "handoff-v11.md"), "另一份文件");
  fs.writeFileSync(doc, "舊文件");
  fs.utimesSync(doc, new Date(now), new Date(now));
  assert.equal((await f.run("status", { now: now + 1 })).handoff.state, "writing");
  fs.utimesSync(doc, new Date(now + 1000), new Date(now + 1000));
  assert.equal((await f.run("status", { now: now + 2000 })).handoff.state, "confirmed");
  assert.equal(f.sends.length, 1);
});

test("handoff 忙碌與上游交棒時拒絕，文件尚未寫入不重送", async (t) => {
  const f = fixture(t);
  f.agent.state = "working";
  assert.equal((await f.run("handoff")).ok, false);
  f.agent.state = "done";
  writeKeepalive({ "w1:p1": { phase: "handing" } }, readCommanderScope());
  assert.equal((await f.run("handoff")).ok, false);
  writeKeepalive({}, readCommanderScope());
  assert.equal((await f.run("handoff")).ok, true);
  assert.equal((await f.run("handoff")).reason, "handoff 文件仍在寫入中");
  assert.equal(f.sends.length, 1);
});

test("同 session id 搬到另一個 herdr socket 或 session 也不能沿用舊 pane 登記", async (t) => {
  const f = fixture(t);
  process.env.HERDR_SOCKET_PATH = path.join(f.root, "other-socket");
  for (const kind of ["pin", "ping", "handoff", "status", "poll"]) assert.equal((await f.run(kind, { pin: true })).ok, false);
  process.env.HERDR_SOCKET_PATH = f.env.HERDR_SOCKET_PATH;
  process.env.HERDR_SESSION = "另一個連線";
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
});

test("明確送出失敗的 Ping 釋放保留且不自動重送", async (t) => {
  const f = fixture(t);
  await f.run("pin", { pin: true });
  const result = await f.run("ping", { deliver: async () => ({ verdict: "failed", accepted: false, reason: "送出失敗" }) });
  assert.equal(result.lastAction.state, "failed");
  assert.equal((await f.run("status")).pingBlocked, null);
  await f.run("poll");
  assert.equal(f.sends.length, 0);
  assert.equal((await f.run("ping")).ok, true);
});

test("手動 Ping 不覆寫上游 kept 與原本交棒時間", async (t) => {
  const f = fixture(t);
  const record = { phase: "kept", keptAt: now - 49 * 60000 };
  writeKeepalive({ "w1:p1": record }, readCommanderScope());
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(readKeepalive(readCommanderScope())["w1:p1"], record);
});

test("handoff 送出前已保存確切路徑與時間", async (t) => {
  const f = fixture(t);
  await f.run("handoff", { deliver: async () => {
    const state = JSON.parse(fs.readFileSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json", readCommanderScope()), "utf8"));
    assert.equal(state.handoff.path, path.join(f.task, "handoff-v1.md"));
    assert.equal(state.handoff.sentAt, now);
    return { verdict: "delivered" };
  } });
});

test("handoff 不明投遞保留重送防護", async (t) => {
  const f = fixture(t);
  const result = await f.run("handoff", { deliver: async () => ({ verdict: "failed", accepted: true }) });
  assert.equal(result.handoff.state, "uncertain");
  assert.equal((await f.run("handoff")).ok, false);
});

test("handoff 未寫出十五分鐘後可要求新編號", async (t) => {
  const f = fixture(t);
  await f.run("handoff");
  assert.equal((await f.run("status", { now: now + 15 * 60000 })).handoff.state, "failed");
  const next = await f.run("handoff", { now: now + 15 * 60000 });
  assert.equal(next.handoff.path, path.join(f.task, "handoff-v2.md"));
});

test("投遞結果不明仍由原本精確文件確認且不重送", async (t) => {
  const f = fixture(t);
  const result = await f.run("handoff", { deliver: async () => ({ verdict: "failed", accepted: true }) });
  fs.writeFileSync(result.handoff.path, "交接內容");
  fs.utimesSync(result.handoff.path, new Date(now + 1000), new Date(now + 1000));
  assert.equal((await f.run("status", { now: now + 2000 })).handoff.state, "confirmed");
  assert.deepEqual(f.sends, []);
});

test("中斷程序的送出中在狀態及未啟用 Pin 輪詢轉結果不明", async (t) => {
  const f = fixture(t);
  const file = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json", readCommanderScope());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sessionId: "self", pingStopAt: f.agent.stateStartedAt, lastAction: { kind: "ping", at: now, ok: null } }));
  const dead = spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" });
  assert.equal(dead.status, 0);
  fs.writeFileSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json.lock", readCommanderScope()), dead.stdout.trim());
  assert.equal((await f.run("poll")).lastAction.state, "uncertain");
  assert.equal((await f.run("status")).lastAction.reason, "結果不明");
  assert.equal((await f.run("ping")).ok, false);
  assert.deepEqual(f.sends, []);
});

const withQuestion = (t, args = ["--option", "現在部署", "--option", "先不要", "--recommend", "現在部署"]) => {
  const task = makeTask(t);
  const asked = cli(task, ["question", "ask", "--text", "要部署嗎", ...args, ...cardFlags(args.filter((arg) => arg === "--option").length)]);
  assert.equal(asked.status, 0, asked.stderr);
  return { task, id: task.state().questions[0].id, f: fixture(t, { taskDir: task.root }) };
};

test("commanderTexts 可以換掉整理文件與清舊線要說的話；狀況與繼續換不掉", async (t) => {
  const f = fixture(t);
  const config = path.join(process.env.WORKTREE_CONSOLE_HOME, "config.json");
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ commanderTexts: { align: "跑我的整理流程", status: "別的話" } }));
  t.after(() => fs.rmSync(config, { force: true }));
  assert.equal((await f.run("say", { say: "align" })).ok, true);
  f.agent.stateStartedAt += 1000;
  assert.equal((await f.run("say", { say: "status" })).ok, true);
  assert.deepEqual(f.sends.map((send) => send.text), ["跑我的整理流程", "狀況"]);
});

test("狀況、繼續、回座、整理文件與清舊線只送白名單文字，沿用投遞並在送前重查身分", async (t) => {
  const f = fixture(t);
  assert.equal((await f.run("say", { say: "status" })).ok, true);
  assert.deepEqual(f.sends.map((send) => send.text), ["狀況"]);
  f.agent.stateStartedAt += 1000;
  assert.equal((await f.run("say", { say: "continue" })).ok, true);
  assert.deepEqual(f.sends.map((send) => send.text), ["狀況", "繼續"]);
  f.agent.stateStartedAt += 1000;
  assert.equal((await f.run("say", { say: "back" })).ok, true, "the panel's 回座 press says 回座 to the commander");
  assert.deepEqual(f.sends.map((send) => send.text), ["狀況", "繼續", "回座"]);
  f.agent.stateStartedAt += 1000;
  assert.equal((await f.run("say", { say: "align" })).ok, true, "整理文件 sends its built-in words");
  f.agent.stateStartedAt += 1000;
  assert.equal((await f.run("say", { say: "tidy" })).ok, true, "清舊線 sends its built-in words");
  assert.deepEqual(f.sends.slice(3).map((send) => send.text), ["比對這個任務的文件、帳本與面板，列出對不上的地方並修正", "關掉已結案的工作線與閒置的 worker 分頁，再用 task-clean 預覽可以清掉的舊檔"]);
  for (const say of ["隨便寫", "", undefined, "狀況", "回座", "比對這個任務的文件、帳本與面板，列出對不上的地方並修正"]) assert.match((await f.run("say", { say })).reason, /用法/);
  assert.equal(f.sends.length, 5);
  const snapshot = f.manager.snapshot;
  f.agent.stateStartedAt += 1000;
  f.manager.snapshot = () => { const result = snapshot(); if (f.snapshots() >= 2) f.terminal.sessionId = "changed"; return result; };
  assert.match((await f.run("say", { say: "status" })).reason, /身分已變更/);
  assert.equal(f.sends.length, 5);
});

test("狀況與繼續遵守總指揮規則：worker、忙碌、上游保溫與交棒都拒絕", async (t) => {
  const f = fixture(t);
  f.agent.state = "working";
  assert.equal((await f.run("say", { say: "status" })).reason, "這輪結束後可操作");
  f.agent.state = "done";
  writeKeepalive({ "w1:p1": { phase: "sent" } }, readCommanderScope());
  assert.match((await f.run("say", { say: "status" })).reason, /上游/);
  writeKeepalive({}, readCommanderScope());
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  assert.match((await f.run("say", { say: "status" })).reason, /只有綁定本任務的總指揮/);
  assert.deepEqual(f.sends, []);
});

test("狀況結果不明時同一次停下不重送，明確拒送可再按", async (t) => {
  const f = fixture(t);
  const unsure = await f.run("say", { say: "status", deliver: async () => ({ verdict: "failed", accepted: true }) });
  assert.equal(unsure.lastAction.state, "uncertain");
  assert.match((await f.run("say", { say: "continue" })).reason, /不重送/);
  assert.equal(f.sends.length, 0);
  const late = fixture(t);
  const said = (at) => fs.appendFileSync(late.agent.transcript, JSON.stringify({ type: "user", timestamp: new Date(at).toISOString(), message: { role: "user", content: "狀況" } }) + "\n");
  said(now - 1000);
  await late.run("say", { say: "status", deliver: async () => ({ verdict: "failed", accepted: true }) });
  assert.equal((await late.run("poll")).lastAction.state, "uncertain", "更早打的同一句不算");
  fs.appendFileSync(late.agent.transcript, JSON.stringify({ type: "user", timestamp: new Date(now + 500).toISOString(), message: { role: "user", content: [{ type: "tool_result", content: "狀況" }] } }) + "\n");
  said(now + 1000);
  const seen = await late.run("poll");
  assert.deepEqual([seen.lastAction.ok, seen.lastAction.state, seen.lastAction.reason], [true, "confirmed", null], "對話裡出現這句就改成已送出");
  const g = fixture(t);
  assert.equal((await g.run("say", { say: "status", deliver: async () => ({ verdict: "failed", accepted: false, reason: "被拒" }) })).ok, false);
  assert.equal((await g.run("say", { say: "status" })).ok, true);
  assert.equal(g.sends.length, 1);
});

test("照推薦只在第一個待決題帶有選項內的建議時出現，且不編造答案", async (t) => {
  const { f, id } = withQuestion(t);
  const view = await f.run("status");
  assert.deepEqual(view.recommend, { id, answer: "現在部署" });
  for (const args of [[], ["--option", "甲", "--option", "乙"], ["--option", "甲", "--recommend", "乙"], ["--recommend", "甲"]]) {
    const other = withQuestion(t, args);
    assert.equal((await other.f.run("status")).recommend, null);
  }
  const plain = fixture(t);
  assert.equal((await plain.run("status")).recommend, null);
});

test("照推薦用建議選項回答那一題；題目已換、已答或身分不符時拒絕", async (t) => {
  const { task, f, id } = withQuestion(t);
  const answers = [];
  const answer = (root, question, text) => answers.push({ root, question, text });
  assert.match((await f.run("recommend", { questionId: "別的題", answer })).reason, /題目已變更/);
  assert.deepEqual(answers, []);
  const done = await f.run("recommend", { questionId: id, answer });
  assert.equal(done.ok, true);
  assert.deepEqual(answers, [{ root: task.root, question: id, text: "現在部署" }]);
  assert.deepEqual(f.sends, []);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  assert.match((await f.run("recommend", { questionId: id, answer })).reason, /只有綁定本任務的總指揮/);
  assert.equal(answers.length, 1);
});

test("照推薦預設走 task question answer，寫進任務並讓題目結案", async (t) => {
  const { task, f, id } = withQuestion(t);
  const done = await f.run("recommend", { questionId: id });
  assert.equal(done.ok, true, done.reason);
  const question = task.state().questions.find((entry) => entry.id === id);
  assert.equal(question.status, "answered");
  assert.equal(question.answer, "現在部署");
  assert.equal((await f.run("status")).recommend, null);
  assert.match((await f.run("recommend", { questionId: id })).reason, /題目已變更/);
});

const withReviews = (t) => {
  const task = makeTask(t, { leaves: [] });
  for (const args of [["--id", "g", "--title", "第三十八版", "--group"], ["--id", "a", "--parent", "g", "--title", "甲", "--criterion", "ok", "--next", "做"], ["--id", "b", "--parent", "g", "--title", "乙", "--criterion", "ok", "--next", "做"]]) assert.equal(cli(task, ["item", "add", ...args]).status, 0);
  for (const id of ["a", "b"]) assert.equal(cli(task, ["report", "submit", "--item", id, "--evidence", `${id}.md`, "--reviewer", "owner"]).status, 0);
  return { task, f: fixture(t, { taskDir: task.root }), reportOf: (id) => task.state().reports.find((report) => report.itemId === id).id };
};

test("面板驗收：整輪與單份都直接寫進任務、不打字進分頁；項目變了或不是總指揮就拒絕", async (t) => {
  const { task, f, reportOf } = withReviews(t);
  const calls = [];
  const runTask = (root, args) => calls.push({ root, args });
  assert.match((await f.run("accept", { round: "missing", runTask })).reason, /項目已變更/);
  const shown = [reportOf("a"), reportOf("b")].join(",");
  assert.match((await f.run("accept", { round: "g", expect: reportOf("a"), runTask })).reason, /已經變了/, "a report not on screen stops the round");
  assert.match((await f.run("accept", { round: "g", runTask })).reason, /已經變了/);
  const round = await f.run("accept", { round: "g", expect: shown, runTask });
  assert.equal(round.ok, true, round.reason);
  assert.deepEqual(calls, [{ root: task.root, args: ["report", "accept", "--round", "g", "--expect", shown, "--by", "owner", "--via", "panel"] }]);
  assert.deepEqual([round.lastAction.kind, round.lastAction.count], ["accept", 2]);
  assert.deepEqual(f.sends, []);
  const back = await f.run("return", { reportId: reportOf("a"), runTask });
  assert.equal(back.ok, true, back.reason);
  assert.deepEqual(calls[1].args.slice(0, 4), ["report", "reject", "--id", reportOf("a")]);
  assert.match((await f.run("return", { round: "g", runTask })).reason, /一次只退一份/);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  assert.match((await f.run("accept", { round: "g", expect: shown, runTask })).reason, /只有綁定本任務的總指揮/);
  assert.equal(calls.length, 2);
});

test("面板驗收預設走 task report accept，真的寫進任務並記是面板按的", async (t) => {
  const { task, f, reportOf } = withReviews(t);
  const done = await f.run("accept", { reportId: reportOf("b") });
  assert.equal(done.ok, true, done.reason);
  const report = task.state().reports.find((entry) => entry.itemId === "b");
  assert.deepEqual([report.acceptance.status, report.acceptance.by, report.acceptance.via], ["accepted", "使用者", "panel"]);
  assert.match((await f.run("accept", { reportId: reportOf("b") })).reason, /項目已變更/);
});

test("開下一任：讀正式與滾動交接較新的那份、在背景啟動 commander-open，依記錄判開啟中／已開／失敗，十分鐘內不重開", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.task, "handoff-v4.md"), "# v4\n");
  fs.writeFileSync(path.join(f.task, "handoff-rolling.md"), "# 滾動\n");
  fs.utimesSync(path.join(f.task, "handoff-v4.md"), new Date(now - 120_000), new Date(now - 120_000));
  const opened = [];
  const openNext = (task, options) => opened.push({ task, ...options });
  f.agent.state = "working";
  assert.equal((await f.run("next", { openNext })).reason, "這輪結束後可操作");
  f.agent.state = "done";
  const first = await f.run("next", { openNext });
  assert.equal(first.ok, true, first.reason);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].task, f.task);
  assert.equal(opened[0].handoff, path.join(f.task, "handoff-rolling.md"));
  assert.equal(opened[0].notes, undefined, "交接文件在綁定資料夾時不另給筆記資料夾");
  assert.equal(first.next.state, "opening");
  assert.equal((await f.run("next", { openNext })).reason, "下一任開啟中");
  fs.writeFileSync(opened[0].log, "terminal: w1:p9\nname: 任務｜總指揮 v5\n");
  const status = await f.run("status");
  assert.deepEqual([status.next.state, status.next.pane, status.next.name], ["opened", "w1:p9", "任務｜總指揮 v5"]);
  assert.match(status.nextBlocked, /已開下一任（w1:p9）/);
  assert.equal(opened.length, 1);
  assert.deepEqual(f.sends, [], "不打字進任何分頁");
  const later = await commanderAction(f.manager, "status", { now: now + 11 * 60_000 });
  assert.equal(later.nextBlocked, null, "十分鐘後可再開");
  fs.writeFileSync(opened[0].log, "commander-open 失敗：開新分頁：no-pane\n");
  const failed = await f.run("status");
  assert.deepEqual([failed.next.state, failed.next.reason, failed.nextBlocked], ["failed", "開新分頁：no-pane", null]);
});

test("開下一任只給綁定本任務的總指揮視窗", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.env.WORKTREE_CONSOLE_HOME, "consoles.json"), "[]");
  const opened = [];
  assert.match((await f.run("next", { openNext: () => opened.push(1) })).reason, /只有綁定本任務的總指揮/);
  assert.deepEqual(opened, []);
});

test("開下一任：背景程序 5 分鐘沒結果算失敗可再按；交接文件撰寫中先不開", async (t) => {
  const f = fixture(t);
  const opened = [];
  const first = await f.run("next", { openNext: (task, options) => opened.push(options) });
  assert.equal(first.ok, true);
  const later = await commanderAction(f.manager, "status", { now: now + 6 * 60_000 });
  assert.equal(later.next.state, "failed");
  assert.match(later.next.reason, /5 分鐘沒有結果/);
  assert.equal(later.nextBlocked, null);
  const g = fixture(t);
  await g.run("handoff");
  assert.equal((await g.run("next", { openNext: () => assert.fail("不得在撰寫中開") })).reason, "交接文件撰寫中，寫完再開");
});

test("額度停下：重置後輪詢自動開下一任一次；舊的自己接上、或已手動開過就不開", async (t) => {
  const stopAt = now - 5 * 60 * 60_000;
  const reset = new Date(now - 10 * 60_000);
  const clockText = `${reset.getHours() % 12 || 12}:${String(reset.getMinutes()).padStart(2, "0")}${reset.getHours() < 12 ? "am" : "pm"}`;
  const limitTranscript = (f, extra = []) => fs.writeFileSync(f.agent.transcript, [
    { type: "assistant", timestamp: new Date(stopAt - 1000).toISOString(), message: { model: "claude", usage: { input_tokens: 5 } } },
    { type: "system", subtype: "informational", timestamp: new Date(stopAt).toISOString(), content: `Usage limit reached · set to continue automatically at ${clockText}` },
    { type: "system", subtype: "informational", timestamp: reset.toISOString(), content: "Usage limit reset · Continuing automatically" },
    ...extra,
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");

  const f = fixture(t);
  limitTranscript(f);
  const opened = [];
  const openNext = (task, options) => opened.push(options);
  const first = await f.run("poll", { openNext });
  assert.equal(first.ok, true, first.reason);
  assert.equal(opened.length, 1);
  assert.equal(first.next.auto, "limit");
  fs.writeFileSync(opened[0].log, "terminal: w1:p9\nname: 任務｜總指揮 v5\n");
  await commanderAction(f.manager, "poll", { now: now + 30 * 60_000, deliver: async () => assert.fail("不打字"), openNext });
  assert.equal(opened.length, 1, "同一次停下只開一次，十分鐘冷卻過後也不重開");
  assert.deepEqual(f.sends, []);

  const g = fixture(t);
  limitTranscript(g, [{ type: "assistant", timestamp: new Date(reset.getTime() + 30_000).toISOString(), message: { model: "claude", usage: { input_tokens: 5 } } }]);
  await g.run("poll", { openNext: () => assert.fail("舊的已自己接上") });

  const off = fixture(t);
  limitTranscript(off);
  process.env.AUTO_HANDOFF_OFF = "1";
  try { await off.run("poll", { openNext: () => assert.fail("不自動換代的總指揮自己續跑") }); } finally { delete process.env.AUTO_HANDOFF_OFF; }

  const h = fixture(t);
  limitTranscript(h);
  const manual = await h.run("next", { now: now - 2 * 60 * 60_000, openNext: (task, options) => fs.writeFileSync(options.log, "terminal: w1:p8\n") });
  assert.equal(manual.ok, true, manual.reason);
  await h.run("poll", { openNext: () => assert.fail("停下後已手動開成功") });
});

test("額度接力：同步失敗隔 5 分鐘重試、最多 3 次；背景失敗也重試；session 換了不重開", async (t) => {
  const reset = new Date(now - 10 * 60_000);
  const clockText = `${reset.getHours() % 12 || 12}:${String(reset.getMinutes()).padStart(2, "0")}${reset.getHours() < 12 ? "am" : "pm"}`;
  const stopped = (f) => fs.writeFileSync(f.agent.transcript, JSON.stringify({ type: "system", subtype: "informational", timestamp: new Date(now - 5 * 3600_000).toISOString(), content: `Usage limit reached · set to continue automatically at ${clockText}` }) + "\n");
  const f = fixture(t);
  stopped(f);
  let tries = 0;
  const broken = () => { tries++; throw new Error("no herdr"); };
  const poll = (at, openNext) => commanderAction(f.manager, "poll", { now: at, deliver: async () => assert.fail("不打字"), openNext });
  const failed = await poll(now, broken);
  assert.equal(failed.lastAction.auto, "limit");
  await poll(now + 60_000, broken);
  assert.equal(tries, 1, "5 分鐘內不重試");
  await poll(now + 5 * 60_000, broken);
  await poll(now + 10 * 60_000, broken);
  await poll(now + 15 * 60_000, broken);
  assert.equal(tries, 3, "最多 3 次");

  const g = fixture(t);
  stopped(g);
  const logs = [];
  const gpoll = (at) => commanderAction(g.manager, "poll", { now: at, deliver: async () => assert.fail("不打字"), openNext: (task, options) => logs.push(options.log) });
  await gpoll(now);
  fs.writeFileSync(logs[0], "commander-open 失敗：開新分頁：no-pane\n");
  await gpoll(now + 5 * 60_000);
  assert.equal(logs.length, 2, "背景失敗後再試");
  fs.writeFileSync(logs[1], "terminal: w1:p9\n");
  const file = scopeStatePath(g.env.WORKTREE_CONSOLE_HOME, "commander-actions.json", readCommanderScope());
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), sessionId: "before-resume" }));
  await gpoll(now + 30 * 60_000);
  assert.equal(logs.length, 2, "session 換了，同一次停下不重開");
});

// Stop, a grace-allowance reply to a background notification, then the reset with the continue blocked.
function graceStopTranscript(f) {
  const stopAt = now - 5 * 60 * 60_000;
  const reset = new Date(now - 10 * 60_000);
  const clockText = `${reset.getHours() % 12 || 12}:${String(reset.getMinutes()).padStart(2, "0")}${reset.getHours() < 12 ? "am" : "pm"}`;
  fs.writeFileSync(f.agent.transcript, [
    { type: "system", subtype: "informational", timestamp: new Date(stopAt).toISOString(), content: `Usage limit reached · set to continue automatically at ${clockText}` },
    { type: "assistant", timestamp: new Date(stopAt + 30 * 60_000).toISOString(), message: { model: "claude", usage: { output_tokens: 5 } } },
    { type: "system", subtype: "informational", timestamp: reset.toISOString(), content: "Usage limit reset · Continuing automatically" },
    { type: "system", subtype: "informational", timestamp: reset.toISOString(), content: "Automatic continue did not run · the continuation was blocked before it reached the model" },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}
const takeovers = (f, receipts) => {
  fs.mkdirSync(path.join(f.task, ".console"), { recursive: true });
  fs.writeFileSync(path.join(f.task, ".console", "takeovers.json"), JSON.stringify(receipts.map((r) => ({ socket: f.env.HERDR_SOCKET_PATH, scope: "", ...r }))));
};

test("額度接力：沒寫進 pid 就留下的空鎖檔過一分鐘就回收，不再永遠「送出中…」", async (t) => {
  const f = fixture(t);
  graceStopTranscript(f);
  const lock = scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json.lock", readCommanderScope());
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, "");
  const opened = [];
  assert.equal((await f.run("poll", { openNext: () => assert.fail("剛建立的鎖可能正在寫 pid") })).reason, "送出中…");
  const old = new Date(Date.now() - 2 * 60_000);
  fs.utimesSync(lock, old, old);
  const result = await f.run("poll", { openNext: (task, options) => opened.push(options) });
  assert.equal(result.ok, true, result.reason);
  assert.equal(opened.length, 1);
  assert.equal(fs.existsSync(lock), false, "用完放掉");
});

test("額度接力：中途換手後只有最新一代開下一任；被接走的前任、別台 herdr 的同名分頁、讀不懂的接手紀錄都不開", async (t) => {
  const f = fixture(t);
  graceStopTranscript(f);
  takeovers(f, [{ gen: 1, session: "old", pane: "w1:p0" }, { gen: 2, session: "self", pane: "w1:p1" }]);
  const opened = [];
  assert.equal((await f.run("poll", { openNext: (task, options) => opened.push(options) })).ok, true);
  assert.equal(opened.length, 1, "本分頁是最新一代");

  for (const [name, write] of [
    ["已被 v3 接走", (g) => takeovers(g, [{ gen: 2, session: "self", pane: "w1:p1" }, { gen: 3, session: "next", pane: "w1:p2" }])],
    ["別台 herdr 上的 w1:p1", (g) => takeovers(g, [{ gen: 2, session: "self", pane: "w1:p1", socket: "/other.sock" }])],
    ["接手紀錄讀不懂", (g) => { fs.mkdirSync(path.join(g.task, ".console"), { recursive: true }); fs.writeFileSync(path.join(g.task, ".console", "takeovers.json"), "{"); }],
  ]) {
    const g = fixture(t);
    graceStopTranscript(g);
    write(g);
    const result = await g.run("poll", { openNext: () => assert.fail(name) });
    assert.equal(result.ok, true, name);
    assert.equal(result.next, null, name);
  }
});

test("額度接力：兩個任務各自在自己的面板輪詢裡開下一任，接力紀錄分開存", async (t) => {
  const opened = [];
  for (const name of ["結帳", "demo-repo"]) {
    const f = fixture(t);
    graceStopTranscript(f);
    takeovers(f, [{ gen: 7, session: "self", pane: "w1:p1" }]);
    const result = await f.run("poll", { openNext: (task) => opened.push({ name, task }) });
    assert.equal(result.ok, true, `${name}：${result.reason}`);
    assert.equal(result.next.auto, "limit");
    const state = JSON.parse(fs.readFileSync(scopeStatePath(f.env.WORKTREE_CONSOLE_HOME, "commander-actions.json", readCommanderScope()), "utf8"));
    assert.equal(state.relay.tries, 1, name);
  }
  assert.equal(opened.length, 2);
  assert.notEqual(opened[0].task, opened[1].task);
});

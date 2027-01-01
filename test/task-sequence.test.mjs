import "./fixtures/isolate-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { lineView, statusView } from "../skills/worktree-console/scripts/task-status.mjs";
import { taskBoardModel } from "../skills/worktree-console/scripts/task-view.mjs";
import { lineRows } from "../skills/worktree-console/scripts/task-fork-lines.mjs";
import { forkTaskStateView } from "../skills/worktree-console/scripts/task-generated.mjs";

const schedule = (task, id, ids, ...more) => cli(task, ["decision", "record", "--id", id, "--source", "排程確認", "--text", "先救資料", ...ids.flatMap(i => ["--sequence", i]), ...more]);
const board = state => taskBoardModel({ folder: { state, view: forkTaskStateView(state), problems: [], dir: "/n" } }).execution;

test("明確改序才列順位，插單與順延在狀況、交接與工作線一致", t => {
  const task = makeTask(t, { leaves: ["a", "b", "c", "d", "e", "f"] });
  const first = schedule(task, "old", ["b", "a"]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const file = path.join(task.home, "old.md");
  fs.writeFileSync(file, cli(task, ["handoff-doc"]).stdout);
  assert.notEqual(schedule(task, "collision", ["a", "b"]).status, 0);
  const inserted = schedule(task, "new", ["c", "b", "a", "d"], "--supersedes", "old");
  assert.equal(inserted.status, 0, inserted.stdout + inserted.stderr);
  const state = task.state();
  const preview = board(state).preview;
  assert.equal(preview.length, 3);
  assert.match(preview.join(" "), /第 1.*工作 c.*插入.*第 2.*工作 b.*原第 1.*第 3.*工作 a.*原第 2/);
  assert.deepEqual(board({ ...state, items: [...state.items].reverse() }).preview, preview);
  const check = () => cli(task, ["status", "--handoff", file, "--expand"]);
  const result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /過期/);
  assert.match(result.stdout, /第 4.*工作 d[\s\S]*未排.*工作 f/);
  assert.equal(check().stdout.replace(/^# 📍.*$/m, ""), result.stdout.replace(/^# 📍.*$/m, ""));
  assert.deepEqual(task.state(), state);
  assert.match(cli(task, ["handoff-doc"]).stdout, /第 2.*工作 b.*原第 1/);
  assert.match(cli(task, ["status", "--handoff", file + ".missing"]).stdout, /未核對|無法核對/);
  state.items.find(i => i.id === "b").specRevision++;
  assert.match(statusView(state, { notes: "/n" }), /順序.*待核對/);
  assert.doesNotMatch(board(state).preview.join(" "), /第 1/);
});

test("前置未完成不列為線上可做下一步，同時執行只計已在跑的外派", t => {
  const task = makeTask(t);
  const state = task.state();
  state.lines = [{ id: "line", label: "匯出" }];
  const [a, b] = state.items;
  a.lineId = "line";
  a.blockedBy = [b.id];
  const view = () => lineView(state, "匯出", { notes: "/n" });
  assert.match(view(), /沒有可排的下一步/);
  assert.match(view(), /等.*工作 leaf-b/);
  b.status = "done";
  assert.match(view(), /下一步：工作 leaf-a/);
  state.runs = [{ id: "one", status: "running" }, { id: "two", status: "unknown" }];
  assert.doesNotMatch(statusView(state, { notes: "/n" }), /並行/);
  state.runs[1].status = "running";
  assert.match(statusView(state, { notes: "/n" }), /並行/);
});

test("跨線排程不能把第二步或未排工作當成下一步", t => {
  const task = makeTask(t, { leaves: ["a", "b", "c"] });
  assert.equal(schedule(task, "old", ["a", "b"]).status, 0);
  const state = task.state();
  state.lines = state.items.map(item => ({ id: item.id, label: item.id }));
  for (const item of state.items) item.lineId = item.id;
  const line = id => lineView(state, id, { notes: "/n" });
  assert.match(line("c"), /未排 c：工作 c/);
  assert.match(line("c"), /沒有可排的下一步/);
  assert.match(line("b"), /沒有可排的下一步/);
  assert.equal(lineRows(state).find(row => row.id === "b").nextAction, undefined);
  state.items[0].status = "done";
  assert.match(line("b"), /下一步：工作 b/);
});

test("待本人處理不可當成工作線下一步，展開保留已完成工作的答覆", t => {
  const task = makeTask(t);
  assert.equal(schedule(task, "plan", ["leaf-a"]).status, 0);
  const state = task.state();
  state.lines = [{ id: "line", label: "甲線" }];
  const [a, b] = state.items;
  a.lineId = b.lineId = "line";
  a.nextAction = "等 使用者 確認";
  b.status = "done";
  state.questions = [{ id: "q", status: "answered", text: "公開嗎？", answer: "只做原型", affectedItemIds: [b.id] }];
  assert.equal(lineRows(state)[0].nextAction, undefined);
  assert.match(lineView(state, "甲線", { notes: "/n", expand: true }), /只做原型/);
  assert.match(statusView(state, { notes: "/n", expand: true }), /只做原型/);
});

test("遲到的歷史回報不能冒充上次驗收", () => {
  const item = { id: "a", title: "首頁", kind: "leaf", status: "review", specRevision: 2, attemptId: "try",
    review: { reviewer: "使用者", reportId: "b" } };
  const reports = ["a", "b", "late"].map(id => ({ id, itemId: "a", outcome: "success", summary: id + " 版",
    specRevision: 2, attemptId: "try", history: id !== "b" }));
  const view = statusView({ items: [item], reports }, { notes: "/n" });
  assert.match(view, /上次：a 版.*本次：b 版/);
  assert.doesNotMatch(view, /late 版/);
});

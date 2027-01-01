import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { makeTask, cli, read, cardFlags } from "./fixtures/task-cli.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
import { DISPLAY_LIMITS } from "../skills/worktree-console/scripts/task-schema.mjs";
import { renderDigest } from "../skills/worktree-console/scripts/task-digest.mjs";
import { pruneFullText } from "../skills/worktree-console/scripts/task-fork-commands.mjs";

const LONG_QUESTION = "展示頁要先改商品頁的文字，還是先修總指揮面板上看不懂的代號說明";
const LONG_OPTION = "先改商品頁 landing-demo 展示頁的全部文字";
const LONG_NEXT = "等 Morgan 選 A 或 B，再派 Codex 改 skill、sync 並 commit";

test("question ask stores the question text whole and clips only the options", (t) => {
  const task = makeTask(t);
  const asked = cli(task, ["question", "ask", "--id", "q1", "--text", LONG_QUESTION, "--option", LONG_OPTION, "--option", "總指揮面板", "--recommend", LONG_OPTION, ...cardFlags(2)]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const question = task.state().questions[0];
  assert.equal(question.text, LONG_QUESTION);
  assert.equal(question.textFull, undefined);
  assert.ok(displayWidth(question.options[0]) <= DISPLAY_LIMITS.option);
  assert.deepEqual(question.optionsFull, [LONG_OPTION, "總指揮面板"]);
  const pending = read(path.join(task.root, "pending-owner.md"));
  assert.match(pending, new RegExp(`【要你決定】測試事項：${LONG_QUESTION}`));
  assert.match(pending, new RegExp(LONG_OPTION));
});

test("a short question stores no full-text copy", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--id", "q1", "--text", "要先修哪一段", "--option", "登入", ...cardFlags(1)]).status, 0);
  const question = task.state().questions[0];
  assert.equal(question.textFull, undefined);
  assert.equal(question.optionsFull, undefined);
});

test("a long --next is kept in full and the panel gets a clipped copy", (t) => {
  const task = makeTask(t);
  const updated = cli(task, ["item", "update", "--id", "leaf-a", "--next", LONG_NEXT]);
  assert.equal(updated.status, 0, updated.stdout + updated.stderr);
  let item = task.state().items.find((entry) => entry.id === "leaf-a");
  assert.ok(displayWidth(item.nextAction) <= DISPLAY_LIMITS.nextAction);
  assert.equal(item.nextActionFull, LONG_NEXT);
  assert.match(renderDigest(task.state(), { dir: task.root }), /Codex 改 skill/);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--next", "寫報告"]).status, 0);
  item = task.state().items.find((entry) => entry.id === "leaf-a");
  assert.equal(item.nextAction, "寫報告");
  assert.equal(item.nextActionFull, undefined);
});

test("a next action replaced by another command drops the stale full text", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--next", LONG_NEXT]).status, 0);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a"]).status, 0);
  const item = task.state().items.find((entry) => entry.id === "leaf-a");
  assert.equal(item.nextActionFull, undefined);
});

test("run start --next and a long report summary are kept in full", (t) => {
  const task = makeTask(t);
  const started = cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1", "--next", LONG_NEXT]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  assert.equal(task.state().items.find((entry) => entry.id === "leaf-a").nextActionFull, LONG_NEXT);
  const summary = "三筆寫入成功，最後一筆 nextAction 超寬被退件";
  const submitted = cli(task, ["run", "submit", "--id", "r1", "--summary", summary, "--evidence", "README.md", "--reviewer", "commander"]);
  assert.equal(submitted.status, 0, submitted.stdout + submitted.stderr);
  const report = task.state().reports.at(-1);
  assert.ok(displayWidth(report.summary) <= DISPLAY_LIMITS.summary);
  assert.equal(report.summaryFull, summary);
});

test("title over the limit is clipped and its full wording is pruned when replaced", (t) => {
  const task = makeTask(t);
  const title = "中".repeat(31);
  const result = cli(task, ["item", "update", "--id", "leaf-a", "--title", title]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  let item = task.state().items.find((entry) => entry.id === "leaf-a");
  assert.ok(displayWidth(item.title) <= DISPLAY_LIMITS.title);
  assert.equal(item.titleFull, title);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--title", "短標題"]).status, 0);
  item = task.state().items.find((entry) => entry.id === "leaf-a");
  assert.equal(item.title, "短標題");
  assert.equal(item.titleFull, undefined);
});

test("長大項、工作線標籤與 run 標籤保留 Full", (t) => {
  const task = makeTask(t);
  const groupTitle = "新一輪".repeat(8);
  const added = cli(task, ["item", "add", "--id", "leaf-long", "--group-title", groupTitle, "--title", "建立小項", "--criterion", "可驗收", "--next", "開始"]);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const group = task.state().items.find((entry) => entry.id === added.json.result.groupId);
  assert.ok(displayWidth(group.title) <= DISPLAY_LIMITS.title);
  assert.equal(group.titleFull, groupTitle);
  const lineLabel = "商品頁重新設計工作線".repeat(2);
  assert.equal(cli(task, ["line", "add", "--id", "line-long", "--label", lineLabel]).status, 0);
  assert.equal(task.state().lines[0].labelFull, lineLabel);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-b", "--line", "line-long"]).status, 0);
  assert.equal(cli(task, ["item", "regroup", "--yes"]).status, 0);
  const regrouped = task.state().items.find((entry) => entry.kind === "group" && entry.titleFull === lineLabel);
  assert.ok(regrouped);
  const runLabel = "panel-align-1124-run";
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--label", runLabel]).status, 0);
  assert.equal(task.state().runs[0].labelFull, runLabel);
  const state = task.state();
  state.lines[0].label = "新線";
  state.runs[0].label = "新 run";
  pruneFullText(state);
  assert.equal(state.lines[0].labelFull, undefined);
  assert.equal(state.runs[0].labelFull, undefined);
});

test("question ask with an open question's id rewrites that question instead of adding one", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--id", "q1", "--text", "G10 要怎麼處理", "--option", "A", ...cardFlags(1)]).status, 0);
  const again = cli(task, ["question", "ask", "--id", "q1", "--text", "作品頁的連結色要沿用舊色嗎", "--option", "沿用", "--option", "改新色", ...cardFlags(2)]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(again.json.result.reasked, true);
  const questions = task.state().questions;
  assert.equal(questions.length, 1);
  assert.deepEqual([questions[0].text, questions[0].options, questions[0].status], ["作品頁的連結色要沿用舊色嗎", ["沿用", "改新色"], "open"]);
});

test("question ask with an answered question's id is refused", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--id", "q1", "--text", "要先修哪一段", ...cardFlags(0)]).status, 0);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "登入"]).status, 0);
  const before = task.state();
  const again = cli(task, ["question", "ask", "--id", "q1", "--text", "要先修哪一段", ...cardFlags(0)]);
  assert.equal(again.status, 1);
  assert.equal(again.json.code, "QUESTION_CLOSED");
  assert.deepEqual(task.state(), before);
});

test("task read through a pipe prints the whole state, past 64 KiB", (t) => {
  const task = makeTask(t);
  for (let i = 0; i < 40; i++) assert.equal(cli(task, ["question", "ask", "--id", `q${i}`, "--text", `第 ${i} 題`, "--source", "長來源".repeat(400), ...cardFlags(0)]).status, 0);
  const result = cli(task, ["read"]);
  assert.ok(result.stdout.length > 65536, `stdout only ${result.stdout.length} bytes`);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).state.questions.length, 40);
});

test("re-asking with new options drops a recommendation that named the old ones", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--id", "q1", "--text", "先做哪個", "--option", "A", "--option", "B", "--recommend", "A", ...cardFlags(2)]).status, 0);
  assert.equal(cli(task, ["question", "ask", "--id", "q1", "--text", "先做哪個", "--option", "C", "--option", "D", ...cardFlags(2)]).status, 0);
  assert.equal(task.state().questions[0].recommendation, undefined);
});

test("a text with a zero-width mark is stored cleaned, with no second copy", (t) => {
  const task = makeTask(t);
  const result = cli(task, ["question", "ask", "--id", "q1", "--text", "先做\u200b哪個", ...cardFlags(0)]);
  assert.equal(result.status, 0, result.stdout);
  const question = task.state().questions[0];
  assert.deepEqual([question.text, question.textFull], ["先做 哪個", undefined]);
});

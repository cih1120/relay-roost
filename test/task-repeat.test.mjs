import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";

function send(task, args) {
  const result = cli(task, args);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.json.result.id;
}

test("同版報告待驗與已驗重送都保留原紀錄，同路徑更新內容可再交", (t) => {
  const task = makeTask(t);
  const file = path.join(task.root, "report.md");
  const submit = ["report", "submit", "--item", "leaf-a", "--reviewer", "使用者", "--evidence", "report.md"];
  fs.writeFileSync(file, "第四版");
  send(task, submit);
  function repeat() {
    const before = task.state();
    assert.equal(cli(task, submit).json.code, "DUPLICATE_REPORT");
    assert.deepEqual(task.state(), before);
  }
  repeat();
  fs.writeFileSync(file, "第五版");
  const id = send(task, submit);
  assert.equal(task.state().items.find((entry) => entry.id === "leaf-a").review.reportId, id);
  send(task, ["report", "accept", "--id", id, "--by", "使用者"]);
  repeat();
});

test("證據是筆記資料夾內的絕對路徑時同版重送也擋下；筆記資料夾外的絕對路徑照舊不比對", (t) => {
  const task = makeTask(t);
  const notes = path.join(task.home, "notes");
  const outside = path.join(task.home, "outside");
  for (const folder of [notes, outside]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(notes, "README.md"), `state: ${task.root}\n`);
  task.env.WORKTREE_CONSOLE_NOTES_CANDIDATES = notes;
  const file = path.join(notes, "report.md");
  fs.writeFileSync(file, "第一版");
  const submit = (evidence) => ["report", "submit", "--item", "leaf-a", "--reviewer", "使用者", "--evidence", evidence];
  const id = send(task, submit(file));
  assert.match(task.state().reports.find((report) => report.id === id).evidenceDigest, /^[a-f0-9]{64}$/);
  const before = task.state();
  assert.equal(cli(task, submit(file)).json.code, "DUPLICATE_REPORT");
  assert.deepEqual(task.state(), before);
  fs.writeFileSync(file, "第二版");
  send(task, submit(file));
  const elsewhere = path.join(outside, "report.md");
  fs.writeFileSync(elsewhere, "外面");
  send(task, submit(elsewhere));
  send(task, submit(elsewhere));
});

const ask = (item, text = "可以做原型嗎？") => ["question", "ask", "--item", item, "--text", text, "--option", "可以", "--option", "先等等", ...cardFlags(2)];

test("已答覆的同一張卡換編號不重問，改成實作、另一工作或新一輪仍要問", (t) => {
  const task = makeTask(t);
  const id = send(task, ask("leaf-a"));
  send(task, ["question", "answer", "--id", id, "--answer", "只准原型"]);
  const before = task.state();
  const repeat = cli(task, [...ask("leaf-a", "可以做原型嗎?"), "--id", "new"]);
  assert.equal(repeat.json.code, "QUESTION_ANSWERED");
  assert.match(repeat.json.message, new RegExp(id));
  assert.deepEqual(task.state(), before);
  send(task, ask("leaf-a", "可以實作嗎？"));
  send(task, ask("leaf-b"));
  send(task, ["item", "reopen", "--id", "leaf-a", "--reason", "新一輪"]);
  send(task, ask("leaf-a"));
  assert.deepEqual(task.state().questions.map((entry) => entry.status), ["answered", "open", "open", "open"]);
});

test("舊題沒有當時版本可核對，保留舊答案並允許重新確認", (t) => {
  const task = makeTask(t);
  const id = send(task, ask("leaf-a"));
  send(task, ["question", "answer", "--id", id, "--answer", "只准原型"]);
  const legacy = task.state();
  delete legacy.questions[0].questionDigest;
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(legacy));
  send(task, ask("leaf-a"));
  assert.deepEqual(task.state().questions.map((entry) => entry.status), ["answered", "open"]);
});

test("符號連結、大檔與舊版無法比對的證據不沿用上次驗收", (t) => {
  const task = makeTask(t);
  const file = path.join(task.root, "report.md");
  fs.writeFileSync(file, "第四版");
  fs.symlinkSync(file, path.join(task.root, "link.md"));
  fs.writeFileSync(path.join(task.root, "large.md"), Buffer.alloc(1024 * 1024 + 1));
  for (const ref of ["report.md", "link.md", "large.md"]) {
    const args = ["report", "submit", "--item", "leaf-a", "--reviewer", "使用者", "--evidence", ref];
    send(task, args);
    if (ref === "report.md") {
      const legacy = task.state();
      delete legacy.reports[0].evidenceDigest;
      fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(legacy));
    }
    const id = send(task, args);
    assert.equal(task.state().items.find((entry) => entry.id === "leaf-a").review.reportId, id);
  }
});

test("完整選項的授權範圍改變須再問，展開只列之前答覆供核對", t => {
  const task = makeTask(t);
  const question = scope => ["question", "ask", "--item", "leaf-a", "--text", "要進行嗎？",
    "--option", "完成本次的畫面設計以及預覽後" + scope, "--option", "暫停", ...cardFlags(2)];
  const id = send(task, question("只供內部使用"));
  send(task, ["question", "answer", "--id", id, "--answer", "僅內部"]);
  send(task, question("直接對外公開"));
  assert.match(cli(task, ["status", "--expand"]).stdout, /歷史答覆.*不代表授權[\s\S]*僅內部/);
});

test("同一成果改版後驗收可見前一次與目前的摘要", t => {
  const task = makeTask(t);
  for (const summary of ["保留原入口", "改用側欄入口"]) {
    fs.writeFileSync(path.join(task.root, "demo.md"), summary);
    send(task, ["report", "submit", "--item", "leaf-a", "--reviewer", "使用者", "--summary", summary, "--evidence", "demo.md"]);
  }
  assert.match(cli(task, ["status"]).stdout, /上次.*保留原入口.*本次.*改用側欄入口/);
});

const delivery = ["--outcome", "success", "--reviewer", "使用者", "--evidence", "report.md"];
const direct = ["report", "submit", "--item", "leaf-a", ...delivery];

test("執行結果收回後手動重送同版，保留待驗與已驗紀錄", t => {
  const task = makeTask(t);
  fs.writeFileSync(path.join(task.root, "report.md"), "修正入口");
  const run = send(task, ["run", "start", "--item", "leaf-a"]);
  const id = send(task, ["run", "submit", "--id", run, ...delivery]);
  assert.equal(task.state().runs[0].status, "completed");
  assert.equal(cli(task, direct).json.code, "DUPLICATE_REPORT");
  send(task, ["report", "accept", "--id", id, "--by", "使用者"]);
  const before = task.state();
  assert.equal(cli(task, direct).json.code, "DUPLICATE_REPORT");
  assert.deepEqual(task.state(), before);
});

test("補收中斷的執行結果只沿用交件時的版本，不能把後來改寫的檔案當作舊證據", t => {
  const task = makeTask(t);
  const file = path.join(task.root, "report.md");
  fs.writeFileSync(file, "第四版");
  const run = send(task, ["run", "start", "--item", "leaf-a"]);
  const before = task.state();
  const id = send(task, ["run", "submit", "--id", run, ...delivery]);
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(before));
  fs.writeFileSync(file, "第五版");
  assert.equal(cli(task, ["read"]).status, 0);
  assert.equal(task.state().runs[0].status, "completed");
  assert.equal(task.state().reports[0].id, id);
  fs.writeFileSync(file, "第四版");
  assert.equal(cli(task, direct).json.code, "DUPLICATE_REPORT");
  fs.writeFileSync(file, "第五版");
  assert.notEqual(send(task, direct), id);
});

test("補收舊執行結果缺少版本證據，仍允許確認目前檔案", t => {
  const task = makeTask(t);
  const run = send(task, ["run", "start", "--item", "leaf-a"]);
  const before = task.state();
  const id = send(task, ["run", "submit", "--id", run, ...delivery]);
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(before));
  fs.writeFileSync(path.join(task.root, "report.md"), "第五版");
  assert.equal(cli(task, ["read"]).status, 0);
  assert.equal(task.state().runs[0].status, "completed");
  assert.notEqual(send(task, direct), id);
});

test("工作已驗收才收回執行結果，保留完成狀態和原驗收", t => {
  const task = makeTask(t);
  const run = send(task, ["run", "start", "--item", "leaf-a"]);
  fs.writeFileSync(path.join(task.root, "report.md"), "修正入口");
  const id = send(task, direct);
  send(task, ["report", "accept", "--id", id, "--by", "使用者"]);
  const before = task.state();
  send(task, ["run", "submit", "--id", run, ...delivery]);
  const after = task.state();
  assert.equal(after.runs[0].status, "completed");
  assert.deepEqual(after.items, before.items);
  assert.deepEqual(after.reports[0], before.reports[0]);
  assert.equal(after.reports[1].history, true);
});

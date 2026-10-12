import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, read } from "./fixtures/task-cli.mjs";

const file = (task, name) => path.join(task.root, name);
const setConfig = (task, config) => fs.writeFileSync(file(task, ".console/config.json"), JSON.stringify(config));

test("pending view lists options and recommendation of an open question", (t) => {
  const task = makeTask(t);
  cli(task, ["question", "ask", "--text", "要先修哪一段", "--option", "登入", "--option", "結帳", "--recommend", "登入", "--id", "q1"]);
  assert.match(read(file(task, "pending-hannah.md")), /選項：登入 \/ 結帳/);
});

test("decision supersede removes the old one from the generated view and keeps it in state", (t) => {
  const task = makeTask(t);
  cli(task, ["decision", "record", "--text", "先用方案 A", "--source", "chat 10-12", "--id", "d1"]);
  assert.match(read(file(task, "decisions.md")), /先用方案 A.*來源 chat 10-12/);
  assert.doesNotMatch(read(file(task, "decisions.md")), /已被取代/);
  cli(task, ["decision", "record", "--text", "改用方案 B", "--source", "chat 10-13", "--supersedes", "d1", "--id", "d2"]);
  const view = read(file(task, "decisions.md"));
  assert.doesNotMatch(view, /先用方案 A/);
  assert.match(view, /改用方案 B.*來源 chat 10-13/);
  assert.match(view, /另有 1 項已被取代/);
  assert.equal(view.split("\n").filter((line) => line.includes("已被取代")).length, 1);
  assert.equal(task.state().decisions.length, 2);
});

test("configured pending file name and title are honoured", (t) => {
  const task = makeTask(t);
  for (const name of ["pending-hannah.md", "decisions.md"]) fs.rmSync(file(task, name));
  setConfig(task, { pendingPath: "pending-reviewer.md", pendingTitle: "待 Reviewer 回答", decisionsPath: "decided.md", decisionsTitle: "已定案" });
  cli(task, ["question", "ask", "--text", "要不要上線", "--id", "q1"]);
  cli(task, ["decision", "record", "--text", "晚點上線", "--source", "chat"]);
  assert.match(read(file(task, "pending-reviewer.md")), /^<!-- GENERATED \/[^\n]*\n\n# 待 Reviewer 回答\n[\s\S]*要不要上線/);
  assert.match(read(file(task, "decided.md")), /# 已定案\n[\s\S]*晚點上線/);
  assert.equal(fs.existsSync(file(task, "pending-hannah.md")), false);
  assert.equal(fs.existsSync(file(task, "decisions.md")), false);
});

test("defaults stay when nothing is configured", (t) => {
  const task = makeTask(t);
  cli(task, ["question", "ask", "--text", "預設檔名", "--id", "q1"]);
  assert.match(read(file(task, "pending-hannah.md")), /# 待 Morgan 回答/);
  assert.match(read(file(task, "decisions.md")), /# 決策/);
});

test("every generated file starts with the marker line", (t) => {
  const task = makeTask(t);
  cli(task, ["read"]);
  for (const name of ["board.md", "pending-hannah.md", "decisions.md"]) assert.match(read(file(task, name)), /^<!-- GENERATED \//, name);
});

test("a generated file without the marker is not overwritten and a view error is reported", (t) => {
  const task = makeTask(t);
  fs.writeFileSync(file(task, "decisions.md"), "# 我手寫的決策\n\n- 不要動\n");
  fs.writeFileSync(file(task, "pending-hannah.md"), "手寫的待答\n");
  const asked = cli(task, ["question", "ask", "--text", "會被擋嗎", "--id", "q1"]);
  assert.equal(asked.status, 2, asked.stdout + asked.stderr);
  assert.match(asked.stderr + asked.stdout, /decisions\.md[^\n]*標記/);
  assert.equal(read(file(task, "decisions.md")), "# 我手寫的決策\n\n- 不要動\n");
  assert.equal(read(file(task, "pending-hannah.md")), "手寫的待答\n");
  assert.equal(task.state().questions.length, 1);
  assert.equal(cli(task, ["read"]).status, 2);
  // the board is generated and still written; an absent file is created
  assert.match(read(file(task, "board.md")), /^<!-- GENERATED \//);
  fs.rmSync(file(task, "decisions.md"));
  assert.equal(cli(task, ["read"]).status, 2);
  assert.match(read(file(task, "decisions.md")), /^<!-- GENERATED \//);
});

test("a hand-written board is also left alone", (t) => {
  const task = makeTask(t);
  fs.writeFileSync(file(task, "board.md"), "# 手寫看板\n");
  const result = cli(task, ["read"]);
  assert.equal(result.status, 2);
  assert.equal(read(file(task, "board.md")), "# 手寫看板\n");
});

test("configured view names cannot point at the state, the readme or each other", (t) => {
  const task = makeTask(t);
  setConfig(task, { pendingPath: "README.md", decisionsPath: "task-state.json" });
  const readme = read(file(task, "README.md"));
  const result = cli(task, ["read"]);
  assert.equal(result.status, 2);
  assert.equal(read(file(task, "README.md")), readme);
  assert.doesNotThrow(() => JSON.parse(read(file(task, "task-state.json"))));
  setConfig(task, { pendingPath: "same.md", decisionsPath: "same.md" });
  assert.equal(cli(task, ["read"]).status, 2);
});

test("an empty or BOM-prefixed generated file is regenerated, hand-written content is not", (t) => {
  const task = makeTask(t);
  fs.writeFileSync(file(task, "decisions.md"), "");
  fs.writeFileSync(file(task, "pending-hannah.md"), "  \n");
  assert.equal(cli(task, ["read"]).status, 0);
  assert.match(read(file(task, "decisions.md")), /^<!-- GENERATED \//);
  assert.match(read(file(task, "pending-hannah.md")), /^<!-- GENERATED \//);
  fs.writeFileSync(file(task, "decisions.md"), "\uFEFF" + read(file(task, "decisions.md")));
  assert.equal(cli(task, ["read"]).status, 0);
  fs.writeFileSync(file(task, "decisions.md"), "手寫\n");
  assert.equal(cli(task, ["read"]).status, 2);
  assert.equal(read(file(task, "decisions.md")), "手寫\n");
});

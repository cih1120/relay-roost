import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { effectiveLineId } from "../skills/worktree-console/scripts/task-fork-lines.mjs";
import { makeTask, cli, read } from "./fixtures/task-cli.mjs";
import { readTaskFolder } from "../skills/worktree-console/scripts/task-board.mjs";
import { taskBoardModel } from "../skills/worktree-console/scripts/task-view.mjs";

const file = (task, name) => path.join(task.root, name);
const setConfig = (task, config) => fs.writeFileSync(file(task, ".console/config.json"), JSON.stringify(config));

test("pending view lists options and recommendation of an open question", (t) => {
  const task = makeTask(t);
  cli(task, ["question", "ask", "--text", "要先修哪一段", "--option", "登入", "--option", "結帳", "--recommend", "登入", "--id", "q1"]);
  assert.match(read(file(task, "pending-owner.md")), /選項：登入 \/ 結帳/);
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
  for (const name of ["pending-owner.md", "decisions.md"]) fs.rmSync(file(task, name));
  setConfig(task, { pendingPath: "pending-reviewer.md", pendingTitle: "待 Reviewer 回答", decisionsPath: "decided.md", decisionsTitle: "已定案" });
  cli(task, ["question", "ask", "--text", "要不要上線", "--id", "q1"]);
  cli(task, ["decision", "record", "--text", "晚點上線", "--source", "chat"]);
  assert.match(read(file(task, "pending-reviewer.md")), /^<!-- GENERATED \/[^\n]*\n\n# 待 Reviewer 回答\n[\s\S]*要不要上線/);
  assert.match(read(file(task, "decided.md")), /# 已定案\n[\s\S]*晚點上線/);
  assert.equal(fs.existsSync(file(task, "pending-owner.md")), false);
  assert.equal(fs.existsSync(file(task, "decisions.md")), false);
});

test("defaults stay when nothing is configured", (t) => {
  const task = makeTask(t);
  cli(task, ["question", "ask", "--text", "預設檔名", "--id", "q1"]);
  assert.match(read(file(task, "pending-owner.md")), /# 待 使用者 回答/);
  assert.match(read(file(task, "decisions.md")), /# 決策/);
});

test("every generated file starts with the marker line", (t) => {
  const task = makeTask(t);
  cli(task, ["read"]);
  for (const name of ["board.md", "pending-owner.md", "decisions.md"]) assert.match(read(file(task, name)), /^<!-- GENERATED \//, name);
});

test("a generated file without the marker is not overwritten and a view error is reported", (t) => {
  const task = makeTask(t);
  fs.writeFileSync(file(task, "decisions.md"), "# 我手寫的決策\n\n- 不要動\n");
  fs.writeFileSync(file(task, "pending-owner.md"), "手寫的待答\n");
  const asked = cli(task, ["question", "ask", "--text", "會被擋嗎", "--id", "q1"]);
  assert.equal(asked.status, 2, asked.stdout + asked.stderr);
  assert.match(asked.stderr + asked.stdout, /decisions\.md[^\n]*標記/);
  assert.equal(read(file(task, "decisions.md")), "# 我手寫的決策\n\n- 不要動\n");
  assert.equal(read(file(task, "pending-owner.md")), "手寫的待答\n");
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
  fs.writeFileSync(file(task, "pending-owner.md"), "  \n");
  assert.equal(cli(task, ["read"]).status, 0);
  assert.match(read(file(task, "decisions.md")), /^<!-- GENERATED \//);
  assert.match(read(file(task, "pending-owner.md")), /^<!-- GENERATED \//);
  fs.writeFileSync(file(task, "decisions.md"), "\uFEFF" + read(file(task, "decisions.md")));
  assert.equal(cli(task, ["read"]).status, 0);
  fs.writeFileSync(file(task, "decisions.md"), "手寫\n");
  assert.equal(cli(task, ["read"]).status, 2);
  assert.equal(read(file(task, "decisions.md")), "手寫\n");
});

test("the board lists each line with bound leaves done/total and the current leaf's next action", (t) => {
  const task = makeTask(t);
  assert.doesNotMatch(read(file(task, "board.md")), /工作線/);
  cli(task, ["line", "add", "--label", "登入線", "--worktree", "/tmp/wt-login", "--id", "l1"]);
  cli(task, ["line", "add", "--label", "空線", "--id", "l2"]);
  cli(task, ["item", "update", "--id", "leaf-a", "--line", "l1"]);
  cli(task, ["item", "update", "--id", "leaf-b", "--line", "l1", "--next", "接著做 B"]);
  const board = read(file(task, "board.md"));
  assert.match(board, /## 工作線\n\n- 登入線｜\/tmp\/wt-login｜0\/2｜下一步：執行工作\n- 空線｜0\/0\n/);
  cli(task, ["run", "start", "--item", "leaf-b", "--executor", "w", "--next", "B 跑中"]);
  assert.match(read(file(task, "board.md")), /登入線｜\/tmp\/wt-login｜0\/2｜下一步：B 跑中/);
  const stateFile = file(task, "task-state.json");
  const state = JSON.parse(read(stateFile));
  // The CLI has no light way to complete a leaf: this proves the board counts done leaves, not that the CLI can produce the state.
  state.items.find((item) => item.id === "leaf-a").status = "done";
  fs.writeFileSync(stateFile, JSON.stringify(state));
  assert.equal(cli(task, ["read"]).status, 0);
  assert.match(read(file(task, "board.md")), /登入線｜\/tmp\/wt-login｜1\/2/);
});

test("a line bound on a group counts the group's leaves on the board", (t) => {
  const task = makeTask(t, { leaves: [] });
  cli(task, ["item", "add", "--id", "g", "--title", "群組", "--group"]);
  cli(task, ["item", "add", "--id", "c1", "--title", "子一", "--parent", "g", "--criterion", "ok", "--next", "做完"]);
  cli(task, ["item", "add", "--id", "c2", "--title", "子二", "--parent", "g", "--criterion", "ok", "--next", "做完"]);
  cli(task, ["line", "add", "--label", "群線", "--id", "l1"]);
  assert.equal(cli(task, ["item", "update", "--id", "g", "--line", "l1"]).status, 0);
  assert.match(read(file(task, "board.md")), /群線｜0\/2｜下一步：做完/);
});

test("group bound to a line, child unbound with --no-line: totals drop in board and panel line card", (t) => {
  const task = makeTask(t, { leaves: [] });
  for (const args of [
    ["item", "add", "--id", "g", "--title", "群組", "--group"],
    ["item", "add", "--id", "c1", "--title", "子一", "--parent", "g", "--criterion", "ok", "--next", "做完"],
    ["item", "add", "--id", "c2", "--title", "子二", "--parent", "g", "--criterion", "ok", "--next", "做完"],
    ["line", "add", "--label", "群線", "--id", "l1"],
    ["item", "update", "--id", "g", "--line", "l1"],
  ]) assert.equal(cli(task, args).status, 0);
  const progress = () => taskBoardModel({ folder: readTaskFolder(task.root), sessions: [] }).buckets.lines.find((line) => line.key === "line:l1").progress;
  assert.match(read(file(task, "board.md")), /群線｜0\/2/);
  assert.deepEqual(progress(), { done: 0, total: 2 });
  const result = cli(task, ["item", "update", "--id", "c1", "--no-line"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(task.state().items.find((item) => item.id === "c1").lineId, null);
  assert.match(read(file(task, "board.md")), /群線｜0\/1/);
  assert.deepEqual(progress(), { done: 0, total: 1 });
});

test("effectiveLineId prefers the item's own line, else the nearest ancestor's", () => {
  const state = { items: [{ id: "g", lineId: "lg" }, { id: "a", parentId: "g" }, { id: "b", parentId: "g", lineId: "lb" }, { id: "c" }, { id: "loop1", parentId: "loop2" }, { id: "loop2", parentId: "loop1" }] };
  const of = (id) => effectiveLineId(state, state.items.find((item) => item.id === id));
  assert.deepEqual([of("g"), of("a"), of("b"), of("c"), of("loop1")], ["lg", "lg", "lb", undefined, undefined]);
});

test("the decisions view lists active authorizations and counts used and revoked ones", (t) => {
  const task = makeTask(t);
  assert.doesNotMatch(read(file(task, "decisions.md")), /有效授權/);
  cli(task, ["authorization", "record", "--text", "可以 commit", "--source", "chat 10-12", "--expires", "2099-01-02T00:00:00Z", "--id", "a1"]);
  cli(task, ["authorization", "record", "--text", "可以 push", "--source", "chat 10-13", "--id", "a2"]);
  cli(task, ["authorization", "record", "--text", "可以刪", "--source", "chat", "--id", "a3"]);
  let view = read(file(task, "decisions.md"));
  assert.match(view, /## 有效授權\n\n- 可以 commit — 來源 chat 10-12；到期 2099-01-02\n- 可以 push — 來源 chat 10-13；無期限\n- 可以刪/);
  assert.doesNotMatch(view, /已使用/);
  cli(task, ["authorization", "use", "--id", "a1"]);
  cli(task, ["authorization", "revoke", "--id", "a3"]);
  view = read(file(task, "decisions.md"));
  assert.doesNotMatch(view, /可以 commit/);
  assert.doesNotMatch(view, /可以刪/);
  assert.match(view, /可以 push/);
  assert.match(view, /另有 1 項已使用、1 項已撤銷。/);
});

test("the decisions view shows the date only, in the task timezone", (t) => {
  const task = makeTask(t);
  const stateFile = file(task, "task-state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(read(stateFile)), timezone: "Asia/Taipei" }));
  cli(task, ["decision", "record", "--text", "舊決策", "--source", "chat", "--at", "2026-10-01T17:30:00Z"]);
  const view = read(file(task, "decisions.md"));
  assert.match(view, /舊決策 — 2026-10-02；來源 chat/);
  assert.doesNotMatch(view, /T17:30/);
});

test("a task that already has pending-hannah.md keeps writing it and gets no second file", (t) => {
  const task = makeTask(t);
  fs.renameSync(file(task, "pending-owner.md"), file(task, "pending-hannah.md"));
  cli(task, ["question", "ask", "--text", "沿用舊檔", "--id", "q1"]);
  assert.match(read(file(task, "pending-hannah.md")), /沿用舊檔/);
  assert.equal(fs.existsSync(file(task, "pending-owner.md")), false);
});

test("ownerName in config.json titles the pending view; both pending names are refused as evidence", (t) => {
  const task = makeTask(t);
  fs.mkdirSync(path.join(task.home, "home"), { recursive: true });
  fs.writeFileSync(path.join(task.home, "home", "config.json"), JSON.stringify({ ownerName: "Morgan" }));
  cli(task, ["question", "ask", "--text", "有人在等", "--id", "q1"]);
  assert.match(read(file(task, "pending-owner.md")), /# 待 Morgan 回答/);
  fs.writeFileSync(file(task, "pending-hannah.md"), "x");
  for (const view of ["pending-owner.md", "pending-hannah.md"]) {
    const refused = cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", view, "--reviewer", "owner"]);
    assert.equal(refused.json?.code, "GENERATED_EVIDENCE", view);
  }
});

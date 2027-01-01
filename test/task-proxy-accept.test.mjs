import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

function ok(task, args) {
  const result = cli(task, args);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.json?.result?.id;
}
const proxy = (id, auth = "auth-proxy") => ["report", "accept", "--id", id, "--by", "commander", "--via", "proxy", "--authorization", auth];

function submitted(task, leaf = "leaf-a") {
  fs.writeFileSync(path.join(task.root, `${leaf}.md`), `${leaf} 的盤查結果`);
  return ok(task, ["report", "submit", "--item", leaf, "--reviewer", "使用者", "--evidence", `${leaf}.md`]);
}

test("總指揮代驗：有 proxy-accept 授權才收，紀錄寫總指揮代驗與授權，不寫成 使用者；狀況把它從要你驗收移到總指揮代驗", (t) => {
  const task = makeTask(t);
  const id = submitted(task);
  assert.match(cli(task, ["status"]).stdout, /要你驗收（1）/);

  assert.equal(cli(task, proxy(id)).json.code, "AUTH_NOT_FOUND");
  ok(task, ["authorization", "record", "--id", "auth-merge", "--text", "核准合併", "--source", "brief"]);
  assert.equal(cli(task, proxy(id, "auth-merge")).json.code, "AUTH_SCOPE");
  assert.equal(cli(task, ["report", "accept", "--id", id, "--by", "使用者", "--via", "proxy", "--authorization", "auth-merge"]).json.code, "INVALID_COMMAND");
  assert.equal(cli(task, ["report", "accept", "--id", id, "--by", "commander"]).json.code, "REVIEWER_MISMATCH");

  ok(task, ["authorization", "record", "--id", "auth-proxy", "--text", "純文字報告由總指揮代驗", "--source", "選單 abcd1234", "--scope", "proxy-accept"]);
  ok(task, proxy(id));
  const report = task.state().reports.find((entry) => entry.id === id);
  assert.deepEqual([report.acceptance.status, report.acceptance.by, report.acceptance.via, report.acceptance.authorizationId, report.acceptance.note],
    ["accepted", "總指揮", "proxy", "auth-proxy", "代驗"]);
  assert.equal(task.state().items.find((item) => item.id === "leaf-a").status, "done");

  const status = cli(task, ["status"]).stdout;
  assert.doesNotMatch(status, /要你驗收/);
  assert.match(status, /\*\*總指揮代驗（1）\*\*/);
  assert.match(status, /- 工作 leaf-a.*｜\[.*leaf-a\.md\]\(file:\/\/.*leaf-a\.md\)｜(剛|\d+ 分)前/);
});

test("代驗只給等 使用者 驗收的報告；授權撤銷後不能再代驗", (t) => {
  const task = makeTask(t);
  ok(task, ["authorization", "record", "--id", "auth-proxy", "--text", "純文字報告由總指揮代驗", "--source", "選單", "--scope", "proxy-accept"]);
  fs.writeFileSync(path.join(task.root, "mine.md"), "總指揮自己驗");
  const mine = ok(task, ["report", "submit", "--item", "leaf-b", "--reviewer", "commander", "--evidence", "mine.md"]);
  assert.equal(cli(task, proxy(mine)).json.code, "NOT_PROXY");

  const id = submitted(task);
  ok(task, ["authorization", "revoke", "--id", "auth-proxy", "--reason", "收回授權"]);
  const before = task.state();
  assert.equal(cli(task, proxy(id)).json.code, "AUTH_CLOSED");
  assert.deepEqual(task.state(), before);
});

test("代驗過的同一份報告再送給 使用者 回 DUPLICATE_REPORT；重開後狀況不再列代驗，時間線寫總指揮代驗", async (t) => {
  const task = makeTask(t);
  ok(task, ["authorization", "record", "--id", "auth-proxy", "--text", "純文字報告由總指揮代驗", "--source", "選單", "--scope", "proxy-accept"]);
  const id = submitted(task);
  ok(task, proxy(id));
  const before = task.state();
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-a", "--reviewer", "使用者", "--evidence", "leaf-a.md"]).json.code, "DUPLICATE_REPORT");
  assert.deepEqual(task.state(), before);
  const { taskBoardModel } = await import("../skills/worktree-console/scripts/task-view.mjs");
  const { forkTaskStateView } = await import("../skills/worktree-console/scripts/task-generated.mjs");
  const state = task.state();
  const folder = { dir: task.root, name: state.title, lines: [], view: forkTaskStateView(state), state, problems: [] };
  assert.ok(taskBoardModel({ folder, sessions: [], self: { handle: "console" } }).timelineRows.some((row) => row.text === "工作 leaf-a · 總指揮代驗"));
  ok(task, ["item", "reopen", "--id", "leaf-a", "--reason", "使用者 說重開"]);
  assert.doesNotMatch(cli(task, ["status"]).stdout, /總指揮代驗/);
});

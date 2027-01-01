import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTask, cli, consoleScript } from "./fixtures/task-cli.mjs";

function batch(task, entries, extra = []) {
  const file = path.join(task.home, `ops-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, typeof entries === "string" ? entries : JSON.stringify(entries));
  return cli(task, ["batch", "--file", file, ...extra]);
}
const flags = (list) => Object.fromEntries(list.reduce((pairs, value, i) => (i % 2 ? pairs : [...pairs, [list[i].slice(2), list[i + 1]]]), []));

test("a batch writes every entry once, one event per command, and prints one line with the created ids", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const result = batch(task, [
    { op: "item add", title: "批次大項", group: true },
    { op: "item add", parent: "$0", title: "第二小項", criterion: "做完", next: "接著做" },
    { op: "decision record", text: "先做批次", source: "chat 2026-12-08" },
    { op: "item update", id: "leaf-a", next: "改過的下一步" },
    { op: "item start", id: "$1" },
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.trim().split("\n").length, 1);
  const state = task.state();
  assert.deepEqual(result.json, { ok: true, written: 5, revision: before.revision + 5, ids: result.json.ids });
  const second = state.items.find((item) => item.id === result.json.ids[1]);
  assert.equal(second.parentId, result.json.ids[0]);
  assert.equal(second.status, "doing");
  assert.equal(state.items.find((item) => item.id === "leaf-a").nextAction, "改過的下一步");
  assert.equal(state.decisions.at(-1).sourceRef, "chat 2026-12-08");
  const events = state.events.slice(before.events.length);
  assert.deepEqual(events.map((event) => [event.command, event.revision]), [["item add", before.revision + 1], ["item add", before.revision + 2], ["decision record", before.revision + 3], ["item update", before.revision + 4], ["item start", before.revision + 5]]);
});

test("entries sharing a group-title in one batch land under the one group the first entry opens", (t) => {
  const task = makeTask(t);
  const result = batch(task, [
    { op: "item add", "group-title": "接手後各線對齊", title: "查剩餘工作", criterion: "查清", next: "派偵察" },
    { op: "item add", "group-title": "接手後各線對齊", title: "偵察各線", criterion: "報告", next: "等報告" },
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const state = task.state();
  const groups = state.items.filter((item) => item.title === "接手後各線對齊");
  assert.equal(groups.length, 1);
  assert.deepEqual(result.json.ids.map((id) => state.items.find((item) => item.id === id).parentId), [groups[0].id, groups[0].id]);
});

test("a failing entry in the middle writes nothing and names that entry with its code", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--title", "大項甲", "--id", "g1", "--group"]).status, 0);
  const before = task.state();
  const result = batch(task, [
    { op: "item update", id: "leaf-a", next: "會被撤回" },
    { op: "item add", title: "獨立小項", criterion: "ok", next: "做" },
    { op: "decision record", text: "不會跑到", source: "chat" },
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.json.ok, false);
  assert.equal(result.json.written, 0);
  assert.deepEqual([result.json.failed.index, result.json.failed.op, result.json.failed.code, result.json.notRun], [1, "item add", "GROUP_REQUIRED", 1]);
  assert.match(result.json.failed.message, /--group-title/);
  assert.deepEqual(task.state(), before);
});

test("validation errors (display caps) surface on the entry that broke them", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const result = batch(task, [{ op: "decision record", text: "ok", source: "chat" }, { op: "rename", title: "中".repeat(16) }]);
  assert.equal(result.status, 1);
  assert.deepEqual([result.json.failed.index, result.json.failed.code], [1, "INVALID_STATE"]);
  assert.match(result.json.failed.message, /30/);
  assert.deepEqual(task.state(), before);
});

test("shape errors are refused per entry before anything is written", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const cases = [
    [[{ op: "item supersede", into: "x" }], /op 必須是/],
    [[{ op: "item update", id: "leaf-a", bogus: "x" }], /不支援欄位：bogus/],
    [[{ op: "item update", id: "leaf-a", dir: "/tmp" }], /不支援欄位：dir/],
    [[{ op: "item start", id: "$0" }], /只能指向前面/],
    [[{ op: "decision record", text: "x", source: "chat" }, { op: "item start", id: "$0" }], /沒有回傳 id|找不到/],
    [[{ op: "report accept", id: "r1", by: "使用者", via: "panel" }], /面板/],
  ];
  for (const [entries, message] of cases) {
    const result = batch(task, entries);
    assert.equal(result.status, 1, JSON.stringify(entries));
    assert.match(result.json.failed?.message ?? result.json.message, message, JSON.stringify(entries));
  }
  for (const [text, message] of [["not json", /不是 JSON/], ["[]", /非空陣列/], ['{"op":"rename"}', /陣列/]]) assert.match(batch(task, text).json.message, message);
  assert.deepEqual(task.state(), before);
});

test("a resent batch with the same --id replays instead of writing twice; a different list under that id is refused", (t) => {
  const task = makeTask(t);
  const entries = [{ op: "decision record", text: "只記一次", source: "chat" }];
  const first = batch(task, entries, ["--id", "batch-1"]);
  assert.equal(first.status, 0, first.stdout);
  const again = batch(task, entries, ["--id", "batch-1"]);
  assert.deepEqual([again.json.replay, again.json.revision, again.json.ids], [true, first.json.revision, first.json.ids]);
  assert.equal(task.state().decisions.filter((entry) => entry.text === "只記一次").length, 1);
  assert.equal(batch(task, [{ op: "decision record", text: "別的", source: "chat" }], ["--id", "batch-1"]).json.code, "COMMAND_ID_CONFLICT");
});

test("a batch reads its list from stdin and carries question ask and answer with full cards", (t) => {
  const task = makeTask(t);
  const ask = { op: "question ask", ...flags(["--text", "先修哪段", "--subject", "登入", "--situation", "兩段都壞", "--if-unanswered", "照建議"]), option: ["登入", "結帳"], consequence: ["先修登入", "先修結帳"], id: "q1" };
  const run = spawnSync(process.execPath, [consoleScript, "task", "batch", "--file", "-", "--dir", task.root], { input: JSON.stringify([ask, { op: "question answer", id: "q1", answer: "登入" }]), encoding: "utf8", env: task.env, timeout: 30000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const question = task.state().questions.find((entry) => entry.id === "q1");
  assert.deepEqual([question.status, question.answer], ["answered", "登入"]);
});

test("run files wait for the snapshot: a failing batch leaves no request or result file, a passing one writes them", (t) => {
  const task = makeTask(t);
  const runsDir = path.join(task.root, "runs");
  const start = { op: "run start", item: "leaf-a", label: "w1", executor: "codex:w1", mode: "independent", next: "等 w1 回報", id: "run-1" };
  const failed = batch(task, [start, { op: "run submit", id: "run-1", executor: "codex:w1", outcome: "success", evidence: "/tmp/r.md", reviewer: "commander" }, { op: "rename", title: "中".repeat(16) }]);
  assert.equal(failed.json.failed.index, 2);
  assert.deepEqual(fs.existsSync(runsDir) ? fs.readdirSync(runsDir, { recursive: true }).filter((name) => fs.statSync(path.join(runsDir, name)).isFile()) : [], []);
  assert.equal(cli(task, ["read"]).status, 0);
  assert.equal(task.state().runs.length, 0, "a later read collects nothing");
  const ok = batch(task, [start]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(fs.existsSync(path.join(runsDir, "run-1", "request.json")));
});

test("題目的 --item 可以重複：旗標與批次都存下每一項、重複的只留一次，回答後項目狀態不變", (t) => {
  const task = makeTask(t);
  const [first] = task.state().items.filter((item) => item.kind === "leaf");
  const added = batch(task, [{ op: "item add", "group-title": "新大項", title: "另一個小項", criterion: "做完", next: "接著做" }]);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const [second] = added.json.ids;
  const card = ["--text", "可以繼續開工嗎？", "--subject", "可以繼續開工嗎？", "--situation", "現在停著", "--if-unanswered", "先不動"];
  const asked = cli(task, ["question", "ask", ...card, "--id", "q-flags", "--item", first.id, "--item", second, "--item", first.id]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const batched = batch(task, [{ op: "question ask", ...flags(card), text: "可以先做這兩件嗎？", subject: "可以先做這兩件嗎？", id: "q-batch", item: [first.id, second] }]);
  assert.equal(batched.status, 0, batched.stdout + batched.stderr);
  const affected = (id) => task.state().questions.find((question) => question.id === id).affectedItemIds;
  assert.deepEqual([affected("q-flags"), affected("q-batch")], [[first.id, second], [first.id, second]]);
  const statuses = () => task.state().items.map((item) => [item.id, item.status]);
  const before = statuses();
  assert.equal(cli(task, ["question", "answer", "--id", "q-flags", "--answer", "可以"]).status, 0);
  assert.deepEqual(statuses(), before);
});

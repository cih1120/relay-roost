import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";

const HER = "使用者 2026-12-20 10:00 原話（aaaa1111/bbbb2222）：「設定頁一起改」";
const record = (task, extra = [], source = HER) => cli(task, ["decision", "record", "--text", "設定頁一起改", "--source", source, ...extra]);
const batch = (task, entries) => {
  const file = path.join(task.home, "ops.json");
  fs.writeFileSync(file, JSON.stringify(entries));
  return cli(task, ["batch", "--file", file]);
};
const ask = (task, id, items = []) => {
  const asked = cli(task, ["question", "ask", "--id", id, "--text", "設定頁要不要一起改", "--option", "一起改", "--option", "分開改", ...cardFlags(2, { subject: `設定頁怎麼改 ${id}` }), ...items.flatMap((item) => ["--item", item])]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
};
const newest = (task) => task.state().decisions.at(-1);

test("出自 使用者 的決定沒說由誰做就拒收、不寫入，訊息三種改法都能照抄", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const refused = record(task);
  assert.deepEqual([refused.status, refused.json.code], [1, "DECISION_UNLINKED"]);
  assert.match(refused.json.message, /--item <項目 id>（可重複）/);
  assert.match(refused.json.message, /--no-work "<為什麼不用做>"/);
  assert.deepEqual(task.state(), before);

  // The batch the message prints is a working one once its blanks are filled in.
  const example = JSON.parse(/內容 (\[.*\])$/m.exec(refused.json.message)[1]);
  assert.deepEqual([example[1].text, example[1].item], ["設定頁一起改", "$0"]);
  assert.equal(cli(task, ["item", "add", "--id", "g", "--title", "設定頁", "--group"]).status, 0);
  const { "source-ref": _, ...decision } = example[1];
  const sent = batch(task, [{ ...example[0], parent: "g", title: "改設定頁", criterion: "改好", next: "開始" }, { ...decision, source: HER }]);
  assert.equal(sent.status, 0, sent.stdout + sent.stderr);
  assert.deepEqual(newest(task).affectedItemIds, [sent.json.ids[0]]);
});

test("--item 可重複，存進決定；--no-work 存理由；兩個不能一起給，理由不能空白", (t) => {
  const task = makeTask(t);
  assert.equal(record(task, ["--item", "leaf-a", "--item", "leaf-b", "--item", "leaf-a"]).status, 0);
  assert.deepEqual(newest(task).affectedItemIds, ["leaf-a", "leaf-b"]);
  assert.equal(record(task, ["--no-work", "只是說明偏好"]).status, 0);
  assert.deepEqual([newest(task).noWork, newest(task).affectedItemIds], ["只是說明偏好", []]);
  const before = task.state();
  assert.match(record(task, ["--item", "leaf-a", "--no-work", "不用"]).json.message, /擇一/);
  assert.equal(record(task, ["--no-work", " "]).status, 1);
  assert.equal(record(task, ["--item", "missing"]).status, 1);
  assert.deepEqual(task.state(), before);
});

test("不是擁有者說的決定照舊；--file 送進來的擁有者決定一樣要連", (t) => {
  const task = makeTask(t);
  assert.equal(record(task, [], "lines/x/report.md").status, 0);
  const file = path.join(task.home, "envelope.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "c-1", expectedRevision: task.state().revision, actor: { host: "t", id: "t" }, data: { text: "設定頁一起改", sourceRef: HER } }));
  assert.equal(cli(task, ["decision", "record", "--file", file]).json.code, "DECISION_UNLINKED");
});

test("批次的 $N 指到帶新項目的 run start 時，決定連到那個項目，不是那筆外派", (t) => {
  const task = makeTask(t);
  const sent = batch(task, [
    { op: "run start", "new-item": true, title: "查設定頁", criterion: "有結論", next: "開始", "group-title": "設定頁", label: "查設定", executor: "codex:w1", mode: "independent" },
    { op: "decision record", text: "先查設定頁", source: HER, item: ["$0"] },
  ]);
  assert.equal(sent.status, 0, sent.stdout + sent.stderr);
  const state = task.state();
  assert.deepEqual(state.decisions.at(-1).affectedItemIds, [state.runs.at(-1).itemId]);
});

test("回答題目附的決定自動連到題目的項目；題目沒連項目就要 --item 或 --no-work，沒帶 --decision 的回答不受影響", (t) => {
  const task = makeTask(t);
  ask(task, "linked", ["leaf-a", "leaf-b"]);
  const answered = cli(task, ["question", "answer", "--id", "linked", "--answer", "一起改", "--decision", "設定頁一起改"]);
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.deepEqual(newest(task).affectedItemIds, ["leaf-a", "leaf-b"]);

  for (const id of ["bare-item", "bare-none", "panel"]) ask(task, id);
  const before = task.state();
  const refused = cli(task, ["question", "answer", "--id", "bare-item", "--answer", "一起改", "--decision", "設定頁一起改"]);
  assert.equal(refused.json.code, "DECISION_UNLINKED");
  assert.match(refused.json.message, /"op":"question answer","id":"bare-item"/);
  assert.deepEqual(task.state(), before, "the question stays open");
  assert.equal(cli(task, ["question", "answer", "--id", "bare-item", "--answer", "一起改", "--decision", "設定頁一起改", "--item", "leaf-b"]).status, 0);
  assert.deepEqual(newest(task).affectedItemIds, ["leaf-b"]);
  assert.equal(cli(task, ["question", "answer", "--id", "bare-none", "--answer", "分開改", "--decision", "維持分開", "--no-work", "本來就分開"]).status, 0);
  assert.equal(newest(task).noWork, "本來就分開");
  // What the panel button and the menu hook send.
  assert.equal(cli(task, ["question", "answer", "--id", "panel", "--answer", "一起改"]).status, 0);
  assert.match(cli(task, ["question", "answer", "--id", "panel", "--answer", "一起改", "--no-work", "不用"]).json.message, /--decision/);
});

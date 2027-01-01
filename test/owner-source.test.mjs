import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

const SESSION = "5e55a0f0-1111-4222-8333-944455556666";
const LONG = "先做批次再做引用，這一句很長，用來確認回顯只給總指揮前四十個字，其餘照樣完整存進紀錄裡不會被截掉";
const human = (uuid, text, extra = {}) => ({ type: "user", uuid, timestamp: "2026-12-08T06:00:00.000Z", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: text }, ...extra });
const ROWS = [
  human("aaaa1111-0000-4000-8000-000000000001", LONG),
  { type: "user", uuid: "bbbb2222-0000-4000-8000-000000000002", timestamp: "2026-12-08T06:01:00.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ls 的輸出" }] } },
  { type: "user", uuid: "cccc3333-0000-4000-8000-000000000003", timestamp: "2026-12-08T06:02:00.000Z", promptSource: "system", isMeta: true, message: { role: "user", content: "<task-notification>背景工作完成</task-notification>" } },
  human("dddd4444-0000-4000-8000-000000000004", "（中控台）worker 回報：search-page done"),
  { type: "user", uuid: "ffff6666-0000-4000-8000-000000000006", isSidechain: true, origin: { kind: "human" }, timestamp: "2026-12-08T06:03:00.000Z", message: { role: "user", content: "子代理的 prompt" } },
  { type: "user", uuid: "eeee5555-0000-4000-8000-000000000005", timestamp: "2026-12-08T06:04:00.000Z",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "The user answered" }] },
    toolUseResult: { questions: [{ question: "交棒門檻要多少？", header: "交棒門檻" }], answers: { "交棒門檻要多少？": "維持 20 萬（建議）" } } },
];

function withTranscript(t, rows = ROWS) {
  const task = makeTask(t);
  const projects = path.join(task.home, "projects");
  fs.mkdirSync(path.join(projects, "-repo"), { recursive: true });
  fs.writeFileSync(path.join(projects, "-repo", `${SESSION}.jsonl`), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  task.env = { ...task.env, CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: SESSION };
  return task;
}
const decide = (task, ref, extra = []) => cli(task, ["decision", "record", "--text", "照原話做", "--source-ref", ref, "--no-work", "只測出處", ...extra]);

test("last picks the owner's newest words (a menu answer counts) and echoes them; the record keeps the full text", (t) => {
  const task = withTranscript(t);
  const result = decide(task, "last");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.source, "交棒門檻：維持 20 萬（建議）");
  assert.match(task.state().decisions.at(-1).sourceRef, /^使用者 2026-12-08 \d\d:\d\d 選單（5e55a0f0\/eeee5555）：「交棒門檻：維持 20 萬（建議）」$/);
});

test("last-1 skips tool results, notifications, relays and subagents; the echo is 40 characters, the record the whole message", (t) => {
  const task = withTranscript(t);
  const result = decide(task, "last-1");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.source, [...LONG].slice(0, 40).join("") + "…");
  assert.ok(task.state().decisions.at(-1).sourceRef.endsWith(`原話（5e55a0f0/aaaa1111）：「${LONG}」`));
  assert.equal(decide(task, "last-2").json.code, "SOURCE_REF");
});

test("a message sent mid-turn (a queued_command attachment) counts; a queued task notification does not", (t) => {
  const task = withTranscript(t, [...ROWS,
    { type: "attachment", uuid: "abab7777-0000-4000-8000-000000000007", timestamp: "2026-12-08T06:05:00.000Z", attachment: { type: "queued_command", prompt: "結帳那邊批次也一起修", origin: { kind: "human" }, humanTurn: true } },
    { type: "attachment", uuid: "acac8888-0000-4000-8000-000000000008", timestamp: "2026-12-08T06:06:00.000Z", attachment: { type: "queued_command", prompt: "<task-notification>完成</task-notification>", origin: { kind: "task-notification" } } },
  ]);
  const result = decide(task, "last");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.source, "結帳那邊批次也一起修");
  assert.match(task.state().decisions.at(-1).sourceRef, /原話（5e55a0f0\/abab7777）：「結帳那邊批次也一起修」$/);
  assert.equal(decide(task, "~批次也一起").status, 0);
});

test("the live transcript wins over a larger, older archive copy (the copy appends subagents and lags the watcher)", (t) => {
  const task = withTranscript(t, [...ROWS, human("abcd9999-0000-4000-8000-000000000009", "舊的分頁可以先關 不用問我", { timestamp: "2026-12-08T06:09:00.000Z" })]);
  const archive = path.join(task.home, "wtc-log", "transcripts");
  fs.mkdirSync(archive, { recursive: true });
  const padding = { type: "user", uuid: "9999aaaa-0000-4000-8000-00000000000a", isSidechain: true, timestamp: "2026-12-08T06:00:30.000Z", message: { role: "user", content: "子代理".repeat(4000) } };
  fs.writeFileSync(path.join(archive, `${SESSION}.jsonl`), [...ROWS, padding].map((row) => JSON.stringify(row)).join("\n") + "\n");
  task.env = { ...task.env, WORKTREE_CONSOLE_LOG_DIR: path.join(task.home, "wtc-log") };
  const result = decide(task, "last");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.source, "舊的分頁可以先關 不用問我");
  assert.equal(decide(task, "~舊的分頁可以先關").status, 0);
});

test("the archive copy still answers once the live transcript is gone", (t) => {
  const task = withTranscript(t);
  const archive = path.join(task.home, "wtc-log", "transcripts");
  fs.mkdirSync(archive, { recursive: true });
  fs.renameSync(path.join(task.home, "projects", "-repo", `${SESSION}.jsonl`), path.join(archive, `${SESSION}.jsonl`));
  task.env = { ...task.env, WORKTREE_CONSOLE_LOG_DIR: path.join(task.home, "wtc-log") };
  const result = decide(task, "~再做引用");
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("~snippet finds the newest message containing it; an explicit session prefix works without the session variable", (t) => {
  const task = withTranscript(t);
  delete task.env.CLAUDE_CODE_SESSION_ID;
  assert.equal(decide(task, "last").json.code, "SOURCE_REF");
  const result = decide(task, "5e55a0f0:~再做引用");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(task.state().decisions.at(-1).sourceRef, /aaaa1111/);
  assert.equal(decide(task, "5e55a0f0:~search-page done").json.code, "SOURCE_REF", "a relay is not searched");
});

test("a uuid naming anything but the owner's own words is refused with the reason and writes nothing", (t) => {
  const task = withTranscript(t);
  const before = task.state();
  for (const [uuid, reason] of [["bbbb2222", /工具結果/], ["cccc3333", /系統或背景通知/], ["dddd4444", /中控台或總指揮轉送/], ["ffff6666", /子代理/]]) {
    const result = decide(task, uuid);
    assert.equal(result.status, 1, uuid);
    assert.equal(result.json.code, "SOURCE_NOT_HUMAN", uuid);
    assert.match(result.json.message, reason, uuid);
  }
  assert.deepEqual(task.state(), before);
  assert.equal(decide(task, "aaaa1111").status, 0);
});

test("--source-ref is refused with --source, on commands without a source, and for an unknown session or selector", (t) => {
  const task = withTranscript(t);
  const before = task.state();
  assert.match(decide(task, "last", ["--source", "chat"]).json.message, /擇一/);
  assert.match(cli(task, ["item", "start", "--id", "leaf-a", "--source-ref", "last"]).json.message, /只用在/);
  assert.match(decide(task, "abcdef12:last").json.message, /找不到 session/);
  assert.match(decide(task, "最後那句").json.message, /看不懂/);
  assert.deepEqual(task.state(), before);
});

test("a batch resolves source-ref per entry, echoes each, and names the entry whose reference is refused", (t) => {
  const task = withTranscript(t);
  const file = path.join(task.home, "ops.json");
  fs.writeFileSync(file, JSON.stringify([{ op: "decision record", text: "甲", "source-ref": "last", "no-work": "只測出處" }, { op: "authorization record", text: "乙", "source-ref": "last-1" }]));
  const ok = cli(task, ["batch", "--file", file]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.deepEqual(ok.json.sources.map((entry) => entry.index), [0, 1]);
  assert.match(task.state().authorizations.at(-1).sourceRef, /aaaa1111/);
  const before = task.state();
  fs.writeFileSync(file, JSON.stringify([{ op: "decision record", text: "丙", source: "chat" }, { op: "decision record", text: "丁", "source-ref": "cccc3333" }]));
  const refused = cli(task, ["batch", "--file", file]);
  assert.deepEqual([refused.status, refused.json.failed.index, refused.json.failed.code], [1, 1, "SOURCE_NOT_HUMAN"]);
  assert.deepEqual(task.state(), before);
});

test("--source-ref is refused where it would not be stored: run start without --new-item, --file envelopes, batch top level", (t) => {
  const task = withTranscript(t);
  const before = task.state();
  assert.match(cli(task, ["run", "start", "--item", "leaf-a", "--label", "w1", "--executor", "codex:w1", "--next", "做", "--source-ref", "last"]).json.message, /--new-item/);
  const file = path.join(task.home, "env.json");
  fs.writeFileSync(file, "{}");
  assert.match(cli(task, ["decision", "record", "--file", file, "--source-ref", "last"]).json.message, /不搭配 --file/);
  assert.match(cli(task, ["batch", "--file", file, "--source-ref", "last"]).json.message, /每一筆/);
  assert.deepEqual(task.state(), before);
});

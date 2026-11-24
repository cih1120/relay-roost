import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
const fixture = () => JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));
const fields = [
  ["$.title", 30, s => s, "title"],
  ["$.items[0].title", 30, s => s.items[0], "title"],
  ["$.lines[0].label", 12, s => s.lines[0], "label"],
  ["$.items[0].nextAction", 26, s => s.items[0], "nextAction"],
  ["$.items[0].review.nextAction", 26, s => (s.items[0].review = { reviewer: "使用者", requestedAt: s.createdAt, revisitAt: s.updatedAt }), "nextAction"],
  ["$.items[0].waitingOn", 26, s => s.items[0], "waitingOn"],
  ["$.reports[0].outcome", 22, s => s.reports[0], "outcome"],
  ["$.decisions[0].text", 60, s => s.decisions[0], "text"],
  ["$.questions[0].text", 28, s => s.questions[0], "text"],
  ["$.questions[0].options[0]", 24, s => s.questions[0].options, 0],
  ["$.claims[0].handoffRequest.reason", 28, s => (s.claims[0].handoffRequest = { id: "交接", requestedAt: s.updatedAt, sourceGeneration: 1 }), "reason"],
];
for (const [field, max, row, key] of fields) {
  test(`欄位 ${field} 接受上限並拒絕多一格（英文與中文）`, () => {
    for (const base of ["a".repeat(max), "中".repeat(max / 2)]) {
      const s = fixture(); row(s)[key] = base;
      assert.deepEqual(validateTaskState(s), { ok: true, errors: [] });
      row(s)[key] = base + "a";
      const result = validateTaskState(s);
      assert.ok(result.errors.some(e => e.path === field && e.code === "display_width_exceeded" && e.message.startsWith(`${max + 1} 格，最多 ${max} 格`)), JSON.stringify(result));
    }
  });
  test(`欄位 ${field} 拒絕控制字元且保留原輸入`, () => {
    for (const control of ["\n", "\r", "\t", "\x1b[31m", "\x00", "\x7f", "\u0085", "\u2028", "\u202e"]) {
      const s = fixture(); row(s)[key] = "甲" + control + "乙";
      const before = JSON.stringify(s);
      assert.ok(validateTaskState(s).errors.some(e => e.path === field && e.code === "invalid_display_text"));
      assert.equal(JSON.stringify(s), before);
    }
  });
}
test("字寬以完整 emoji 與結合字素計算，模糊寬度符號維持一格", () => {
  for (const [text, width] of [["👩‍💻", 2], ["👨‍👩‍👧‍👦", 2], ["🇹🇼", 2], ["👍🏽", 2], ["1️⃣", 2], ["e\u0301", 1], ["\u0301", 0], ["𠀀", 2], ["Ａ", 2], ["★◆✳…", 4]]) assert.equal(displayWidth(text), width, text);
  const s = fixture(); s.title = "👩‍💻".repeat(15);
  assert.equal(validateTaskState(s).ok, true);
  s.title += "a";
  assert.ok(validateTaskState(s).errors.some(e => e.path === "$.title" && e.code === "display_width_exceeded"));
});
test("完成與取消可省略下一步，其他狀態仍必填", () => {
  for (const status of ["done", "cancelled", "queued", "doing", "waiting", "blocked", "parked"]) {
    const s = fixture(); s.items[1].status = status; s.items[1].cancellationReason = "不再需要"; delete s.items[1].nextAction;
    assert.equal(validateTaskState(s).ok, ["done", "cancelled"].includes(status), status);
  }
});
test("實際 CLI 接受過寬標題並保存 Full，仍拒絕控制文字", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-text-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = fixture(); const file = path.join(dir, "task-state.json"); fs.writeFileSync(file, JSON.stringify(s));
  const input = path.join(dir, "request.json");
  const longTitle = "中".repeat(15) + "a";
  fs.writeFileSync(input, JSON.stringify({ commandId: "接受長標題", expectedRevision: s.revision, actor: { host: "synthetic", id: "驗證" }, data: { id: "group", changes: { title: longTitle } } }));
  const cli = args => spawnSync(process.execPath, [new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url).pathname, "task", "item", "update", "--dir", dir, "--file", input, ...args], { encoding: "utf8" });
  const accepted = cli([]);
  assert.equal(accepted.status, 0, accepted.stderr);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.items[0].titleFull, longTitle);
  assert.ok(displayWidth(saved.items[0].title) <= 30);
  fs.writeFileSync(input, JSON.stringify({ commandId: "拒絕控制字元", expectedRevision: saved.revision, actor: { host: "synthetic", id: "驗證" }, data: { id: "group", changes: { title: "甲\n乙" } } }));
  const rejected = cli([]);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.equal(JSON.parse(rejected.stdout).errors[0].code, "invalid_display_text");
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(saved, null, 2) + "\n");
});

test("CLI 接受並保存等待摘要，過寬時面板存截短、完整原文另存", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-waiting-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = fixture(); s.items[1].status = "queued"; fs.writeFileSync(path.join(dir, "task-state.json"), JSON.stringify(s));
  const call = (waitingOn, revision, commandId) => {
    const input = path.join(dir, "request.json");
    fs.writeFileSync(input, JSON.stringify({ commandId, expectedRevision: revision, actor: { host: "synthetic", id: "驗證" }, data: { id: "group", changes: { waitingOn } } }));
    return spawnSync(process.execPath, [new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url).pathname, "task", "item", "update", "--dir", dir, "--file", input], { encoding: "utf8" });
  };
  assert.equal(call("中".repeat(13), 3, "接受等待").status, 0);
  const file = path.join(dir, "task-state.json");
  const before = fs.readFileSync(file, "utf8");
  assert.equal(JSON.parse(before).items[0].waitingOn, "中".repeat(13));
  assert.equal(JSON.parse(before).revision, 4);
  assert.equal(call("中".repeat(13) + "a", 4, "過寬等待").status, 0);
  const item = JSON.parse(fs.readFileSync(file, "utf8")).items[0];
  assert.deepEqual([item.waitingOn, item.waitingOnFull], ["中".repeat(12) + "…", "中".repeat(13) + "a"]);
});

test("取消保留完整理由但不產生假下一步", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-cancel-text-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = fixture(); fs.writeFileSync(path.join(dir, "task-state.json"), JSON.stringify(s));
  const reason = "保留完整取消理由".repeat(4);
  const result = executeTaskCommand(dir, "item cancel", { commandId: "取消", expectedRevision: 3, actor: { host: "synthetic", id: "驗證" }, data: { id: "leaf", reason } });
  assert.equal(result.revision, 4);
  const item = JSON.parse(fs.readFileSync(path.join(dir, "task-state.json"))).items[1];
  assert.equal(item.status, "cancelled");
  assert.equal(item.cancellationReason, reason);
  assert.equal(Object.hasOwn(item, "nextAction"), false);
});

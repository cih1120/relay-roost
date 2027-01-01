import "./fixtures/isolate-env.mjs";
import test from "node:test";
import os from "node:os";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTask, cli, read, cardFlags } from "./fixtures/task-cli.mjs";

function setup(t) {
  const task = makeTask(t);
  const notes = path.join(task.home, "notes");
  fs.mkdirSync(notes);
  task.env.COMMANDER_REGISTRY_DIR = path.join(task.home, "registry");
  return { task, notes, file: path.join(notes, "panel-status.md"), sync: () => cli(task, ["notes-sync", "--notes", notes]) };
}
test("notes-sync writes panel-status.md with the revision header and full question text", (t) => {
  const { task, file, sync } = setup(t);
  const text = "這是一個必須保留完整內容而不能只顯示面板截短文字的問題，請選擇下一步。";
  const option = "完整保留這個很長很長而且不能截斷的選項內容";
  const asked = cli(task, ["question", "ask", "--id", "question-full", "--text", text, "--option", option, "--recommend", option, ...cardFlags(1)]);
  assert.equal(asked.status, 0, asked.stdout);
  const result = sync();
  assert.equal(result.status, 0, result.stdout);
  const state = task.state();
  const content = read(file);
  assert.ok(content.startsWith(`<!-- GENERATED / ${state.taskId} / rev ${state.revision} / ${state.updatedAt} — task notes-sync 產生，勿手改 -->\n`));
  assert.ok(content.includes(text));
  assert.ok(content.includes(`- ${option}`));
  assert.ok(content.includes(`建議：${option}`));
  assert.match(content, /## 對帳差異\n無/);
});
test("rerun on the same revision leaves the file untouched", (t) => {
  const { file, sync } = setup(t);
  assert.equal(sync().json.changed, true);
  fs.utimesSync(file, 100000, 100000);
  const before = [read(file), fs.statSync(file).mtimeMs];
  assert.equal(sync().json.changed, false);
  assert.deepEqual([read(file), fs.statSync(file).mtimeMs], before);
});
test("a hand-written panel-status.md is refused", (t) => {
  const { file, sync } = setup(t);
  fs.writeFileSync(file, "# 我自己寫的現況\n請勿覆蓋\n");
  const before = [read(file), fs.statSync(file).mtimeMs];
  assert.equal(sync().status, 1);
  assert.deepEqual([read(file), fs.statSync(file).mtimeMs], before);
});
test("README and decision-notes are never touched", (t) => {
  const { task, notes, sync } = setup(t);
  const files = ["README.md", "decision-notes.md"].map((name) => path.join(notes, name));
  files.forEach((file) => fs.writeFileSync(file, "這是手寫筆記\n"));
  const before = files.map((file) => [read(file), fs.statSync(file).mtimeMs]);
  const state = read(path.join(task.root, "task-state.json"));
  assert.equal(sync().status, 0);
  assert.deepEqual(files.map((file) => [read(file), fs.statSync(file).mtimeMs]), before);
  assert.equal(read(path.join(task.root, "task-state.json")), state);
  assert.deepEqual(fs.readdirSync(notes).sort(), ["README.md", "decision-notes.md", "panel-status.md"]);
});

test("notes-sync clears temp files a killed run left behind and keeps a running writer's", (t) => {
  const task = makeTask(t);
  const notes = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-notes-tmp-"));
  t.after(() => fs.rmSync(notes, { recursive: true, force: true }));
  fs.writeFileSync(path.join(notes, ".panel-status-dead.tmp"), "half");
  const old = new Date(Date.now() - 11 * 60_000);
  fs.utimesSync(path.join(notes, ".panel-status-dead.tmp"), old, old);
  fs.writeFileSync(path.join(notes, ".panel-status-writing.tmp"), "half");
  assert.equal(cli(task, ["notes-sync", "--notes", notes]).status, 0);
  assert.deepEqual(fs.readdirSync(notes).filter((name) => name.endsWith(".tmp")), [".panel-status-writing.tmp"]);
});

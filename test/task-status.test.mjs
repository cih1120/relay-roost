import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATE, NOW } from "./fixtures/task-status/state.mjs";
import { lineView, statusView } from "../skills/worktree-console/scripts/task-status.mjs";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

// The view prints the machine's local clock; the golden files were written in UTC+8.
process.env.TZ = "Asia/Taipei";

const golden = (name) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/task-status/${name}`, import.meta.url)), "utf8").replace(/\n$/, "");
const receipts = [{ line: "panel-1127", handle: "w1:p7", session: "sess-worker-1", gen: 2, worktree: "/wt/panel" }];

test("狀況範本：段落順序固定、名稱在前代號在後、全文、obsidian 連結（golden）", () => {
  assert.equal(statusView(STATE, { notes: "/notes/任務", now: NOW }), golden("status.golden.md"));
});

test("單線狀況：用線名、id 或外派名稱都找得到同一條線（golden）", () => {
  for (const query of ["panel-1127", "line-panel-0001", "line-pan"]) {
    assert.equal(lineView(STATE, query, { notes: "/notes/任務", now: NOW, receipts }), golden("line.golden.md"), query);
  }
});

test("沒登記在狀態裡的線，靠外派執行者名稱與報告資料夾認出來", () => {
  const state = structuredClone(STATE);
  state.lines = [];
  for (const item of state.items) delete item.lineId;
  const view = lineView(state, "panel-1127", { notes: "/notes/任務", now: NOW, receipts });
  assert.match(view, /^# 📍 panel-1127 狀況｜\d\d-\d\d \d\d:\d\d\n/);
  assert.match(view, /- worker：分頁 w1:p7/);
  assert.match(view, /- 外派：herdr:panel-1127 已跑 1 小時/);
  assert.match(view, /- 最新報告：\[panel-1127\/report\.md\]/);
  assert.equal(lineView(state, "no-such-line", { notes: "/n", now: NOW }), null);
});

test("等你永遠不截；在跑列不把開派者的分頁當成 worker 分頁", () => {
  const state = structuredClone(STATE);
  state.questions.push(...Array.from({ length: 30 }, (_, i) => ({ id: `q-many-${i}`, status: "open", text: `第 ${i} 題`, options: [] })));
  const view = statusView(state, { notes: "/n", now: NOW });
  assert.match(view, /\*\*等你（33）\*\*/);
  assert.match(view, /31\. 第 29 題/);
  assert.doesNotMatch(view, /w1:commander/);
});

test("task status 只讀：狀態檔一個位元組都不變，找不到線時列出有哪些線", (t) => {
  const task = makeTask(t);
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const views = fs.readdirSync(task.root).map((name) => [name, fs.statSync(path.join(task.root, name)).mtimeMs]);
  const shown = cli(task, ["status"]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /^# 📍 狀況｜指令測試任務｜\d\d-\d\d \d\d:\d\d\n版次 \d+\n/);
  assert.match(shown.stdout, /\*\*等你（0）\*\*\n沒有。/);
  const missing = cli(task, ["status", "--line", "nope"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /找不到工作線「nope」/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(task.root).map((name) => [name, fs.statSync(path.join(task.root, name)).mtimeMs]), views);
});

test("其他寫著等你的：用看板同一條規則，「使用者回報」「等他人 review」不算等你", () => {
  const state = structuredClone(STATE);
  const leaf = (id, nextAction) => ({ id, kind: "leaf", parentId: "g1", title: `題 ${id}`, status: "queued", order: 9, nextAction });
  state.items.push(leaf("fp-report-001", "修好使用者回報的白畫面"), leaf("fp-other-0001", "等他人 review 完再合"), leaf("ok-wait-0001", "等你看過再合"));
  const view = statusView(state, { notes: "/notes/任務", now: NOW });
  const waiting = view.slice(view.indexOf("*其他寫著等你的"), view.indexOf("**在跑"));
  assert.match(waiting, /題 ok-wait-0001/);
  assert.doesNotMatch(waiting, /fp-report|fp-other/);
});

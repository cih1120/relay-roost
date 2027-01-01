import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseNameTable, nameTableFor, expandCodes, unknownCodes } from "../skills/worktree-console/scripts/task-names.mjs";

const README = `home: /x｜現任總指揮：結帳｜總指揮 v1
state: STATE

## 名稱對照（給擁有者的文字一律「名稱（代號）」）
| 代號 | 名稱 |
|---|---|
| 1201／!42 | API client 與命名規則／它的 MR |
| 1305／後端 !88 | 結帳 API [BE] |
| 1410／1411 MR | 結帳入口（branch 10-28 已推；MR 開向母票） |
| 原型 v34 | 管理端原型第三十四版 |
| \`ACME-12\` | 登入頁 |

## 其他
| 9999 | 不在表內 |
`;

test("名稱對照表：只有長得像代號的才算代號，一列多個都拿整列名稱（括號前），表格結束就停", () => {
  const names = parseNameTable(README);
  assert.deepEqual([...names], [["1201", "API client 與命名規則／它的 MR"], ["!42", "API client 與命名規則／它的 MR"], ["1305", "結帳 API [BE]"], ["!88", "結帳 API [BE]"], ["1410", "結帳入口"], ["1411", "結帳入口"], ["ACME-12", "登入頁"]]);
  assert.equal(parseNameTable("# 沒有表").size, 0);
});

test("nameTableFor 找 README state 指向本任務的筆記資料夾；讀不到就是空表", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-names-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, "state"); const notes = path.join(dir, "notes"); const other = path.join(dir, "other");
  for (const folder of [state, notes, other]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(state, "task-state.json"), "{}");
  fs.writeFileSync(path.join(notes, "README.md"), README.replace("STATE", state));
  fs.writeFileSync(path.join(other, "README.md"), "state: /elsewhere\n\n## 名稱對照\n| 代號 | 名稱 |\n|---|---|\n| !1 | 別的任務 |\n");
  const env = { ...process.env, WORKTREE_CONSOLE_NOTES_CANDIDATES: [notes, other, path.join(dir, "missing")].join(path.delimiter) };
  const names = nameTableFor(state, env);
  assert.equal(names.get("!42"), "API client 與命名規則／它的 MR");
  assert.equal(names.has("!1"), false);
  assert.equal(nameTableFor(path.join(dir, "missing"), env).size, 0);
});

test("名稱表先讀筆記資料夾的 names.md（整份都是表），README 的名稱對照只補 names.md 沒有的代號", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-names-md-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, "state"); const notes = path.join(dir, "notes");
  for (const folder of [state, notes]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(state, "task-state.json"), "{}");
  fs.writeFileSync(path.join(notes, "names.md"), "# 名稱對照 — 任務\n\n> 說明\n\n| 代號 | 名稱 |\n|---|---|\n| !42 | 新名稱（names.md） |\n| ACME-9 | 只在 names.md |\n\n## 其他段\n| 4321 | 第二段也算 |\n");
  const env = { ...process.env, WORKTREE_CONSOLE_NOTES_CANDIDATES: notes };
  fs.writeFileSync(path.join(notes, "README.md"), `state: ${state}\n`);
  const onlyList = nameTableFor(state, env);
  assert.deepEqual([...onlyList], [["!42", "新名稱"], ["ACME-9", "只在 names.md"], ["4321", "第二段也算"]]);
  fs.writeFileSync(path.join(notes, "README.md"), README.replace("STATE", state));
  const both = nameTableFor(state, env);
  assert.equal(both.get("!42"), "新名稱");
  assert.equal(both.get("1305"), "結帳 API [BE]");
});

test("顯示時代號補成「名稱（代號）」，已經寫成那樣的不重補；只認整個代號", () => {
  const names = parseNameTable(README);
  assert.equal(expandCodes("等 !42 合併", names), "等 API client 與命名規則／它的 MR（!42） 合併");
  assert.equal(expandCodes("結帳 API [BE]（1305）已合", names), "結帳 API [BE]（1305）已合");
  assert.equal(expandCodes("!420 與 12010 與 ACME-123", names), "!420 與 12010 與 ACME-123");
  assert.equal(expandCodes(undefined, names), undefined);
});

test("提醒只有一條：MR 或票號不在名稱對照表", () => {
  const names = parseNameTable(README);
  assert.deepEqual(unknownCodes(["等 !999 與 ACME-12、ABC-7 和 !42", undefined, "v37 第三十七版 11-23 晚"], names), ["!999", "ABC-7"]);
});

test("CLI 寫入照收，未登記代號只在 stderr 提醒一次", async (t) => {
  const { makeTask, cli } = await import("./fixtures/task-cli.mjs");
  const task = makeTask(t);
  const notes = path.join(task.home, "notes");
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, "README.md"), README.replace("STATE", task.root));
  task.env.WORKTREE_CONSOLE_NOTES_CANDIDATES = notes;
  const group = cli(task, ["item", "add", "--group", "--title", "大項", "--id", "g"]);
  assert.equal(group.status, 0, group.stdout + group.stderr);
  const added = cli(task, ["item", "add", "--parent", "g", "--title", "等 !42 與 !999", "--criterion", "ok", "--next", "追 ABC-7"]);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  assert.match(added.stderr, /提醒（照樣寫入）：!999、ABC-7 不在名稱對照表/);
  const clean = cli(task, ["item", "add", "--parent", "g", "--title", "等 !42", "--criterion", "ok", "--next", "追"]);
  assert.equal(clean.stderr, "");
});

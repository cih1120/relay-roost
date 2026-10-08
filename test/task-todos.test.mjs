import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseTodos, readTaskTodos, renderTodos } from "../skills/worktree-console/scripts/task-todos.mjs";
import { ackReport } from "../skills/worktree-console/scripts/task-board.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/lib.mjs";

export const board = `# Board（只有總指揮改）
## 活著的線
1. 不應納入
## 待辦（總指揮，照順序）
1. worktree-console fork 魔改，內容：
   - 步驟一 只看本總指揮的 session
   - 步驟二 最小可用版：區塊＋六狀態＋★＋本視窗
   - 步驟三 待辦 git 線圖時間軸
2. Herdr 收尾
3. Retro 一次（worktree-console 試用之後）
## 已結
1. 不應納入
`;

test("只解析待辦括號標題內的有序項目與子項，保留順序", () => {
  const tree = parseTodos(board);
  assert.deepEqual(tree.map((item) => item.title), ["worktree-console fork 魔改，內容：", "Herdr 收尾", "Retro 一次（worktree-console 試用之後）"]);
  assert.equal(tree[0].children[2].title, "步驟三 待辦 git 線圖時間軸");
  assert.ok(tree.every((item) => item.status === "unset"));
  assert.deepEqual(parseTodos("## 其他\n1. 待辦"), []);
});

test("metadata 可在首行任意位置，缺少或未知狀態不從文字猜測", () => {
  const tree = parseTodos(`## 待辦
1. 前 <!-- todo id=main status=doing line=施工 --> 後
   - 子 <!-- todo id=child -->
2. 等 Morgan，正在執行 <!-- todo line=另一線 -->
   - 單一說明
3. 已完成 <!-- todo status=invalid -->
4. 大項
   - 子 <!-- todo status=waiting -->
`);
  assert.equal(tree[0].title, "前 後");
  assert.equal(tree[0].id, "main");
  assert.equal(tree[0].line, "施工");
  assert.equal(tree[0].status, "doing");
  assert.equal(tree[1].status, "unset");
  assert.equal(tree[2].status, "unset");
  assert.equal(tree[3].children[0].status, "waiting");
});

test("重新排序不交換身分，無 id 改名才改身分", () => {
  const first = parseTodos("## 待辦\n1. 甲\n2. 乙 <!-- todo id=stable -->");
  const second = parseTodos("## 待辦\n1. 乙 <!-- todo id=stable -->\n2. 甲");
  assert.equal(first[0].id, second[1].id);
  assert.equal(first[1].id, second[0].id);
  assert.notEqual(first[0].id, parseTodos("## 待辦\n1. 丙")[0].id);
  assert.equal(parseTodos("## 待辦\n1. 改名 <!-- todo id=stable -->")[0].id, "stable");
});

test("父項區分同名子項，重名保留歧義，NFC 不合併全形文字", () => {
  const tree = parseTodos("## 待辦\n1. 甲\n   - 驗收\n2. 乙\n   - 驗收\n3. 重名\n4. 重名\n5. Ａ\n6. A\n7. é\n8. e\u0301");
  assert.notEqual(tree[0].children[0].id, tree[1].children[0].id);
  assert.equal(tree[3].id, `${tree[2].id}-2`);
  assert.equal(tree[3].ambiguous, true);
  assert.match(renderTodos(tree), /重名 \(\?\)/);
  assert.notEqual(tree[4].id, tree[5].id);
  assert.equal(tree[7].id, `${tree[6].id}-2`);
  assert.equal(JSON.stringify(tree).includes('"size"'), false);
});

test("等待卡住與星號後代自動展開，三層分支保留父層接線", () => {
  const tree = parseTodos("## 待辦\n1. 主項\n   - 甲\n     - 等待 <!-- todo status=waiting -->\n     - 卡住 <!-- todo status=blocked -->\n   - 乙\n     - 核對");
  tree[0].children[1].children[0].star = true;
  assert.equal(renderTodos(tree), "◊ 1 待回答 · ! 1 受阻 · · 1 · ✶ 1 未核對\n\n· 主項\n├─ · 甲\n│ ├─ ◊ 等待\n│ ╰─ ! 卡住\n╰─ · 乙\n  ╰─ · 核對 ✶1");
});

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-todos-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, content) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  return { dir, put };
}

test("工作線未核對報告標星，核對後消失，改寫後恢復", (t) => {
  const { dir, put } = fixture(t);
  put("board.md", "## 待辦\n1. 大項\n   - 施工 <!-- todo line=施工 -->\n   - 無報告 <!-- todo line=不存在 -->");
  put("lines/施工/report.md", "Status: done\n完成施工");
  let tree = readTaskTodos(dir);
  assert.equal(tree[0].children[0].star, true);
  assert.equal(tree[0].children[1].star, false);
  assert.match(renderTodos(tree), /✶1/);
  ackReport(dir, "lines/施工/report.md");
  assert.equal(readTaskTodos(dir)[0].children[0].star, false);
  put("lines/施工/report.md", "Status: done\n補充結果");
  assert.equal(readTaskTodos(dir)[0].children[0].star, true);
});

test("大項預設收合、展開子線，完成大項仍收合", () => {
  const tree = parseTodos("## 待辦\n1. 大項\n   - 甲\n   - 乙\n2. 完成 <!-- todo status=done -->\n   - 丙\n   - 丁");
  const collapsed = renderTodos(tree);
  assert.match(collapsed, /大項（2 子項）/);
  assert.doesNotMatch(collapsed, /├─/);
  const expanded = renderTodos(tree, { expand: true });
  assert.match(expanded, /├─ · 甲\n╰─ · 乙/);
  assert.match(expanded, /✓ 完成（2 子項）/);
  assert.doesNotMatch(expanded, /丙|丁/);
  const small = parseTodos("## 待辦\n1. 小項已結 <!-- todo status=done -->\n   - 保留說明");
  assert.doesNotMatch(renderTodos(small), /保留說明/);
  assert.doesNotMatch(renderTodos(small, { expand: true }), /保留說明/);
});

test("36／46／80 欄中文截斷不越界，窄版保留狀態與星數", () => {
  const tree = parseTodos(`## 待辦\n1. ${"中文長標題".repeat(30)} <!-- todo status=blocked -->\n   - 子一\n   - 子二`);
  tree[0].star = true;
  for (const columns of [36, 46, 80]) {
    for (const expand of [false, true]) {
      const output = renderTodos(tree, { columns, expand });
      assert.ok(output.split("\n").every((line) => displayWidth(line) <= columns));
      assert.match(output, /…/);
      assert.match(output, /!.*✶1/);
      assert.equal(output.includes("大 "), false);
    }
  }
});

test("待辦狀態使用指定靜態符號", () => {
  const tree = parseTodos("## 待辦\n" + ["todo", "doing", "waiting", "blocked", "review", "parked", "done", "dropped", "unset"].map((status, i) => `${i + 1}. 狀態 <!-- todo status=${status} -->`).join("\n"));
  assert.deepEqual(renderTodos(tree).split("\n").slice(2).filter((line) => line !== "│").map((line) => line[0]), ["◦", "➞", "◊", "!", "⍚", "=", "✓", "✗", "·"]);
});

test("未綁定命令明確拒絕，不嘗試連線終端", (t) => {
  const { dir } = fixture(t);
  const result = spawnSync(process.execPath, [path.resolve("skills/worktree-console/scripts/console.mjs"), "task-todos"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, CLAUDE_HOME: dir, COMMANDER_REGISTRY_DIR: path.join(dir, "registry"), COMMANDER_RECEIPTS_DIR: path.join(dir, "receipts"), HERDR_BIN: "/不存在", HERDR_PANE_ID: "", CLAUDE_CODE_SESSION_ID: "" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /尚未綁定任務/);
});

test("80 欄摘要把未核對數靠右、前面不留孤立的「·」；較窄時仍以 · 接續", () => {
  const tree = parseTodos("## 待辦\n1. 主項 <!-- todo status=doing line=施工 -->\n2. 等待 <!-- todo status=waiting -->");
  tree[0].star = true;
  const wide = renderTodos(tree, { columns: 80 }).split("\n")[0];
  assert.equal(displayWidth(wide), 80);
  assert.match(wide, /^◊ 1 待回答 · ➞ 1 進行 {2,}✶ 1 未核對$/);
  assert.doesNotMatch(wide, /·\s+✶/);
  assert.equal(renderTodos(tree, { columns: 46 }).split("\n")[0], "◊ 1 待回答 · ➞ 1 · ✶ 1 未核對");
});

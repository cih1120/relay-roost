import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";
import { wordingWarnings } from "../skills/worktree-console/scripts/question-wording.mjs";

test("back-references and empty arrows warn; a self-contained question does not", () => {
  assert.deepEqual(wordingWarnings({ text: "預約頁要先修哪一段？", options: ["只修日期選單", "日期與時段一起修"] }), []);
  assert.equal(wordingWarnings({ text: "要用哪一組？見上面表格", options: [] }).length, 1);
  for (const text of ["第 3 題的答案？", "照上一則做嗎？", "全部在 report-fable-2 見 report", "三版的全文在上述段落，選哪版？"]) assert.equal(wordingWarnings({ text }).length, 1, text);
  const [arrow] = wordingWarnings({ text: "接下來呢？", options: ["只差 push ->"] });
  assert.match(arrow, /選項「只差 push ->」箭頭後面沒有內容/);
  assert.deepEqual(wordingWarnings({ text: "GDM 換成 lightdm 嗎？", options: ["要", "不要"] }), [], "ASCII names alone are not flagged");
});

test("question ask still files a question it warns about, and keeps stdout JSON unchanged", (t) => {
  const task = makeTask(t);
  const asked = cli(task, ["question", "ask", "--text", "要用哪一組？見上面表格", "--option", "第 3 組", "--option", "只差 push ->", ...cardFlags(2)]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  assert.ok(asked.json?.result?.id, asked.stdout);
  assert.match(asked.stderr, /提醒（照樣登記）：題目「要用哪一組？見上面表格」提到「上面」/);
  assert.match(asked.stderr, /選項「第 3 組」提到「第 3 組」/);
  assert.match(asked.stderr, /箭頭後面沒有內容/);
  assert.equal(task.state().questions.at(-1).text, "要用哪一組？見上面表格");
  assert.equal(task.state().questions.at(-1).textFull, undefined);
  const plain = cli(task, ["question", "ask", "--text", "預約頁要先修哪一段？", "--option", "只修日期選單", ...cardFlags(1)]);
  assert.doesNotMatch(plain.stderr, /提醒/);
});

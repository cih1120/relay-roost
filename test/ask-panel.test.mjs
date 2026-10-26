import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { bindTask } from "../skills/worktree-console/scripts/task-home.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
import { chatQuestion, menuQuestion } from "../hooks/ask-panel.mjs";

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "ask-panel.mjs");
const PANE = "w1:p1";

// A fork task, a registered commander pane bound to it, and the switch on unless a test says otherwise.
function commander(t, { enabled = true, registered = true, bound = true, notes = false } = {}) {
  const task = makeTask(t);
  const env = { ...task.env, HERDR_PANE_ID: PANE, HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", CLAUDE_CODE_SESSION_ID: "",
    COMMANDER_REGISTRY_DIR: path.join(task.home, "registry"), COMMANDER_RECEIPTS_DIR: path.join(task.home, "receipts"), AUTO_HANDOFF_HOME: path.join(task.home, "handoff") };
  fs.mkdirSync(env.AUTO_HANDOFF_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.AUTO_HANDOFF_HOME, "config.json"), JSON.stringify({ askPanel: { enabled } }));
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME, { recursive: true });
  if (registered) fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify([PANE]));
  let folder = task.root;
  if (notes) {
    folder = path.join(task.home, "notes");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "README.md"), `待辦正本：魔改版任務 ${task.root}（測試）\n`);
    fs.writeFileSync(path.join(folder, "board.md"), "## 待辦\n");
  }
  if (bound) bindTask(folder, env);
  const run = (command, input) => {
    const r = spawnSync(process.execPath, [hook, command], { input: JSON.stringify({ session_id: "s1", ...input }), env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
    assert.equal(r.status, 0, r.stderr);
    return { out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
  };
  return { ...task, env, run, questions: () => task.state().questions };
}

const MENU = [
  { header: "部署", question: "mod-polish 已經過 review。要現在把它合進 integ 並部署嗎？", multiSelect: false,
    options: [{ label: "現在合併並部署 (Recommended)", description: "" }, { label: "先不要", description: "" }] },
  { header: "範圍", question: "要不要順便清理舊的 handoff 筆記？", multiSelect: false, options: [{ label: "要", description: "" }, { label: "不要", description: "" }] },
];
const menu = (answers) => ({ tool_name: "AskUserQuestion", tool_use_id: "toolu_1", tool_input: { questions: MENU }, ...(answers ? { tool_response: { questions: MENU, answers } } : {}) });

test("pre files every menu entry: header + last sentence within 28 cells, plain options, the recommended one, the full wording as source", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  const [a, b] = c.questions();
  assert.equal(a.id, "auq-toolu_1-0");
  assert.equal(a.status, "open");
  assert.ok(a.text.startsWith("部署：要現在把它合進") && displayWidth(a.text) <= 28, a.text);
  assert.deepEqual(a.options, ["現在合併並部署", "先不要"]);
  assert.equal(a.recommendation, "現在合併並部署");
  assert.equal(a.sourceRef, `AskUserQuestion: ${MENU[0].question}`);
  assert.ok(b.text.startsWith("範圍：要不要順便清理") && displayWidth(b.text) <= 28, b.text);
  assert.equal(b.recommendation, undefined);
});

test("a commander bound to its notes folder files into the state folder the README names", (t) => {
  const c = commander(t, { notes: true });
  c.run("pre-tool-use", menu());
  assert.deepEqual(c.questions().map((q) => q.id), ["auq-toolu_1-0", "auq-toolu_1-1"]);
});

test("menuQuestion clips a long header + sentence and long option labels with an ellipsis", () => {
  const q = menuQuestion({ header: "很長的標題", question: "前情提要。".repeat(3) + "這是一個非常非常非常長的最後一句問題要問嗎？", options: [{ label: "一個超過二十四格寬度的非常長選項標籤 (Recommended)" }] });
  assert.ok(displayWidth(q.text) <= 28 && q.text.endsWith("…"), q.text);
  assert.ok(q.text.startsWith("很長的標題：這是"), q.text);
  assert.ok(displayWidth(q.options[0]) <= 24 && q.options[0].endsWith("…"));
  assert.equal(q.recommend, q.options[0]);
});

test("post records the picked label without (Recommended) and free text verbatim", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  c.run("post-tool-use", menu({ [MENU[0].question]: "現在合併並部署 (Recommended)", [MENU[1].question]: "先留著，下週再說" }));
  assert.deepEqual(c.questions().map((q) => [q.status, q.answer]), [["answered", "現在合併並部署"], ["answered", "先留著，下週再說"]]);
});

test("a menu answered without a prior filing is filed as answered", (t) => {
  const c = commander(t);
  c.run("post-tool-use", menu({ [MENU[0].question]: "先不要" }));
  assert.deepEqual(c.questions().map((q) => [q.id, q.status, q.answer]), [["auq-toolu_1-0", "answered", "先不要"]]);
});

test("a question the commander already filed is not filed twice, and the menu answer closes it", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "要不要順便清理舊的", "--id", "q-manual"]).status, 0);
  c.run("pre-tool-use", menu());
  assert.deepEqual(c.questions().map((q) => q.id), ["q-manual", "auq-toolu_1-0"]);
  c.run("post-tool-use", menu({ [MENU[1].question]: "要" }));
  assert.deepEqual(c.questions().find((q) => q.id === "q-manual").answer, "要");
  assert.equal(c.questions().length, 2);
});

test("nothing is filed when the switch is off, the pane is not a registered console, or it has no task", (t) => {
  for (const opts of [{ enabled: false }, { registered: false }, { bound: false }]) {
    const c = commander(t, opts);
    c.run("pre-tool-use", menu());
    c.run("post-tool-use", menu({ [MENU[0].question]: "先不要" }));
    assert.deepEqual(c.questions(), [], JSON.stringify(opts));
    assert.equal(c.run("user-prompt", { prompt: "好" }).out, null);
  }
});

test("each prompt lists the open questions and the exact answer command; automated messages and an empty list stay quiet", (t) => {
  const c = commander(t);
  assert.equal(c.run("user-prompt", { prompt: "好" }).out, null);
  c.run("pre-tool-use", menu());
  const { out } = c.run("user-prompt", { prompt: "第一題先不要" });
  const text = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(text, /待回答 2 題/);
  assert.match(text, /（auq-toolu_1-0）/);
  assert.ok(text.includes(`task question answer --dir ${c.root}`), text);
  assert.equal(c.run("user-prompt", { prompt: "（中控台自動訊息，不是使用者的新指令）只回「收到」" }).out, null);
});

const QUESTIONS = [
  "改好了，測試都過。\n\n要先修登入還是結帳？",
  "兩個做法：\n\n要選哪個？\n\n① 先修 hook\n② 先改面板",
  "我建議 A。\n\n請你決定要不要今天部署。",
  "已經整理好了。\n\n- 第一點\n- 第二點\n\n這樣可以嗎？（建議可以）",
  "要不要把「面板直接回答」排在後面一起做？接得上。\n\n另外，卡片提到的事我記下了：\n- 狀況：停在權限確認。\n- 原因：暫存目錄不在工作目錄。",
  "這條是結帳轉來的。措辭你看看 OK 嗎？OK 就說「commit」。\n\n「驗過了」那兩項也還在等你。",
];
const NOT_QUESTIONS = [
  "plan 寫好了：[plan.md](obsidian://open?path=%2FUsers%2Fowner%2Fplan.md)",
  "報告在 obsidian://open?path=%2FUsers%2Fowner%2Freport.md 。",
  "權限被擋下來了：git push 需要你確認。要繼續嗎？",
  "要不要繼續？",
  "worker 還在跑，等它回報結果？",
  "為什麼會漏？因為 Stop hook 沒有掛上。",
  "要先修哪個？\n\n我先去跑測試。\n\n跑完會回報。\n\n報告寫在 lines/x。",
  "**要你決定一件事**（面板「待回答」也有這題）：要不要併進 integ？",
  "跑了這段：\n\n```\nwhy?\n```\n\n全部通過。",
  "檢查 `foo?bar` 的參數後已修好。",
];

test("chatQuestion: questions in the closing paragraphs count; links, 要繼續嗎, waiting lines, answered asides, questions already in the panel and earlier paragraphs do not", () => {
  for (const s of QUESTIONS) assert.equal(chatQuestion(s), true, s);
  for (const s of NOT_QUESTIONS) assert.equal(chatQuestion(s), false, s);
});

function transcript(c, entries) {
  const file = path.join(c.home, `t${Math.random().toString(36).slice(2)}.jsonl`);
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return file;
}
const prompt = (text) => ({ type: "user", message: { role: "user", content: text } });
const said = (text) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const tool = (name, input) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "x", name, input }] } });

test("stop blocks once on an unfiled closing question and names the exact ask command", (t) => {
  const c = commander(t);
  const file = transcript(c, [prompt("看一下"), said("要先修登入還是結帳？")]);
  const { out } = c.run("stop", { transcript_path: file, last_assistant_message: "要先修登入還是結帳？" });
  assert.equal(out.decision, "block");
  assert.ok(out.reason.includes(`task question ask --dir ${c.root}`), out.reason);
  assert.equal(c.run("stop", { transcript_path: file, last_assistant_message: "要先修登入還是結帳？", stop_hook_active: true }).out, null);
});

test("stop lets the turn end when this turn already filed or opened a menu, or the reply is not a question", (t) => {
  const c = commander(t);
  const filed = transcript(c, [prompt("看一下"), tool("Bash", { command: "node console.mjs task question ask --text 先修哪個" }), said("要先修登入還是結帳？")]);
  assert.equal(c.run("stop", { transcript_path: filed }).out, null);
  const menuTurn = transcript(c, [prompt("看一下"), tool("AskUserQuestion", { questions: MENU }), said("收到，要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: menuTurn }).out, null);
  const earlier = transcript(c, [prompt("a"), tool("AskUserQuestion", { questions: MENU }), prompt("b"), said("要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: earlier }).out.decision, "block");
  const plain = transcript(c, [prompt("看一下"), said("要繼續嗎？")]);
  assert.equal(c.run("stop", { transcript_path: plain }).out, null);
});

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
import { chatQuestions, menuQuestion } from "../hooks/ask-panel.mjs";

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

test("enable／disable 只改 askPanel，保留設定檔其他鍵；status 不寫檔", (t) => {
  const c = commander(t, { enabled: false });
  const config = path.join(c.env.AUTO_HANDOFF_HOME, "config.json");
  fs.writeFileSync(config, JSON.stringify({ enabled: true, notice: { enabled: true } }));
  const cmd = (name) => spawnSync(process.execPath, [hook, name], { env: c.env, encoding: "utf8" });
  assert.match(cmd("enable").stdout, /開啟/);
  assert.deepEqual(JSON.parse(fs.readFileSync(config, "utf8")), { enabled: true, notice: { enabled: true }, askPanel: { enabled: true } });
  assert.match(cmd("disable").stdout, /關閉/);
  const before = fs.readFileSync(config, "utf8");
  assert.match(cmd("status").stdout, /關閉/);
  assert.equal(fs.readFileSync(config, "utf8"), before);
});

const MENU = [
  { header: "部署", question: "mod-polish 已經過 review。要現在把它合進 integ 並部署嗎？", multiSelect: false,
    options: [{ label: "現在合併並部署 (Recommended)", description: "" }, { label: "先不要", description: "" }] },
  { header: "範圍", question: "要不要順便清理舊的 handoff 筆記？", multiSelect: false, options: [{ label: "要", description: "" }, { label: "不要", description: "" }] },
];
const menu = (answers) => ({ tool_name: "AskUserQuestion", tool_use_id: "toolu_1", tool_input: { questions: MENU }, ...(answers ? { tool_response: { questions: MENU, answers } } : {}) });

test("選單開出前每題都登記：標題＋最後一句不超過 28 格、選項去掉建議標記、建議選項、全文當來源", (t) => {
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

test("綁在筆記資料夾的總指揮登記到 README 指向的正本", (t) => {
  const c = commander(t, { notes: true });
  c.run("pre-tool-use", menu());
  assert.deepEqual(c.questions().map((q) => q.id), ["auq-toolu_1-0", "auq-toolu_1-1"]);
});

test("太長的題目與選項以「…」裁到上限，（建議）也算建議標記", () => {
  const q = menuQuestion({ header: "很長的標題", question: "前情提要。".repeat(3) + "這是一個非常非常非常長的最後一句問題要問嗎？", options: [{ label: "一個超過二十四格寬度的非常長選項標籤（建議）" }] });
  assert.ok(displayWidth(q.text) <= 28 && q.text.endsWith("…"), q.text);
  assert.ok(q.text.startsWith("很長的標題：這是"), q.text);
  assert.ok(displayWidth(q.options[0]) <= 24 && q.options[0].endsWith("…"));
  assert.equal(q.recommend, q.options[0]);
});

test("選完記下所選選項（去掉建議標記），自由輸入照存", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  c.run("post-tool-use", menu({ [MENU[0].question]: "現在合併並部署 (Recommended)", [MENU[1].question]: "先留著，下週再說" }));
  assert.deepEqual(c.questions().map((q) => [q.status, q.answer]), [["answered", "現在合併並部署"], ["answered", "先留著，下週再說"]]);
});

test("多選的答案以「、」串起，每個都去掉建議標記、略過空值", (t) => {
  const c = commander(t);
  c.run("post-tool-use", menu({ [MENU[0].question]: ["現在合併並部署（建議）", "", "先不要"] }));
  assert.equal(c.questions()[0].answer, "現在合併並部署、先不要");
});

test("開出前沒登記到的選單題，選完補登記成已答", (t) => {
  const c = commander(t);
  c.run("post-tool-use", menu({ [MENU[0].question]: "先不要" }));
  assert.deepEqual(c.questions().map((q) => [q.id, q.status, q.answer]), [["auq-toolu_1-0", "answered", "先不要"]]);
});

test("總指揮已手動登記的同一題不重登，選單的答案記到那一題", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "要不要順便清理舊的", "--id", "q-manual"]).status, 0);
  c.run("pre-tool-use", menu());
  assert.deepEqual(c.questions().map((q) => q.id), ["q-manual", "auq-toolu_1-0"]);
  c.run("post-tool-use", menu({ [MENU[1].question]: "要" }));
  assert.deepEqual(c.questions().find((q) => q.id === "q-manual").answer, "要");
  assert.equal(c.questions().length, 2);
});

test("選單回答重送一次，答案仍只記在手動登記的那一題，不另補一筆", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "要不要順便清理舊的", "--id", "q-manual"]).status, 0);
  const only = { tool_name: "AskUserQuestion", tool_use_id: "toolu_1", tool_input: { questions: [MENU[1]] }, tool_response: { questions: [MENU[1]], answers: { [MENU[1].question]: "要" } } };
  c.run("pre-tool-use", only);
  c.run("post-tool-use", only);
  c.run("post-tool-use", only);
  assert.deepEqual(c.questions().map((q) => [q.id, q.status, q.answer]), [["q-manual", "answered", "要"]]);
});

test("兩個選單題裁切後一樣但全文不同，各自登記，答案各記各的", (t) => {
  const c = commander(t);
  const entry = (where) => ({ header: "部署", question: `要不要把這個版本部署到${where}？`, multiSelect: false, options: [{ label: "要", description: "" }, { label: "不要", description: "" }] });
  const deploy = (id, q, answers) => ({ tool_name: "AskUserQuestion", tool_use_id: id, tool_input: { questions: [q] }, ...(answers ? { tool_response: { questions: [q], answers } } : {}) });
  const [staging, prod] = [entry("測試站"), entry("正式站")];
  assert.equal(menuQuestion(staging).text, menuQuestion(prod).text);
  c.run("pre-tool-use", deploy("toolu_a", staging));
  c.run("pre-tool-use", deploy("toolu_b", prod));
  c.run("post-tool-use", deploy("toolu_b", prod, { [prod.question]: "不要" }));
  c.run("post-tool-use", deploy("toolu_a", staging, { [staging.question]: "要" }));
  assert.deepEqual(c.questions().map((q) => [q.id, q.answer]), [["auq-toolu_a-0", "要"], ["auq-toolu_b-0", "不要"]]);
});

test("開關關閉、不是登記過的中控台或沒綁任務時什麼都不寫", (t) => {
  for (const opts of [{ enabled: false }, { registered: false }, { bound: false }]) {
    const c = commander(t, opts);
    c.run("pre-tool-use", menu());
    c.run("post-tool-use", menu({ [MENU[0].question]: "先不要" }));
    assert.deepEqual(c.questions(), [], JSON.stringify(opts));
    assert.equal(c.run("user-prompt", { prompt: "好" }).out, null);
  }
});

test("每則訊息列出未答題與確切的回答指令；自動訊息與沒有未答題時不提醒", (t) => {
  const c = commander(t);
  assert.equal(c.run("user-prompt", { prompt: "好" }).out, null);
  c.run("pre-tool-use", menu());
  const { out } = c.run("user-prompt", { prompt: "第一題先不要" });
  const text = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(text, /待回答 2 題/);
  assert.match(text, /（auq-toolu_1-0[，）]/);
  assert.ok(text.includes(`task question answer --dir ${c.root}`), text);
  assert.equal(c.run("user-prompt", { prompt: "（中控台自動訊息，不是使用者的新指令）只回「收到」" }).out, null);
});

const QUESTIONS = [
  "改好了，測試都過。\n\n要先修登入還是結帳？",
  "兩個做法：\n\n要選哪個？\n\n① 先修 hook\n② 先改面板",
  "我建議 A。\n\n請你決定要不要今天部署。",
  "已經整理好了。\n\n- 第一點\n- 第二點\n\n這樣可以嗎？（建議可以）",
];
const NOT_QUESTIONS = [
  "plan 寫好了：[plan.md](obsidian://open?path=%2FUsers%2Fowner%2Fplan.md)",
  "報告在 obsidian://open?path=%2FUsers%2Fowner%2Freport.md 。",
  "權限被擋下來了：git push 需要你確認。要繼續嗎？",
  "權限被擋下來了。請你決定要不要繼續？",
  "要不要繼續？",
  "worker 還在跑，等它回報結果？",
  "為什麼會漏？因為 Stop hook 沒有掛上。",
  "要先修哪個？\n\n我先去跑測試。\n\n跑完會回報。\n\n報告寫在 lines/x。",
  "為什麼會漏掉問題？\n\n因為原本沒有掛上 Stop hook。\n\n修正已完成，測試結果寫在報告。",
  "要不要把「面板直接回答」排在後面一起做？接得上。\n\n另外，卡片提到的事我記下了：\n- 狀況：停在權限確認。\n- 原因：暫存目錄不在工作目錄。",
  "這條是結帳轉來的。措辭你看看 OK 嗎？OK 就說「commit」。\n\n「驗過了」那兩項也還在等你。",
  "**要你決定一件事**（面板「待回答」也有這題）：要不要併進 integ？",
  "跑了這段：\n\n```\nwhy?\n```\n\n全部通過。",
  "檢查 `foo?bar` 的參數後已修好。",
];

test("聊天問句：只看最後一段（後面接的選項清單算同一段），連結、要繼續嗎、等待句、自問自答、註明面板已有與更早的段落不算", () => {
  for (const s of QUESTIONS) assert.notEqual(chatQuestions(s).length, 0, s);
  for (const s of NOT_QUESTIONS) assert.deepEqual(chatQuestions(s), [], s);
});

let seq = 0;
function transcript(c, entries) {
  const file = path.join(c.home, `t${++seq}.jsonl`);
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return file;
}
const prompt = (text) => ({ type: "user", message: { role: "user", content: text } });
const said = (text) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const tool = (name, input) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "x", name, input }] } });
const toolWithId = (id, name, input) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });

test("結尾問句沒登記時 Stop 擋一次並附確切的登記指令", (t) => {
  const c = commander(t);
  const file = transcript(c, [prompt("看一下"), said("要先修登入還是結帳？")]);
  const { out } = c.run("stop", { transcript_path: file, last_assistant_message: "要先修登入還是結帳？" });
  assert.equal(out.decision, "block");
  assert.ok(out.reason.includes(`task question ask --dir ${c.root}`), out.reason);
  assert.equal(c.run("stop", { transcript_path: file, last_assistant_message: "要先修登入還是結帳？", stop_hook_active: true }).out, null);
});

// A Bash `question ask` of this turn and the JSON it printed.
const askCall = (id, command = "node console.mjs task question ask --text 先修哪個") => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const askResult = (id, output) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output }] } });

test("本回合真的登記了（question ask 印出的 id 在面板上，或選單有登記）、或不是問句時 Stop 放行", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "先修登入還是結帳", "--id", "q1"]).status, 0);
  const filed = transcript(c, [prompt("看一下"), askCall("b1"), askResult("b1", '{"result":{"id":"q1"},"revision":9}'), said("要先修登入還是結帳？")]);
  assert.equal(c.run("stop", { transcript_path: filed }).out, null);
  c.run("pre-tool-use", menu());
  const menuTurn = transcript(c, [prompt("看一下"), toolWithId("toolu_1", "AskUserQuestion", { questions: MENU }), said("收到，要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: menuTurn }).out, null);
  const earlier = transcript(c, [prompt("a"), toolWithId("toolu_1", "AskUserQuestion", { questions: MENU }), prompt("b"), said("要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: earlier }).out.decision, "block");
  const plain = transcript(c, [prompt("看一下"), said("要繼續嗎？")]);
  assert.equal(c.run("stop", { transcript_path: plain }).out, null);
});

test("Stop：question ask 失敗、或沒印出面板上的 id、或選單沒登記到，都不算登記", (t) => {
  const c = commander(t);
  const failed = transcript(c, [prompt("看一下"), askCall("b1"), askResult("b1", '{"ok":false,"code":"INVALID_STATE"}'), said("要先修登入還是結帳？")]);
  assert.equal(c.run("stop", { transcript_path: failed }).out.decision, "block");
  const noResult = transcript(c, [prompt("看一下"), askCall("b2"), said("要先修登入還是結帳？")]);
  assert.equal(c.run("stop", { transcript_path: noResult }).out.decision, "block");
  const unfiledMenu = transcript(c, [prompt("看一下"), toolWithId("toolu_none", "AskUserQuestion", { questions: MENU }), said("收到，要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: unfiledMenu }).out.decision, "block");
});

test("Stop：別的 session 同時登記了題目，這個 session 自己沒登記的新題仍擋", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "worker 自己的題目", "--id", "w1"]).status, 0);
  const mine = transcript(c, [prompt("看一下"), said("要先修登入還是結帳？")]);
  assert.equal(c.run("stop", { transcript_path: mine }).out.decision, "block");
});

test("選單兩題中只有第二題是新登記的，也算本回合有登記", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "部署：要現在把它合進 integ 並部署嗎？", "--source", "AskUserQuestion: mod-polish 已經過 review。要現在把它合進 integ 並部署嗎？", "--id", "q-old"]).status, 0);
  c.run("pre-tool-use", menu());
  const turn = transcript(c, [prompt("看一下"), toolWithId("toolu_1", "AskUserQuestion", { questions: MENU }), said("收到，要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: turn }).out, null);
});

test("前幾輪已登記、這輪重提的問題 Stop 放行", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "要不要併進整合分支", "--id", "q1"]).status, 0);
  const again = transcript(c, [prompt("嗯"), said("還有一題：mod-polish 要不要併進整合分支？")]);
  assert.equal(c.run("stop", { transcript_path: again }).out, null);
  const plusNew = transcript(c, [prompt("嗯"), said("mod-polish 要不要併進整合分支？另外要不要今天部署？")]);
  assert.equal(c.run("stop", { transcript_path: plusNew }).out.decision, "block");
});

test("離線時任何 session 的選單都拒絕且不登記", (t) => {
  for (const registered of [true, false]) {
    const c = commander(t, { registered, enabled: registered, bound: registered });
    fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ offline: true, since: "2026-11-03T23:10:00Z" }));
    const output = c.run("pre-tool-use", menu()).out.hookSpecificOutput;
    assert.equal(output.permissionDecision, "deny");
    assert.match(output.permissionDecisionReason, /2026-11-03T23:10:00Z.*不開選單/);
    assert.deepEqual(c.questions(), []);
  }
});

test("使用者訊息先附離線提醒再附待回答提醒", (t) => {
  const c = commander(t);
  cli(c, ["question", "ask", "--text", "要選哪個", "--id", "q-offline"]);
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ offline: true }));
  const text = c.run("user-prompt", { prompt: "繼續" }).out.hookSpecificOutput.additionalContext;
  assert.match(text, /^（中控台自動提醒）Morgan 目前標記離線/);
  assert.ok(text.indexOf("owner online") < text.indexOf("任務待回答"));
  const worker = commander(t, { registered: false, bound: false, enabled: false });
  fs.writeFileSync(path.join(worker.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ offline: true }));
  assert.match(worker.run("user-prompt", { prompt: "繼續" }).out.hookSpecificOutput.additionalContext, /owner online/);
});

test("自動訊息不附離線提醒", (t) => {
  const c = commander(t);
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ offline: true }));
  for (const prompt of ["（中控台自動提醒）繼續", "<worker>繼續</worker>"]) assert.equal(c.run("user-prompt", { prompt }).out, null);
});

test("選單開了但沒有完成（取消或失敗）時，提醒標出「選單沒有完成」；選完就不標", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  let text = c.run("user-prompt", { prompt: "剛剛選單怎麼了" }).out.hookSpecificOutput.additionalContext;
  assert.match(text, /auq-toolu_1-0，選單沒有完成/);
  c.run("post-tool-use", { ...menu(), tool_response: { answers: { [MENU[0].question]: "先不要" } } });
  text = c.run("user-prompt", { prompt: "好" }).out.hookSpecificOutput.additionalContext;
  assert.doesNotMatch(text, /選單沒有完成/);
});

test("選單題的完整選項與建議存進面板，面板列是截短版", (t) => {
  const c = commander(t);
  const long = [{ header: "版面", question: "展示頁要先改哪個版面？", multiSelect: false, options: [{ label: "先改作品集 zoom-out-ux 展示頁的全部文字 (Recommended)", description: "" }, { label: "面板", description: "" }] }];
  c.run("pre-tool-use", { tool_name: "AskUserQuestion", tool_use_id: "toolu_long", tool_input: { questions: long } });
  const question = c.questions()[0];
  assert.ok(displayWidth(question.options[0]) <= 24);
  assert.deepEqual(question.optionsFull, ["先改作品集 zoom-out-ux 展示頁的全部文字", "面板"]);
  assert.equal(question.recommendation, "先改作品集 zoom-out-ux 展示頁的全部文字");
});

test("選單裡指向別處的題目或選項，關閉後以 PostToolUse 提醒下一題要各自讀得懂；看得懂的選單不出聲", (t) => {
  const c = commander(t);
  const pointing = [{ header: "版本", question: "三版的全文在上一則，要用哪一版？", multiSelect: false, options: [{ label: "第 2 版 (Recommended)", description: "" }, { label: "只差 push ->", description: "" }] }];
  const input = { tool_name: "AskUserQuestion", tool_use_id: "toolu_w", tool_input: { questions: pointing }, tool_response: { questions: pointing, answers: { [pointing[0].question]: "第 2 版" } } };
  c.run("pre-tool-use", input);
  const { out } = c.run("post-tool-use", input);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(out.hookSpecificOutput.additionalContext, /2 處 Morgan 單獨看會看不懂/);
  assert.match(out.hookSpecificOutput.additionalContext, /上一則/);
  assert.equal(c.questions()[0].status, "answered", "the answer is still recorded");
  c.run("pre-tool-use", menu());
  assert.equal(c.run("post-tool-use", menu({ [MENU[0].question]: "先不要" })).out, null);
});

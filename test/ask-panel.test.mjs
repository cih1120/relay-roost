import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";
import { bindTask } from "../skills/worktree-console/scripts/task-home.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
import { chatQuestions, menuQuestion, menuProblems, statusContext, stopReason } from "../hooks/ask-panel.mjs";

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
    options: [{ label: "現在合併並部署 (Recommended)", description: "今天就上線，之後有問題再回滾" }, { label: "先不要", description: "維持現狀，等下次一起部署" }] },
  { header: "範圍", question: "要不要順便清理舊的 handoff 筆記？", multiSelect: false, options: [{ label: "要", description: "筆記搬到封存，面板變乾淨" }, { label: "不要", description: "筆記先留著，下次再整理" }] },
];
const menu = (answers) => ({ tool_name: "AskUserQuestion", tool_use_id: "toolu_1", tool_input: { questions: MENU }, ...(answers ? { tool_response: { questions: MENU, answers } } : {}) });

test("選單開出前每題都登記：header 是對象、整句題目不裁、每個選項附後果、去掉建議標記、全文當來源", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  const [a, b] = c.questions();
  assert.equal(a.id, "auq-toolu_1-0");
  assert.equal(a.status, "open");
  assert.equal(a.subject, "部署");
  assert.equal(a.text, MENU[0].question);
  assert.equal(a.textFull, undefined);
  assert.equal(a.via, "menu");
  assert.deepEqual(a.options, ["現在合併並部署", "先不要"]);
  assert.deepEqual(a.consequences, ["今天就上線，之後有問題再回滾", "維持現狀，等下次一起部署"]);
  assert.equal(a.recommendation, "現在合併並部署");
  assert.equal(a.sourceRef, `AskUserQuestion: ${MENU[0].question}`);
  assert.deepEqual([b.subject, b.text], ["範圍", MENU[1].question]);
  assert.equal(b.recommendation, undefined);
});

test("綁在筆記資料夾的總指揮登記到 README 指向的正本", (t) => {
  const c = commander(t, { notes: true });
  c.run("pre-tool-use", menu());
  assert.deepEqual(c.questions().map((q) => q.id), ["auq-toolu_1-0", "auq-toolu_1-1"]);
});

test("太長的選項以「…」裁到上限（完整版另存），題目整句不裁，（建議）也算建議標記", () => {
  const question = "前情提要。".repeat(3) + "這是一個非常非常非常長的最後一句問題要問嗎？";
  const label = "一個超過二十四格寬度的非常長選項標籤";
  const q = menuQuestion({ header: "很長的標題", question, options: [{ label: `${label}（建議）`, description: "照這個做" }] });
  assert.equal(q.text, question);
  assert.equal(q.subject, "很長的標題");
  assert.ok(displayWidth(q.options[0]) <= 24 && q.options[0].endsWith("…"));
  assert.equal(q.recommend, q.options[0]);
  assert.deepEqual(q.full, { options: [label], recommend: label });
  assert.deepEqual(q.consequences, ["照這個做"]);
});

test("選單沒有 header、選項沒有 description 或寫了內部編號，menuProblems 逐項指出", () => {
  assert.deepEqual(menuProblems(MENU[0]), []);
  assert.equal(menuProblems({ ...MENU[0], header: "" }).length, 1);
  assert.match(menuProblems({ ...MENU[0], header: "" })[0], /沒有 header/);
  const noDescription = menuProblems({ ...MENU[0], options: [MENU[0].options[0], { label: "先不要", description: " " }] });
  assert.equal(noDescription.length, 1);
  assert.match(noDescription[0], /選項「先不要」沒有 description/);
  assert.match(menuProblems({ ...MENU[0], question: "要處理 3f9a2c1e 嗎？" })[0], /內部編號「3f9a2c1e」/);
});

test("選單的 header 只寫項數時指出來並附改好的例子", () => {
  assert.match(menuProblems({ ...MENU[0], header: "結案 2 項" }).join(), /標題「結案 2 項」只寫了項數.*例：「做完的工作」/);
});

test("選完記下所選選項（去掉建議標記），自由輸入照存", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  c.run("post-tool-use", menu({ [MENU[0].question]: "現在合併並部署 (Recommended)", [MENU[1].question]: "先留著，下週再說" }));
  assert.deepEqual(c.questions().map((q) => [q.status, q.answer]), [["answered", "現在合併並部署"], ["answered", "先留著，下週再說"]]);
});

test("以「-」開頭的選單答案照樣記下", (t) => {
  const c = commander(t);
  c.run("pre-tool-use", menu());
  c.run("post-tool-use", menu({ [MENU[0].question]: "- keep both", [MENU[1].question]: "--不要" }));
  assert.deepEqual(c.questions().map((q) => q.answer), ["- keep both", "--不要"]);
  const late = commander(t);
  late.run("post-tool-use", menu({ [MENU[0].question]: "- keep both" }));
  assert.equal(late.questions()[0].answer, "- keep both");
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
  assert.equal(cli(c, ["question", "ask", "--text", "要不要順便清理舊的", ...cardFlags(0), "--id", "q-manual"]).status, 0);
  c.run("pre-tool-use", menu());
  assert.deepEqual(c.questions().map((q) => q.id), ["q-manual", "auq-toolu_1-0"]);
  c.run("post-tool-use", menu({ [MENU[1].question]: "要" }));
  assert.deepEqual(c.questions().find((q) => q.id === "q-manual").answer, "要");
  assert.equal(c.questions().length, 2);
});

test("選單回答重送一次，答案仍只記在手動登記的那一題，不另補一筆", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "要不要順便清理舊的", ...cardFlags(0), "--id", "q-manual"]).status, 0);
  const only = { tool_name: "AskUserQuestion", tool_use_id: "toolu_1", tool_input: { questions: [MENU[1]] }, tool_response: { questions: [MENU[1]], answers: { [MENU[1].question]: "要" } } };
  c.run("pre-tool-use", only);
  c.run("post-tool-use", only);
  c.run("post-tool-use", only);
  assert.deepEqual(c.questions().map((q) => [q.id, q.status, q.answer]), [["q-manual", "answered", "要"]]);
});

test("兩個選單題只差一個詞，各自登記，答案各記各的", (t) => {
  const c = commander(t);
  const entry = (where) => ({ header: "部署", question: `要不要把這個版本部署到${where}？`, multiSelect: false, options: [{ label: "要", description: "上線" }, { label: "不要", description: "不上線" }] });
  const deploy = (id, q, answers) => ({ tool_name: "AskUserQuestion", tool_use_id: id, tool_input: { questions: [q] }, ...(answers ? { tool_response: { questions: [q], answers } } : {}) });
  const [staging, prod] = [entry("測試站"), entry("正式站")];
  assert.notEqual(menuQuestion(staging).text, menuQuestion(prod).text);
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
  "plan 寫好了：[plan.md](obsidian://open?path=%2FUsers%2Fme%2Fplan.md)",
  "報告在 obsidian://open?path=%2FUsers%2Fme%2Freport.md 。",
  "權限被擋下來了：git push 需要你確認。要繼續嗎？",
  "權限被擋下來了。請你決定要不要繼續？",
  "要不要繼續？",
  "worker 還在跑，等它回報結果？",
  "為什麼會漏？因為 Stop hook 沒有掛上。",
  "要先修哪個？\n\n我先去跑測試。\n\n跑完會回報。\n\n報告寫在 lines/x。",
  "為什麼會漏掉問題？\n\n因為原本沒有掛上 Stop hook。\n\n修正已完成，測試結果寫在報告。",
  "要不要把「面板直接回答」排在後面一起做？接得上。\n\n另外，卡片提到的事我記下了：\n- 狀況：停在權限確認。\n- 原因：暫存目錄不在工作目錄。",
  "這條是結帳線轉來的。措辭你看看 OK 嗎？OK 就說「commit」。\n\n「驗過了」那兩項也還在等你。",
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
  for (const flag of ["--subject", "--text", "--situation", "--option", "--consequence", "--if-unanswered"]) assert.ok(out.reason.includes(flag), `${flag}: ${out.reason}`);
  assert.equal(out.reason, stopReason(c.root));
  assert.doesNotMatch(out.reason, /28 格/);
  assert.equal(c.run("stop", { transcript_path: file, last_assistant_message: "要先修登入還是結帳？", stop_hook_active: true }).out, null);
});

// A Bash `question ask` of this turn and the JSON it printed.
const askCall = (id, command = "node console.mjs task question ask --text 先修哪個") => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const askResult = (id, output) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output }] } });

test("本回合真的登記了（question ask 印出的 id 在面板上，或選單有登記）、或不是問句時 Stop 放行", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "先修登入還是結帳", ...cardFlags(0), "--id", "q1"]).status, 0);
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
  assert.equal(cli(c, ["question", "ask", "--text", "worker 自己的題目", ...cardFlags(0), "--id", "w1"]).status, 0);
  const mine = transcript(c, [prompt("看一下"), said("要先修登入還是結帳？")]);
  assert.equal(c.run("stop", { transcript_path: mine }).out.decision, "block");
});

test("選單兩題中只有第二題是新登記的，也算本回合有登記", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "部署：要現在把它合進 integ 並部署嗎？", "--source", "AskUserQuestion: mod-polish 已經過 review。要現在把它合進 integ 並部署嗎？", ...cardFlags(0), "--id", "q-old"]).status, 0);
  c.run("pre-tool-use", menu());
  const turn = transcript(c, [prompt("看一下"), toolWithId("toolu_1", "AskUserQuestion", { questions: MENU }), said("收到，要先修哪個？")]);
  assert.equal(c.run("stop", { transcript_path: turn }).out, null);
});

test("前幾輪已登記、這輪重提的問題 Stop 放行", (t) => {
  const c = commander(t);
  assert.equal(cli(c, ["question", "ask", "--text", "要不要併進整合分支", ...cardFlags(0), "--id", "q1"]).status, 0);
  const again = transcript(c, [prompt("嗯"), said("還有一題：mod-polish 要不要併進整合分支？")]);
  assert.equal(c.run("stop", { transcript_path: again }).out, null);
  const plusNew = transcript(c, [prompt("嗯"), said("mod-polish 要不要併進整合分支？另外要不要今天部署？")]);
  assert.equal(c.run("stop", { transcript_path: plusNew }).out.decision, "block");
});

test("離座時任何 session 的選單都拒絕且不登記（舊的 offline 檔也算離座）", (t) => {
  for (const registered of [true, false]) {
    const c = commander(t, { registered, enabled: registered, bound: registered });
    fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ offline: true, since: "2026-11-03T23:10:00Z" }));
    const output = c.run("pre-tool-use", menu()).out.hookSpecificOutput;
    assert.equal(output.permissionDecision, "deny");
    assert.match(output.permissionDecisionReason, /離座（自 \d\d-\d\d \d\d:\d\d）：不開選單.*問我/);
    assert.deepEqual(c.questions(), []);
  }
});

test("離座時一般訊息先附離座規則再附待回答提醒；規則不叫模型自己切開關", (t) => {
  const c = commander(t);
  cli(c, ["question", "ask", "--text", "要選哪個", ...cardFlags(0), "--id", "q-offline"]);
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true, since: "2026-11-29T01:00:00Z" }));
  const text = c.run("user-prompt", { prompt: "繼續" }).out.hookSpecificOutput.additionalContext;
  assert.match(text, /^（中控台自動提醒，不是使用者的新指令）使用者 離座中/);
  assert.match(text, /不主動貼狀況或回報給本人.*題目卡並寫建議.*工作照跑.*離座不是授權.*本人打「回座」才恢復/);
  assert.doesNotMatch(text, /owner online|owner back/);
  assert.ok(text.indexOf("離座中") < text.indexOf("任務待回答"));
  const worker = commander(t, { registered: false, bound: false, enabled: false });
  fs.writeFileSync(path.join(worker.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true }));
  assert.match(worker.run("user-prompt", { prompt: "繼續" }).out.hookSpecificOutput.additionalContext, /使用者 離座中/);
});

test("自動訊息：中控台訊息什麼都不附，通知與 peer 訊息只附離座規則", (t) => {
  const c = commander(t);
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true }));
  assert.equal(c.run("user-prompt", { prompt: "（中控台自動訊息，不是使用者的新指令）只回「收到」兩個字" }).out, null);
  const note = c.run("user-prompt", { prompt: "<task-notification>done</task-notification>" }).out.hookSpecificOutput.additionalContext;
  assert.match(note, /^（中控台自動提醒，不是使用者的新指令）使用者 離座中/);
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: false }));
  assert.equal(c.run("user-prompt", { prompt: "<worker>繼續</worker>" }).out, null);
});

const presence = (c) => JSON.parse(fs.readFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), "utf8"));

test("擁有者打「離座」（任何 session）或 away（綁定任務的總指揮）就記下離座，hook 叫模型回一行；askPanel 關著也一樣", (t) => {
  for (const [word, opts] of [["離座", {}], ["離座", { registered: false, bound: false, enabled: false }], [" away ", { enabled: false }], ["Away。", {}]]) {
    const c = commander(t, opts);
    const text = c.run("user-prompt", { prompt: word }).out.hookSpecificOutput.additionalContext;
    assert.match(text, /^（中控台自動附上，不是使用者的新指令）已記下 使用者 離座（自 \d\d-\d\d \d\d:\d\d）。回一行短句確認就好/, word);
    assert.match(text, /離座不是授權/);
    assert.equal(presence(c).away, true, word);
    assert.ok(Number.isFinite(Date.parse(presence(c).since)));
  }
});

test("沒綁任務的 session 裡，單獨的 away、back 是一般訊息", (t) => {
  const c = commander(t, { registered: false, bound: false, enabled: false });
  const file = path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json");
  assert.equal(c.run("user-prompt", { prompt: "away" }).out, null);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, JSON.stringify({ away: true }));
  assert.match(c.run("user-prompt", { prompt: "back" }).out.hookSpecificOutput.additionalContext, /使用者 離座中/);
  assert.equal(presence(c).away, true);
});

test("自動訊息與只是提到這個字的訊息不切開關", (t) => {
  const c = commander(t);
  for (const prompt of ["<task-notification>離座</task-notification>", "<teammate-message>back</teammate-message>", "（中控台自動提醒）離座", "我等等要離座", "away from keyboard", "回座了嗎？"]) {
    c.run("user-prompt", { prompt });
    assert.equal(fs.existsSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json")) && presence(c).away, false, prompt);
  }
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true, since: "2026-11-29T01:00:00Z" }));
  for (const prompt of ["<task-notification>回座</task-notification>", "（中控台自動附上）回座", "<peer>back</peer>"]) {
    c.run("user-prompt", { prompt });
    assert.equal(presence(c).away, true, prompt);
  }
});

test("擁有者打「回座」：綁定任務的總指揮只貼 task status 範本、題目等本人說「問我」；其他 session 只回一行", (t) => {
  const c = commander(t);
  cli(c, ["question", "ask", "--text", "要選哪個", ...cardFlags(0), "--id", "q-away"]);
  fs.writeFileSync(path.join(c.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true, since: "2026-11-29T01:00:00Z", noHandoff: true }));
  const text = c.run("user-prompt", { prompt: "回座" }).out.hookSpecificOutput.additionalContext;
  assert.match(text, /^（中控台自動附上，不是使用者的新指令）已記下 使用者 回座（離座自 \d\d-\d\d \d\d:\d\d）。這則回覆只貼下面 task status/);
  assert.match(text, /本人說「問我」再照題目卡一次問一題/);
  assert.match(text, /# 📍 狀況｜/);
  assert.doesNotMatch(text, /任務待回答 \d 題/, "the open-question reminder waits for 問我");
  assert.deepEqual(presence(c), { away: false, noHandoff: false, since: null, reason: null });
  const unswitched = commander(t, { enabled: false });
  assert.match(unswitched.run("user-prompt", { prompt: "回座" }).out.hookSpecificOutput.additionalContext, /# 📍 狀況｜/, "the status view does not depend on askPanel");
  const worker = commander(t, { registered: false, bound: false, enabled: false });
  fs.writeFileSync(path.join(worker.env.WORKTREE_CONSOLE_HOME, "presence.json"), JSON.stringify({ away: true }));
  const ack = worker.run("user-prompt", { prompt: "回座" }).out.hookSpecificOutput.additionalContext;
  assert.match(ack, /已記下 使用者 回座.*回一行短句確認就好/);
  assert.doesNotMatch(ack, /task status/);
  assert.equal(presence(worker).away, false);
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
  const long = [{ header: "版面", question: "展示頁要先改哪個版面？", multiSelect: false, options: [{ label: "先改商品頁 landing-demo 展示頁的全部文字 (Recommended)", description: "商品頁先好看" }, { label: "面板", description: "面板先能讀" }] }];
  c.run("pre-tool-use", { tool_name: "AskUserQuestion", tool_use_id: "toolu_long", tool_input: { questions: long } });
  const question = c.questions()[0];
  assert.ok(displayWidth(question.options[0]) <= 24);
  assert.deepEqual(question.optionsFull, ["先改商品頁 landing-demo 展示頁的全部文字", "面板"]);
  assert.equal(question.recommendation, "先改商品頁 landing-demo 展示頁的全部文字");
});

test("選單裡指向別處的題目或選項，關閉後以 PostToolUse 提醒下一題要各自讀得懂；看得懂的選單不出聲", (t) => {
  const c = commander(t);
  const pointing = [{ header: "版本", question: "三版的全文在上一則，要用哪一版？", multiSelect: false, options: [{ label: "第 2 版 (Recommended)", description: "用第二版的寫法" }, { label: "只差 push ->", description: "維持原樣" }] }];
  const input = { tool_name: "AskUserQuestion", tool_use_id: "toolu_w", tool_input: { questions: pointing }, tool_response: { questions: pointing, answers: { [pointing[0].question]: "第 2 版" } } };
  c.run("pre-tool-use", input);
  const { out } = c.run("post-tool-use", input);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(out.hookSpecificOutput.additionalContext, /2 處 使用者 單獨看會看不懂/);
  assert.match(out.hookSpecificOutput.additionalContext, /上一則/);
  assert.equal(c.questions()[0].status, "answered", "the answer is still recorded");
  c.run("pre-tool-use", menu());
  assert.equal(c.run("post-tool-use", menu({ [MENU[0].question]: "先不要" })).out, null);
});

test("選單的選項沒有 description、沒有 header 或寫了內部編號時，PreToolUse 拒絕開出並且什麼都不登記", (t) => {
  const c = commander(t);
  const bare = [{ ...MENU[0], options: [{ label: "現在合併並部署 (Recommended)", description: "" }, MENU[0].options[1]] }];
  const denied = c.run("pre-tool-use", { tool_name: "AskUserQuestion", tool_use_id: "toolu_bare", tool_input: { questions: bare } }).out.hookSpecificOutput;
  assert.equal(denied.hookEventName, "PreToolUse");
  assert.equal(denied.permissionDecision, "deny");
  assert.match(denied.permissionDecisionReason, /選單沒有開/);
  assert.match(denied.permissionDecisionReason, /選項「現在合併並部署」沒有 description/);
  assert.deepEqual(c.questions(), []);
  for (const bad of [{ ...MENU[0], header: "" }, { ...MENU[0], question: "要處理 9b1d7e4a 那筆嗎？" }]) {
    const out = c.run("pre-tool-use", { tool_name: "AskUserQuestion", tool_use_id: "toolu_bad", tool_input: { questions: [MENU[1], bad] } }).out;
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.deepEqual(c.questions(), [], "the good entry beside a bad one is not filed either");
  }
  // The same menu with every description written opens and files.
  assert.equal(c.run("pre-tool-use", menu()).out, null);
  assert.equal(c.questions().length, 2);
});

test("statusContext：不是「狀況」的訊息回 null，「狀況」與「<線> 狀況」附上 task status 的範本", (t) => {
  const c = commander(t);
  for (const text of ["好", "現在狀況如何？請整理", "狀況很糟", "繼續", ""]) assert.equal(statusContext(c.root, text), null, text);
  const whole = statusContext(c.root, "狀況");
  assert.match(whole, /^（中控台自動附上，不是使用者的新指令）/);
  assert.match(whole, /# 📍 狀況｜/);
  assert.equal(statusContext(c.root, "不存在的線 狀況"), null, "task status fails on an unknown line, so nothing is attached");
  assert.equal(c.run("user-prompt", { prompt: "好" }).out, null);
  const prompted = c.run("user-prompt", { prompt: "狀況" }).out.hookSpecificOutput.additionalContext;
  assert.match(prompted, /# 📍 狀況｜/);
});

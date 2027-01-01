#!/usr/bin/env node
// Fork-only: questions a bound commander asks land in the task's 待回答 by themselves.
// AskUserQuestion menus are filed and answered by the pre/post hooks, a reply that ends on a chat question
// blocks the Stop once, every prompt reminds the commander of the open questions, and a 「狀況」 prompt gets the printed
// status view to paste. Menus are question cards (question-card.mjs); one that would not read alone is sent back. Off until `enable`.
// Presence is not behind that switch: the owner's typed 「離座」／「回座」 flips it in any session, and while they are away every menu is
// refused and every prompt carries the away rules.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONSOLE_SCRIPT, handoffHome, readEntries, readJson, realPrompt, writeJson } from "./auto-handoff.mjs";
import { consoleRoleFor, quote } from "./console-handoff-role.mjs";
import { taskIdentity } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { wordingWarnings } from "../skills/worktree-console/scripts/question-wording.mjs";
import { displayWidth, graphemes } from "../skills/worktree-console/scripts/display-width.mjs";
import { escapeRegExp, ownerName } from "../skills/worktree-console/scripts/owner-name.mjs";
import { awayRules, comeBack, goAway, NOT_AUTHORIZATION, presenceTrigger, readPresence, sinceLabel } from "../skills/worktree-console/scripts/presence.mjs";
import { DISPLAY_LIMITS } from "../skills/worktree-console/scripts/task-schema.mjs";
import { MENU_HEADER_HINT, internalId, subjectProblem } from "../skills/worktree-console/scripts/question-card.mjs";

const SELF = fileURLToPath(import.meta.url);
const OPTION_MAX = DISPLAY_LIMITS.option;
const REMIND_MAX = 5;
const MENU_SOURCE = "AskUserQuestion: ";
const RECOMMENDED = /\s*[(（]\s*(?:recommended|建議|推薦)\s*[)）]\s*$/i;

const configFile = () => path.join(handoffHome(), "config.json");
const enabled = () => readJson(configFile(), {}).askPanel?.enabled === true;

// The task state folder of the registered commander bound in this herdr pane, or null.
export function boundTask(sessionId, env = process.env) {
  if (!env.HERDR_PANE_ID) return null;
  const role = consoleRoleFor({ handle: env.HERDR_PANE_ID, sessionId: sessionId || env.CLAUDE_CODE_SESSION_ID, env });
  return role.kind === "bound" ? taskIdentity(role.task, env) : null;
}

// The bound task and its questions while the panel switch is on, or null.
export function askTarget(sessionId, env = process.env) {
  if (!enabled()) return null;
  const root = boundTask(sessionId, env);
  if (!root) return null;
  const state = readJson(path.join(root, "task-state.json"), null);
  return Array.isArray(state?.questions) ? { root, questions: state.questions } : null;
}

// The ellipsis takes a cell of its own, so the clipped text never exceeds the schema limit.
export function clip(text, max) {
  if (displayWidth(text) <= max) return text;
  let out = "";
  for (const g of graphemes(text)) {
    if (displayWidth(out + g) > max - 1) break;
    out += g;
  }
  return `${out}…`;
}

const oneLine = (text) => String(text ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}​-‌‎-‏‪-‮⁠-⁯﻿]+/gu, " ").replace(/\s+/g, " ").trim();
const lastSentence = (text) => oneLine(text).split(/(?<=[。！？!?])\s*/).filter(Boolean).at(-1) ?? "";
const plainLabel = (label) => oneLine(label).replace(RECOMMENDED, "");
const normal = (text) => String(text ?? "").normalize("NFC").replace(/[\p{P}\p{S}\s]/gu, "").toLowerCase();

// What one AskUserQuestion entry files: header is the card's subject, the question its text, each option's description what
// choosing it does. The CLI keeps the whole wording; only option labels are clipped for the panel, their originals kept beside.
export function menuQuestion(q) {
  const options = (Array.isArray(q?.options) ? q.options : []).filter((o) => oneLine(o?.label));
  const recommended = options.find((o) => RECOMMENDED.test(oneLine(o.label)));
  const labels = options.map((o) => plainLabel(o.label));
  return {
    subject: oneLine(q?.header),
    text: oneLine(q?.question),
    options: labels.map((label) => clip(label, OPTION_MAX)),
    consequences: options.map((o) => oneLine(o?.description)),
    recommend: recommended === undefined ? null : clip(plainLabel(recommended.label), OPTION_MAX),
    source: `${MENU_SOURCE}${oneLine(q?.question)}`,
    full: { options: labels, recommend: recommended === undefined ? null : plainLabel(recommended.label) },
  };
}

/** Why a menu entry would not read as a card (question-card.mjs): no subject, an option without its consequence, an internal id. */
export function menuProblems(q) {
  const filed = menuQuestion(q);
  const problems = [];
  if (!filed.subject) problems.push(`「${clip(filed.text, 20)}」沒有 header：${MENU_HEADER_HINT}`);
  const vague = subjectProblem(filed.subject, { menu: true });
  if (vague) problems.push(vague);
  filed.full.options.forEach((label, i) => { if (!filed.consequences[i]) problems.push(`選項「${label}」沒有 description：寫選了會怎樣`); });
  for (const value of [filed.subject, filed.text, ...filed.full.options, ...filed.consequences]) {
    const id = internalId(value);
    if (id) problems.push(`「${clip(value, 20)}」有內部編號「${id}」：本人查不到，改寫成名稱`);
  }
  return problems;
}

// An open question the commander already filed for the same menu entry: the same wording, or one contains the other.
export function sameOpen(questions, q, filed = menuQuestion(q)) {
  const full = normal(q?.question);
  return questions.find((x) => {
    if (x.status !== "open") return false;
    if (String(x.sourceRef ?? "").startsWith(MENU_SOURCE)) return normal(x.sourceRef) === normal(filed.source);
    const t = normal(x.textFull ?? x.text);
    return t === full || (t.length >= 6 && full.includes(t)) || (full.length >= 6 && t.includes(full)) || (!!full && normal(x.sourceRef).includes(full));
  }) ?? null;
}

function runTask(root, args) {
  const run = spawnSync(process.execPath, [CONSOLE_SCRIPT, "task", ...args, "--dir", root], { encoding: "utf8", timeout: 4000, killSignal: "SIGKILL" });
  if (run.status !== 0) process.stderr.write(`ask-panel: task ${args.slice(0, 2).join(" ")} 失敗：${(run.stdout || run.stderr || "").trim().split("\n").at(-1)}\n`);
  return run.status === 0;
}

function ask(root, id, filed) {
  // Values go as --flag=value: a description that starts with 「-」 would otherwise be read as a flag and the menu go unfiled.
  const args = ["question", "ask", `--id=${id}`, "--menu", `--subject=${filed.subject}`, `--text=${filed.text}`, `--source=${filed.source}`];
  filed.full.options.forEach((o, i) => args.push(`--option=${o}`, `--consequence=${filed.consequences[i]}`));
  if (filed.full.recommend !== null) args.push(`--recommend=${filed.full.recommend}`);
  return runTask(root, args);
}

const menuId = (toolUseId, i) => `auq-${toolUseId}-${i}`;
const menuEntries = (input) => (Array.isArray(input.tool_input?.questions) ? input.tool_input.questions : []);

// Which question each menu entry went to, so a replayed hook answers that one and never files the entry again.
const LINKS_MAX = 200;
const linksFile = () => path.join(handoffHome(), "ask-panel-links.json");
const linkedId = (toolUseId, i) => readJson(linksFile(), {})[menuId(toolUseId, i)] ?? null;
function link(toolUseId, i, id) {
  const links = Object.entries({ ...readJson(linksFile(), {}), [menuId(toolUseId, i)]: id }).slice(-LINKS_MAX);
  writeJson(linksFile(), Object.fromEntries(links));
}

// A menu filed before it opens and never answered (cancelled, failed) leaves its question open; the reminder says so.
const menusFile = () => path.join(handoffHome(), "ask-panel-menus.json");
const DAY = 86400000;
function trackMenu(toolUseId, ids) {
  const now = Date.now();
  const all = Object.entries(readJson(menusFile(), {}));
  const kept = all.filter(([, entry]) => now - (entry?.at ?? 0) < DAY);
  if (!ids.length && kept.length === all.length) return;
  writeJson(menusFile(), Object.fromEntries([...kept, ...(ids.length ? [[toolUseId, { at: now, ids }]] : [])]));
}
function settleMenu(toolUseId) {
  const menus = readJson(menusFile(), {});
  if (!(toolUseId in menus)) return;
  delete menus[toolUseId];
  writeJson(menusFile(), menus);
}
export const unfinishedMenuIds = () => new Set(Object.values(readJson(menusFile(), {})).flatMap((entry) => (Array.isArray(entry?.ids) ? entry.ids : [])));

function preToolUse(input) {
  const presence = readPresence();
  if (presence.away && input.tool_name === "AskUserQuestion") {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `${ownerName()} 離座（自 ${sinceLabel(presence.since)}）：不開選單。照每題的建議做（推送、部署、合併、改設定仍等本人），並用 task question ask 登記題目卡與建議，本人回座後說「問我」再問。` } }));
    return;
  }
  const target = askTarget(input.session_id);
  if (!target || !input.tool_use_id) return;
  // The menu is the card the owner reads; one that would not read alone is sent back before it opens, not filed half-written.
  const problems = menuEntries(input).flatMap(menuProblems);
  if (problems.length) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `（中控台檢查）選單沒有開：${problems.join("；")}。補好再開同一個選單；題目句本身要寫出現況（日期、數字、票名）。` } }));
    return;
  }
  menuEntries(input).forEach((q, i) => {
    const id = menuId(input.tool_use_id, i);
    if (linkedId(input.tool_use_id, i) || target.questions.some((x) => x.id === id)) return;
    const same = sameOpen(target.questions, q);
    if (same) link(input.tool_use_id, i, same.id);
    else if (ask(target.root, id, menuQuestion(q))) link(input.tool_use_id, i, id);
  });
  trackMenu(input.tool_use_id, menuEntries(input).map((_, i) => linkedId(input.tool_use_id, i)).filter(Boolean));
}

// The same wording warnings the CLI prints, for the menu just closed: it is already answered, so they shape the next one.
function wordingContext(input) {
  const warnings = menuEntries(input).flatMap((q) => wordingWarnings({ text: oneLine(q?.question), options: (Array.isArray(q?.options) ? q.options : []).map((o) => plainLabel(o?.label)) }));
  if (!warnings.length) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `（中控台提醒）剛才的選單有 ${warnings.length} 處 ${ownerName()} 單獨看會看不懂：${warnings.join("；")}。下一題讓題目與每個選項各自讀得懂。` } }));
}

function postToolUse(input) {
  if (input.tool_use_id) settleMenu(input.tool_use_id);
  const target = askTarget(input.session_id);
  if (!target || !input.tool_use_id) return;
  wordingContext(input);
  const answers = input.tool_response?.answers;
  if (!answers || typeof answers !== "object") return;
  menuEntries(input).forEach((q, i) => {
    const raw = answers[q?.question];
    const answer = (Array.isArray(raw) ? raw : [raw]).filter((a) => a !== undefined && a !== null).map((a) => String(a).replace(RECOMMENDED, "").trim()).filter(Boolean).join("、");
    if (!answer) return;
    const id = menuId(input.tool_use_id, i);
    const filedId = linkedId(input.tool_use_id, i) ?? (target.questions.some((x) => x.id === id) ? id : null);
    if (filedId) {
      if (target.questions.find((x) => x.id === filedId)?.status === "open") runTask(target.root, ["question", "answer", "--id", filedId, `--answer=${answer}`]);
      return;
    }
    const same = sameOpen(target.questions, q);
    const to = same ? same.id : ask(target.root, id, menuQuestion(q)) ? id : null;
    if (!to) return;
    link(input.tool_use_id, i, to);
    runTask(target.root, ["question", "answer", "--id", to, `--answer=${answer}`]);
  });
}

export function reminderText(root, open, unfinished = new Set()) {
  const list = open.slice(0, REMIND_MAX).map((q) => `${q.text}（${q.id}${unfinished.has(q.id) ? "，選單沒有完成" : ""}）`).join("；");
  const more = open.length > REMIND_MAX ? `，另有 ${open.length - REMIND_MAX} 題` : "";
  return `（中控台自動提醒，不是使用者的新指令）任務待回答 ${open.length} 題：${list}${more}。如果這則訊息是在回答其中一題，先執行 \`node ${quote(CONSOLE_SCRIPT)} task question answer --dir ${quote(root)} --id <id> --answer '<本人的原話>'\`，再照答案做事；不是就忽略這則提醒。`;
}

// 「狀況」 or 「<線> 狀況」, typed or sent by the panel's button.
const STATUS_ASK = /^(?:(\S+)\s+)?狀況\s*[。.!！?？]?$/;
const PASTE_AS_IS = "整段原樣貼出（不改寫、不重排、不加編號，也不要再跑一次 task status），最後可加「**補充**」最多 3 行，只寫狀態裡沒有的（測試網址或 port、合併狀態、報告草稿）";
function statusView(root, line) {
  const run = spawnSync(process.execPath, [CONSOLE_SCRIPT, "task", "status", ...(line ? ["--line", line] : []), "--dir", root], { encoding: "utf8", timeout: 4000, killSignal: "SIGKILL" });
  return run.status === 0 && run.stdout.trim() ? run.stdout.trim() : null;
}
/** 範本 A printed by the tool, handed to the commander to paste as is; null when it is not a 狀況 prompt or the view fails. */
export function statusContext(root, prompt) {
  const match = STATUS_ASK.exec(prompt);
  if (!match) return null;
  const view = statusView(root, match[1]);
  if (!view) return null;
  return `（中控台自動附上，不是使用者的新指令）${ownerName()} 要「狀況」：下面是 task status 剛印好的範本。回覆＝${PASTE_AS_IS}。\n\n${view}`;
}

/**
 * The owner's typed 「離座」／「回座」 (or away／back): the switch is flipped here, before the model reads the message, and the model is told what to say.
 * Back in a bound commander, the reply is the status view alone; questions filed while the owner was away wait for 「問我」.
 */
export function switchContext(kind, sessionId) {
  const head = "（中控台自動附上，不是使用者的新指令）";
  if (kind === "away") {
    const presence = goAway();
    return `${head}已記下 ${ownerName()} 離座（自 ${sinceLabel(presence.since)}）。回一行短句確認就好（例如「好，離座中：不問你、不報狀況，工作照跑」），接著照離座規則繼續手上的工作，沒有就結束這一輪。${NOT_AUTHORIZATION}`;
  }
  const was = readPresence();
  comeBack();
  const back = `${head}已記下 ${ownerName()} 回座${was.away ? `（離座自 ${sinceLabel(was.since)}）` : "（本來就在座）"}。`;
  const root = boundTask(sessionId);
  if (!root) return `${back}回一行短句確認就好。`;
  const wait = "離座期間登記的題目留在待決：這則不逐題問、不開選單，本人說「問我」再照題目卡一次問一題。";
  const view = statusView(root);
  if (!view) return `${back}這則回覆只貼狀況：執行 \`node ${quote(CONSOLE_SCRIPT)} task status --dir ${quote(root)}\`，${PASTE_AS_IS}。${wait}`;
  return `${back}這則回覆只貼下面 task status 剛印好的狀況範本：${PASTE_AS_IS}。${wait}\n\n${view}`;
}

const say = (context) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context.join("\n") } }));

// Console prompts (「（中控台…」: keepalive, cache handoff, these reminders) carry nothing; other automated messages (「<…」: task
// notifications, peers) carry only the away rules. Neither can flip presence, and a typed switch carries nothing else.
function userPrompt(input) {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt || prompt.startsWith("（中控台")) return;
  const presence = readPresence();
  if (prompt.startsWith("<")) {
    if (presence.away) say([awayRules(presence)]);
    return;
  }
  // 離座／回座 work anywhere; a bare away or back is a switch only in a bound commander, elsewhere it is an ordinary message.
  const word = presenceTrigger(prompt);
  const flip = word && (!/^[a-z]/i.test(prompt) || boundTask(input.session_id)) ? word : null;
  if (flip) return say([switchContext(flip, input.session_id)]);
  const target = askTarget(input.session_id);
  const open = target?.questions.filter((q) => q.status === "open") ?? [];
  const context = [];
  const status = target && statusContext(target.root, prompt);
  if (status) context.push(status);
  if (presence.away) context.push(awayRules(presence));
  if (open.length) context.push(reminderText(target.root, open, unfinishedMenuIds()));
  if (context.length) say(context);
}

function proseLines(text) {
  const out = [];
  let fenced = false;
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s*>/.test(line)) out.push(line);
  }
  return out;
}

const LINK = /!?\[([^\]]*)\]\([^)\s]*\)/g;
const URL = /\b[a-z][\w+.-]*:\/\/\S+/gi;
const CODE = /`[^`\n]*`/g;
const OPTION_LINE = /^\s*(?:[①-⑳]|[A-Za-z][.)、．]|\d+[.)、．]|[-*•])\s*\S/;
const ASKS = /[?？]\s*[)）」』*]*$/;
const PICK = /(?:請|麻煩)(?:你|妳)?(?:選|決定|拍板)/;
// Not a question for the owner: the permission-style「要繼續嗎？」, a waiting line, a question answered in the next breath.
const CONTINUE = /(?:要不要|要我|需要|要)繼續(?:嗎|呢)?\s*[?？]|繼續嗎\s*[?？]|\b(?:continue|proceed)\s*\?/i;
const WAITING = /等[^，。！？\n]{0,15}?(?:回報|結束|跑完|完成|做完|通知|好了|回來|結果|交回|寫完)/;
const toOwner = () => new RegExp(`你|妳|${escapeRegExp(ownerName())}`, "i");
const ANSWERED = /^(?:因為|是因為|原因是|答案是|就是|because)/i;
// The commander says the question is already in the panel (「面板上也有」「面板上已登記」).
const IN_PANEL = /面板[^。！？\n]{0,8}?(?:也有|都有|已登記|登記了|已經登記)/;

// The last paragraph of a reply, stripped of links, URLs and inline code; a trailing option list belongs to the question above it.
export function closingParagraphs(text) {
  const paras = proseLines(text).map((l) => l.replace(LINK, "$1").replace(URL, "").replace(CODE, "")).join("\n")
    .split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const lines = (p) => p.split("\n").filter((l) => l.trim());
  let i = paras.length;
  while (i > 0 && lines(paras[--i]).every((l) => OPTION_LINE.test(l)));
  return paras.slice(i);
}

// The question sentences of a reply's last paragraph that the owner is meant to answer.
export function chatQuestions(text) {
  const found = [];
  const owner = toOwner();
  for (const line of closingParagraphs(text).filter((p) => !IN_PANEL.test(p)).flatMap((p) => p.split("\n"))) {
    const parts = line.split(/(?<=[。！？!?])\s*/).map((s) => s.trim()).filter(Boolean);
    for (const [i, s] of parts.entries()) {
      if (CONTINUE.test(s) || (WAITING.test(s) && !owner.test(s))) continue;
      if (!PICK.test(s) && (!ASKS.test(s) || (parts[i + 1] && ANSWERED.test(parts[i + 1])))) continue;
      found.push(s);
    }
  }
  return found;
}

// A question restated in a later turn is already in the panel.
const alreadyOpen = (questions, asked) => {
  const a = normal(asked);
  return questions.some((x) => {
    const t = normal(x.textFull ?? x.text);
    return x.status === "open" && ((t.length >= 6 && a.includes(t)) || (a.length >= 6 && t.includes(a)));
  });
};

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n") : "");

const toolUses = (entries) => entries.flatMap((e) => (e.type === "assistant" && Array.isArray(e.message?.content) ? e.message.content.filter((p) => p.type === "tool_use") : []));
const toolResults = (entries) => new Map(entries.flatMap((e) => (e.type === "user" && Array.isArray(e.message?.content) ? e.message.content.filter((p) => p.type === "tool_result").map((p) => [p.tool_use_id, p]) : [])));
const resultText = (result) => (typeof result?.content === "string" ? result.content : (result?.content ?? []).map((c) => c.text ?? "").join(""));
// The question id a `question ask` printed, when it printed a success.
function askedId(result) {
  if (!result || result.is_error) return null;
  for (const line of resultText(result).trim().split("\n").reverse()) {
    try { const json = JSON.parse(line); return json?.ok === false ? null : json?.result?.id ?? null; } catch {}
  }
  return null;
}
/**
 * Since the last prompt this session really put a question in the panel: a `question ask` of this turn whose printed id is a
 * question of the task, or a menu of this turn that the pre hook filed or matched. A failed ask or an unfiled menu does not count,
 * and neither does another session's filing.
 */
export function filedThisTurn(entries, { questionIds = new Set(), menuLinked = () => false } = {}) {
  const turn = entries.slice(entries.findLastIndex(realPrompt) + 1);
  const results = toolResults(turn);
  return toolUses(turn).some((p) => (p.name === "AskUserQuestion" && menuLinked(p))
    || (p.name === "Bash" && /\bquestion\s+ask\b/.test(String(p.input?.command ?? "")) && questionIds.has(askedId(results.get(p.id)))));
}

function lastAssistantText(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === "assistant" && !e.isSidechain) {
      const t = textOf(e.message?.content).trim();
      if (t) return t;
    }
  }
  return "";
}

export function stopReason(root) {
  return `（中控台自動檢查，不是使用者的新指令）你這輪最後在問 ${ownerName()}，但任務待回答沒有登記這題，面板看不到。如果真的要本人回答：照題目卡寫完整再登記，\`node ${quote(CONSOLE_SCRIPT)} task question ask --dir ${quote(root)} --subject '<問題本身>' --text '<完整題目>' --situation '<現況>' --option '<選項>' --consequence '<選了會怎樣>'（每個選項各一組） --recommend '<建議選項>' --if-unanswered '<不回答的話你會怎麼做>' --source '<本人的原話或報告路徑>'\`，然後直接結束這一輪，不用重問。如果這題其實已經在待回答裡，或那不是要本人回答的問題，直接結束這一輪，不要再登記。`;
}

function stop(input) {
  if (input.stop_hook_active) return;
  const target = askTarget(input.session_id);
  if (!target) return;
  const entries = input.transcript_path ? readEntries(input.transcript_path, true) : [];
  const questionIds = new Set(target.questions.map((q) => q.id));
  const menuLinked = (use) => (Array.isArray(use.input?.questions) ? use.input.questions : []).some((_, i) => !!linkedId(use.id, i));
  if (filedThisTurn(entries, { questionIds, menuLinked })) return;
  const text = typeof input.last_assistant_message === "string" && input.last_assistant_message.trim() ? input.last_assistant_message : lastAssistantText(entries);
  const asked = chatQuestions(text);
  if (asked.every((s) => alreadyOpen(target.questions, s))) return;
  process.stdout.write(JSON.stringify({ decision: "block", reason: stopReason(target.root) }));
}

function configure(command) {
  const c = readJson(configFile(), {});
  if (command !== "status") {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    const tmp = `${configFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...c, askPanel: { ...c.askPanel, enabled: command === "enable" } }, null, 2));
    fs.renameSync(tmp, configFile());
  }
  console.log(`中控台提問進面板：${enabled() ? "開啟" : "關閉"}（設定檔 ${configFile()}）`);
}

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

const HOOKS = { "pre-tool-use": preToolUse, "post-tool-use": postToolUse, "user-prompt": userPrompt, stop };
const [command] = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  if (HOOKS[command]) {
    try { HOOKS[command](readStdin()); }
    catch (error) { process.stderr.write(`ask-panel: ${error?.message ?? error}\n`); }
  } else if (["enable", "disable", "status"].includes(command)) configure(command);
  else {
    console.log("用法：ask-panel.mjs <pre-tool-use|post-tool-use|user-prompt|stop|enable|disable|status>");
    process.exit(1);
  }
}

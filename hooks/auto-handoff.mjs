#!/usr/bin/env node
// Past a share of the real context window: the model writes a handoff note, then a fresh session takes over.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cacheHandoffActor, checkMutation, readCommanderScope, scopeStatePath } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { beginSourceHandoff, confirmOwnArrival, handoffRole, unclaimedSource, recordTaskPane, markTaskHandoffUnknown, inspectTaskHandoff, handoffPayloadHash, confirmTaskHandoff, closeTaskSource } from "../skills/worktree-console/scripts/task-handoff.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { deliveredInstruction as received } from "../skills/worktree-console/scripts/task-claims.mjs";
import { bindTask, hasOwnEntry, unbindTask } from "../skills/worktree-console/scripts/task-home.mjs";
import { GLOBAL_CONSOLE_TEXT, boundConsoleText, consoleRoleFor } from "./console-handoff-role.mjs";
import { backgroundItems, backgroundSection, describeBackground, queuedInput, waitForBackground } from "./handoff-background.mjs";
import { dispatchBlock, enterHandoff, flagKeptNotice, flagPath, releaseFlag } from "./handoff-dispatch.mjs";
import { describeExtras, extraConfig, noteAsk, resolveClaudeArgs, runAfterNote, shellArgs, withNoteEffort } from "./handoff-config.mjs";
import { dataHome } from "../skills/worktree-console/scripts/state-dirs.mjs";
import { callHost, isRexHandle, openRexTab, rexBin, unsentText } from "../skills/worktree-console/scripts/rex.mjs";
import { readPresence } from "../skills/worktree-console/scripts/presence.mjs";
import { ownerName } from "../skills/worktree-console/scripts/owner-name.mjs";
import { refreshRolling } from "./handoff-rolling.mjs";
import { ownedRun, quotaHeldNotice, quotaHold, relayedByHand, relayedNotice, reportHeldRun } from "./handoff-guard.mjs";

let handoffScope = null;
const currentScope = () => handoffScope ?? readCommanderScope();
let cacheAction = false;

// A cache handoff only the watcher's handing record authorizes; without one, no own-pane exception.
const cacheActor = (handle, sessionId) => cacheHandoffActor(handle, sessionId) ?? { sessionId, ownPane: false };

function handoffDecision(input, destination = false) {
  const scope = readCommanderScope();
  if (scope.reason) return scope.mutation({});
  if (!scope.entries.length && !scope.receipts.length && !scope.notice) return { ok: true };
  const term = terminalOf();
  if (!term?.handle) return scope.mutation({ path: input.cwd, alive: true });
  const manager = {
    selfHandle: () => term.handle,
    snapshot() {
      if (term.kind === "herdr") {
        const res = herdr(["api", "snapshot"]);
        if (!res.ok) throw new Error("無法讀取 herdr");
        const snap = res.result.snapshot;
        return {
          terminals: (snap.panes ?? []).map((p) => {
            const a = (snap.agents ?? []).find((a) => a.pane_id === p.pane_id);
            const [tabId, leafId] = p.pane_id.split(":");
            return { handle: p.pane_id, tabId, leafId, cwd: p.foreground_cwd || p.cwd, sessionId: a?.agent_session?.value, agentAlive: a?.agent_session?.kind === "id" };
          }),
          ps: [],
        };
      }
      const terms = orca(["terminal", "list"]);
      const ps = orca(["worktree", "ps"]);
      if (!terms.ok || !ps.ok) throw new Error("無法讀取 Orca");
      return { terminals: terms.result.terminals ?? [], ps: ps.result.worktrees ?? [] };
    },
  };
  const actor = cacheAction ? cacheActor(term.handle, input.session_id || input.session) : null;
  return checkMutation(manager, destination ? { handle: input.newHandle, continuationOf: term.handle } : { handle: term.handle }, destination ? { sessionId: input.newSessionId, sourceSessionId: input.session_id || input.session } : { sessionId: input.session_id || input.session }, actor);
}

function requireHandoff(input, destination = false) {
  const decision = handoffDecision(input, destination);
  if (!decision.ok) throw new Error(decision.reason);
  if (destination && decision.sessionId) input.newSessionId = decision.sessionId;
}

const SMALL_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;
const DEFAULT_RATIO = 0.4;
// A 1M window at 40% would let a session grow to 400k, paying for that context on every wake-up; the absolute cap wins.
const DEFAULT_CAP = 250_000;
const NOTE_STOPS = 2;
const TAIL_BYTES = 4 * 1024 * 1024;
const NATIVE_1M = /claude-(opus-4-[78]|opus-5|sonnet-5|fable-5|mythos)/i;
const PLUGIN_HANDOFF_SKILLS = new Set(["relay-roost:handoff", "worktree-console:handoff"]);
const MANUAL_COMMAND = /<command-name>\/(?:relay-roost|worktree-console):handoff<\/command-name>/;
const GOAL_SET = /Goal set/;
const GOAL_EVIDENCE = "收工前須在本 session 重新執行並貼出 `/goal` 全部證據";
const UNSUPPORTED = "自動交棒只支援 Rex、Orca 與 herdr：這個終端機都不是（沒有 REX_BLOCK、HERDR_ENV=1 或 ORCA_TERMINAL_HANDLE），沒辦法自動開新 session。";
const ENDED = new Set(["end_turn", "stop_sequence", "max_tokens", "refusal"]);
const SELF = fileURLToPath(import.meta.url);
export const CACHE_HANDOFF_TEXT = "（中控台自動交棒，不是使用者的新指令）你的 prompt 快取快到期了，接下來會換新 session 接手：先不要做任何事，直接結束這一輪。";
export const KEEPALIVE_REPLY = "收到";
export const KEEPALIVE_TEXT = `（中控台自動訊息，不是使用者的新指令）只回「${KEEPALIVE_REPLY}」兩個字，不要做任何事，也不要呼叫任何工具。`;
export const TAKEOVER_HEAD = "接手交棒：";

export function handoffHome() {
  return process.env.AUTO_HANDOFF_HOME || path.join(os.homedir(), ".config", "claude-handoff");
}

function consoleRegistry() {
  return path.join(dataHome(process.env, os.homedir()), "consoles.json");
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Readers poll these files from other processes; rename keeps them from seeing a truncated one.
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, file);
}

const configFile = () => path.join(handoffHome(), "config.json");
const stateFile = (id) => scopeStatePath(handoffHome(), path.join("sessions", `${id}.json`), currentScope());
export const notePath = (id) => scopeStatePath(handoffHome(), path.join("notes", `${id}.md`), currentScope());
const eventFile = (id) => scopeStatePath(handoffHome(), path.join("events", `${id}.json`), currentScope());
// The event file keeps one record per session, rewritten each step; every failed or unconfirmed handoff is also appended here.
const failureLog = () => scopeStatePath(handoffHome(), "handoff-failures.jsonl", currentScope());

export function readConfig() {
  const c = readJson(configFile(), {});
  const ratio = Number(c.ratio);
  const cap = Number(c.cap);
  return { enabled: c.enabled, ratio: ratio > 0 && ratio < 1 ? ratio : DEFAULT_RATIO, cap: Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_CAP, ...extraConfig(c) };
}
/** The token count that triggers the automatic handoff: the ratio of the window, but never past the cap. */
export const handoffLimit = (cfg, window) => Math.min(cfg.ratio * window, cfg.cap);

const successorArgs = (session, { note, bound = false } = {}) => {
  const cfg = readConfig();
  const claudeArgs = resolveClaudeArgs(cfg, process.env, (ignored) => updateEvent(session, { claudeArgsIgnored: ignored }));
  const { args, event } = withNoteEffort(claudeArgs, cfg, { note, bound });
  if (event) updateEvent(session, event);
  return args;
};

export function truthy(v) {
  return !!v && !/^(0|false|no|off)$/i.test(String(v).trim());
}

function optedOut() {
  return truthy(process.env.AUTO_HANDOFF_OFF);
}

// Sessions the worktree console opened as throwaway (a temporary worktree or an extra tab) never hand off.
export function throwaway(cwd, handle = process.env.ORCA_TERMINAL_HANDLE) {
  const list = readJson(path.join(path.dirname(consoleRegistry()), "disposable.json"), []);
  if (!Array.isArray(list)) return false;
  let here = cwd ?? "";
  try {
    here = fs.realpathSync(here);
  } catch {}
  return list.some((d) => (d.kind === "tab" && handle && d.handle === handle) || (d.kind === "worktree" && (here === d.path || here.startsWith(`${d.path}${path.sep}`))));
}

export function readEntries(file, tailOnly = false) {
  let text;
  try {
    if (!tailOnly) text = fs.readFileSync(file, "utf8");
    else {
      const fd = fs.openSync(file, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(0, size - TAIL_BYTES);
        const buf = Buffer.alloc(size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        text = buf.toString("utf8");
        if (start > 0) text = text.slice(text.indexOf("\n") + 1);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

function settingsModel() {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return readJson(path.join(dir, "settings.json"), {}).model ?? "";
}

// Same rule as Claude Code: [1m] or a native-1M model gets 1M; anything above 200k proves 1M.
export function contextWindow(model, used) {
  if (truthy(process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT)) return SMALL_WINDOW;
  const named = [model, process.env.ANTHROPIC_MODEL, settingsModel()].filter(Boolean);
  if (named.some((m) => /\[1m\]/i.test(m)) || NATIVE_1M.test(model || "") || used > SMALL_WINDOW) return LARGE_WINDOW;
  return SMALL_WINDOW;
}

export function measure(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    const u = e.message?.usage;
    if (e.type !== "assistant" || e.isSidechain || !u || e.message.model === "<synthetic>") continue;
    const used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    const window = contextWindow(e.message.model, used);
    return { used, window, percent: Math.round((used / window) * 100), model: e.message.model };
  }
  return null;
}

export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n");
}

/** A prompt a person sent: not meta, a sidechain, a tool result, or a system-sourced user entry such as a background task notification. */
export const realPrompt = (e) => e.type === "user" && !e.isMeta && !e.isSidechain && e.promptSource !== "system"
  && (e.origin?.kind == null || e.origin.kind === "human") && textOf(e.message?.content).trim() !== ""
  && !(Array.isArray(e.message?.content) && e.message.content.some((p) => p.type === "tool_result"));

// The last `/relay-roost:handoff` (or legacy `/worktree-console:handoff`) the user typed (a bare `/handoff` may be another doc-only skill; or this plugin's handoff skill the model loaded; a bare or other-plugin `handoff` skill is not a relay request), by entry uuid.
export function manualTrigger(entries) {
  let hit = null;
  for (const e of entries) {
    const content = e.message?.content;
    if (e.type === "user" && MANUAL_COMMAND.test(textOf(content))) hit = e.uuid ?? `line-${entries.indexOf(e)}`;
    if (e.type === "assistant" && Array.isArray(content)) {
      for (const p of content) {
        if (p.type === "tool_use" && p.name === "Skill" && PLUGIN_HANDOFF_SKILLS.has(p.input?.skill)) hit = e.uuid ?? `line-${entries.indexOf(e)}`;
      }
    }
  }
  return hit;
}

// Mirrors Claude Code's --resume rule: the last goal_status wins; met or failed means no goal.
export function activeGoal(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const a = entries[i].type === "attachment" ? entries[i].attachment : null;
    if (a?.type !== "goal_status") continue;
    if (a.met || a.failed) return null;
    return typeof a.condition === "string" && a.condition.length > 0 ? a.condition : null;
  }
  return null;
}

function proseLines(text) {
  const out = [];
  let fenced = false;
  for (const line of (text || "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s*>/.test(line)) out.push(line);
  }
  return out;
}

// The watcher's cache handoff message, when it is the last prompt: { id, question } with the reply it came after.
export function cacheTrigger(entries) {
  let at = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "user" || e.isSidechain || e.isMeta) continue;
    const text = textOf(e.message?.content).trim();
    if (!text || text.startsWith("<")) continue;
    if (text === CACHE_HANDOFF_TEXT) at = i;
    break;
  }
  if (at < 0) return null;
  return { id: entries[at].uuid ?? `line-${at}`, question: lastAssistantText(entries.slice(0, beforeKeepalive(entries, at))) || null };
}

// The keepalive exchange right before the handoff message is not the question; the reply before it is.
function beforeKeepalive(entries, at) {
  for (let i = at - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "user" || e.isSidechain || e.isMeta) continue;
    const text = textOf(e.message?.content).trim();
    if (!text || text.startsWith("<")) continue;
    return text === KEEPALIVE_TEXT ? i : at;
  }
  return at;
}

export function isQuestion(text) {
  return proseLines(text).some((l) => /[?？]/.test(l));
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

export function interactive(entries) {
  return !entries.some((e) => e.entrypoint && e.entrypoint !== "cli");
}

export function clip(text, max) {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…（截斷）` : text;
}

export function conversation(entries) {
  return entries
    .filter((e) => (e.type === "user" || e.type === "assistant") && !e.isSidechain && !e.isMeta)
    .map((e) => ({ role: e.type, text: textOf(e.message?.content).trim() }))
    .filter((m) => m.text && !m.text.startsWith("<local-command") && !m.text.startsWith("<system-reminder>"));
}

export function gitStatus(cwd) {
  const res = spawnSync("git", ["-C", cwd, "status", "--short", "--branch"], { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL" });
  return res.status === 0 ? res.stdout.trim() || "（乾淨）" : `（無法取得：${(res.stderr || "").trim() || "不是 git 目錄"}）`;
}

export function fallbackNote(entries, cwd, goal) {
  const talk = conversation(entries);
  const first = talk.find((m) => m.role === "user");
  const recent = talk.slice(-8);
  return [
    "# 交棒說明（hook 自動擷取）",
    "",
    "前一個 session 被要求寫交棒說明但連續兩次沒寫，以下由 hook 從對話紀錄機械式擷取，細節以對話原文與工作目錄現況為準。",
    "",
    "## 最初指令",
    "",
    first ? clip(first.text, 4000) : "（找不到）",
    "",
    ...(goal ? ["## /goal 原文", "", `/goal ${goal}`, ""] : []),
    "## 最後幾則對話",
    "",
    ...recent.flatMap((m) => [`### ${m.role === "user" ? "使用者" : "助理"}`, "", clip(m.text, 2000), ""]),
    "## git status",
    "",
    "```",
    gitStatus(cwd),
    "```",
    "",
  ].join("\n");
}

const APPENDIX = "## 交棒附錄（hook 自動附加）";

export function appendix({ reason, cwd, question, goal }) {
  return [
    "",
    "---",
    "",
    APPENDIX,
    "",
    `- 交棒原因：${reason}`,
    `- 工作目錄：${cwd}`,
    ...(question
      ? ["", "### 待答問題（原文）", "", "前一個 session 最後一則回覆在等使用者回答。新 session 開場先把下面這段原樣重問使用者，等使用者回答後再繼續：", "", question]
      : []),
    ...(goal
      ? ["", "### /goal", "", "新 session 會收到同一段 /goal：", "", `/goal ${goal}`, "", `${GOAL_EVIDENCE}；前一個 session 貼過的證據不算。`]
      : []),
    "",
  ].join("\n");
}

// Older pending records carry only the ratio.
const limitText = (p) => (p.cap ? `${Math.round(Math.min(p.ratio * p.window, p.cap)).toLocaleString("en-US")} tokens：視窗 ${Math.round(p.ratio * 100)}% 與上限 ${p.cap.toLocaleString("en-US")} 取小` : `${Math.round(p.ratio * 100)}%`);
function askReason(p) {
  const why = p.manual ? "使用者要求現在交棒" : p.cache ? "prompt 快取快到期，使用者還沒回來" : `context 用量 ${p.percent}%（門檻 ${limitText(p)}，視窗 ${p.window.toLocaleString("en-US")} tokens）`;
  return [
    `自動交棒：${why}。不要再開始新的工作；把交棒說明用 Write 寫到 ${p.note}（Markdown），寫完就結束這一輪，不必回覆其他內容。`,
    "交棒說明是給接手的新 session 看的，要讓它不回頭問就能接著做，至少包含：",
    "1. 任務目標與範圍（含使用者原始要求的關鍵原話、非目標）",
    "2. 已完成的事與證據（改了哪些檔、跑過哪些指令與結果）",
    "3. 進行中、還沒做完的事",
    "4. 下一步（具體到第一個動作）",
    "5. 已做的決定與理由、踩過的坑、不要再試的方法",
    "6. 使用者的偏好與限制",
    ...(p.question ? ["你最後一則回覆在等使用者回答；hook 會把那則原文附在交棒說明最後，新 session 會先原樣重問，你不用重寫。"] : []),
    ...(p.goal ? ["本 session 有進行中的 /goal，新 session 會收到同一段 /goal；說明裡寫清楚哪些證據已經展示過、哪些還沒。"] : []),
    ...noteAsk(readConfig().noteInstructions),
  ].join("\n");
}

function remindReason(p) {
  return `自動交棒：還沒看到交棒說明 ${p.note}。請現在用 Write 寫好（內容要求同上一則），寫完就結束這一輪；再停一次仍沒有檔案，hook 會自己擷取一份並照樣交棒。`;
}

export const CONSOLE_SCRIPT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "skills", "worktree-console", "scripts", "console.mjs");

export function takeoverInstruction({ note, question, goal, role = { kind: "none" }, consoleScript = CONSOLE_SCRIPT, cache = false }) {
  const legacy = role.kind === "legacy" && role.console;
  const isConsole = role.kind === "bound" || legacy;
  if (cache && question && !goal && !isConsole) {
    return `${TAKEOVER_HEAD}先完整讀 ${note} 。讀完後第一則回覆只原樣貼出交棒說明最後〈待答問題（原文）〉那段，不加任何前言、說明或結語，貼完就停下等使用者回答，回答後再照交棒說明接著做。`;
  }
  const parts = [`${TAKEOVER_HEAD}先完整讀 ${note} ，第一則回覆先用兩三句引用交棒說明裡的進度與下一步（標明「依交棒說明」），不要回頭問說明裡已經講清楚的事。`];
  if (legacy) parts.push("你是 worktree-console 中控台：讀完後載入 relay-roost:worktree-console skill，照〈硬需求與啟動〉重新啟動，第 6 步掛 watcher 時直接加 --takeover。");
  else if (isConsole) parts.push(boundConsoleText(role.task, consoleScript));
  else if (role.kind === "global") parts.push(GLOBAL_CONSOLE_TEXT);
  if (question) parts.push("交棒說明最後有〈待答問題（原文）〉：引用完先把那段原文原樣重問使用者，等使用者回答再繼續，不要自己往下做。");
  if (goal) parts.push(question ? "之後會收到 /goal 指令，照它做，但先等使用者回答這題。" : "引用完就停下，接著會收到 /goal 指令，收到後照它做。");
  else if (!isConsole) parts.push("引用完照交棒說明的下一步接著做。");
  return parts.join("");
}

function block(reason) {
  process.stdout.write(JSON.stringify({ decision: "block", reason }));
}

function tellUser(message) {
  process.stdout.write(JSON.stringify({ systemMessage: message }));
}

// The tab this session runs in: herdr first, then Orca; null in any other terminal.
export function terminalOf(env = process.env) {
  if (env.HERDR_ENV === "1") return { kind: "herdr", handle: env.HERDR_PANE_ID ?? null, paneKey: env.HERDR_PANE_ID ?? null };
  if (env.ORCA_TERMINAL_HANDLE) return { kind: "orca", handle: env.ORCA_TERMINAL_HANDLE, paneKey: env.ORCA_PANE_KEY ?? null };
  return null;
}

function orcaBin() {
  return process.env.ORCA_BIN || "orca";
}

function orca(args) {
  const res = spawnSync(orcaBin(), [...args, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.error) return { ok: false, error: { code: "unreachable", message: res.error.message } };
  try {
    const parsed = JSON.parse(res.stdout);
    if (parsed.ok === false) return { ok: false, error: parsed.error ?? { code: "unknown" } };
    return { ok: true, result: parsed.result ?? {} };
  } catch {
    return { ok: false, error: { code: "unreachable", message: (res.stderr || res.stdout || "").trim() } };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POLL = () => Number(process.env.AUTO_HANDOFF_POLL_MS || 2000);

export async function until(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = check();
    if (hit) return hit;
    if (Date.now() >= deadline) return null;
    await sleep(POLL());
  }
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function findTerminal(handle) {
  const res = orca(["terminal", "list"]);
  return res.ok ? (res.result.terminals ?? []).find((t) => t.handle === handle) ?? null : null;
}

function paneAgent(paneKey) {
  const res = orca(["worktree", "ps"]);
  if (!res.ok) return null;
  return (res.result.worktrees ?? []).flatMap((w) => w.agents ?? []).find((a) => a.paneKey === paneKey) ?? null;
}

// Orca keeps only the first 200 characters of a prompt.
function sameInstruction(prompt, instruction) {
  const got = (prompt ?? "").trim();
  return got === instruction || (Array.from(got).length >= 40 && instruction.startsWith(got));
}

function screen(handle) {
  const res = orca(["terminal", "read", "--terminal", handle, "--screen"]);
  return res.ok ? (res.result.terminal?.tail ?? []).join("\n") : "";
}

function updateEvent(id, patch) {
  const file = eventFile(id);
  writeJson(file, { ...readJson(file, {}), ...patch, updatedAt: Date.now() });
}

function logFailure(ctx, row) {
  try {
    const file = failureLog();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), session: ctx.session, oldHandle: ctx.oldHandle, cwd: ctx.cwd,
      newHandle: ctx.newHandle ?? null, claimId: ctx.taskHandoff?.claim?.id ?? null, cache: !!ctx.cache, ...row })}\n`);
  } catch {}
}

function isRegisteredConsole(handle) {
  const list = readJson(consoleRegistry(), []);
  return Array.isArray(list) && list.includes(handle);
}

// Binding is herdr-only, so the task-bound roles apply to herdr; Orca keeps the upstream registered-console handling.
function roleOf(term, session) {
  return term.kind === "herdr" ? consoleRoleFor({ handle: term.handle, sessionId: session }) : { kind: "legacy", console: isRegisteredConsole(term.handle), task: null };
}
const inRex = () => isRexHandle(terminalOf()?.handle);
export const rexCommander = (session) => inRex() && !!roleOf(terminalOf(), session).task;
const continuesAsConsole = (role) => role.kind === "bound" || (role.kind === "legacy" && role.console);

function swapConsole(oldHandle, newHandle) {
  const list = readJson(consoleRegistry(), []);
  const next = [...new Set([...(Array.isArray(list) ? list : []).filter((h) => h !== oldHandle), newHandle])];
  writeJson(consoleRegistry(), next);
}

function failer(ctx) {
  const { session, note, goal } = ctx;
  return (step, detail) => {
    if (ctx.preBound && ctx.newHandle) { try { unbindTask({ ...process.env, HERDR_PANE_ID: ctx.newHandle }); } catch {} }
    try { markTaskHandoffUnknown(ctx.taskHandoff); } catch (error) { detail = `${detail ?? ""}；${error.message}`; }
    updateEvent(session, { status: "failed", step, detail });
    logFailure(ctx, { status: "failed", step, detail });
    // Before a successor started nothing is in doubt; after that the flag stays so no dispatch starts in a source that may be superseded.
    if (ctx.flag && !ctx.started) releaseFlag(ctx.flag);
    tellUser(
      [
        `自動交棒失敗：卡在「${step}」${detail ? `（${detail}）` : ""}。舊分頁保留，可以繼續在這裡工作。`,
        `交棒說明：${note}`,
        ...(ctx.flag && ctx.started ? [flagKeptNotice(ctx.flag)] : []),
        ...(ctx.newHandle ? [`新分頁 ${ctx.newHandle} 已開，不需要就自行關掉。`] : []),
        ...(goal ? [`/goal 原文：/goal ${goal}`] : []),
      ].join("\n"),
    );
  };
}

function handoffNames(ctx, tabLabel) {
  const entries = readEntries(ctx.transcript);
  const title = entries.findLast((e) => e.type === "custom-title" && (!e.sessionId || e.sessionId === ctx.session) && typeof e.customTitle === "string" && e.customTitle.trim())?.customTitle;
  const topic = isRexHandle(ctx.oldHandle) ? entries.findLast((e) => typeof e.aiTitle === "string" && e.aiTitle.trim())?.aiTitle : null;
  const oldName = (title || tabLabel || topic || "交棒接手").replace(/（已交接）$/, "");
  const version = /v(\d+)$/.exec(oldName);
  const newName = version
    ? oldName.slice(0, version.index) + `v${BigInt(version[1]) + 1n}`
    : `${oldName} v2`;
  return { oldName, newName };
}

function namingError(ctx, step, result) {
  if (result.ok) return;
  const errors = readJson(eventFile(ctx.session), {}).namingErrors ?? [];
  updateEvent(ctx.session, { namingErrors: [...errors, { step, error: result.error }] });
}

// Every step must succeed before the old tab closes; on failure the old tab stays and the step is named.
async function orcaHandoff(ctx) {
  const { session, oldHandle, cwd, mode, note, goal, question, role, cache } = ctx;
  const steps = [];
  const fail = failer(ctx);
  const allowed = (destination = false) => {
    const decision = handoffDecision(ctx, destination);
    if (!decision.ok) return fail("確認任務範圍", decision.reason), false;
    if (destination && decision.sessionId) ctx.newSessionId = decision.sessionId;
    return true;
  };

  const term = findTerminal(oldHandle);
  const worktree = term?.worktreePath || cwd;
  const command = `cd ${shellQuote(cwd)} && claude${shellArgs(successorArgs(session, { note }))}${mode ? ` --permission-mode ${shellQuote(mode)}` : ""}`;
  steps.push("開新分頁");
  if (!allowed()) return;
  ctx.started = true;
  const created = orca(["terminal", "create", "--worktree", `path:${worktree}`, "--command", command]);
  const newTerm = created.ok ? created.result.terminal : null;
  if (!newTerm?.handle) {
    // An answer that names an error means no tab was made; an unreachable Orca may still have made one.
    if (created.error?.code && created.error.code !== "unreachable") ctx.started = false;
    return fail("開新分頁", created.error?.code);
  }
  ctx.newHandle = newTerm.handle;
  const listed = newTerm.paneKey || newTerm.leafId ? newTerm : findTerminal(newTerm.handle) ?? {};
  const newPane = newTerm.paneKey ?? (listed.tabId && listed.leafId ? `${listed.tabId}:${listed.leafId}` : null);
  updateEvent(session, { status: "switching", newHandle: newTerm.handle, newPaneKey: newPane });

  const ready = orca(["terminal", "wait", "--terminal", newTerm.handle, "--for", "tui-idle", "--timeout-ms", String(Number(process.env.AUTO_HANDOFF_READY_MS || 60000))]);
  if (!ready.ok || JSON.stringify(ready.result).includes('"satisfied":false')) return fail("等新分頁就緒", ready.error?.code ?? "not-ready");

  const instruction = takeoverInstruction({ note, question, goal, role, cache });
  if (!allowed(true)) return;
  const sent = orca(["terminal", "send", "--terminal", newTerm.handle, "--text", instruction, "--enter"]);
  if (!sent.ok || sent.result?.send?.accepted === false) return fail("送出接手指令", sent.error?.code ?? "not-accepted");

  const arrived = await until(() => {
    const a = newPane ? paneAgent(newPane) : null;
    return a && sameInstruction(a.prompt, instruction) ? a : null;
  }, Number(process.env.AUTO_HANDOFF_DELIVER_MS || 60000));
  if (!arrived) return fail("確認接手指令送達", "新 session 沒收到接手指令");

  if (goal) {
    const read = await until(() => paneAgent(newPane)?.state === "done", Number(process.env.AUTO_HANDOFF_FIRST_TURN_MS || 600000));
    if (!read) return fail("等新 session 讀完交棒說明", "逾時");
    if (!allowed(true)) return;
    const goalSent = orca(["terminal", "send", "--terminal", newTerm.handle, "--text", `/goal ${goal}`, "--enter"]);
    if (!goalSent.ok || goalSent.result?.send?.accepted === false) return fail("送出 /goal", goalSent.error?.code ?? "not-accepted");
    const set = await until(() => GOAL_SET.test(screen(newTerm.handle)), Number(process.env.AUTO_HANDOFF_GOAL_MS || 30000));
    if (!set) {
      const pasted = /Pasted text|paste again to expand/i.test(screen(newTerm.handle));
      return fail("確認 Goal set", pasted ? "/goal 被當成貼上內容收起，請先清空新分頁的輸入框再貼" : "新分頁畫面沒出現 Goal set");
    }
  }

  if (!allowed()) return;
  const late = dispatchBlock(session);
  if (late) return fail("關舊分頁前確認外派", late);
  if (role.console) swapConsole(oldHandle, newTerm.handle);
  updateEvent(session, { status: "done" });
  if (ctx.flag) releaseFlag(ctx.flag);
  const closer = spawn(orcaBin(), ["terminal", "close", "--terminal", oldHandle, "--tab", "--json"], { detached: true, stdio: "ignore" });
  closer.unref();
}

function herdrBin() {
  return process.env.HERDR_BIN || "herdr";
}

export function herdr(args, { raw = false, timeout } = {}) {
  const res = callHost(args, { timeout });
  if (res.error) return { ok: false, error: { code: "unreachable", message: res.error.message } };
  const parse = (t) => {
    try {
      return JSON.parse(t);
    } catch {
      return null;
    }
  };
  if (res.status === 0) {
    if (raw) return { ok: true, text: res.stdout };
    const out = parse(res.stdout);
    if (out && "result" in out) return { ok: true, result: out.result ?? {} };
  }
  return { ok: false, error: (parse(res.stderr) ?? parse(res.stdout))?.error ?? { code: "unreachable" } };
}

function projectsDir() {
  return process.env.CLAUDE_PROJECTS_DIR || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
}

// The new pane's conversation, through the session id herdr reports for it.
export function paneTranscript(pane) {
  const got = herdr(["agent", "get", pane]);
  const id = got.ok && got.result?.agent?.agent_session?.kind === "id" ? got.result.agent.agent_session.value : null;
  if (!id) return { status: got.ok ? got.result?.agent?.agent_status : null, entries: [] };
  let entries = [];
  try {
    for (const d of fs.readdirSync(projectsDir())) {
      const f = path.join(projectsDir(), d, `${id}.jsonl`);
      if (fs.existsSync(f)) entries = readEntries(f);
    }
  } catch {}
  return { status: got.result.agent.agent_status, entries: entries.filter((e) => !e.isSidechain && (e.type === "user" || e.type === "assistant")) };
}

// The prompt may land as a paste or with text typed meanwhile after it, which a whole-text compare misses.
export { received };

function herdrScreen(pane) {
  const res = herdr(["pane", "read", pane, "--source", "visible"], { raw: true });
  return res.ok ? res.text : "";
}

// Tab labels affect every pane: only rename an exclusive, freshly resolved tab.
function handoffTab(ctx, pane, step, exclusive = false) {
  const got = herdr(["api", "snapshot"]);
  const panes = got.result?.snapshot?.panes;
  const tab = panes?.find((p) => p.pane_id === pane)?.tab_id;
  if (!got.ok || !tab || (exclusive && panes.some((p) => p.tab_id === tab && p.pane_id !== pane))) {
    namingError(ctx, step, { ok: false, error: got.error ?? { code: "unsafe_tab", message: "無法核實專屬分頁，略過改名" } });
    return null;
  }
  return tab;
}

function renameHandoffTab(ctx, pane, name, step) {
  const tab = handoffTab(ctx, pane, step, true);
  if (tab) namingError(ctx, step, herdr(["tab", "rename", tab, name]));
}

// Bound commander successors must not inherit the machine's global model or effort; they compact at 300k tokens instead of handing off.
export const COMMANDER_SUCCESSOR_ARGS = ["--model", "opus[1m]", "--effort", "high", "--settings", JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000", AUTO_HANDOFF_OFF: "1" } })];

// herdr's version of the same steps: a tab in this workspace, claude started in it, prompts through `agent prompt`.
async function herdrHandoff(ctx) {
  const { session, oldHandle, cwd, mode, note, goal, question, cache } = ctx;
  const fail = failer(ctx);
  const allowed = (destination = false) => {
    const decision = handoffDecision(ctx, destination);
    if (!decision.ok) return fail("確認任務範圍", decision.reason), false;
    if (destination && decision.sessionId) ctx.newSessionId = decision.sessionId;
    return true;
  };
  const ws = process.env.HERDR_WORKSPACE_ID;
  const rex = isRexHandle(oldHandle);
  const oldTab = handoffTab(ctx, oldHandle, "解析舊分頁");
  const label = oldTab ? herdr(["tab", "get", oldTab]) : { ok: true };
  namingError(ctx, "讀取舊分頁名稱", label);
  const { oldName, newName } = handoffNames(ctx, label.result?.tab?.label);
  if (!allowed()) return;
  let taskHandoff;
  let instruction;
  let role = ctx.role;
  try {
    const task = currentScope().task;
    const owner = { host: "herdr", id: session };
    const ids = { pane: oldHandle, session, socket: process.env.HERDR_SOCKET_PATH ?? "", scope: process.env.HERDR_SESSION ?? "" };
    const tracked = !!task && fs.existsSync(path.join(task, "task-state.json"));
    // A successor whose own arrival went unconfirmed settles it first; until then nothing on record names its line or generation.
    if (tracked) confirmOwnArrival(task, owner, ids);
    const chain = tracked ? handoffRole(task, owner, ids) : null;
    // Only the commander is followed by a commander: a line's worker, or a bound session that is neither (its line not
    // found, not the newest takeover), is followed by a plain worker, even when it was bound or registered by hand.
    if (tracked && chain !== "commander") role = { kind: "none", task: null };
    instruction = takeoverInstruction({ note, question, goal, role, cache });
    // A worker the task does not bind and no line names hands off to a successor in its own folder without a claim, as a
    // session outside any task does, instead of being refused and left running past its limit. A bound one that is not the current commander is still refused by beginSourceHandoff.
    if (tracked && !chain && unclaimedSource(task, owner, ids)) {
      taskHandoff = null;
      updateEvent(session, { unclaimed: "沒有綁定、也對不上工作線：不認領，同資料夾自己交棒" });
      logFailure(ctx, { status: "unclaimed", step: "認領交棒" });
    } else {
      taskHandoff = beginSourceHandoff(task, owner, `handoff:${session}`, {
        ...ids, promptHash: handoffPayloadHash(instruction), goalHash: goal ? handoffPayloadHash(goal) : null,
      }, currentScope().identity);
    }
    ctx.taskHandoff = taskHandoff;
  } catch (error) { return fail("認領交棒", error.message); }
  if (taskHandoff && !taskHandoff.launch) {
    if (taskHandoff.claim.phase === "confirmed") {
      ctx.newHandle = taskHandoff.claim.hostIds.successorPane;
      ctx.newSessionId = taskHandoff.claim.successor.id;
      return finish(ctx.newHandle, true);
    }
    const snapshot = herdr(["api", "snapshot"]);
    const observed = inspectTaskHandoff(taskHandoff, snapshot.ok ? snapshot.result?.snapshot : null);
    if (observed?.successor && taskHandoff.claim.hostIds.promptHash === handoffPayloadHash(instruction)
      && received(paneTranscript(observed.pane).entries, instruction)
      && (!goal || taskHandoff.claim.hostIds.goalHash === handoffPayloadHash(goal) && GOAL_SET.test(herdrScreen(observed.pane)))) {
      ctx.newHandle = observed.pane;
      ctx.newSessionId = observed.successor.id;
      ctx.started = true;
      return finish(observed.pane);
    }
    markTaskHandoffUnknown(taskHandoff);
    updateEvent(session, { status: "unknown", claimId: taskHandoff.claim.id, newHandle: observed?.pane, inspected: snapshot.ok });
    logFailure(ctx, { status: "unknown", step: "核對原交棒請求", newHandle: observed?.pane ?? null });
    ctx.started = true;
    return tellUser(`交棒結果未確認；請核對原交棒請求，未另開分頁。${ctx.flag ? `\n${flagKeptNotice(ctx.flag)}` : ""}`);
  }
  // The successor starts in the old pane's folder, which the scope check compares it with: a `cd` in Bash moves the hook's
  // cwd, not the folder the session was launched in.
  const origin = herdr(["api", "snapshot"]).result?.snapshot?.panes?.find((p) => p.pane_id === oldHandle);
  const claudeArgs = () => [...successorArgs(session, { note, bound: role.kind === "bound" }), "-n", newName, ...(role.kind === "bound" ? COMMANDER_SUCCESSOR_ARGS : []), ...(mode ? ["--permission-mode", mode] : [])];
  if (rex) {
    // Rex starts the command with the tab, so the instruction goes in as Claude's first prompt instead of being typed.
    ctx.started = true;
    const tab = openRexTab({ beside: oldHandle, cwd: origin?.foreground_cwd || cwd, label: newName, command: ["claude", ...claudeArgs(), instruction] });
    if (!tab.ok) {
      ctx.started = !tab.refused;
      return fail("開新分頁", tab.error?.message || tab.error?.code);
    }
    ctx.newHandle = tab.block;
    updateEvent(session, { status: "switching", newHandle: tab.block, newPaneKey: tab.block });
    return deliver(tab.block);
  }
  const tab = herdr(["tab", "create", ...(ws ? ["--workspace", ws] : []), "--cwd", origin?.foreground_cwd || origin?.cwd || cwd, ...(taskHandoff ? ["--label", taskHandoff.claim.hostIds.launchLabel] : []), "--no-focus"]);
  const pane = tab.ok ? tab.result?.root_pane?.pane_id : null;
  if (!pane) return fail("開新分頁", tab.error?.code);
  ctx.newHandle = pane;
  recordTaskPane(taskHandoff, pane);
  // Binding follows the handoff, so the successor is scoped before it reads a word; a failed bind is left to the instruction.
  // A file already on this pane's key (a stale one, a damaged one, or a reused pane id) is not ours to overwrite or to delete on failure.
  if (role.task) {
    const paneEnv = { ...process.env, HERDR_PANE_ID: pane, CLAUDE_CODE_SESSION_ID: "" };
    try {
      if (!hasOwnEntry(paneEnv)) { bindTask(role.task, paneEnv); ctx.preBound = true; }
    } catch {}
  }
  updateEvent(session, { status: "switching", newHandle: pane, newPaneKey: pane });
  if (!allowed(true)) return;

  const name = `h-${pane.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 32);
  if (!allowed(true)) return;
  ctx.started = true;
  const ready = herdr(["agent", "start", name, "--kind", "claude", "--pane", pane, "--timeout", String(Number(process.env.AUTO_HANDOFF_READY_MS || 60000)), "--", ...claudeArgs()]);
  if (!ready.ok) return fail("等新分頁就緒", ready.error?.code ?? "not-ready");

  if (!allowed(true)) return;
  const sent = herdr(["agent", "prompt", pane, instruction]);
  if (!sent.ok) return fail("送出接手指令", sent.error?.code ?? "not-accepted");
  return deliver(pane);

  async function deliver(pane) {
  const arrived = await until(() => received(paneTranscript(pane).entries, instruction), Number(process.env.AUTO_HANDOFF_DELIVER_MS || 60000));
  if (!arrived) return fail("確認接手指令送達", "新 session 沒收到接手指令");

  if (goal) {
    const read = await until(() => {
      const t = paneTranscript(pane);
      const last = t.entries.at(-1);
      return ["done", "idle"].includes(t.status) && last?.type === "assistant" && ENDED.has(last.message?.stop_reason);
    }, Number(process.env.AUTO_HANDOFF_FIRST_TURN_MS || 600000));
    if (!read) return fail("等新 session 讀完交棒說明", "逾時");
    if (!allowed(true)) return;
    const goalSent = herdr(["agent", "prompt", pane, `/goal ${goal}`]);
    if (!goalSent.ok) return fail("送出 /goal", goalSent.error?.code ?? "not-accepted");
    const set = await until(() => GOAL_SET.test(herdrScreen(pane)), Number(process.env.AUTO_HANDOFF_GOAL_MS || 30000));
    if (!set) {
      const pasted = /Pasted text|paste again to expand/i.test(herdrScreen(pane)) || /<pasted_content/.test(textOf(paneTranscript(pane).entries.filter((e) => e.type === "user" && !e.isMeta).at(-1)?.message?.content));
      return fail("確認 Goal set", pasted ? "/goal 被當成貼上內容收起，請先清空新分頁的輸入框再貼" : "新分頁畫面沒出現 Goal set");
    }
  }

  return finish(pane);
  }
  async function finish(pane, recovering = false) {
  if (!recovering) {
    if (!allowed(true)) return;
    if (!allowed()) return;
    ctx.preBound = false;
    renameHandoffTab(ctx, pane, newName, "命名新分頁");
    renameHandoffTab(ctx, oldHandle, `${oldName}（已交接）`, "標記舊分頁已交接");
    if (continuesAsConsole(role)) swapConsole(oldHandle, pane);
  }
  const notifications = [];
  let kept = null;
  try {
    if (taskHandoff && !recovering) {
      const target = herdr(["agent", "get", pane]);
      const successorId = ctx.newSessionId ?? target.result?.agent?.agent_session?.value;
      if (!successorId) return fail("確認接手身分", "新 session 身分未確認");
      confirmTaskHandoff(taskHandoff, { host: "herdr", id: successorId });
    }
    const protection = await closeTaskSource(taskHandoff, {
      external: !!taskHandoff,
      eventFile: eventFile(session),
      close() {
        if (!allowed()) throw new Error("舊 pane 範圍未確認");
        const late = dispatchBlock(session);
        if (late) throw new Error(late);
        if (rex) {
          // The owner works in these tabs too: neither unsent words nor work still running may go with the tab.
          const left = backgroundItems(ctx.transcript, { monitors: true });
          kept = !left ? "讀不到對話紀錄" : left.length ? `還有 ${left.length} 件背景工作在跑` : queuedInput(ctx.transcript) ? "交棒時又送來的訊息還沒處理" : { typed: "輸入框裡有還沒送出的字", unknown: "讀不到輸入框" }[unsentText(oldHandle)];
          if (kept) return;
        }
        const closer = rex ? spawn(rexBin(), ["block", "close", oldHandle], { detached: true, stdio: "ignore" }) : spawn(herdrBin(), ["pane", "close", oldHandle], { detached: true, stdio: "ignore" });
        closer.unref();
      },
    });
    if (kept) notifications.push(`交棒完成，新分頁「${newName}」已接手；${kept}，保留舊分頁，看完可以自己關。`);
    for (const notice of protection.notices ?? []) notifications.push(`工作 ${notice.runId}｜${notice.status === "interrupted" ? "執行中斷" : "外派查不到"}\n下一步：${notice.nextAction}`);
    updateEvent(session, { status: "done", ...(taskHandoff ? { claimId: taskHandoff.claim.id, oldPaneKept: protection.keepPane, keepReason: protection.reason, retainedRuns: protection.retained } : {}), ...(kept ? { oldPaneKept: true, keepReason: kept } : {}) });
    if (ctx.flag && !protection.dispatchBlocked) releaseFlag(ctx.flag);
    else if (protection.dispatchBlocked) notifications.push(flagKeptNotice(ctx.flag ?? flagPath(session)));
    if (protection.keepPane) notifications.push(`交棒完成；${protection.reason}，保留舊分頁。`);
    notifications.push(...(protection.notificationErrors ?? []));
    if (notifications.length) tellUser(notifications.join("\n"));
  } catch (error) { return fail("保護原工作", [error.message, ...notifications].join("\n")); }
  }
}

// True while this session has live or unknown dispatches: the notice is printed and the caller ends the Stop without claiming,
// consuming a trigger or starting anything. Automatic triggers repeat the same notice only once; a manual or cache one always speaks.
// Only the dispatches decide: the waitForBackground deferral count never releases this.
const SUBMIT = /console\.mjs['"]?\s+task\b[\s\S]*\b(?:run|report)\s+submit\b/;
const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** The tool_use id of the run or report hand-in the task accepted, when no file change or new user prompt came after it; else null. */
export function deliveredWork(entries) {
  const results = new Map();
  for (const e of entries) {
    if (e.type !== "user" || !Array.isArray(e.message?.content)) continue;
    for (const part of e.message.content) if (part.type === "tool_result") results.set(part.tool_use_id, part);
  }
  let delivered = null;
  for (const e of entries) {
    if (realPrompt(e)) delivered = null;
    if (e.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
    for (const part of e.message.content) {
      if (part.type !== "tool_use") continue;
      if (EDITS.has(part.name)) delivered = null;
      else if (part.name === "Bash" && SUBMIT.test(String(part.input?.command ?? ""))) {
        const result = results.get(part.id);
        const output = typeof result?.content === "string" ? result.content : (result?.content ?? []).map((c) => c.text ?? "").join("");
        if (result && !result.is_error && output.includes('"revision"')) delivered = part.id;
      }
    }
  }
  return delivered;
}

function holdForDispatch(session, st, quiet) {
  const notice = dispatchBlock(session);
  if (!notice) return false;
  if (quiet && st.dispatchNotice === notice) return true;
  tellUser(notice);
  if (quiet) {
    st.dispatchNotice = notice;
    writeJson(stateFile(session), st);
  }
  return true;
}

// A bound commander that stops for good (idle, crash, quota) still leaves a handoff no older than its last turn.
function rolling(input, entries) {
  try {
    const term = terminalOf();
    if (term?.kind !== "herdr") return;
    const role = roleOf(term, input.session_id);
    if (role.kind !== "bound" || !role.task) return;
    refreshRolling({ entries, cwd: input.cwd || process.cwd(), task: role.task, session: input.session_id, pane: term.handle, transcript: input.transcript_path, cacheFile: path.join(handoffHome(), "rolling-folders.json") });
  } catch (error) { process.stderr.write(`auto-handoff: 滾動交接沒寫成（${error.message}）\n`); }
}

async function stop(input) {
  const session = input.session_id;
  if (!session || !input.transcript_path) return;
  cacheAction = !!cacheTrigger(readEntries(input.transcript_path, true));
  const decision = handoffDecision(input);
  if (!decision.ok) return tellUser(decision.reason);
  const actor = cacheAction ? cacheActor(terminalOf()?.handle, input.session_id) : null;
  handoffScope = readCommanderScope(actor ?? { sessionId: input.session_id });
  let st = readJson(stateFile(session), {});
  const entries = readEntries(input.transcript_path, true);
  if (!interactive(entries)) return;
  rolling(input, entries);
  const trigger = manualTrigger(entries);
  const cacheHit = cacheTrigger(entries);
  const cache = !!cacheHit && cacheHit.id !== st.consumed;
  const manual = !cache && !!trigger && trigger !== st.consumed;
  const task = currentScope().task;
  const resumeProtection = st.done && st.pending && task && fs.existsSync(path.join(task, "task-state.json"))
    && readTask(task).claims.some((claim) => claim.phase === "confirmed" && claim.owner.host === "herdr" && claim.owner.id === session
      && !["completed", "retained", "notifying"].includes(claim.sourceProtection?.phase));
  // A commander in Rex never changes generation, whatever its environment says; only an explicit request writes a note.
  if (!manual && !st.pending?.manual && rexCommander(session)) return;
  if (st.done && !manual && !cache && !resumeProtection) return;
  if (st.done && !resumeProtection) st = { consumed: st.consumed };

  if (!st.pending) {
    const m = measure(entries);
    const cfg = readConfig();
    if (!manual && optedOut()) return;
    if (!manual && !cache) {
      if (cfg.enabled !== true || !m || throwaway(input.cwd)) return;
      if (m.used < handoffLimit(cfg, m.window)) return;
    }
    if (!manual) {
      if (relayedByHand(entries, session)) {
        if (st.relayNotice) return;
        writeJson(stateFile(session), { ...st, relayNotice: true });
        return tellUser(relayedNotice);
      }
      const term = terminalOf();
      const handIn = deliveredWork(entries);
      if (handIn && !(term && continuesAsConsole(roleOf(term, session)))) {
        if (fs.existsSync(eventFile(session))) updateEvent(session, { status: "held", held: "delivered" });
        if (st.deliveredNotice === handIn) return;
        writeJson(stateFile(session), { ...st, deliveredNotice: handIn });
        return tellUser("本 session 已交出成果（run／report submit），不自動換人；還要繼續做就用 /relay-roost:handoff 手動交棒。");
      }
    }
    if (holdForDispatch(session, st, !manual && !cache)) return;
    delete st.dispatchNotice;
    if (!manual && !cache && waitForBackground(cfg, input.transcript_path, st, () => writeJson(stateFile(session), st), (patch) => updateEvent(session, patch))) return;
    const last = input.last_assistant_message ?? lastAssistantText(entries);
    st.pending = {
      since: Date.now(),
      stops: 0,
      manual,
      cache,
      percent: m?.percent ?? null,
      window: m?.window ?? null,
      ratio: cfg.ratio,
      cap: cfg.cap,
      question: cache ? cacheHit.question : !manual && isQuestion(last) ? last : null,
    };
    if (manual) st.consumed = trigger;
    if (cache) st.consumed = cacheHit.id;
    const full = readEntries(input.transcript_path);
    st.pending.goal = activeGoal(full);
    requireHandoff(input);
    writeJson(stateFile(session), st);
    const term = terminalOf();
    if (term?.handle && !rexCommander(session)) {
      updateEvent(session, {
        status: "writing",
        oldHandle: term.handle,
        oldPaneKey: term.paneKey,
        cwd: input.cwd,
        percent: st.pending.percent,
        cache,
        isConsole: continuesAsConsole(roleOf(term, session)),
      });
    }
    return block(askReason({ ...st.pending, note: notePath(session) }));
  }

  const p = st.pending;
  if (holdForDispatch(session, st, !p.manual && !p.cache)) return;
  const note = notePath(session);
  const written = fs.existsSync(note) && fs.statSync(note).mtimeMs >= p.since - 1000;
  if (!written) {
    p.stops += 1;
    if (p.stops < NOTE_STOPS) {
      requireHandoff(input);
      writeJson(stateFile(session), st);
      return block(remindReason({ note }));
    }
    requireHandoff(input);
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, fallbackNote(readEntries(input.transcript_path), input.cwd, p.goal));
    p.fallback = true;
  }
  const reason = p.manual ? "使用者手動交棒" : p.cache ? "prompt 快取將到期" : `context 用量 ${p.percent}%（上限 ${p.window} tokens）`;
  requireHandoff(input);
  if (!fs.readFileSync(note, "utf8").includes(APPENDIX)) {
    fs.appendFileSync(note, appendix({ reason, cwd: input.cwd, question: p.question, goal: p.goal }));
    // With waitForBackground on, work still running when the deferrals ran out is named so the successor can look for its result.
    const left = readConfig().waitForBackground ? backgroundItems(input.transcript_path) ?? [] : [];
    if (left.length) fs.appendFileSync(note, backgroundSection(left));
  }
  // A tight quota holds the successor, not the session: the note stays written and pending, and the first stop after the
  // quota drops opens the successor. The notice is said once per hold.
  const quota = !p.manual && !resumeProtection ? quotaHold() : null;
  if (quota) {
    if (p.quotaHeld) return;
    p.quotaHeld = true;
    writeJson(stateFile(session), st);
    updateEvent(session, { status: "held", held: "quota", quota: quota.fiveHour });
    const run = ownedRun(session);
    if (run) return block(reportHeldRun(run, { session, since: p.since, quota, note }));
    return tellUser(quotaHeldNotice(quota, note));
  }
  const handoffNote = await runAfterNote(readConfig().afterNote, { note, session, cwd: input.cwd, task: currentScope().task ?? "" }, (afterNote) => updateEvent(session, { afterNote }));
  // Away is not a hold: work keeps running while the owner is away, successors included. Only an explicit no-handoff holds.
  if (!p.manual && readPresence().noHandoff && !resumeProtection) {
    st.done = true;
    writeJson(stateFile(session), st);
    updateEvent(session, { status: "held", held: "no-handoff" });
    return tellUser(`${ownerName()} 要求不交接：交棒說明已寫好 ${handoffNote}，不開接班對話。本人回來後再決定。`);
  }

  const term = terminalOf();
  // A commander in Rex stays: the note is written and the owner decides where it continues. Every other Rex tab is followed by one beside it.
  const stays = rexCommander(session);
  const oldHandle = stays ? null : term?.handle;
  // The last chance to refuse: flag first so no dispatch can register, then the query. A resumed close starts no successor.
  let flag = null;
  if (oldHandle && !resumeProtection) {
    const entered = enterHandoff(session);
    if (!entered.ok) return tellUser(entered.notice);
    flag = entered.flag;
  }
  st.done = true;
  writeJson(stateFile(session), st);

  if (!oldHandle) {
    return tellUser(
      [
        stays ? "Rex 裡的總指揮不換代，不自動開接班對話。" : UNSUPPORTED,
        `自動交棒：${reason}，交棒說明已寫好：${note}`,
        `請開一個新的 claude session（同一個工作目錄），第一句輸入：讀 ${note} 接手`,
        ...(p.goal ? ["接著送出同一段 /goal：", `/goal ${p.goal}`] : []),
        "本 session 之後不會再提示。",
      ].join("\n"),
    );
  }
  await (term.kind === "herdr" ? herdrHandoff : orcaHandoff)({
    session,
    transcript: input.transcript_path,
    oldHandle,
    cwd: input.cwd,
    mode: input.permission_mode,
    note: handoffNote,
    goal: p.goal,
    question: p.question,
    role: roleOf(term, session),
    cache: !!p.cache,
    flag,
  });
}

// The note lives outside the project, so default permission mode would stop to ask before writing it.
function preToolUse(input) {
  cacheAction = !!cacheTrigger(readEntries(input.transcript_path ?? "", true));
  const actor = cacheAction ? cacheActor(terminalOf()?.handle, input.session_id) : null;
  handoffScope = readCommanderScope(actor ?? { sessionId: input.session_id });
  const file = input.tool_input?.file_path;
  if (!input.session_id || !file || path.resolve(file) !== notePath(input.session_id)) return;
  const decision = handoffDecision(input);
  if (!decision.ok) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: decision.reason } }));
    return;
  }
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "auto-handoff note" } }),
  );
}

function sessionStart() {
  if (optedOut()) return;
  if (readConfig().enabled !== undefined) return;
  const cmd = `node ${shellQuote(SELF)}`;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: [
          "auto-handoff（自動交棒）還沒設定過。先照常處理使用者的要求，在你這個 session 第一則回覆的最後用一句話問使用者一次：",
          "「要不要開啟自動交棒？開啟後 context 用到模型上限的 40%（最多 250k tokens）時，會先寫交棒說明，再自動開新 session 接手並關掉舊的（Orca、herdr 與 Rex 都會開新分頁、關掉舊分頁；其他終端機只寫說明並提示你）。」",
          `使用者回答要就執行 \`${cmd} enable\`，不要就執行 \`${cmd} disable\`；答案會永久記住，之後的 session 不再問。比例可用 \`${cmd} ratio 0.3\` 調整。`,
        ].join("\n"),
      },
    }),
  );
}

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function configure(command, value) {
  const c = readJson(configFile(), {});
  if (command === "enable") c.enabled = true;
  if (command === "disable") c.enabled = false;
  if (command === "ratio") {
    const n = Number(String(value ?? "").replace("%", ""));
    const ratio = n >= 1 ? n / 100 : n;
    if (!(ratio > 0 && ratio < 1)) {
      console.log("用法：auto-handoff.mjs ratio <0~1 之間的小數，或 1~99 的百分比>");
      process.exit(1);
    }
    c.ratio = ratio;
  }
  if (command !== "status") writeJson(configFile(), c);
  const cfg = readConfig();
  console.log(`auto-handoff：${cfg.enabled === true ? "開啟" : cfg.enabled === false ? "關閉" : "未設定"}，門檻 ${Math.round(cfg.ratio * 100)}%，絕對上限 ${cfg.cap.toLocaleString("en-US")} tokens（取小；設定檔 ${configFile()}）`);
  const extras = [describeExtras(cfg), describeBackground(cfg)].filter(Boolean).join("\n");
  if (extras) console.log(extras);
}

const [command, value] = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  try {
    if (command === "stop") await stop(readStdin());
    else if (command === "session-start") sessionStart();
    else if (command === "pre-tool-use") preToolUse(readStdin());
    else if (["enable", "disable", "ratio", "status"].includes(command)) configure(command, value);
    else {
      console.log("用法：auto-handoff.mjs <stop|session-start|enable|disable|ratio <n>|status>");
      process.exit(1);
    }
  } catch (error) {
    if (command === "stop" && error?.message?.startsWith("任務範圍：")) tellUser(error.message);
    else if (["stop", "session-start", "pre-tool-use"].includes(command)) process.stderr.write(`auto-handoff: ${error?.message ?? error}\n`);
    else throw error;
  }
}

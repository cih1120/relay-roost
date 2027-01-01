import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { noteFolderCandidates, taskIdentity } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { clip, conversation, gitStatus, realPrompt, textOf } from "./auto-handoff.mjs";
import { backgroundItems } from "./handoff-background.mjs";
import { ownerName } from "../skills/worktree-console/scripts/owner-name.mjs";
import { openQuestionLines } from "../skills/worktree-console/scripts/task-handoff-doc.mjs";

export const ROLLING_NAME = "handoff-rolling.md";
const HANDOFF = /^handoff-v(\d+)(?:-.*)?\.md$/;

function newestHandoff(folder) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return null; }
  const found = names.map((name) => [name, Number(HANDOFF.exec(name)?.[1])]).filter(([, n]) => Number.isFinite(n)).sort((a, b) => b[1] - a[1])[0];
  return found ? { file: path.join(folder, found[0]), version: found[1] } : null;
}

/**
 * Where a task's handoff documents live: the notes folder whose README names this task's state folder (the one with the
 * newest handoff-v<N>.md when several do), else the bound folder itself.
 */
export function handoffFolder(task, env = process.env, cacheFile = null) {
  const id = taskIdentity(task, env);
  // Scanning every launch receipt each turn grows with them; a cached answer is kept while it still names this task.
  const cache = cacheFile ? (() => { try { return JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch { return {}; } })() : null;
  const cached = cache?.[task];
  if (cached && cached !== task && fs.existsSync(cached) && taskIdentity(cached, env) === id) return cached;
  const found = scanFolder(task, id, env);
  if (cache && found !== task) { try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ ...cache, [task]: found })); } catch {} }
  return found;
}
function scanFolder(task, id, env) {
  const folders = [task, ...noteFolderCandidates(env).filter((folder) => folder !== task && fs.existsSync(path.join(folder, "README.md")) && taskIdentity(folder, env) === id)];
  return folders.map((folder) => ({ folder, version: newestHandoff(folder)?.version ?? 0, notes: folder !== task || !fs.existsSync(path.join(folder, "task-state.json")) }))
    .sort((a, b) => b.version - a.version || Number(b.notes) - Number(a.notes))[0].folder;
}

const TURN = /^<!-- turn-start: (\S+) -->$/m;
/**
 * The handoff a successor should read: the formal one when it was written in or after the rolling note's last turn
 * (the Stop hook rewrites the rolling note right after the turn that wrote it), else the newer of the two.
 */
export function latestHandoff(folder) {
  const stat = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return null; } };
  const formal = newestHandoff(folder);
  const rolling = path.join(folder, ROLLING_NAME);
  const formalAt = formal ? stat(formal.file) : null, rollingAt = stat(rolling);
  if (formalAt === null && rollingAt === null) return null;
  if (rollingAt === null) return { file: formal.file, kind: "formal", at: formalAt };
  let turn = NaN;
  try { turn = Date.parse(TURN.exec(fs.readFileSync(rolling, "utf8"))?.[1]); } catch {}
  if (formalAt !== null && (formalAt >= rollingAt || formalAt >= turn)) return { file: formal.file, kind: "formal", at: formalAt };
  return { file: rolling, kind: "rolling", at: rollingAt };
}

// Task notifications and console relays arrive as prompts or queued text too; they start with a tag or the relay mark.
const typed = (text) => text && !text.startsWith("<") && !text.startsWith("（中控台");
// What the owner last typed: a prompt, or text queued while the session was busy (recorded as a queue-operation, not a user entry).
function lastWords(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === "queue-operation" && e.operation === "enqueue" && typeof e.content === "string" && typed(e.content.trim())) return e.content.trim();
    if (realPrompt(e) && !e.isMeta) {
      const text = textOf(e.message?.content).trim();
      if (typed(text)) return text;
    }
  }
  return null;
}
// When the last turn began: its prompt, real or automatic.
function turnStart(entries) {
  const prompt = entries.findLast((e) => e.type === "user" && !e.isMeta && !e.isSidechain && !(Array.isArray(e.message?.content) && e.message.content.some((p) => p.type === "tool_result")));
  const at = Date.parse(prompt?.timestamp);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

export function rollingNote({ entries, cwd, task, session, pane, transcript, now = new Date() }) {
  let state = null;
  try { state = readTask(task); } catch {}
  const background = transcript ? backgroundItems(transcript) ?? [] : [];
  const words = lastWords(entries);
  return [
    "# 滾動交接（hook 每回合結束自動更新，沒有經過模型）",
    ...(turnStart(entries) ? [`<!-- turn-start: ${turnStart(entries)} -->`] : []),
    "",
    "總指揮突然停下（閒置、當機、額度用完）時用這份接手；正式交接（handoff-v<N>.md）比這份新時以正式的為準。內容是機械擷取，細節以對話原文與任務現況為準。",
    "",
    `- 更新時間：${now.toISOString()}`,
    `- 任務：${task}${state ? `（revision ${state.revision}，任務更新於 ${state.updatedAt}）` : "（讀不到任務狀態）"}`,
    `- 總指揮 session：${session}${pane ? `（pane ${pane}）` : ""}`,
    `- 工作目錄：${cwd}`,
    "",
    `## ${ownerName()} 最後一句原話`,
    "",
    words ? clip(words, 2000) : "（找不到）",
    "",
    `## 待 ${ownerName()}（照抄任務狀態的題目卡）`,
    "",
    ...(state ? openQuestionLines(state) : ["（讀不到任務狀態）"]),
    "",
    "## 還在跑的背景工作",
    "",
    ...(background.length ? background.map((item) => `- ${item.tool}：${item.label || "（沒有說明）"}（${item.id}）`) : ["（沒有）"]),
    "",
    "## 最後 3 則對話",
    "",
    ...conversation(entries).slice(-3).flatMap((m) => [`### ${m.role === "user" ? "使用者" : "助理"}`, "", clip(m.text, 2000), ""]),
    "## git status",
    "",
    "```",
    gitStatus(cwd),
    "```",
    "",
  ].join("\n");
}

const STAMP = /^- 更新時間：.*$/m;
/** Rewrites the task's handoff-rolling.md for a bound commander's stop, only when more than its clock changed; returns the path. */
export function refreshRolling({ entries, cwd, task, session, pane, transcript, env = process.env, cacheFile = null }) {
  const file = path.join(handoffFolder(task, env, cacheFile), ROLLING_NAME);
  const text = rollingNote({ entries, cwd, task, session, pane, transcript });
  let before = null;
  try { before = fs.readFileSync(file, "utf8"); } catch {}
  if (before !== null && before.replace(STAMP, "") === text.replace(STAMP, "")) return file;
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: "wx" });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  return file;
}

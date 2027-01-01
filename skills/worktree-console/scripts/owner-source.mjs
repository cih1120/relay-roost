import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fail } from "./task-store.mjs";
import { logHome } from "./state-dirs.mjs";
import { ownerName } from "./owner-name.mjs";

// Relays and automated prompts: they sit in a human turn but are not the owner's words.
const RELAY = /^(（中控台|（總指揮|總指揮(代答| v\d)|接手交棒：|\[commander|You are a worker)/i;
const SESSION = /^[0-9a-f][0-9a-f-]{7,}$/i;
const ECHO_CHARS = 40;

export const SOURCE_REF_COMMANDS = Object.freeze(["decision record", "authorization record", "question ask", "item add", "run start"]);
export const SOURCE_REF_USAGE = "--source-ref [<session>:]<last|last-N|~片段|訊息 uuid>（session 省略＝本 session）";

function parseRef(ref) {
  if (typeof ref !== "string" || !ref.trim()) fail("SOURCE_REF", `用法：${SOURCE_REF_USAGE}`);
  const colon = ref.indexOf(":");
  const head = colon > 0 ? ref.slice(0, colon) : "";
  return SESSION.test(head) ? { session: head, selector: ref.slice(colon + 1) } : { session: null, selector: ref };
}
function transcriptFiles(session, env) {
  const projects = env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), ".claude", "projects");
  const archive = path.join(logHome(env, os.homedir()), "transcripts");
  // The live transcript always wins: the watcher's archive copy lags it and appends subagents, so it can be larger yet stale.
  const found = new Map();
  const consider = (dir, live) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names.filter((entry) => entry.endsWith(".jsonl") && entry.startsWith(session))) {
      const file = path.join(dir, name), id = name.slice(0, -6), mtime = fs.statSync(file).mtimeMs, seen = found.get(id);
      if (!seen || (live && !seen.live) || (live === seen.live && mtime > seen.mtime)) found.set(id, { file, live, mtime });
    }
  };
  let projectDirs = [];
  try { projectDirs = fs.readdirSync(projects).map((name) => path.join(projects, name)); } catch {}
  for (const dir of projectDirs) consider(dir, true);
  consider(archive, false);
  if (!found.size) fail("SOURCE_REF", `找不到 session ${session} 的 transcript`);
  if (found.size > 1) fail("SOURCE_REF", `session 前綴 ${session} 對到多個：${[...found.keys()].map((id) => id.slice(0, 12)).join("、")}`);
  const [[id, { file }]] = found;
  return { id, file };
}
const typedText = (content) => (Array.isArray(content) ? content.filter((block) => block?.type === "text").map((block) => block.text ?? "").join("\n") : content ?? "").trim();
function menuText(entry) {
  const result = entry.toolUseResult;
  if (!result || typeof result !== "object" || !Array.isArray(result.questions) || !result.answers || typeof result.answers !== "object") return null;
  const rows = result.questions.filter((question) => typeof result.answers[question.question] === "string")
    .map((question) => `${question.header ? `${question.header}：` : ""}${result.answers[question.question]}`);
  return rows.length ? rows.join("；") : null;
}
/** Why a transcript row is not the owner's own words, or null when it is (their typed message or their menu answer). */
function refusal(entry) {
  if (entry.type !== "user") return "不是使用者訊息";
  if (entry.isSidechain) return "子代理的訊息";
  if (menuText(entry)) return null;
  const content = entry.message?.content;
  if (Array.isArray(content) && content.some((block) => block?.type === "tool_result")) return "工具結果";
  if (entry.isMeta || entry.isCompactSummary || entry.promptSource === "system" || entry.origin?.kind !== "human") return "系統或背景通知";
  const text = typedText(content);
  if (!text) return "空訊息";
  if (text.startsWith("<") && !text.startsWith("<pasted_content")) return "自動訊息（task-notification 或指令）";
  if (RELAY.test(text)) return "中控台或總指揮轉送";
  return null;
}
// A message the owner sends while a turn runs is absorbed into it as a queued_command attachment, never a user entry.
const queued = (entry) => entry.type === "attachment" && entry.attachment?.type === "queued_command" && entry.attachment.origin?.kind === "human" && typeof entry.attachment.prompt === "string";
function readRows(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"user"') && !line.includes('"queued_command"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (typeof entry.uuid !== "string") continue;
    if (queued(entry)) rows.push({ type: "user", uuid: entry.uuid, timestamp: entry.timestamp, origin: entry.attachment.origin, message: { role: "user", content: entry.attachment.prompt } });
    else if (entry.type === "user") rows.push(entry);
  }
  return rows;
}
const clock = (iso) => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "時間不明";
  const two = (n) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};

/**
 * The owner's verbatim words a reference points at, for a record's sourceRef. Only their typed messages and their menu answers
 * qualify; a uuid naming anything else is refused with the reason. Returns { sourceRef, echo } (echo: the first 40 characters).
 */
export function resolveSourceRef(ref, env = process.env) {
  const { session: given, selector } = parseRef(ref);
  const session = given ?? env.CLAUDE_CODE_SESSION_ID;
  if (!session) fail("SOURCE_REF", `沒有本 session id（CLAUDE_CODE_SESSION_ID）；請寫成 <session>:<選擇>。${SOURCE_REF_USAGE}`);
  const { id, file } = transcriptFiles(session, env);
  const rows = readRows(file);
  const words = rows.filter((entry) => !refusal(entry)).map((entry) => ({ entry, menu: Boolean(menuText(entry)), text: menuText(entry) ?? typedText(entry.message?.content) }));
  let chosen;
  const last = /^last(?:-(\d+))?$/.exec(selector);
  if (last) {
    chosen = words.at(-1 - Number(last[1] ?? 0));
    if (!chosen) fail("SOURCE_REF", `session ${id.slice(0, 8)} 沒有那麼多則 ${ownerName()} 的訊息（共 ${words.length} 則）`);
  } else if (selector.startsWith("~")) {
    const snippet = selector.slice(1);
    if ([...snippet.trim()].length < 2) fail("SOURCE_REF", "~ 後面至少要 2 個字");
    chosen = words.findLast((word) => word.text.includes(snippet));
    if (!chosen) fail("SOURCE_REF", `session ${id.slice(0, 8)} 裡 ${ownerName()} 的訊息沒有「${snippet}」`);
  } else if (SESSION.test(selector)) {
    const matches = rows.filter((entry) => entry.uuid.startsWith(selector));
    if (!matches.length) fail("SOURCE_REF", `session ${id.slice(0, 8)} 沒有訊息 ${selector}`);
    if (matches.length > 1) fail("SOURCE_REF", `訊息前綴 ${selector} 對到多則`);
    const why = refusal(matches[0]);
    if (why) fail("SOURCE_NOT_HUMAN", `訊息 ${selector} 不是 ${ownerName()} 的原話（${why}），不能當出處`);
    chosen = words.find((word) => word.entry === matches[0]);
  } else fail("SOURCE_REF", `看不懂的選擇「${selector}」；${SOURCE_REF_USAGE}`);
  const chars = [...chosen.text];
  return {
    sourceRef: `${ownerName(env)} ${clock(chosen.entry.timestamp)} ${chosen.menu ? "選單" : "原話"}（${id.slice(0, 8)}/${chosen.entry.uuid.slice(0, 8)}）：「${chosen.text}」`,
    echo: chars.slice(0, ECHO_CHARS).join("") + (chars.length > ECHO_CHARS ? "…" : ""),
  };
}
/** Flag values with `source-ref` replaced by the resolved `source`; `echo` is set when a reference was resolved. */
export function withSourceRef(operation, values, env = process.env) {
  const ref = values["source-ref"];
  if (ref === undefined) return { values };
  if (!SOURCE_REF_COMMANDS.includes(operation)) fail("INVALID_COMMAND", `--source-ref 只用在 ${SOURCE_REF_COMMANDS.join("、")}`);
  if (operation === "run start" && !values["new-item"]) fail("INVALID_COMMAND", "run start 只有搭配 --new-item 才會存出處；--source-ref 不會被記下");
  if (values.source !== undefined) fail("INVALID_COMMAND", "--source 與 --source-ref 只能擇一");
  const { sourceRef, echo } = resolveSourceRef(ref, env);
  const { "source-ref": _, ...rest } = values;
  return { values: { ...rest, source: sourceRef }, echo };
}

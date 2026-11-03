#!/usr/bin/env node
// Fork-only: a push or PR merge performed by a bound commander leaves a ledger entry that survives until the
// commander settles it against the task. Off until `enable`; a panel write never settles an outward action.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CONSOLE_SCRIPT, handoffHome, readEntries, readJson } from "./auto-handoff.mjs";
import { consoleRoleFor, quote } from "./console-handoff-role.mjs";
import { taskIdentity } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { outwardEntries, recordOutward } from "../skills/worktree-console/scripts/task-outward.mjs";

const SELF = fileURLToPath(import.meta.url);
const COMMAND_MAX = 300;
const GIT_PUSH = /(?:^|[\s;&|(])git\s+(?:-C\s+\S+\s+|-[A-Za-z-]+(?:=\S+)?\s+)*push(?=\s|$)/;
const PR_MERGE = /(?:^|[\s;&|(])(?:gh\s+pr\s+merge|glab\s+mr\s+merge)(?=\s|$)/;

const configFile = () => path.join(handoffHome(), "config.json");
const enabled = () => readJson(configFile(), {}).outwardCheck?.enabled === true;
const sessionOf = (input) => input.session_id ?? process.env.CLAUDE_CODE_SESSION_ID ?? "";

// The task state folder of a registered commander bound to a task, or null.
export function outwardTarget(sessionId, env = process.env) {
  if (!enabled() || !env.HERDR_PANE_ID) return null;
  const role = consoleRoleFor({ handle: env.HERDR_PANE_ID, sessionId: sessionId || env.CLAUDE_CODE_SESSION_ID, env });
  if (role.kind !== "bound") return null;
  const root = taskIdentity(role.task, env);
  return readJson(path.join(root, "task-state.json"), null) ? { root } : null;
}

/** The outward action a shell command performs, or null; `--dry-run` pushes change nothing and are ignored. */
export function outwardCommand(command) {
  if (typeof command !== "string") return null;
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    if (PR_MERGE.test(segment)) return "merge";
    if (GIT_PUSH.test(segment) && !/--dry-run\b/.test(segment)) return "push";
  }
  return null;
}

function toolFailed(response) {
  if (!response || typeof response !== "object") return false;
  const code = response.exitCode ?? response.exit_code;
  return response.is_error === true || response.isError === true || response.error != null || response.success === false
    || response.interrupted === true || (typeof code === "number" && code !== 0);
}

function postToolUse(input) {
  const command = input.tool_input?.command;
  if (!outwardCommand(command) || toolFailed(input.tool_response)) return;
  const target = outwardTarget(input.session_id);
  if (!target) return;
  const session = sessionOf(input);
  const id = createHash("sha256").update(`${session}${input.tool_use_id ?? ""}`).digest("hex").slice(0, 12);
  recordOutward(target.root, { id, command: command.slice(0, COMMAND_MAX), at: new Date().toISOString(), session, settled: null });
}

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n") : "");
const realPrompt = (entry) => entry.type === "user" && !entry.isMeta && !entry.isSidechain && textOf(entry.message?.content).trim() !== ""
  && !(Array.isArray(entry.message?.content) && entry.message.content.some((part) => part.type === "tool_result"));

/** When the last real user prompt of this transcript was; null for old transcripts with no timestamps. */
export function lastPromptAt(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (!realPrompt(entries[i])) continue;
    const at = Date.parse(entries[i].timestamp ?? "");
    if (Number.isFinite(at)) return at;
  }
  return null;
}

const settleCommand = (root, id) => `node ${quote(CONSOLE_SCRIPT)} task outward settle --dir ${quote(root)} --id ${id} --none '<不指向任務項目的原因>'`;

export function stopReason(root, actions) {
  const rows = actions.map((action) => `- ${action.id}：${String(action.command ?? "").replace(/\s+/g, " ")}\n  指令：\`${settleCommand(root, action.id)}\``).join("\n");
  return `（中控台自動檢查，不是使用者的新指令）這個 session 有還沒結案的外部動作（push／合併）：\n${rows}\n逐筆執行上面的 settle 指令才算結案；指向任務項目時把 --none 換成 --item、--report 或 --authorization <id>。面板上其他寫入都不算結案。`;
}

function stop(input) {
  if (input.stop_hook_active) return;
  const target = outwardTarget(input.session_id);
  if (!target) return;
  const session = sessionOf(input);
  const entries = input.transcript_path ? readEntries(input.transcript_path, true) : [];
  const since = lastPromptAt(entries);
  const actions = outwardEntries(target.root).filter((entry) => entry.settled == null && entry.session === session
    && (since === null || Date.parse(entry.at) >= since));
  if (!actions.length) return;
  process.stdout.write(JSON.stringify({ decision: "block", reason: stopReason(target.root, actions) }));
}

function configure(command) {
  const c = readJson(configFile(), {});
  if (command !== "status") {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    const tmp = `${configFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...c, outwardCheck: { ...c.outwardCheck, enabled: command === "enable" } }, null, 2));
    fs.renameSync(tmp, configFile());
  }
  console.log(`中控台外部動作檢查：${enabled() ? "開啟" : "關閉"}（設定檔 ${configFile()}）`);
}

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

const HOOKS = { "post-tool-use": postToolUse, stop };
const [command] = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  if (HOOKS[command]) {
    try { HOOKS[command](readStdin()); }
    catch (error) { process.stderr.write(`outward-check: ${error?.message ?? error}\n`); }
  } else if (["enable", "disable", "status"].includes(command)) configure(command);
  else {
    console.log("用法：outward-check.mjs <post-tool-use|stop|enable|disable|status>");
    process.exit(1);
  }
}

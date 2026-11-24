#!/usr/bin/env node
// Fork-only: a bound commander's `TASK_ITEM=<item> dispatch.sh <role> <brief> --result <file>` starts a run on that item by
// itself; the task read path hands it in once the dispatch tool has written the result file (task-commands dispatchResult).
// The item comes from the TASK_ITEM the commander wrote on the call, never from the brief. Off until `enable`; any failure
// lets the tool call through.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CONSOLE_SCRIPT, handoffHome, readJson } from "./auto-handoff.mjs";
import { consoleRoleFor } from "./console-handoff-role.mjs";
import { taskIdentity } from "../skills/worktree-console/scripts/commander-scope.mjs";

const SELF = fileURLToPath(import.meta.url);
const NOT_ROLES = new Set(["show", "status", "followup"]);

const configFile = () => path.join(handoffHome(), "config.json");
const enabled = () => readJson(configFile(), {}).dispatchRecord?.enabled === true;

/** The task state folder of a registered commander bound to a task, or null. */
export function dispatchTarget(sessionId, env = process.env) {
  if (!enabled() || !env.HERDR_PANE_ID) return null;
  const role = consoleRoleFor({ handle: env.HERDR_PANE_ID, sessionId: sessionId || env.CLAUDE_CODE_SESSION_ID, env });
  if (role.kind !== "bound") return null;
  const root = taskIdentity(role.task, env);
  return readJson(path.join(root, "task-state.json"), null) ? { root } : null;
}

const unquote = (word) => word.replace(/^(['"])(.*)\1$/, "$2");
/** `{ item, role, result, cwd }` for a dispatch call in a shell command, or null; item is null when no TASK_ITEM was given. */
export function dispatchCall(command, cwd = process.cwd()) {
  if (typeof command !== "string") return null;
  for (const segment of command.split(/&&|\|\||[;\n]/)) {
    const words = segment.trim().split(/\s+/).map(unquote);
    const at = words.findIndex((word) => /(?:^|\/)dispatch\.sh$/.test(word));
    // dispatch.sh must be the command run: only VAR=value assignments, env／nohup／time or a shell may come before it.
    if (at < 0 || !words.slice(0, at).every((word) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || /^(?:\S*\/)?(?:(?:ba|z)?sh|env|nohup|time)$/.test(word))) continue;
    if (!words[at + 1] || NOT_ROLES.has(words[at + 1])) continue;
    const item = words.slice(0, at).map((word) => /^TASK_ITEM=(.+)$/.exec(word)?.[1]).find(Boolean) ?? null;
    const flag = words.indexOf("--result", at);
    const raw = flag > 0 ? words[flag + 1] : undefined;
    // Only a path the hook can resolve the way the shell will: no variables, ~, quoting it split, or a cd earlier on the line.
    const plain = raw && !/[$`~"']/.test(raw) && (raw.startsWith("/") || !/(?:^|[\s;&|(])(?:cd|pushd)\s/.test(command));
    return { item, role: words[at + 1], result: plain ? path.resolve(cwd, raw) : null, unclear: !!raw && !plain };
  }
  return null;
}

function toolFailed(response) {
  if (!response || typeof response !== "object") return false;
  const code = response.exitCode ?? response.exit_code;
  return response.is_error === true || response.isError === true || response.error != null || response.success === false
    || response.interrupted === true || (typeof code === "number" && code !== 0);
}

const remindedFile = (session) => path.join(handoffHome(), "dispatch-record", `${session || "unknown"}.reminded`);
const say = (text) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } }));

export function postToolUse(input, env = process.env) {
  const call = dispatchCall(input.tool_input?.command, input.cwd);
  if (!call || toolFailed(input.tool_response)) return;
  const target = dispatchTarget(input.session_id, env);
  if (!target) return;
  if (!call.item || !call.result) {
    // One reminder per session: without both, nothing ties the dispatch to an item or to its hand-in.
    const marker = remindedFile(input.session_id);
    if (fs.existsSync(marker)) return;
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString());
    const missing = [call.item ? "" : "指令前沒有 TASK_ITEM=<小項 id>", call.result ? "" : call.unclear ? "--result 要寫成不含變數、~ 或 cd 的絕對路徑" : "沒有 --result <檔案>"].filter(Boolean).join("，");
    say(`（中控台自動提醒，不是使用者的新指令）這次外派沒有記進任務：${missing}。下次派工寫成 \`TASK_ITEM=<小項 id> dispatch.sh <角色> <brief> --result </絕對路徑>\`，外派開始與交件就會自動記。`);
    return;
  }
  const state = readJson(path.join(target.root, "task-state.json"), {});
  const envelope = { commandId: `dispatch-start:${input.tool_use_id ?? randomUUID()}`, expectedRevision: state.revision, actor: { host: "local", id: "task-cli" },
    data: { itemId: call.item, executor: { host: "dispatch", id: call.role }, mode: "independent", label: call.role, next: "等外派交件", resultFile: call.result } };
  const file = path.join(handoffHome(), "dispatch-record", `${randomUUID()}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(envelope));
  try {
    const run = spawnSync(process.execPath, [CONSOLE_SCRIPT, "task", "run", "start", "--file", file, "--dir", target.root], { encoding: "utf8", timeout: 15000, killSignal: "SIGKILL", env });
    if (run.status !== 0) say(`（中控台自動提醒，不是使用者的新指令）外派開始沒有記進任務：${`${run.stdout}${run.stderr}`.trim().split("\n").at(-1) || "原因不明"}`);
  } finally { fs.rmSync(file, { force: true }); }
}

function configure(command) {
  const c = readJson(configFile(), {});
  if (command !== "status") {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    const tmp = `${configFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...c, dispatchRecord: { ...c.dispatchRecord, enabled: command === "enable" } }, null, 2));
    fs.renameSync(tmp, configFile());
  }
  console.log(`中控台外派記錄：${enabled() ? "開啟" : "關閉"}（設定檔 ${configFile()}）`);
}

function readStdin() {
  try { return JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { return {}; }
}

const [command] = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  if (command === "post-tool-use") {
    try { postToolUse(readStdin()); }
    catch (error) { process.stderr.write(`dispatch-record: ${error?.message ?? error}\n`); }
  } else if (["enable", "disable", "status"].includes(command)) configure(command);
  else {
    console.log("用法：dispatch-record.mjs <post-tool-use|enable|disable|status>");
    process.exit(1);
  }
}

// Fork-only helpers for auto-handoff.mjs: the optional claudeArgs, afterNote, noteInstructions and effortFromNote settings.
// Every function returns today's behaviour when its setting is unset.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backgroundConfig } from "./handoff-background.mjs";

const AFTER_NOTE_MS = 15_000;
const MAX_OUTPUT = 64 * 1024;

// The effort words Claude Code accepts; anything else is not an effort.
export const EFFORT_WORDS = ["low", "medium", "high", "xhigh", "max"];

const text = (v) => (typeof v === "string" && v.trim() ? v : undefined);

// The default effort for the successor: the env override wins when it is not empty.
export function effortConfig(c, env = process.env) {
  const fromEnv = text(env.AUTO_HANDOFF_EFFORT_FROM_NOTE);
  return { effortFromNote: fromEnv !== undefined ? fromEnv : c.effortFromNote, effortSource: fromEnv !== undefined ? "env" : "config" };
}

// Raw pass-through of the new keys; validation happens where they are used so a bad value is logged, not thrown.
export function extraConfig(c) {
  return { claudeArgs: c.claudeArgs, afterNote: text(c.afterNote), noteInstructions: text(c.noteInstructions), ...effortConfig(c), ...backgroundConfig(c) };
}

// The configured default effort: {enabled, value} when it is usable, {enabled:false, ignored} with a reason when it is not.
export function effortSetting(cfg) {
  const raw = cfg.effortFromNote;
  if (raw === undefined) return { enabled: false };
  const name = cfg.effortSource === "env" ? "AUTO_HANDOFF_EFFORT_FROM_NOTE" : "config.effortFromNote";
  if (typeof raw !== "string") return { enabled: false, ignored: `${name}：不是文字，已忽略` };
  const value = raw.trim().toLowerCase();
  if (!value) return { enabled: false, ignored: `${name}：設定值是空的，已忽略` };
  if (!EFFORT_WORDS.includes(value)) return { enabled: false, ignored: `${name}：「${raw.trim()}」不是 low／medium／high／xhigh／max 之一，已忽略` };
  return { enabled: true, value };
}

// The effort named in the handoff note: the first "Effort: <word>" line wins.
// An unreadable file, no such line or an unknown word falls back to the configured default.
export function noteEffort(notePath, fallback) {
  let body;
  try {
    body = fs.readFileSync(notePath, "utf8");
  } catch {
    return { value: fallback, source: "default" };
  }
  const found = /^Effort:\s*(\S+)/im.exec(body)?.[1]?.trim().toLowerCase();
  return found && EFFORT_WORDS.includes(found) ? { value: found, source: "note" } : { value: fallback, source: "default" };
}

// The successor's extra arguments with this effort: any --effort they carry is replaced by this one.
export function applyEffort(args, value) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--effort") {
      i++;
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--effort=")) continue;
    out.push(arg);
  }
  return [...out, "--effort", value];
}

// Shell-style split: whitespace separates, '…' is literal, "…" allows \" and \\, a bare backslash escapes one character.
export function splitShell(input) {
  const out = [];
  let cur = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      if (cur !== null) out.push(cur), (cur = null);
    } else if (ch === "'") {
      const end = input.indexOf("'", i + 1);
      if (end < 0) return null;
      cur = (cur ?? "") + input.slice(i + 1, end);
      i = end;
    } else if (ch === '"') {
      cur ??= "";
      for (i++; ; i++) {
        if (i >= input.length) return null;
        if (input[i] === '"') break;
        if (input[i] === "\\" && /["\\]/.test(input[i + 1] ?? "")) i++;
        cur += input[i];
      }
    } else if (ch === "\\") {
      if (i + 1 >= input.length) return null;
      cur = (cur ?? "") + input[++i];
    } else cur = (cur ?? "") + ch;
  }
  if (cur !== null) out.push(cur);
  return out;
}

// Extra arguments for the successor's `claude`: AUTO_HANDOFF_CLAUDE_ARGS (shell-split) wins over config.claudeArgs.
// A value that is not usable is skipped and reported through onIgnored(reasons); it never throws.
export function resolveClaudeArgs(cfg, env, onIgnored = () => {}) {
  const ignored = [];
  let args = [];
  const fromEnv = text(env.AUTO_HANDOFF_CLAUDE_ARGS);
  const split = fromEnv === undefined ? undefined : splitShell(fromEnv);
  if (fromEnv !== undefined && split === null) ignored.push("AUTO_HANDOFF_CLAUDE_ARGS: 引號沒有成對，已忽略");
  if (split) args = split;
  else if (cfg.claudeArgs !== undefined) {
    if (Array.isArray(cfg.claudeArgs) && cfg.claudeArgs.every((a) => typeof a === "string")) args = cfg.claudeArgs;
    else ignored.push("config.claudeArgs: 不是字串陣列，已忽略");
  }
  // claude reads everything after a bare `--` as the prompt, which would swallow the -n, commander pin and --permission-mode the hook appends.
  if (args.includes("--")) {
    args = args.filter((a) => a !== "--");
    ignored.push("claudeArgs: 單獨的 -- 會讓後面的 -n、權限模式變成提示詞，已移除");
  }
  if (ignored.length) onIgnored(ignored);
  return args;
}

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// " 'a' 'b'" for appending to a shell command; "" when there are no arguments.
export const shellArgs = (args) => args.map((a) => ` ${quote(a)}`).join("");

const expandHome = (p) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);

// Lines to append to the ask-for-a-note text: the value itself, or the file it names. A path that cannot be read adds nothing.
export function noteAsk(value) {
  if (!value) return [];
  const pathLike = !/\s/.test(value.trim()) && /^(\/|~\/)/.test(value.trim());
  if (!pathLike) return [value.trim()];
  try {
    const body = fs.readFileSync(expandHome(value.trim()), "utf8").trim();
    return body ? [body] : [];
  } catch {
    return [];
  }
}

// Runs the afterNote command; resolves to the path it printed, or to `note` when anything is off. Never rejects.
// log(record) gets {outcome, ...} so the caller can keep it in the handoff event.
export function runAfterNote(command, { note, session, cwd, task }, log, { timeoutMs = Number(process.env.AUTO_HANDOFF_AFTER_NOTE_MS) || AFTER_NOTE_MS } = {}) {
  if (!command) return Promise.resolve(note);
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    let stdout = "";
    const finish = (outcome, extra = {}, result = note) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      log({ outcome, ms: Date.now() - started, ...extra });
      resolve(result);
    };
    let child;
    try {
      child = spawn("sh", ["-c", command], {
        cwd: fs.existsSync(cwd) ? cwd : undefined,
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, HANDOFF_NOTE: note, HANDOFF_SESSION: session, HANDOFF_CWD: cwd ?? "", HANDOFF_TASK: task ?? "" },
      });
    } catch (error) {
      return finish("error", { detail: error.message });
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      finish("timeout", { detail: `${timeoutMs}ms` });
    }, timeoutMs);
    child.on("error", (error) => finish("error", { detail: error.message }));
    child.stdout.on("data", (d) => {
      if (stdout.length < MAX_OUTPUT) stdout += d;
    });
    child.on("close", (code) => {
      if (code !== 0) return finish("exit", { detail: `exit ${code}` });
      const out = stdout.trim();
      if (!out) return finish("empty");
      if (/[\r\n]/.test(out)) return finish("multiple");
      if (!path.isAbsolute(out)) return finish("relative", { detail: out });
      let isFile = false;
      try {
        isFile = fs.statSync(out).isFile();
      } catch {}
      if (!isFile) return finish("missing", { detail: out });
      finish("ok", { path: out }, out);
    });
  });
}

// One status line for the keys that are set; "" when none is.
export function describeExtras(cfg) {
  const rows = [
    cfg.claudeArgs !== undefined && `claudeArgs：${Array.isArray(cfg.claudeArgs) ? cfg.claudeArgs.join(" ") : JSON.stringify(cfg.claudeArgs)}`,
    cfg.afterNote && `afterNote：${cfg.afterNote}`,
    cfg.noteInstructions && `noteInstructions：${cfg.noteInstructions}`,
    cfg.effortFromNote !== undefined && `effortFromNote：${cfg.effortFromNote}`,
  ].filter(Boolean);
  return rows.join("\n");
}

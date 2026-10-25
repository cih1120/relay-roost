// Fork-only: while this session still has dispatches (dispatch.sh jobs) running, no handoff may start a successor.
// The process knowledge lives in acme-storefront's dispatch_runtime.py; this module only asks it and words the refusal.
// Without a configured or default tool every function says "nothing to check", so users without it see no change.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const QUERY_TIMEOUT_MS = 5000;
const DEFAULT_TOOL = ["Documents", "GitHub", "acme-storefront", "scripts", "lib", "dispatch_runtime.py"];

const expandHome = (p) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);

function configuredTool(env) {
  const home = env.AUTO_HANDOFF_HOME || path.join(os.homedir(), ".config", "claude-handoff");
  try {
    const value = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).dispatchRuntime;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

// AUTO_HANDOFF_DISPATCH_RUNTIME wins over config.dispatchRuntime; an empty env value switches the feature off.
// A configured path is trusted as given (a broken one then reads as "cannot tell"); the default needs to exist.
export function runtimeTool(env = process.env) {
  if (env.AUTO_HANDOFF_DISPATCH_RUNTIME !== undefined) {
    const value = env.AUTO_HANDOFF_DISPATCH_RUNTIME.trim();
    return value ? expandHome(value) : null;
  }
  const configured = configuredTool(env);
  if (configured) return expandHome(configured);
  const fallback = path.join(os.homedir(), ...DEFAULT_TOOL);
  return fs.existsSync(fallback) ? fallback : null;
}

export const dispatchGuardOn = (env = process.env) => runtimeTool(env) !== null;

// The records of this session's live or unknown dispatches; exit 2, a crash, a timeout or output that does not fit count as unknown.
function query(tool, session, env) {
  const unknown = [{ state: "unknown" }];
  const res = spawnSync("python3", [tool, "list", "--session", session, "--json"], { encoding: "utf8", timeout: QUERY_TIMEOUT_MS, killSignal: "SIGKILL", env });
  if (res.error || res.signal || ![0, 3].includes(res.status)) return unknown;
  let parsed;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    return unknown;
  }
  if (!Array.isArray(parsed) || !parsed.every((r) => r && typeof r === "object")) return unknown;
  if (res.status === 0) return parsed.length ? unknown : [];
  return parsed.length ? parsed : unknown;
}

const text = (v) => (v === null || v === undefined ? "?" : String(v));

// dispatch_runtime.py's `_started`: epoch seconds as local ISO time with offset.
function started(epoch) {
  if (typeof epoch !== "number" || !Number.isFinite(epoch)) return "?";
  const d = new Date(epoch * 1000);
  if (Number.isNaN(d.getTime())) return "?";
  const pad = (n) => String(n).padStart(2, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const logOf = (r) => (r.log ? String(r.log) : r.started_at === null || r.started_at === undefined ? "?" : "尚未啟動");

const lineOf = (r) => `role=${text(r.role)} | pid=${text(r.pid)} | brief=${text(r.brief)} | started=${started(r.started_at)} | log=${logOf(r)}`;

// dispatch_runtime.block_notice's wording; its last "doc mode" fallback does not exist here, so the advice is to open the successor by hand.
export function blockNotice(items, session, tool) {
  const live = items.filter((r) => r.state !== "unknown");
  const uncertain = live.length < items.length;
  const lines = [`交接已擋下：${uncertain ? "無法確認外派是否結束" : `本 session 尚有 ${live.length} 筆外派執行中`}；未啟動接手 session。`, ...live.map(lineOf)];
  if (live.length) lines.push("下一步：等待完成通知並收回結果；或核對 PID 後以 kill -TERM <pid> 中止 dispatch，再重試交接。");
  if (uncertain) lines.push(`下一步：先重試一次；再跑 python3 ${tool} list --session ${session} 查看；仍失敗就手動開接手 session。`);
  return lines.join("\n");
}

// The refusal text while this session has live or unknown dispatches; null when none, or when the feature is off.
export function dispatchBlock(session, env = process.env) {
  const tool = runtimeTool(env);
  if (!tool) return null;
  if (!session) return blockNotice([{ state: "unknown" }], "<session id>", tool);
  const items = query(tool, session, env);
  return items.length ? blockNotice(items, session, tool) : null;
}

export function runningDir(env = process.env) {
  return path.join(env.TMPDIR || "/tmp", "claude-dispatch-running");
}

export const flagPath = (session, env = process.env) => path.join(runningDir(env), `.handoff-${session}`);

// dispatch.sh refuses to start while this directory exists, so no dispatch can register after the zero check.
function acquireFlag(session, env) {
  const flag = flagPath(session, env);
  try {
    fs.mkdirSync(runningDir(env), { recursive: true });
    fs.mkdirSync(flag);
  } catch (error) {
    if (error.code === "EEXIST") return { ok: false, notice: `交接已開始或結果不明：${flag}；核對已記錄的 ID，勿重複啟動。沒有交接在跑？rmdir ${flag} 再重試。` };
    return { ok: false, notice: `交接已擋下：無法建立交接旗標 ${flag}（${error.message}）；未啟動接手 session。` };
  }
  return { ok: true, flag };
}

export function releaseFlag(flag) {
  try {
    fs.rmdirSync(flag);
  } catch {}
}

// The point of no return's guard: flag first, then the query, so a dispatch cannot slip in between.
// { ok: true, flag } (flag is null when the feature is off) or { ok: false, notice } with nothing left behind.
export function enterHandoff(session, env = process.env) {
  if (!dispatchGuardOn(env)) return { ok: true, flag: null };
  if (!session) return { ok: false, notice: dispatchBlock(session, env) };
  const got = acquireFlag(session, env);
  if (!got.ok) return got;
  const notice = dispatchBlock(session, env);
  if (notice) {
    releaseFlag(got.flag);
    return { ok: false, notice };
  }
  return { ok: true, flag: got.flag };
}

export const flagKeptNotice = (flag) => `交接旗標保留：${flag}；接手者已啟動或結果不明，核對已記錄的 ID，勿重複啟動。確認沒有交接在跑後再執行：rmdir '${flag.replaceAll("'", "'\\''")}'`;

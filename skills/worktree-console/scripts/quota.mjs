import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const QUOTA_TIGHT_PCT = 85;
const FRESH_MS = 15 * 60_000;

// The statusline's last reading of the Claude subscription ({at: epoch seconds, five_hour: pct, seven_day: pct}).
// Without one (another setup, or the file missing) there is no warning and nothing is paused.
export function quotaFile(env = process.env) {
  return env.WORKTREE_CONSOLE_RATE_LIMITS || env.DISPATCH_RATE_LIMITS_FILE || path.join(env.HOME || os.homedir(), ".cache", "acme-tools", "claude-rate-limits.json");
}

/** The 5-hour usage when it is at or over QUOTA_TIGHT_PCT and the reading is fresh; null otherwise. */
export function tightQuota(env = process.env, now = Date.now()) {
  let snap;
  try { snap = JSON.parse(fs.readFileSync(quotaFile(env), "utf8")); } catch { return null; }
  const at = Number(snap?.at) * 1000, five = snap?.five_hour;
  if (!Number.isFinite(at) || now - at > FRESH_MS || typeof five !== "number" || five < QUOTA_TIGHT_PCT) return null;
  return { fiveHour: Math.round(five), at };
}

export const quotaLine = (q) => `5 小時額度已用 ${q.fiveHour}%：暫停開新 worker`;
export const quotaRefusal = (q, flag) => `${quotaLine(q)}（狀態列 ${new Date(q.at).toTimeString().slice(0, 5)} 的讀數）。先問 Morgan；她說照開才加 ${flag}。`;

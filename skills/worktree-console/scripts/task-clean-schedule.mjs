import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyClean, mib, planOwnClean, planTaskClean } from "./task-clean.mjs";

const DAY = 24 * 60 * 60 * 1000;
export const CHECK_EVERY = DAY;
export const CLEAN_EVERY = 7 * DAY;

const stateFile = (env) => path.join(path.resolve(env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console")), "cleanup-state.json");

export function readCleanupState(env = process.env) {
  try {
    const value = JSON.parse(fs.readFileSync(stateFile(env), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function writeCleanupState(state, env) {
  const file = stateFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

/** Only an explicit command calls this; nothing else ever sets approved. */
export function approveCleanup({ env = process.env, now = Date.now() } = {}) {
  writeCleanupState({ ...readCleanupState(env), approved: true, approvedAt: new Date(now).toISOString() }, env);
}

function combined(task, env, now) {
  const parts = [...(task ? [planTaskClean({ dir: task, now })] : []), planOwnClean({ env, now })];
  return {
    candidates: parts.flatMap((p) => p.candidates),
    audit: parts.find((p) => p.audit)?.audit ?? null,
    files: parts.reduce((n, p) => n + p.files, 0),
    bytes: parts.reduce((n, p) => n + p.bytes, 0),
  };
}

/** Called by the watcher each round: a daily preview and, once approved, a weekly real clean. Returns the lines to print; never throws. */
export function cleanupTick({ task = null, env = process.env, now = Date.now() } = {}) {
  try {
    const state = readCleanupState(env);
    if (now - (state.lastCheckAt ?? 0) < CHECK_EVERY) return [];
    const plan = combined(task, env, now);
    const next = { ...state, lastCheckAt: now, lastPreview: { files: plan.files, bytes: plan.bytes, at: new Date(now).toISOString() } };
    let lines = [];
    if (!state.approved) {
      if (plan.files > 0) lines = [`清理預覽：${plan.files} 個檔、${mib(plan.bytes)}，說好才會開始自動清理（同意：console.mjs task-clean --approve；先看內容：console.mjs task-clean）`];
    } else if (now - (state.lastCleanAt ?? 0) >= CLEAN_EVERY) {
      next.lastCleanAt = now;
      if (plan.files > 0) {
        const result = applyClean(plan, { env, now });
        next.lastClean = { id: result.id, files: result.files, bytes: result.bytes };
        lines = [`[清理] 已清 ${result.files} 個檔、${mib(result.bytes)}，清單 ${result.id}（還原：console.mjs task-clean --restore ${result.id}）${result.failed.length ? `；${result.failed.length} 個沒搬成功` : ""}`];
      }
    }
    writeCleanupState(next, env);
    return lines;
  } catch { return []; }
}

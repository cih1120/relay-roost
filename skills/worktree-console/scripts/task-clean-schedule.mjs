import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyClean, applyTrashPrune, mib, planOwnClean, planTaskClean, planTrashPrune, PRUNE_DAYS } from "./task-clean.mjs";
import { holdFile } from "./task-store.mjs";
import { dataHome } from "./state-dirs.mjs";

const DAY = 24 * 60 * 60 * 1000;
export const CHECK_EVERY = DAY;
export const CLEAN_EVERY = 7 * DAY;

const stateFile = (env) => path.join(path.resolve(dataHome(env, os.homedir())), "cleanup-state.json");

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

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Holds the state lock; a holder verified alive is waited for `tries` times, anything else fails at once. */
function lockState(env, tries) {
  const file = `${stateFile(env)}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try { return holdFile(file); }
    catch (error) { if (!error.live || attempt >= tries) throw error; wait(250); }
  }
}

/** Only an explicit command calls this; nothing else ever sets approved. */
export function approveCleanup({ env = process.env, now = Date.now(), tries = 40, prune = false } = {}) {
  const release = lockState(env, tries);
  const at = new Date(now).toISOString();
  try { writeCleanupState({ ...readCleanupState(env), approved: true, approvedAt: at, ...(prune ? { pruneApproved: true, pruneApprovedAt: at } : {}) }, env); }
  finally { release(); }
}

function combined(task, env, now) {
  const parts = [...(task ? [planTaskClean({ dir: task, now, env })] : []), planOwnClean({ env, now })];
  return {
    candidates: parts.flatMap((p) => p.candidates),
    audit: parts.find((p) => p.audit)?.audit ?? null,
    files: parts.reduce((n, p) => n + p.files, 0),
    bytes: parts.reduce((n, p) => n + p.bytes, 0),
    trashPrune: planTrashPrune({ env, now }),
  };
}

/**
 * Called by the watcher each round: a daily preview and, once approved, a weekly real clean. Returns the lines to print; never throws.
 * The schedule is claimed under a lock before any planning, so two watchers never both clean and a failure waits for the next due day.
 */
export function cleanupTick({ task = null, env = process.env, now = Date.now(), fault = () => {} } = {}) {
  const due = (state) => now - (state.lastCheckAt ?? 0) >= CHECK_EVERY;
  let release;
  try {
    if (!due(readCleanupState(env))) return [];
    release = lockState(env, 1);
    const state = readCleanupState(env);
    if (!due(state)) return [];
    const cleanDue = !!state.approved && now - (state.lastCleanAt ?? 0) >= CLEAN_EVERY;
    writeCleanupState({ ...state, lastCheckAt: now, ...(cleanDue ? { lastCleanAt: now } : {}) }, env);
    fault("afterClaim");
    const plan = combined(task, env, now);
    // Moving to the Trash and deleting from it are two consents: the second is irreversible.
    const expiredAll = plan.trashPrune.batches.length;
    const expired = state.pruneApproved ? expiredAll : 0;
    const pruneAsk = expiredAll && !state.pruneApproved ? `；另有 ${expiredAll} 批超過 ${PRUNE_DAYS} 天的垃圾桶清理，要自動永久刪除須另外同意（console.mjs task-clean --approve --prune）` : "";
    const update = { lastPreview: { files: plan.files, bytes: plan.bytes, ...(expiredAll ? { expiredBatches: expiredAll } : {}), at: new Date(now).toISOString() } };
    let lines = [];
    if (!state.approved) {
      if (plan.files > 0 || expiredAll) lines = [`清理預覽：${plan.files} 個檔、${mib(plan.bytes)}，說好才會開始自動清理（同意：console.mjs task-clean --approve；先看內容：console.mjs task-clean）${pruneAsk}`];
    } else if (cleanDue && (plan.files > 0 || expired || pruneAsk)) {
      const parts = [];
      if (plan.files > 0) {
        const result = applyClean(plan, { env, now });
        update.lastClean = { id: result.id, files: result.files, bytes: result.bytes };
        parts.push(`[清理] 已清 ${result.files} 個檔、${mib(result.bytes)}，清單 ${result.id}（還原：console.mjs task-clean --restore ${result.id}）${result.failed.length ? `；${result.failed.length} 個沒搬成功` : ""}`);
      }
      if (expired) {
        const pruned = applyTrashPrune({ env, now });
        update.lastPrune = { batches: pruned.deleted.length, files: pruned.files, bytes: pruned.bytes };
        parts.push(`[清理] 已永久刪除 ${pruned.deleted.length} 批超過 ${PRUNE_DAYS} 天的垃圾桶清理（${pruned.files} 個檔、${mib(pruned.bytes)}）${pruned.failed.length ? `；${pruned.failed.length} 批沒刪成功` : ""}`);
      }
      if (pruneAsk) parts.push(`[清理] ${pruneAsk.slice(1)}`);
      lines = parts;
    }
    fault("beforeWrite");
    writeCleanupState({ ...readCleanupState(env), ...update }, env);
    return lines;
  } catch { return []; }
  finally { try { release?.(); } catch {} }
}

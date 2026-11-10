import { pendingInbox } from "./task-inbox.mjs";
import { pendingReports } from "./task-digest.mjs";
import { activeRun } from "./task-runs.mjs";
import { readTask } from "./task-store.mjs";

const QUIET = new Set(["done", "idle"]);

/**
 * Whether a timed-out watcher may stop instead of being re-armed: a bound fork task with no run in flight, no report
 * waiting for acceptance, nothing in its inbox and no session of its own still working or waiting. Quiet time alone
 * never decides, and anything unreadable keeps watching.
 */
export function nothingToWatch(task, rows, isSelf = () => false) {
  if (!task) return false;
  let state;
  try { state = readTask(task); } catch { return false; }
  if (!Array.isArray(state.runs) || state.runs.some(activeRun) || pendingReports(state).length || pendingInbox(task).length) return false;
  return !rows.some((row) => row.sessions.some((x) => x.agent && !x.archived && !isSelf(x) && !QUIET.has(x.status?.kind)));
}

import fs from "node:fs";
import path from "node:path";
import { pendingInbox } from "./task-inbox.mjs";
import { pendingReports } from "./task-digest.mjs";
import { activeRun } from "./task-runs.mjs";
import { readTask } from "./task-store.mjs";
import { ownerName } from "./owner-name.mjs";

const QUIET = new Set(["done", "idle"]);

// What a run's host pane looked like at a timeout: its agent session's state and when that state began. A pane with no
// agent (an external runner's build) or the commander's own pane (a run it dispatched elsewhere) says nothing about the
// run, so only its disappearance counts.
function hostSignature(run, rows, panes, selfHandle) {
  const pane = run.hostIds?.pane;
  if (!pane || !panes) return null;
  if (!panes.has(pane)) return "gone";
  if (pane === selfHandle) return null;
  const session = rows.flatMap((row) => row.sessions).find((x) => x.handle === pane && x.agent);
  return session ? `${session.status?.kind ?? "?"}@${session.agent.stateStartedAt ?? ""}` : null;
}

/**
 * Whether a timed-out watcher may stop instead of being re-armed: a bound fork task with no run moving, no report
 * waiting for the commander's acceptance, nothing in its inbox and no session of its own still working or waiting.
 * A run whose host pane is gone, or whose pane looked the same at two timeouts in a row, is not moving: it is listed
 * in `stalled` for the commander to abort or submit. Reports only the owner can accept are theirs to answer, not something
 * to watch. `panes` (live pane handles) and `previous` (signatures from the last timeout) are optional; without them
 * every active run counts as moving. Anything unreadable keeps watching and leaves the saved signatures alone.
 */
export function watchVerdict(task, rows, { isSelf = () => false, panes = null, previous = {}, selfHandle = null } = {}) {
  const keep = { idle: false, stalled: [], signatures: null };
  if (!task) return keep;
  let state;
  try { state = readTask(task); } catch { return keep; }
  if (!Array.isArray(state.runs)) return keep;
  const signatures = {};
  const stalled = [];
  let moving = false;
  for (const run of state.runs.filter(activeRun)) {
    const signature = hostSignature(run, rows, panes, selfHandle);
    if (signature) signatures[run.id] = signature;
    const why = signature === "gone" ? "執行分頁已不在" : signature && previous[run.id] === signature ? "執行分頁兩輪沒有變化" : null;
    if (why) stalled.push({ id: run.id, title: state.items.find((item) => item.id === run.itemId)?.title ?? run.itemId, why });
    else moving = true;
  }
  const reviewerOf = (report) => state.items.find((item) => item.id === report.itemId)?.review?.reviewer;
  const owner = ownerName();
  const forCommander = pendingReports(state).filter((report) => reviewerOf(report) !== owner);
  const busy = rows.some((row) => row.sessions.some((x) => x.agent && !x.archived && !isSelf(x) && !QUIET.has(x.status?.kind)));
  return { idle: !moving && !forCommander.length && !pendingInbox(task).length && !busy, stalled, signatures };
}

export const nothingToWatch = (task, rows, isSelf = () => false) => watchVerdict(task, rows, { isSelf }).idle;

/** The idle-stop line, with each stalled run and the commands that close it. */
export function idleStopText(stalled) {
  const head = "[watch] idle-stop：任務沒有在動的 run、等總指揮驗收的回報或收件匣訊息，也沒有在動的 session；不再監看，開線、派工或等回報時再掛";
  if (!stalled.length) return head;
  return [head, "這些 run 沒在動，這一輪用 task run abort --id <run> --reason <理由> 或 task run submit 收掉：",
    ...stalled.map((run) => `- ${run.title}（${run.id}）：${run.why}`)].join("\n");
}

// Signatures survive between watcher processes (each timeout ends one) in the scope's own state folder.
export function readSignatures(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) ?? {}; } catch { return {}; }
}
export function writeSignatures(file, signatures) {
  if (!signatures) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(signatures));
  } catch {}
}

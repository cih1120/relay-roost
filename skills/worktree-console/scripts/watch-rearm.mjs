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
 * Whether a timed-out watcher may stop instead of being re-armed: a bound fork task with no run moving, nothing in its
 * inbox and no session of its own still working or waiting. A report the commander has not handled is work to do now,
 * not something to watch: it is listed in `toAccept`. One with no reviewer would keep it re-arming all night.
 * A run whose host pane is gone, or whose pane looked the same at two timeouts in a row, is not moving: it is listed
 * in `stalled` for the commander to abort or submit. Reports only the owner can accept are not listed.
 * `panes` (live pane handles) and `previous` (signatures from the last timeout) are optional; without them
 * every active run counts as moving. Anything unreadable keeps watching and leaves the saved signatures alone.
 */
export function watchVerdict(task, rows, { isSelf = () => false, panes = null, previous = {}, selfHandle = null } = {}) {
  const keep = { idle: false, stalled: [], toAccept: [], signatures: null };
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
  const toAccept = pendingReports(state).filter((report) => reviewerOf(report) !== owner)
    .map((report) => ({ id: report.id, title: state.items.find((item) => item.id === report.itemId)?.title ?? report.itemId }));
  const busy = rows.some((row) => row.sessions.some((x) => x.agent && !x.archived && !isSelf(x) && !QUIET.has(x.status?.kind)));
  return { idle: !moving && !pendingInbox(task).length && !busy, stalled, toAccept, signatures };
}

export const nothingToWatch = (task, rows, isSelf = () => false) => watchVerdict(task, rows, { isSelf }).idle;

const LISTED = 5;

/** The idle-stop line, with the reports left to handle and each stalled run with the commands that close it. */
export function idleStopText(stalled, toAccept = []) {
  const head = "[watch] idle-stop：任務沒有在動的 run、session 或收件匣訊息；不再監看。先把沒記的事寫進帳本（帳本就是交接），開線或派工時再掛";
  const lines = [head];
  if (toAccept.length) {
    lines.push("這些回報還沒處理，這一輪驗收、重派或把 next 寫清楚：", ...toAccept.slice(0, LISTED).map((report) => `- ${report.title}（${report.id}）`));
    if (toAccept.length > LISTED) lines.push(`- 另外 ${toAccept.length - LISTED} 份，用 task status 看`);
  }
  if (stalled.length) {
    lines.push("這些 run 沒在動，這一輪用 task run abort --id <run> --reason <理由> 或 task run submit 收掉：",
      ...stalled.map((run) => `- ${run.title}（${run.id}）：${run.why}`));
  }
  return lines.join("\n");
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

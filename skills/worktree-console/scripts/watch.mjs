#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import {
  collect,
  decorate,
  formatBaseline,
  handoffEvents,
  handoffLines,
  mainCheckout,
  markHandoffReported,
  nameLines,
  needsYou,
  parseBaseline,
  readKeepalive,
  registerCollected,
  reportBlock,
  reportLines,
  snapshot,
  stopFields,
  writeKeepalive,
} from "./lib.mjs";
import { terminals } from "./terminals.mjs";
import { capAudit } from "./herdr.mjs";
import { handedOver, keepaliveStep, keepaliveUsage, sessionEntries } from "./keepalive.mjs";
import { sweepDisposable } from "./disposable.mjs";
import { loadFocus, modsActive } from "./focus.mjs";
import { answeredStops, commitLog, logEvent, registerConsole, sessionFor } from "./log.mjs";
import { gitScene } from "./git-scene.mjs";
import { acquireWatcher, checkMutation, scopeStatePath, taskIdentity } from "./commander-scope.mjs";
import { ackInbox, awayHold, claimInbox, inboxHold, messageText, pendingInbox } from "./task-inbox.mjs";
import { readPresence, sinceLabel } from "./presence.mjs";
import { cleanupTick } from "./task-clean-schedule.mjs";
import { idleStopText, readSignatures, watchVerdict, writeSignatures } from "./watch-rearm.mjs";
import { consoleHome } from "./lib.mjs";
import { unboundInTaskFolder } from "./task-home.mjs";
import { acquireCommanderActionLock } from "./commander-actions.mjs";

// The git scene goes with each stop.
const stopEvent = (row, x) => ({ ...stopFields(row, x), scene: gitScene(row.path, row.baseRef) });

const { values } = parseArgs({
  options: { baseline: { type: "string" }, takeover: { type: "boolean", default: false }, "takeover-global": { type: "boolean", default: false } },
});

const INTERVAL = Number(process.env.WATCH_INTERVAL_MS || 10_000);
const SCOPE_RETRY_INTERVAL = Number(process.env.WATCH_SCOPE_RETRY_MS || 200);
// Under the one-hour prompt cache, so a timeout wakes the console on a warm cache.
const TIMEOUT = Number(process.env.WATCH_TIMEOUT_MS || 50 * 60_000);

// Resolve the console session from the first snapshot before choosing its lock.
let scope = null;

let unreachable = null;

function poll() {
  try {
    // Scope must be confirmed before any snapshot is registered.
    return collect(null, { withStage: false, register: false });
  } catch (error) {
    if (error.unsupported) {
      console.log(`[watch] ${error.message}`);
      process.exit(1);
    }
    if (!error.terminal) throw error;
    unreachable = error.terminal;
    return null;
  }
}

let baseline = values.baseline !== undefined ? parseBaseline(values.baseline) : null;
const started = Date.now();
let first = true;

for (;;) {
  let data = poll();
  for (let retry = 0; data?.scope.reason && retry < 3; retry++) {
    await new Promise((resolve) => setTimeout(resolve, SCOPE_RETRY_INTERVAL));
    data = poll();
  }
  if (!data) {
    console.log(`[watch] ${unreachable}-unreachable`);
    process.exit(0);
  }
  if (data.scope.reason) {
    console.log(`[watch] 任務範圍無法確認：${data.scope.reason}`);
    process.exit(1);
  }
  if (scope && data.scope.key !== scope.key) {
    console.log(`[watch] 任務範圍已變更：${scope.key} → ${data.scope.key}，停止 watcher`);
    process.exit(1);
  }
  if (!scope) {
    scope = data.scope;
    const misplaced = unboundInTaskFolder(scope);
    if (misplaced) {
      console.log(`[watch] 拒絕啟動：${misplaced}`);
      process.exit(1);
    }
    if (scope.key === "global" && values.takeover && !values["takeover-global"]) {
      console.log("[watch] 拒絕接手：這個分頁沒有綁定任務，--takeover 只接手自己任務的 watcher。這個分頁是某個任務的總指揮就先 console.mjs task-bind <資料夾>；確定要接手全機中控台才用 --takeover-global（使用者明說才用）");
      process.exit(1);
    }
    const lock = acquireWatcher(consoleHome(), scope, { takeover: values.takeover || values["takeover-global"] });
    if (!lock.ok) {
      console.log(lock.running ? "[watch] already-running" : `[watch] ${lock.reason}`);
      process.exit(lock.running ? 0 : 1);
    }
    process.on("exit", lock.release);
    capAudit();
    process.on("SIGTERM", () => process.exit(0));
  }
  registerCollected(data);
  if (first) registerConsole({ handle: data.self.handle, paneKey: data.self.paneKey, repo: path.basename(mainCheckout(process.cwd())) });
  const start = first && values.baseline === undefined;
  commitLog(start ? { force: true, reason: "中控台啟動" } : {});
  first = false;
  const current = snapshot(data.rows);
  // The console's own pane is not a child to report on, even when it sits in a watched worktree.
  const isSelf = (x) => (data.self?.paneKey && x.paneKey === data.self.paneKey) || (data.self?.handle && x.handle === data.self.handle);
  // Worker reports wait in the task inbox and reach the commander here, only while its own pane is idle.
  const inboxTask = scope.task ? taskIdentity(scope.task) : null;
  const waiting = inboxTask ? pendingInbox(inboxTask) : [];
  const away = waiting.length > 0 && readPresence().away;
  const inbox = waiting.length > 0 && !awayHold(waiting, { away }) && !inboxHold(terminals(), data.self?.handle) ? claimInbox(inboxTask) : [];
  if (inbox.length > 0) {
    if (away) console.log(`[離座彙整] ${inbox.length} 則，最早 ${sinceLabel(inbox[0].message.createdAt)}；一次處理完再掛回 watcher`);
    for (const { message } of inbox) console.log(`[收件匣] ${messageText(message)}`);
    console.log(`baseline: ${formatBaseline(current)}`);
    await new Promise((resolve) => process.stdout.write("", resolve));
    ackInbox(inboxTask, inbox);
    process.exit(0);
  }
  const cleanup = cleanupTick({ task: scope.task });
  if (cleanup.length > 0) {
    for (const line of cleanup) console.log(line);
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  const handoffs = handoffLines(data.rows, handoffEvents(scope));
  if (handoffs.length > 0) {
    const eventLock = acquireCommanderActionLock(scope);
    if (!eventLock.ok) {
      await new Promise((resolve) => setTimeout(resolve, INTERVAL));
      continue;
    }
    try {
    let kept = readKeepalive(scope);
    for (const { ev, line, row } of handoffs) {
      console.log(line);
      markHandoffReported(ev);
      if (ev.cache) kept = handedOver(kept, ev);
      const ok = ev.status !== "failed";
      logEvent("handoff", {
        repo: row?.repo ?? null,
        ticket: row?.label ?? null,
        kind: ev.cache ? "cache" : ev.percent == null ? "manual" : "auto",
        ok,
        reason: ok ? null : ev.step ?? "未知步驟",
        oldHandle: ev.oldHandle ?? null,
        newHandle: ev.newHandle ?? null,
        oldSessionId: path.basename(ev.file ?? "", ".json") || sessionFor(ev.oldHandle),
        newSessionId: sessionFor(ev.newHandle),
      });
    }
    writeKeepalive(kept, scope);
    } finally { eventLock.release(); }
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  const unremoved = sweepDisposable(data.terminals);
  if (unremoved.length > 0) {
    for (const line of unremoved) console.log(line);
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  const deliveryLock = acquireCommanderActionLock(scope);
  const canDeliver = !deliveryLock || deliveryLock.ok;
  const kept = canDeliver ? keepaliveStep(data.rows, readKeepalive(scope), Date.now(), { scope }) : { state: readKeepalive(scope), actions: [], lines: [] };
  try {
  for (const { type, row, session, tag, text, tokens } of kept.actions) {
    const decision = checkMutation(terminals(), { handle: session.handle }, { sessionId: session.agent?.sessionId });
    if (!decision.ok) {
      delete kept.state[session.paneKey];
      console.log(decision.reason);
      continue;
    }
    const fields = { repo: row.repo, ticket: tag, handle: session.handle, paneKey: session.paneKey };
    if (type === "kept") {
      logEvent("keepalive", { ...fields, step: "kept", usage: keepaliveUsage(sessionEntries(row, session)) });
      continue;
    }
    if (type === "handoff") writeKeepalive(kept.state, scope);
    const sent = session.handle ? terminals().send(session.handle, text, { enter: true }) : { ok: false, code: "no-handle" };
    logEvent("keepalive", { ...fields, step: type === "handoff" ? "handoff" : "sent", tokens: tokens ?? null, ok: sent.ok, reason: sent.ok ? null : sent.code ?? "unknown" });
    if (!sent.ok && type === "handoff") kept.state[session.paneKey] = { ...kept.state[session.paneKey], phase: "expired", authority: null };
  }
  if (canDeliver) writeKeepalive(kept.state, scope);
  } finally {
    if (deliveryLock?.ok) deliveryLock.release();
  }
  if (kept.lines.length > 0) {
    for (const line of kept.lines) console.log(line);
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  const answered = answeredStops();
  for (const row of data.rows) {
    for (const x of row.sessions) {
      const prev = x.handle ? answered.get(x.handle) : null;
      if (!prev || !x.agent || isSelf(x) || !needsYou(x.status.kind) || (baseline && baseline.get(x.paneKey) !== x.status.kind)) continue;
      const fields = stopFields(row, x);
      if (fields.status !== prev.status || fields.question !== prev.question) logEvent("stop", stopEvent(row, x));
    }
  }
  const focused = modsActive(loadFocus(scope));
  if (baseline) {
    const changed = [];
    for (const row of data.rows) {
      for (const x of row.sessions) {
        if (x.agent && !x.archived && !isSelf(x) && needsYou(x.status.kind) && baseline.get(x.paneKey) !== x.status.kind) changed.push({ row, x });
      }
    }
    for (const { row, x } of changed) logEvent("stop", stopEvent(row, x));
    if (changed.length > 0 && !focused) {
      decorate(data, { withStage: true, withTitles: true });
      const fresh = new Set(changed.map(({ x }) => x));
      const unanswered = data.rows.flatMap((row) =>
        row.sessions.filter((x) => x.agent && !x.archived && !isSelf(x) && !fresh.has(x) && ["waiting", "permission"].includes(x.status.kind)).map((x) => ({ row, x })),
      );
      const reports = [
        ...changed.map(({ row, x }) => reportLines(row, x.status, x)),
        ...unanswered.map(({ row, x }) => reportLines(row, x.status, x, { again: true })),
      ];
      const names = nameLines(data.rows);
      console.log([...reportBlock(reports, data.rows), ...(names.length > 0 ? ["", ...names] : [])].join("\n"));
      console.log(`baseline: ${formatBaseline(current)}`);
      process.exit(0);
    }
  }
  baseline = current;
  if (Date.now() - started >= TIMEOUT) {
    const signaturesFile = scopeStatePath(consoleHome(), "watch-runs.json", scope);
    const verdict = watchVerdict(inboxTask, data.rows, { isSelf, panes: new Set(data.terminals.map((t) => t.handle)), previous: readSignatures(signaturesFile), selfHandle: data.self?.handle ?? null });
    writeSignatures(signaturesFile, verdict.signatures);
    console.log(verdict.idle ? idleStopText(verdict.stalled, verdict.toAccept) : "[watch] timeout");
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, INTERVAL));
}

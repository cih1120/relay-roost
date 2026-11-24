import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { atomicWrite, taskPath, withTaskLock, readTask, fail } from "./task-store.mjs";
import { generateTaskViews } from "./task-generated.mjs";
import { sameIdentity } from "./task-claims.mjs";
import { validateTaskState } from "./task-schema.mjs";

// `run start` without --next writes this onto the leaf; task-view treats it as a placeholder, not as a stated next action.
export const RUN_START_NEXT = "等待 run 交付結果";
export const activeRun = (run) => ["running", "unknown", "interrupted"].includes(run.status);
const belongsToOwner = (run, owner) => !run.owner || sameIdentity(run.owner, owner);
const handlesPane = (handles, pane) => handles instanceof Set ? handles.has(pane) : Array.isArray(handles) && handles.includes(pane);

export function runLiveness(run, state, { liveHandles } = {}) {
  if (run.status === "running") return { state: "running", word: "外派中", lastSeenAt: null };
  if (run.status === "interrupted") return { state: "interrupted", word: "中斷", lastSeenAt: null };
  if (["completed", "aborted"].includes(run.status)) return { state: "done", word: "完成", lastSeenAt: null };
  if (run.status !== "unknown") return { state: "missing", word: "查不到", lastSeenAt: null };

  // The executor's own writes after the run was last judged show it alive; an owner running its own work proves nothing about the run.
  const since = Date.parse(run.observedAt ?? run.startedAt);
  // Every CLI write is signed local:task-cli, so that identity (or an owner running its own work) proves nothing about the run.
  const anonymous = sameIdentity(run.executor, { host: "local", id: "task-cli" }) || (run.owner && sameIdentity(run.owner, run.executor));
  const executorEvents = anonymous ? [] : (state.events ?? []).filter((event) => sameIdentity(event.actor, run.executor)
    && Number.isFinite(since) && Date.parse(event.occurredAt) >= since);
  // A launch reserved for a run that never had a runner (`run launch` before the guard existed) says nothing about the run.
  if ((!run.launch && run.launchPhase) || executorEvents.length) {
    const last = executorEvents.reduce((latest, event) => !latest || Date.parse(event.occurredAt) > Date.parse(latest.occurredAt) ? event : latest, null);
    return { state: "running", word: "外派中", lastSeenAt: last ? Date.parse(last.occurredAt) : null };
  }
  if (liveHandles !== undefined && run.hostIds?.pane && !handlesPane(liveHandles, run.hostIds.pane)) {
    return { state: "gone", word: "分頁不在了", lastSeenAt: null };
  }
  return { state: "missing", word: "查不到", lastSeenAt: null };
}

export function runAlerts(state, { liveHandles } = {}) {
  return state.runs.filter((run) => run.status === "interrupted"
    || (run.status === "unknown" && ["gone", "missing"].includes(runLiveness(run, state, { liveHandles }).state))).map((run) => ({
    id: run.id, itemId: run.itemId, title: state.items.find((item) => item.id === run.itemId)?.title ?? run.id,
    status: run.status, nextAction: run.nextAction, owner: run.owner, hostIds: run.hostIds,
  }));
}

// Host observations are collected outside the transaction; exact run/session identities are rechecked inside.
export async function protectOwnerRuns(root, owner, host) {
  const runs = withTaskLock(root, (state) => state.runs.filter((run) => run.mode === "session-bound" && activeRun(run) && belongsToOwner(run, owner)));
  const observations = await Promise.all(runs.map(async (run) => {
    if (!run.owner) return { run, status: "unknown" };
    try { return { run, status: await host.inspectRun(run) }; }
    catch { return { run, status: "unknown" }; }
  }));
  const result = withTaskLock(root, (state, commit) => {
    const updates = [];
    const retained = [];
    const observedById = new Map(observations.map((entry) => [entry.run.id, entry]));
    for (const current of state.runs.filter((run) => run.mode === "session-bound" && activeRun(run) && belongsToOwner(run, owner))) {
      const observation = observedById.get(current.id);
      const status = observation && JSON.stringify(current.hostIds) === JSON.stringify(observation.run.hostIds) ? observation.status : "unknown";
      const run = current;
      const nextStatus = status === "dead" ? "interrupted" : status === "live" ? "running" : "unknown";
      if (nextStatus !== "interrupted") retained.push(run.id);
      const nextAction = nextStatus === "interrupted" ? "核對日誌並重開工作" : nextStatus === "unknown" ? "看外派分頁還在不在" : "等待原工作交付";
      if (current.status !== nextStatus || current.nextAction !== nextAction) updates.push({ id: run.id, status: nextStatus, nextAction });
    }
    if (updates.length) commit({ validate: validateTaskState, commandId: `run-protection:${state.revision}:${createHash("sha256").update(JSON.stringify(updates)).digest("hex")}`,
      expectedRevision: state.revision, actor: owner, requestHash: JSON.stringify(updates), generate: (next) => generateTaskViews(root, next),
      apply(next, now) {
        for (const update of updates) {
          const run = next.runs.find((entry) => entry.id === update.id);
          const changed = run.status !== update.status;
          Object.assign(run, update, { observedAt: now });
          if (changed && ["interrupted", "unknown"].includes(run.status)) run.pendingNotice = { runId: run.id, status: run.status, nextAction: run.nextAction };
          if (!["interrupted", "unknown"].includes(run.status)) delete run.pendingNotice;
        }
        return { retained };
      } });
    const notices = (updates.length ? readTask(root) : state).runs
      .filter((run) => run.mode === "session-bound" && belongsToOwner(run, owner) && ["interrupted", "unknown"].includes(run.status) && run.pendingNotice)
      .map((run) => run.pendingNotice);
    return { keepPane: retained.length > 0, retained, notices, reason: retained.length ? "原 pane 仍持有未收回工作" : null };
  });
  // The committed alert remains visible even when the immediate host notification fails.
  const notificationErrors = [];
  for (const notice of result.notices) {
    try {
      const current = withTaskLock(root, (state) => {
        const run = state.runs.find((entry) => entry.id === notice.runId);
        return run && ["interrupted", "unknown"].includes(run.status) && belongsToOwner(run, owner)
          && JSON.stringify(run.pendingNotice) === JSON.stringify(notice);
      });
      if (!current) continue;
      await host.notify(notice);
      withTaskLock(root, (state, commit) => {
        const run = state.runs.find((entry) => entry.id === notice.runId);
        if (JSON.stringify(run?.pendingNotice) !== JSON.stringify(notice)) return;
        commit({ validate: validateTaskState, commandId: `run-notice:${notice.runId}:${state.revision}`, expectedRevision: state.revision,
          actor: owner, requestHash: JSON.stringify(notice), apply(next) {
            delete next.runs.find((entry) => entry.id === notice.runId).pendingNotice;
            return {};
          } });
      });
    }
    catch (error) { notificationErrors.push(error.message); }
  }
  return { ...result, notificationErrors };
}

// A request already marked launching is never launched again, including after a process crash.
export async function launchTaskRun(root, runId, host) {
  const reservation = withTaskLock(root, (state, commit) => {
    const run = state.runs.find((entry) => entry.id === runId);
    if (!run) fail("NOT_FOUND", "找不到 run");
    if (!activeRun(run)) fail("RUN_FINISHED", "run 已提交結果");
    if (!run.launch && !run.launchPhase) fail("LAUNCH_REQUIRED", "這個外派開始時沒有帶 runner 指令，不需要 run launch；worker 交件用 run submit。狀態沒有改。");
    const request = JSON.parse(fs.readFileSync(taskPath(root, `runs/${run.id}/request.json`), "utf8"));
    if (request.id !== run.id || request.attemptId !== run.attemptId || !sameIdentity(request.owner, run.owner)) fail("REQUEST_MISMATCH", "run 請求身分不符");
    if (run.launchPhase) return { run, launch: false };
    const result = commit({ validate: validateTaskState, commandId: `run:${run.id}:launch`, expectedRevision: state.revision, actor: run.executor,
      requestHash: run.id, generate: (next) => generateTaskViews(root, next), apply(next) {
        const row = next.runs.find((entry) => entry.id === run.id); row.launchPhase = "launching";
        return { run: row, launch: true };
      } });
    return result.result;
  });
  let receipt;
  try { receipt = await (reservation.launch ? host.launch(reservation.run) : host.inspect(reservation.run)); }
  catch { receipt = null; }
  return withTaskLock(root, (state, commit) => {
    const run = state.runs.find((entry) => entry.id === runId);
    if (!activeRun(run)) return run;
    return commit({ validate: validateTaskState, commandId: `run:${run.id}:receipt:${state.revision}`, expectedRevision: state.revision, actor: run.executor,
      requestHash: JSON.stringify(receipt), generate: (next) => generateTaskViews(root, next), apply(next) {
        const row = next.runs.find((entry) => entry.id === run.id);
        const verified = receipt?.verified === true && (row.mode !== "independent" || receipt.externalRunner === true);
        const live = verified && (reservation.launch || receipt.status === "live");
        row.launchPhase = verified ? "launched" : "unknown";
        row.status = live ? "running" : row.status === "interrupted" || receipt?.status === "dead" ? "interrupted" : "unknown";
        row.nextAction = live ? "等待原工作交付" : row.status === "interrupted" ? "核對日誌並重開工作" : "看外派分頁還在不在";
        if (live) delete row.pendingNotice;
        if (receipt?.hostIds) row.hostIds = { ...row.hostIds, ...receipt.hostIds };
        atomicWrite(taskPath(root, `runs/${row.id}/receipt.json`, true), JSON.stringify({ runId: row.id, receipt: receipt ?? null }) + "\n");
        return row;
      } }).result;
  });
}

export function inspectLocalRun(run, snapshot) {
  const ids = run.hostIds;
  if (!ids?.pane || !ids.session || !ids.socket || ids.scope === undefined) return "unknown";
  if (ids.socket !== (process.env.HERDR_SOCKET_PATH ?? "") || ids.scope !== (process.env.HERDR_SESSION ?? "")) return "unknown";
  if (!snapshot) return "unknown";
  const pane = snapshot.panes?.find((entry) => entry.pane_id === ids.pane);
  const agent = snapshot.agents?.find((entry) => entry.pane_id === ids.pane);
  if (!ids.pid || !ids.processStart) return "unknown";
  const observed = spawnSync("ps", ["-p", String(ids.pid), "-o", "lstart=", "-o", "stat="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } });
  if (observed.error) return "unknown";
  if (observed.status !== 0) return observed.stderr.trim() ? "unknown" : "dead";
  const match = /^(.*?)\s+(\S+)$/.exec(observed.stdout.trim());
  if (!match) return "unknown";
  if (match[2].startsWith("Z") || match[1] !== ids.processStart) return "dead";
  return pane && (run.mode === "independent" || agent?.agent_session?.value === ids.session) ? "live" : "unknown";
}

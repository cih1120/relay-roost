// Detached from the source pane: closing that pane must not kill the protection observer.
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { readTask, withTaskLock, atomicWrite } from "./task-store.mjs";
import { closeTaskSource } from "./task-handoff.mjs";
import { inspectLocalRun } from "./task-runs.mjs";
import { runHerdr } from "./herdr.mjs";
import { checkMutation, readCommanderScope, normalize } from "./commander-scope.mjs";
import { validateTaskState } from "./task-schema.mjs";
import { dispatchBlock, dispatchGuardOn, flagPath, releaseFlag } from "../../../hooks/handoff-dispatch.mjs";

const [root, claimId, eventFile] = process.argv.slice(2);
const stamp = (pid) => {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "lstart=", "-o", "stat="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } });
  if (result.error || result.status > 1) throw new Error("無法核實來源保護程序");
  const match = /^(.*?)\s+(\S+)$/.exec(result.stdout.trim());
  return result.status === 0 && match && !match[2].startsWith("Z") ? match[1] : null;
};
const identity = { pid: process.pid, stamp: stamp(process.pid) };
const reservation = withTaskLock(root, (state, commit) => {
  const claim = state.claims.find((entry) => entry.id === claimId);
  if (!claim || claim.phase !== "confirmed") throw new Error("接手未確認，不可執行來源保護");
  if (claim.sourceWorker && stamp(claim.sourceWorker.pid) === claim.sourceWorker.stamp) return false;
  commit({ validate: validateTaskState, commandId: `source-worker:${claimId}:${state.revision}`, expectedRevision: state.revision,
    actor: claim.successor, requestHash: JSON.stringify(identity), apply(next) {
      next.claims.find((entry) => entry.id === claimId).sourceWorker = identity;
      return {};
    } });
  return true;
});
if (!reservation) process.exit(1);
const claim = readTask(root).claims.find((entry) => entry.id === claimId);
const ids = claim.hostIds;
// A worker source is never bound to the task; the commander scope that delegated its handoff authorizes both ends.
const delegated = claim.role.startsWith("worker:") ? ids.actor ?? null : undefined;
if (ids.socket !== (process.env.HERDR_SOCKET_PATH ?? "") || ids.scope !== (process.env.HERDR_SESSION ?? "")) throw new Error("交棒宿主範圍已變更");
const snapshot = () => {
  const result = runHerdr(["api", "snapshot"]);
  if (!result.ok || !result.result?.snapshot) throw new Error("無法重新讀取宿主");
  return result.result.snapshot;
};
const manager = {
  selfHandle: () => ids.pane,
  snapshot() {
    const snap = snapshot();
    return { ps: [], terminals: snap.panes.map((pane) => {
      const agent = snap.agents?.find((entry) => entry.pane_id === pane.pane_id);
      const [tabId, leafId] = pane.pane_id.split(":");
      return { handle: pane.pane_id, tabId, leafId, cwd: pane.foreground_cwd || pane.cwd,
        agentAlive: agent?.agent_session?.kind === "id", sessionId: agent?.agent_session?.value };
    }) };
  },
};
const protection = await closeTaskSource({ root, owner: claim.owner, claim }, {
  inspectRun(run) { return inspectLocalRun(run, snapshot()); },
  notify(notice) {
    if (delegated === null) throw new Error("工作線交棒缺少委任範圍");
    const actor = delegated ?? { selfHandle: ids.successorPane, sessionId: claim.successor.id };
    const scope = readCommanderScope(actor);
    if (delegated ? normalize(scope.task) !== normalize(root) : scope.task && normalize(scope.task) !== normalize(root)) throw new Error("接手 pane 已綁定其他任務");
    const allowed = checkMutation(manager, { handle: ids.successorPane }, { sessionId: claim.successor.id }, actor);
    if (!allowed.ok) throw new Error(allowed.reason);
    const sent = runHerdr(["agent", "prompt", ids.successorPane,
      `工作 ${notice.runId}｜${notice.status === "interrupted" ? "執行中斷" : "執行狀態未確認"}\n下一步：${notice.nextAction}`]);
    if (!sent.ok) throw new Error(sent.error?.message ?? "通知接手端失敗");
  },
  close() {
    // A replay after a successful close only resumes observation, never closes a replacement session.
    if (!snapshot().panes.some((pane) => pane.pane_id === ids.pane)) return;
    if (delegated === null) throw new Error("工作線交棒缺少委任範圍");
    const actor = delegated ?? { selfHandle: ids.pane, sessionId: claim.owner.id };
    const scope = readCommanderScope(actor);
    if (normalize(scope.task) !== normalize(root)) throw new Error("來源 pane 已解除綁定或改綁其他任務");
    const allowed = checkMutation(manager, { handle: ids.pane }, { sessionId: claim.owner.id }, actor);
    if (!allowed.ok) throw new Error(allowed.reason);
    const flag = dispatchGuardOn() ? flagPath(claim.owner.id) : null;
    if (flag) fs.mkdirSync(flag, { recursive: true });
    const blocked = dispatchBlock(claim.owner.id);
    if (blocked) return { keepPane: true, dispatchBlocked: true, reason: blocked };
    const closed = runHerdr(["pane", "close", ids.pane]);
    if (!closed.ok) throw new Error(closed.error?.message ?? "關閉來源 pane 失敗");
    if (flag) releaseFlag(flag);
  },
});
if (eventFile) {
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(eventFile, "utf8")); } catch {}
  atomicWrite(eventFile, JSON.stringify({ ...previous, status: "done", claimId, oldPaneKept: protection.keepPane,
    keepReason: protection.reason, retainedRuns: protection.retained, notificationErrors: protection.notificationErrors }, null, 2) + "\n");
}

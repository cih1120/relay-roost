import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readTask, withTaskLock, fail } from "./task-store.mjs";
import { reserveCommanderHandoff, recordHandoff, acceptHandoff, sameIdentity } from "./task-claims.mjs";
import { currentCommander, herdrKey, normalize, readCommanderScope, taskIdentity } from "./commander-scope.mjs";
import { protectOwnerRuns } from "./task-runs.mjs";
import { validateTaskState } from "./task-schema.mjs";

export const handoffPayloadHash = (value) => createHash("sha256").update(value).digest("hex");

function herdrSnapshot() {
  const res = spawnSync(process.env.HERDR_BIN || "herdr", ["api", "snapshot"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try { return res.status === 0 ? JSON.parse(res.stdout).result?.snapshot ?? null : null; } catch { return null; }
}

// A commander that took over outside the mod (doc relay, manual session, resume) is not the recorded successor.
// It may continue the chain only when proven current; the host snapshot must come from the server the claim names.
function provenCommander(root, owner, hostIds = {}) {
  if (owner.host !== "herdr" || hostIds.socket !== (process.env.HERDR_SOCKET_PATH ?? "") || hostIds.scope !== (process.env.HERDR_SESSION ?? "")) return false;
  return currentCommander(root, { pane: hostIds.pane, session: owner.id, socket: hostIds.socket, scope: hostIds.scope }, herdrSnapshot());
}

const WORKER = "worker:";

// A worker's line comes from the launcher's latest receipt for that line, matched on session, pane and herdr scope,
// or from the line's own chain naming it as the confirmed successor. Note text never names a line.
function workerLine(root, owner, { pane, socket = "", scope = "" } = {}) {
  const registry = readCommanderScope({ selfHandle: pane, sessionId: owner.id, socketPath: socket, socketSession: scope });
  if (registry.reason) return null;
  const key = herdrKey([normalize(socket), scope, ""]);
  const receipt = registry.receipts.find((r) => r.host === "herdr" && r.session === owner.id && r.handle === pane && r.scope === key
    && taskIdentity(r.task) === taskIdentity(normalize(root)));
  if (receipt) return receipt.line;
  const claims = readTask(root).claims;
  const latest = claims.find((claim) => claim.role.startsWith(WORKER) && claim.phase === "confirmed" && sameIdentity(claim.successor, owner)
    && claim.hostIds.successorPane === pane && claim.hostIds.socket === socket && claim.hostIds.scope === scope
    && !claims.some((other) => other.role === claim.role && other.generation > claim.generation));
  return latest ? latest.role.slice(WORKER.length) : null;
}

// Which chain a source hands off on. The line wins over a binding, so a worker bound by hand never takes the commander chain;
// a scope delegated to the source (the watcher's cache handoff, the console's interview handoff) proves neither.
export function handoffRole(root, owner, hostIds) {
  if (owner.host !== "herdr") return "commander";
  const line = workerLine(root, owner, hostIds);
  if (line) return `${WORKER}${line}`;
  // Only this exact pane and session bound to the task; a stale entry left on a reused pane names someone else.
  const registry = readCommanderScope({ selfHandle: hostIds.pane, sessionId: owner.id, socketPath: hostIds.socket, socketSession: hostIds.scope ?? "" });
  return !registry.reason && registry.entries.some((r) => r.handle === hostIds.pane && r.session_id === owner.id
    && r.scope.socket_path === normalize(hostIds.socket) && r.scope.session === (hostIds.scope ?? "")
    && taskIdentity(r.task) === taskIdentity(normalize(root))) ? "commander" : null;
}

// Legacy task folders and non-task sessions keep their existing host flow.
export function beginTaskHandoff(root, owner, requestId, hostIds, role = "commander") {
  if (!root || !fs.existsSync(path.join(root, "task-state.json"))) return null;
  const request = { owner, role, requestId, hostIds, reason: "接續任務" };
  const result = reserveCommanderHandoff(root, request, (previous) =>
    owner.host !== "herdr" ? sameIdentity(previous.successor, owner)
      : role === "commander" ? provenCommander(root, owner, hostIds)
      : role === `${WORKER}${workerLine(root, owner, hostIds)}`);
  return { root, owner, ...result };
}

// For a source the caller did not prove to be the commander. A worker's claim keeps the delegating `actor`
// (a readCommanderScope identity), the authority the source worker later closes and notifies under.
export function beginSourceHandoff(root, owner, requestId, hostIds, actor) {
  if (!root || !fs.existsSync(path.join(root, "task-state.json"))) return null;
  const role = handoffRole(root, owner, hostIds);
  if (!role) fail("CLAIM_ROLE", "無法確認交棒來源是本任務總指揮或哪條工作線（沒有本任務綁定、對得上的工作線回條或該線交棒紀錄），未認領、未另開分頁");
  if (role === "commander") return beginTaskHandoff(root, owner, requestId, hostIds, role);
  if (!actor) fail("CLAIM_ROLE", "工作線交棒缺少委任的總指揮範圍，未認領、未另開分頁");
  return beginTaskHandoff(root, owner, requestId, { ...hostIds, actor }, role);
}

export function recordTaskPane(context, pane) {
  if (!context) return;
  context.claim = recordHandoff(context.root, context.claim.id, context.owner, { phase: "unknown", hostIds: { successorPane: pane } });
}
export function markTaskHandoffUnknown(context) {
  if (!context) return;
  context.claim = recordHandoff(context.root, context.claim.id, context.owner, { phase: "unknown" });
}

// The host label is part of the durable request, so a lost create reply can be correlated.
export function inspectTaskHandoff(context, snapshot) {
  if (!context || !snapshot) return null;
  const ids = context.claim.hostIds;
  if (ids.socket !== (process.env.HERDR_SOCKET_PATH ?? "") || ids.scope !== (process.env.HERDR_SESSION ?? "")) return null;
  const matches = (snapshot.panes ?? []).filter((pane) => ids.successorPane
    ? pane.pane_id === ids.successorPane
    : (pane.label ?? snapshot.tabs?.find((tab) => tab.tab_id === pane.tab_id)?.label) === ids.launchLabel);
  if (matches.length !== 1) return null;
  const pane = matches[0].pane_id;
  if (!ids.successorPane) recordTaskPane(context, pane);
  const agent = snapshot.agents?.find((entry) => entry.pane_id === pane);
  const session = agent?.agent_session?.kind === "id" ? agent.agent_session.value : null;
  if (!session) return { pane, successor: null };
  const successor = { host: context.owner.host, id: session };
  context.claim = recordHandoff(context.root, context.claim.id, context.owner, { phase: "launched", successor });
  return { pane, successor };
}

export function confirmTaskHandoff(context, successor) {
  if (!context) return;
  context.claim = recordHandoff(context.root, context.claim.id, context.owner, { phase: "launched", successor });
  context.claim = acceptHandoff(context.root, context.claim.id, successor);
}

function saveSourceProtection(context, protection, phase) {
  return withTaskLock(context.root, (state, commit) => {
    const claim = state.claims.find((entry) => entry.id === context.claim.id);
    if (!claim || !sameIdentity(claim.owner, context.owner)) fail("OWNER_MISMATCH", "交棒來源身分不符");
    return commit({ validate: validateTaskState, commandId: `source-protection:${claim.id}:${state.revision}`, expectedRevision: state.revision,
      actor: context.owner, requestHash: JSON.stringify({ protection, phase }), apply(next, now) {
        const row = next.claims.find((entry) => entry.id === claim.id);
        row.sourceProtection = { phase, ...protection, observedAt: now };
        return row.sourceProtection;
      } }).result;
  });
}

export async function closeTaskSource(context, host) {
  if (!context) { await host.close(); return { keepPane: false }; }
  if (host.external) {
    const worker = spawn(process.execPath, [fileURLToPath(new URL("./task-source-worker.mjs", import.meta.url)),
      context.root, context.claim.id, host.eventFile ?? ""], { detached: true, stdio: "ignore" });
    await new Promise((resolve, reject) => {
      worker.once("error", reject);
      worker.once("exit", (code) => code === 0 ? resolve() : reject(new Error("來源工作保護未完成，請重查原交棒")));
    });
    return readTask(context.root).claims.find((entry) => entry.id === context.claim.id).sourceProtection;
  }
  const saved = readTask(context.root).claims.find((entry) => entry.id === context.claim.id)?.sourceProtection;
  if (saved?.phase === "completed") return saved;
  const protection = await protectOwnerRuns(context.root, context.owner, host);
  if (protection.notificationErrors.length) return saveSourceProtection(context, protection, "notifying");
  if (protection.keepPane) return saveSourceProtection(context, protection, "retained");
  const claim = readTask(context.root).claims.find((entry) => entry.id === context.claim.id);
  if (claim?.phase !== "confirmed" || !sameIdentity(claim.owner, context.owner)) fail("CLAIM_UNCONFIRMED", "接手未確認，不可關閉來源 pane");
  saveSourceProtection(context, protection, "closing");
  const closed = await host.close();
  if (closed?.keepPane) return saveSourceProtection(context, { ...protection, ...closed }, "retained");
  // Reinspect after relay as well: a host close may have killed a child not seen as live.
  const after = await protectOwnerRuns(context.root, context.owner, host);
  return saveSourceProtection(context, {
    ...after, keepPane: false,
    notices: [...protection.notices, ...after.notices],
    notificationErrors: [...protection.notificationErrors, ...after.notificationErrors],
  }, after.notificationErrors.length ? "notifying" : "completed");
}

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readTask, withTaskLock, fail } from "./task-store.mjs";
import { prepareHandoff, adoptHandoff, recordHandoff, acceptHandoff, sameIdentity } from "./task-claims.mjs";
import { currentCommander } from "./commander-scope.mjs";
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

// Legacy task folders and non-task sessions keep their existing host flow.
export function beginTaskHandoff(root, owner, requestId, hostIds, role = "commander") {
  if (!root || !fs.existsSync(path.join(root, "task-state.json"))) return null;
  const state = readTask(root);
  const previous = state.claims.filter((claim) => claim.role === role).sort((a, b) => b.generation - a.generation)[0];
  const relay = previous?.phase === "confirmed" && sameIdentity(previous.successor, owner);
  const adopt = !relay && previous?.phase === "confirmed" && !sameIdentity(previous.owner, owner) && provenCommander(root, owner, hostIds);
  const request = { owner, role, sourceGeneration: relay || adopt ? previous.generation + 1 : previous?.generation ?? 0, requestId, hostIds, reason: "接續任務" };
  const result = adopt ? adoptHandoff(root, request) : prepareHandoff(root, request);
  return { root, owner, ...result };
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
  await host.close();
  // Reinspect after relay as well: a host close may have killed a child not seen as live.
  const after = await protectOwnerRuns(context.root, context.owner, host);
  return saveSourceProtection(context, {
    ...after, keepPane: false,
    notices: [...protection.notices, ...after.notices],
    notificationErrors: [...protection.notificationErrors, ...after.notificationErrors],
  }, after.notificationErrors.length ? "notifying" : "completed");
}

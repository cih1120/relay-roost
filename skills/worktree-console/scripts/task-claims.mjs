import { createHash } from "node:crypto";
import { withTaskLock, fail } from "./task-store.mjs";
import { generateTaskViews } from "./task-generated.mjs";
import { validateTaskState } from "./task-schema.mjs";

export const sameIdentity = (a, b) => !!a && !!b && a.host === b.host && a.id === b.id;
export const claimKey = (taskId, role, generation) => createHash("sha256").update(JSON.stringify([taskId, role, generation])).digest("hex");

// Result submission is executor-owned, not commander-owned.
export function checkQueueOwner(state, actor) {
  if (state.claims.some((claim) => claim.phase === "confirmed" && sameIdentity(claim.owner, actor))) {
    fail("OWNER_RETIRED", "已交棒的 owner 不可再改隊列");
  }
}

function mutate(root, actor, action) {
  return withTaskLock(root, (state, commit) => {
    const change = action(state);
    if (!change.apply) return change.result;
    return commit({ validate: validateTaskState, commandId: change.commandId, expectedRevision: state.revision, actor,
      requestHash: change.commandId, generate: (next) => generateTaskViews(root, next),
      apply: change.apply }).result;
  });
}

export function prepareHandoff(root, request) {
  return reserveHandoff(root, request, false);
}

// The host proof is acquired inside the reservation lock, never carried in as a boolean.
export function reserveCommanderHandoff(root, request, prove) {
  return reserveHandoff(root, request, prove);
}

const PENDING = { active: "保留中", launching: "啟動中", launched: "已啟動待確認", unknown: "結果未確認" };

// An unconfirmed claim holds its generation until reconciled; name it and what to check instead of a bare refusal.
function pendingClaim(claim) {
  const ids = claim.hostIds ?? {};
  const chain = claim.role === "commander" ? "總指揮" : claim.role.startsWith("worker:") ? `工作線 ${claim.role.slice(7)}` : claim.role;
  return `交棒來源身分不符：${chain}第 ${claim.generation} 代交棒（claim ${claim.id}）${PENDING[claim.phase] ?? claim.phase}，`
    + `原來源 session ${claim.owner.id}（pane ${ids.pane ?? "未記錄"}），目的 pane ${ids.successorPane ?? "未記錄"}`
    + `${claim.successor ? `（session ${claim.successor.id}）` : ""}，請求於 ${claim.handoffRequest?.requestedAt ?? "未記錄"}。`
    + `下一步：${claim.nextAction ?? "核對原交棒請求"}：查目的 pane 是否收到原交棒指令；收到就由原請求完成確認，否則須經明確授權作廢此 claim，本次未認領、未另開分頁`;
}

function reserveHandoff(root, { role = "commander", sourceGeneration = 0, owner, requestId, reason = "接續任務", hostIds = {} }, prove) {
  return mutate(root, owner, (state) => {
    const chain = state.claims.filter((claim) => claim.role === role);
    const previous = chain.sort((a, b) => b.generation - a.generation)[0];
    const continuing = !!prove && previous?.phase === "confirmed" && !sameIdentity(previous.owner, owner);
    if (prove) sourceGeneration = continuing ? previous.generation + 1 : previous?.generation ?? 0;
    const existing = state.claims.find((claim) => claim.role === role && claim.generation === sourceGeneration);
    const id = existing?.id ?? claimKey(state.taskId, role, sourceGeneration);
    if (existing) {
      if (!sameIdentity(existing.owner, owner)) fail("OWNER_MISMATCH", existing.phase === "confirmed" ? "交棒來源身分不符" : pendingClaim(existing));
      if (existing.phase !== "active") return { result: { claim: existing, launch: false, replay: true } };
    }
    checkQueueOwner(state, owner);
    if (continuing && !prove(previous)) fail("OWNER_MISMATCH", "交棒來源不是本任務現任總指揮");
    // A session the chain already named (as owner or successor) was superseded; it cannot adopt the chain back.
    const adopting = continuing && !existing && !chain.some((claim) => sameIdentity(claim.owner, owner) || sameIdentity(claim.successor, owner));
    if (previous && previous !== existing && (previous.phase !== "confirmed" || sourceGeneration !== previous.generation + 1 || !(adopting || sameIdentity(previous.successor, owner)))) {
      fail("GENERATION_CONFLICT", "交棒 generation 或 owner 不符");
    }
    if (continuing && !sameIdentity(previous.successor, owner) && !adopting) fail("GENERATION_CONFLICT", "接管須接在已確認的交棒之後");
    if (!previous && sourceGeneration !== 0) fail("GENERATION_CONFLICT", "首個交棒須從 generation 0 開始");
    if (typeof requestId !== "string" || !requestId.trim()) fail("REQUEST_REQUIRED", "交棒須提供 requestId");
    return { commandId: `claim:${id}:prepare`, apply(next, now) {
      const claim = { id, role, generation: sourceGeneration, owner, successor: null, phase: "launching",
        hostIds: { ...hostIds, launchLabel: `h-${createHash("sha256").update(id).digest("hex").slice(0, 10)}` }, handoffRequest: { id: requestId, reason, requestedAt: now, sourceGeneration },
        ...(adopting ? { adoptedFrom: previous.successor } : {}) };
      if (existing) Object.assign(next.claims.find((entry) => entry.id === id), claim);
      else next.claims.push(claim);
      return { claim, launch: true, replay: false };
    } };
  });
}

export function recordHandoff(root, id, owner, { successor, phase = "unknown", hostIds, nextAction = "核對原交棒請求" }) {
  return mutate(root, owner, (state) => {
    const claim = state.claims.find((entry) => entry.id === id);
    if (!claim || !sameIdentity(claim.owner, owner)) fail("OWNER_MISMATCH", "交棒來源身分不符");
    if (claim.phase === "confirmed") return { result: claim };
    if (claim.successor && successor && !sameIdentity(claim.successor, successor)) fail("SUCCESSOR_CONFLICT", "不可更換交棒 successor");
    if (!["unknown", "launched"].includes(phase)) fail("CLAIM_PHASE", "交棒結果 phase 不符");
    return { commandId: `claim:${id}:${state.revision}`, apply(next) {
      const row = next.claims.find((entry) => entry.id === id);
      if (successor) row.successor = successor;
      if (hostIds) row.hostIds = { ...row.hostIds, ...hostIds };
      row.phase = phase; row.nextAction = nextAction;
      return row;
    } };
  });
}

export function acceptHandoff(root, id, successor) {
  return mutate(root, successor, (state) => {
    const claim = state.claims.find((entry) => entry.id === id);
    if (!claim || !sameIdentity(claim.successor, successor)) fail("SUCCESSOR_MISMATCH", "接手 session 身分不符");
    if (claim.phase === "confirmed") return { result: claim };
    if (claim.phase !== "launched") fail("CLAIM_UNVERIFIED", "尚未核實 successor");
    return { commandId: `claim:${id}:accept`, apply(next, now) {
      const row = next.claims.find((entry) => entry.id === id);
      row.phase = "confirmed"; row.confirmedAt = now; delete row.nextAction;
      return row;
    } };
  });
}

// All entry points reserve before any host operation. A lost launch reply is inspected only.
export async function handoffTask(root, request, host) {
  const prepared = prepareHandoff(root, request);
  let claim = prepared.claim;
  if (claim.phase === "confirmed") return { claim, replay: true };
  let observation;
  try { observation = await (prepared.launch ? host.launch(claim) : host.inspect(claim)); }
  catch { observation = null; }
  if (!observation?.successor) {
    claim = recordHandoff(root, claim.id, request.owner, { phase: "unknown", hostIds: observation?.hostIds });
    return { claim, replay: !prepared.launch };
  }
  claim = recordHandoff(root, claim.id, request.owner, { successor: observation.successor, hostIds: observation.hostIds, phase: "launched" });
  if (observation.confirmed === true) claim = acceptHandoff(root, claim.id, observation.successor);
  return { claim, replay: !prepared.launch };
}

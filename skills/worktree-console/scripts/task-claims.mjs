import fs from "node:fs";
import path from "node:path";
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
export function pendingClaim(claim) {
  const ids = claim.hostIds ?? {};
  const chain = claim.role === "commander" ? "總指揮" : claim.role.startsWith("worker:") ? `工作線 ${claim.role.slice(7)}` : claim.role;
  return `交棒來源身分不符：${chain}第 ${claim.generation} 代交棒（claim ${claim.id}）${PENDING[claim.phase] ?? claim.phase}，`
    + `原來源 session ${claim.owner.id}（pane ${ids.pane ?? "未記錄"}），目的 pane ${ids.successorPane ?? "未記錄"}`
    + `${claim.successor ? `（session ${claim.successor.id}）` : ""}，請求於 ${claim.handoffRequest?.requestedAt ?? "未記錄"}。`
    + `下一步：${claim.nextAction ?? "核對原交棒請求"}：查目的 pane 是否收到原交棒指令；收到就以 task claim reconcile --id ${claim.id} --confirm --evidence <接手 transcript> 確認，`
    + `否則須經明確授權後以 --void --authorization <授權 id> --reason <理由> 作廢此 claim，本次未認領、未另開分頁`;
}

function reserveHandoff(root, { role = "commander", sourceGeneration = 0, owner, requestId, reason = "接續任務", hostIds = {} }, prove) {
  return mutate(root, owner, (state) => {
    const chain = state.claims.filter((claim) => claim.role === role);
    const previous = chain.sort((a, b) => b.generation - a.generation)[0];
    // A voided generation has no successor to hand on from; only a source proven current may start the next one.
    const voided = !!prove && previous?.phase === "void";
    const continuing = !!prove && (voided || previous?.phase === "confirmed" && !sameIdentity(previous.owner, owner));
    if (prove) sourceGeneration = continuing ? previous.generation + 1 : previous?.generation ?? 0;
    const existing = state.claims.find((claim) => claim.role === role && claim.generation === sourceGeneration);
    const id = existing?.id ?? claimKey(state.taskId, role, sourceGeneration);
    if (existing?.phase === "void") fail("CLAIM_VOID", `第 ${existing.generation} 代交棒（claim ${existing.id}）已作廢，不可重播；須由通過現任證明的來源保留下一代`);
    if (existing) {
      if (!sameIdentity(existing.owner, owner)) {
        if (existing.phase === "confirmed") fail("OWNER_MISMATCH", "交棒來源身分不符");
        throw Object.assign(new Error(pendingClaim(existing)), { code: "OWNER_MISMATCH", pendingClaim: existing });
      }
      if (existing.phase !== "active") return { result: { claim: existing, launch: false, replay: true } };
    }
    checkQueueOwner(state, owner);
    if (continuing && !prove(previous)) fail("OWNER_MISMATCH", "交棒來源不是本任務現任總指揮");
    // A session the chain already named (as owner or successor) was superseded; it cannot adopt the chain back.
    const adopting = continuing && !voided && !existing && !chain.some((claim) => sameIdentity(claim.owner, owner) || sameIdentity(claim.successor, owner));
    // After a void, the voided owner may restart; any other session the chain already named (owner or successor) was superseded.
    if (voided && !sameIdentity(previous.owner, owner) && chain.some((claim) => sameIdentity(claim.owner, owner) || sameIdentity(claim.successor, owner))) fail("GENERATION_CONFLICT", "已被取代的 session 不可在作廢後接回交棒鏈");
    if (previous && previous !== existing && (previous.phase !== (voided ? "void" : "confirmed") || sourceGeneration !== previous.generation + 1 || !(voided || adopting || sameIdentity(previous.successor, owner)))) {
      fail("GENERATION_CONFLICT", "交棒 generation 或 owner 不符");
    }
    if (continuing && !voided && !sameIdentity(previous.successor, owner) && !adopting) fail("GENERATION_CONFLICT", "接管須接在已確認的交棒之後");
    if (!previous && sourceGeneration !== 0) fail("GENERATION_CONFLICT", "首個交棒須從 generation 0 開始");
    if (typeof requestId !== "string" || !requestId.trim()) fail("REQUEST_REQUIRED", "交棒須提供 requestId");
    return { commandId: `claim:${id}:prepare`, apply(next, now) {
      const claim = { id, role, generation: sourceGeneration, owner, successor: null, phase: "launching",
        hostIds: { ...hostIds, launchLabel: `h-${createHash("sha256").update(id).digest("hex").slice(0, 10)}` }, handoffRequest: { id: requestId, reason, requestedAt: now, sourceGeneration },
        ...(adopting ? { adoptedFrom: previous.successor } : {}), ...(voided ? { supersedes: previous.id } : {}) };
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
    if (claim.phase === "void") fail("CLAIM_VOID", "此交棒已作廢");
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
    if (claim?.phase === "void") fail("CLAIM_VOID", "此交棒已作廢");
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

const TAKEOVER_HEAD = "接手交棒：";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
// A long instruction can arrive as a paste: the transcript then stores it inside <pasted_content id="…">…</pasted_content id="…">
// (a handoff was once refused for this). The check reads what was delivered, without the wrapper.
const PASTED = /^\s*<pasted_content\b[^>]*>\n?([\s\S]*?)\n?<\/pasted_content\b[^>]*>([\s\S]*)$/;
export function promptText(entry) {
  const content = entry.message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n") : "";
  const pasted = PASTED.exec(text);
  return pasted ? `${pasted[1]}${pasted[2].trim() ? `\n\n${pasted[2].trim()}` : ""}` : text;
}
// The host may deliver text typed meanwhile in the same message, after a blank line; the recorded hash then covers a prefix.
function promptHashMatch(text, hash) {
  if (!hash) return "unrecorded";
  if ([text, text.trim()].some((value) => sha256(value) === hash)) return "exact";
  for (let at = text.indexOf("\n\n"); at > 0; at = text.indexOf("\n\n", at + 1)) {
    if ([text.slice(0, at), text.slice(0, at).trim()].some((value) => sha256(value) === hash)) return "prefix";
  }
  return "mismatch";
}
const DELIVERED = new Set(["exact", "prefix"]);
/** A real user turn carries the instruction: verbatim, inside a paste wrapper, or followed by text typed meanwhile. */
export function deliveredInstruction(entries, instruction) {
  const hash = sha256(instruction.trim());
  return entries.some((entry) => entry.type === "user" && !entry.isMeta && DELIVERED.has(promptHashMatch(promptText(entry), hash)));
}
function goalSent(text, hash) {
  const sent = text.match(/^\s*\/goal\s+([\s\S]*)$/) ?? text.match(/<command-name>\/goal<\/command-name>[\s\S]*?<command-args>([\s\S]*?)<\/command-args>/);
  return !!sent && [sent[1], sent[1].trim()].some((value) => sha256(value) === hash);
}

/** The successor's own transcript proves the launch even after its pane is gone: the takeover prompt names this source and came after the request. */
function confirmFromTranscript(claim, chain, evidence, now, actor) {
  if (typeof evidence !== "string" || !path.isAbsolute(evidence)) fail("CLAIM_EVIDENCE", "--evidence 必須是接手 session transcript 的絕對路徑");
  let raw;
  try { raw = fs.readFileSync(evidence, "utf8"); } catch { fail("CLAIM_EVIDENCE", `讀不到 transcript：${evidence}`); }
  const prompts = raw.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })
    .filter((entry) => entry?.type === "user" && !entry.isMeta && !entry.isSidechain && typeof entry.sessionId === "string" && entry.sessionId);
  const requestedAt = claim.handoffRequest?.requestedAt;
  const prompt = prompts.find((entry) => {
    const text = promptText(entry).trim();
    // An afterNote hook may rename the note, so the prompt need not name the source session; the recorded hash then proves it.
    const ours = text.includes(claim.owner.id) || DELIVERED.has(promptHashMatch(promptText(entry), claim.hostIds?.promptHash));
    return text.startsWith(TAKEOVER_HEAD) && ours && entry.sessionId !== claim.owner.id && Date.parse(entry.timestamp) >= Date.parse(requestedAt);
  });
  if (!prompt) fail("CLAIM_EVIDENCE", `transcript 裡沒有 ${requestedAt ?? "交棒請求"} 之後、由別的 session 收到並提到來源 session ${claim.owner.id}（或與原指令相同）的接手交棒指令`);
  const successor = { host: claim.owner.host, id: prompt.sessionId };
  if (chain.some((entry) => sameIdentity(entry.owner, successor) || sameIdentity(entry.successor, successor))) fail("CLAIM_EVIDENCE", `transcript 的 session ${successor.id} 已在此交棒鏈上，不是這一代的接手者`);
  if (claim.successor && !sameIdentity(claim.successor, successor)) fail("SUCCESSOR_CONFLICT", `claim 已記錄接手 session ${claim.successor.id}，transcript 是 ${successor.id}`);
  const match = { text: true, hash: promptHashMatch(promptText(prompt), claim.hostIds?.promptHash) };
  if (claim.hostIds?.goalHash) {
    if (!prompts.some((entry) => entry.sessionId === prompt.sessionId && Date.parse(entry.timestamp) >= Date.parse(prompt.timestamp) && goalSent(promptText(entry), claim.hostIds.goalHash))) {
      fail("CLAIM_EVIDENCE", "原交棒帶 /goal，transcript 裡沒有同一段 /goal");
    }
    match.goal = true;
  }
  claim.successor = successor; claim.phase = "confirmed"; claim.confirmedAt = now;
  delete claim.nextAction;
  claim.reconciled = { action: "confirm", at: now, by: actor, evidence, promptAt: prompt.timestamp, match };
  return { id: claim.id, phase: claim.phase, successor, match };
}

/** The newest claim of each chain that is neither confirmed nor void: every later handoff on that chain waits on it. */
export function unsettledClaims(state) {
  return (state.claims ?? []).filter((claim) => !["confirmed", "void"].includes(claim.phase)
    && claim.generation === Math.max(...state.claims.filter((entry) => entry.role === claim.role).map((entry) => entry.generation)));
}

/**
 * Voids an unsettled claim whose successor the caller saw gone, on the word of a source proven to be the current
 * commander. `reason` says what was observed; it takes the place of an authorisation the way a lapse does.
 */
const sameObservation = (claim, seen) => !seen || claim.phase === seen.phase && claim.successor?.id === seen.successor?.id && claim.hostIds?.successorPane === seen.hostIds?.successorPane;
export function voidVacantClaim(root, id, actor, reason, seen = null) {
  return mutate(root, actor, (state) => {
    const claim = state.claims.find((entry) => entry.id === id);
    // The vacancy was judged on the claim as it was then; a claim that moved since is judged again next time.
    if (!claim || !unsettledClaims(state).includes(claim) || !sameObservation(claim, seen)) return { result: null };
    return { commandId: `claim:${id}:vacant`, apply(next, now) {
      const row = next.claims.find((entry) => entry.id === id);
      row.phase = "void"; row.voidedAt = now; row.voidedBy = actor; row.reason = reason; row.lapsed = reason;
      delete row.nextAction;
      return row;
    } };
  });
}

/**
 * Settles an unsettled claim whose recorded successor pane is the one the asking session runs in, the asking session
 * proven the current commander there: the launch reached it, only its confirmation was lost.
 */
export function confirmBySuccessor(root, id, successor, seen) {
  return mutate(root, successor, (state) => {
    const claim = state.claims.find((entry) => entry.id === id);
    if (!claim || !unsettledClaims(state).includes(claim) || !sameObservation(claim, seen)) return { result: null };
    if (claim.successor && !sameIdentity(claim.successor, successor)) return { result: null };
    return { commandId: `claim:${id}:successor`, apply(next, now) {
      const row = next.claims.find((entry) => entry.id === id);
      row.successor = successor; row.phase = "confirmed"; row.confirmedAt = now;
      delete row.nextAction;
      row.reconciled = { action: "confirm", at: now, by: successor, evidence: `目的分頁 ${row.hostIds?.successorPane} 上現任總指揮 ${successor.id} 核對通過`, promptAt: now };
      return row;
    } };
  });
}

export const WORKER_CLAIM_LAPSE_MS = 6 * 3_600_000;
/**
 * Why a worker line's newest handoff can be voided without the owner: its line is closed, or nobody took it over (no
 * successor recorded) within WORKER_CLAIM_LAPSE_MS. A recorded successor may be working, so that one still needs
 * --confirm or an authorisation. A commander claim never lapses.
 */
export function lapsedWorkerClaim(state, claim, now) {
  if (!claim.role?.startsWith("worker:") || ["confirmed", "void"].includes(claim.phase)) return null;
  if (claim.generation !== Math.max(...state.claims.filter((entry) => entry.role === claim.role).map((entry) => entry.generation))) return null;
  const name = claim.role.slice("worker:".length);
  if ((state.lines ?? []).some((line) => (line.id === name || line.label === name) && line.status === "closed")) return "工作線已關，交棒不再需要接手";
  const asked = Date.parse(claim.handoffRequest?.requestedAt);
  if (!claim.successor && Number.isFinite(asked) && Date.parse(now) - asked >= WORKER_CLAIM_LAPSE_MS) return `交棒 ${Math.floor((Date.parse(now) - asked) / 3_600_000)} 小時沒有接手者`;
  return null;
}

/** Settles an unconfirmed claim on evidence or an explicit authorisation; never deletes it, changes its owner or skips a generation. */
export function reconcileClaim(state, data, now, actor) {
  if (!data || typeof data !== "object") fail("INVALID_COMMAND", "指令資料必須是物件");
  const allowed = data.action === "confirm" ? ["id", "action", "evidence"] : data.action === "void" ? ["id", "action", "authorizationId", "reason"] : null;
  if (!allowed) fail("INVALID_COMMAND", "action 必須是 confirm 或 void");
  for (const key of Object.keys(data)) if (!allowed.includes(key)) fail("INVALID_COMMAND", `不支援欄位：${key}`);
  const claim = state.claims.find((entry) => entry.id === data.id);
  if (!claim) fail("NOT_FOUND", `找不到 claim：${data.id}`);
  const latest = Math.max(...state.claims.filter((entry) => entry.role === claim.role).map((entry) => entry.generation));
  if (["confirmed", "void"].includes(claim.phase) || claim.generation !== latest) fail("CLAIM_SETTLED", `claim ${claim.id}（第 ${claim.generation} 代，${claim.phase}）不是該鏈未決的最新一代`);
  if (data.action === "confirm") return confirmFromTranscript(claim, state.claims.filter((entry) => entry.role === claim.role && entry !== claim), data.evidence, now, actor);
  const lapsed = data.authorizationId === undefined && lapsedWorkerClaim(state, claim, now);
  if (lapsed) {
    claim.phase = "void"; claim.voidedAt = now; claim.voidedBy = actor; claim.reason = data.reason?.trim() ? data.reason : lapsed; claim.lapsed = lapsed;
    delete claim.nextAction;
    return { id: claim.id, phase: claim.phase, lapsed };
  }
  if (typeof data.reason !== "string" || !data.reason.trim()) fail("INVALID_COMMAND", "--void 須附 --reason");
  const auth = state.authorizations.find((entry) => entry.id === data.authorizationId);
  if (!auth) fail("NOT_FOUND", `找不到授權：${data.authorizationId}`);
  if ((auth.status ?? "active") !== "active") fail("AUTH_CLOSED", "授權已使用或撤銷");
  if (auth.expiresAt && Date.parse(auth.expiresAt) <= Date.parse(now)) fail("AUTH_EXPIRED", "授權已過期");
  if (auth.scope !== claim.id) fail("AUTH_SCOPE", `授權範圍是「${auth.scope}」，作廢須是指名此 claim（${claim.id}）的授權`);
  auth.status = "used"; auth.closedAt = now;
  claim.phase = "void"; claim.voidedAt = now; claim.voidedBy = actor; claim.reason = data.reason; claim.authorizationId = auth.id;
  delete claim.nextAction;
  return { id: claim.id, phase: claim.phase };
}

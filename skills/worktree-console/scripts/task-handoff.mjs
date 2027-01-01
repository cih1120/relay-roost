import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readTask, withTaskLock, fail } from "./task-store.mjs";
import { reserveCommanderHandoff, recordHandoff, acceptHandoff, sameIdentity, unsettledClaims, voidVacantClaim, confirmBySuccessor } from "./task-claims.mjs";
import { currentCommander, herdrKey, isTakeover, newestTakeover, normalize, parseReceipt, readCommanderScope, readTakeoverReceipts, scopePaths, taskIdentity } from "./commander-scope.mjs";
import { transcriptOf } from "./cache-idle.mjs";
import { callHost } from "./rex.mjs";
import { protectOwnerRuns } from "./task-runs.mjs";
import { executeTaskCommand } from "./task-commands.mjs";
import { validateTaskState } from "./task-schema.mjs";
import { ownerName } from "./owner-name.mjs";

export const handoffPayloadHash = (value) => createHash("sha256").update(value).digest("hex");

function herdrSnapshot() {
  const res = callHost(["api", "snapshot"]);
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
  const relayed = receiptLine(root, owner, key, pane);
  if (relayed) return relayed;
  const claims = readTask(root).claims;
  const latest = claims.find((claim) => claim.role.startsWith(WORKER) && claim.phase === "confirmed" && sameIdentity(claim.successor, owner)
    && claim.hostIds.successorPane === pane && claim.hostIds.socket === socket && claim.hostIds.scope === scope
    && !claims.some((other) => other.role === claim.role && other.generation > claim.generation));
  return latest ? latest.role.slice(WORKER.length) : null;
}

// A doc relay's receipt records no worktree (`worktree=-`), so the console's ownership listing skips it; it still names
// this session's line. The line is this session's only while the newest receipt on that
// line names it; receipts are ordered by when they were written, since a doc relay records no gen.
function receiptLine(root, owner, key, pane) {
  const dir = scopePaths().receipts;
  const files = [];
  for (const [folder, suffix] of [[path.join(dir, "spawned"), ".receipt"], [dir, ".handed-off"]]) {
    try { for (const name of fs.readdirSync(folder)) if (name.endsWith(suffix)) files.push(path.join(folder, name)); } catch {}
  }
  const task = taskIdentity(normalize(root));
  const newest = new Map();
  for (const file of files) {
    let receipt, at;
    try { receipt = parseReceipt(fs.readFileSync(file, "utf8")); at = fs.statSync(file).mtimeMs; } catch { continue; }
    if (receipt.host !== "herdr" || receipt.scope !== key) continue;
    const doc = normalize(receipt.doc);
    const cut = doc?.lastIndexOf(`${path.sep}lines${path.sep}`) ?? -1;
    const parts = cut > 0 ? path.relative(path.join(doc.slice(0, cut), "lines"), doc).split(path.sep) : [];
    if (parts.length < 2 || taskIdentity(doc.slice(0, cut)) !== task) continue;
    if (!newest.has(parts[0]) || at > newest.get(parts[0]).at) newest.set(parts[0], { receipt, at });
  }
  for (const [line, { receipt }] of newest) if (receipt.session === owner.id && receipt.handle === pane) return line;
  return null;
}

// A worker may be bound to the task too (its brief runs task-bind). A task that records takeovers names its commander: the
// newest takeover's session in its pane, or the session a commander handoff requested after that takeover launched (it has
// not run takeover yet). A predecessor left in its old pane is neither. Throws when the takeover records cannot be read.
function commanderHere(root, owner, { pane, socket = "", scope = "" }) {
  const newest = newestTakeover(root);
  if (!newest) return true;
  if (isTakeover(newest, { sessionId: owner.id, pane, socket, scope })) return true;
  const chain = readTask(root).claims.filter((claim) => claim.role === "commander");
  const last = chain.reduce((top, claim) => (!top || claim.generation > top.generation ? claim : top), null);
  if (!last || last.phase === "void" || !(Date.parse(last.handoffRequest?.requestedAt) > Date.parse(newest.at))) return false;
  const ids = last.hostIds ?? {};
  if (last.successor) return sameIdentity(last.successor, owner);
  return ids.successorPane === pane && ids.socket === socket && ids.scope === scope;
}

/**
 * Whether this source may hand off without a claim, as a session outside any task does: only one the task's registry does
 * not bind at all. A bound session that is no commander and no line's worker is refused, and so is one whose registry or
 * takeover records cannot be read.
 */
export function unclaimedSource(root, owner, hostIds) {
  const registry = readCommanderScope({ selfHandle: hostIds.pane, sessionId: owner.id, socketPath: hostIds.socket, socketSession: hostIds.scope ?? "" });
  return !registry.reason && !bindingOf(registry, root, owner, hostIds);
}
const bindingOf = (registry, root, owner, hostIds) => registry.entries.find((r) => r.handle === hostIds.pane && r.session_id === owner.id
  && r.scope.socket_path === normalize(hostIds.socket) && r.scope.session === (hostIds.scope ?? "")
  && taskIdentity(r.task) === taskIdentity(normalize(root)));

// Which chain a source hands off on. The line wins over a binding, so a worker bound by hand never takes the commander chain;
// a scope delegated to the source (the watcher's cache handoff, the console's interview handoff) proves neither.
export function handoffRole(root, owner, hostIds) {
  if (owner.host !== "herdr") return "commander";
  const line = workerLine(root, owner, hostIds);
  if (line) return `${WORKER}${line}`;
  // Only this exact pane and session bound to the task; a stale entry left on a reused pane names someone else.
  const registry = readCommanderScope({ selfHandle: hostIds.pane, sessionId: owner.id, socketPath: hostIds.socket, socketSession: hostIds.scope ?? "" });
  if (registry.reason || !bindingOf(registry, root, owner, hostIds)) return null;
  try { return commanderHere(root, owner, hostIds) ? "commander" : null; } catch { return null; }
}

// A handoff may still be starting its successor (a first turn waits up to ten minutes); only an older one is judged.
const VACANT_GRACE_MS = 30 * 60_000;
export const VACANT_REASON = "目的分頁已不在，自動作廢";
const paneOf = (snapshot, ids) => (snapshot.panes ?? []).find((pane) => ids.successorPane ? pane.pane_id === ids.successorPane
  : (pane.label ?? snapshot.tabs?.find((tab) => tab.tab_id === pane.tab_id)?.label) === ids.launchLabel);

/**
 * Why an unsettled claim has nobody left to confirm it: on the herdr server the claim names, its successor pane is gone
 * and its successor session (when one was recorded) runs in no pane. Null when that cannot be seen.
 */
const sameServer = (claim, env) => claim.owner?.host === "herdr" && (claim.hostIds?.socket ?? null) === (env.HERDR_SOCKET_PATH ?? "") && (claim.hostIds?.scope ?? null) === (env.HERDR_SESSION ?? "");
export const settling = (claim, now = Date.now()) => {
  const asked = Date.parse(claim.handoffRequest?.requestedAt);
  return !Number.isFinite(asked) || now - asked < VACANT_GRACE_MS;
};
/** This session is the claim's successor: it runs in the pane the claim launched, on the same herdr server. */
export const isSuccessorHere = (claim, pane, session, env = process.env) => sameServer(claim, env)
  && (claim.hostIds?.successorPane === pane || claim.successor?.id === session);

export function vacantReason(claim, snapshot, now = Date.now(), env = process.env) {
  const ids = claim.hostIds ?? {};
  if (!snapshot || !sameServer(claim, env)) return null;
  if (settling(claim, now)) return null;
  if (paneOf(snapshot, ids)) return null;
  if (claim.successor && (snapshot.agents ?? []).some((agent) => agent.agent_session?.value === claim.successor.id)) return null;
  return VACANT_REASON;
}

/** Sessions that may hold the claim's takeover prompt: its recorded successor, the agent in its successor pane, a takeover there since. */
function successorCandidates(root, claim, snapshot, env) {
  const ids = claim.hostIds ?? {};
  const sessions = [claim.successor?.id];
  if (ids.successorPane && snapshot && sameServer(claim, env)) {
    const agent = (snapshot.agents ?? []).find((entry) => entry.pane_id === ids.successorPane);
    if (agent?.agent_session?.kind === "id") sessions.push(agent.agent_session.value);
  }
  const asked = Date.parse(claim.handoffRequest?.requestedAt);
  try {
    for (const receipt of readTakeoverReceipts(root)) if (ids.successorPane && receipt.pane === ids.successorPane && Date.parse(receipt.at) >= asked) sessions.push(receipt.session);
  } catch {}
  return [...new Set(sessions.filter((session) => typeof session === "string" && session && session !== claim.owner?.id))];
}

/**
 * Confirms an unsettled claim on its successor's own transcript, the evidence `claim reconcile --confirm` takes: the
 * source's delivery check can miss a prompt that did arrive (a paste, a slow first turn) and leave the chain blocked.
 */
export function confirmLateClaim(root, claim, actor, snapshot, env = process.env) {
  for (const session of successorCandidates(root, claim, snapshot, env)) {
    const evidence = transcriptOf(session, env);
    if (!evidence) continue;
    try {
      executeTaskCommand(root, "claim reconcile", { commandId: `claim:${claim.id}:late:${session}`, expectedRevision: readTask(root).revision, actor,
        data: { id: claim.id, action: "confirm", evidence } });
      return true;
    } catch (error) { if (!LATE_MISSES.has(error.code)) throw error; }
  }
  return false;
}
// What a candidate that is not the successor, or a claim settled meanwhile, answers; anything else is a real failure.
const LATE_MISSES = new Set(["CLAIM_EVIDENCE", "SUCCESSOR_CONFLICT", "CLAIM_SETTLED"]);

/**
 * The successor of a handoff whose delivery check missed it confirms that handoff from its own transcript before it hands
 * off in turn; until then no receipt or confirmed claim names its line (a worker) or its generation (the commander).
 */
export function confirmOwnArrival(root, owner, hostIds) {
  const mine = unsettledClaims(readTask(root)).filter((claim) => isSuccessorHere(claim, hostIds.pane, owner.id));
  if (!mine.length) return;
  const snapshot = herdrSnapshot();
  for (const claim of mine) confirmLateClaim(root, claim, owner, snapshot);
}

/**
 * Settles what a proven current commander can on the commander chain: a claim whose successor's transcript shows the
 * takeover prompt is confirmed, a claim whose successor is gone is voided, one launched into this commander's own pane is
 * confirmed. Worker chains lapse on their own (`lapsedWorkerClaim`).
 */
export function settleCommanderClaims(root, actor, pane, snapshot, env = process.env) {
  const settled = [];
  for (const claim of unsettledClaims(readTask(root)).filter((entry) => entry.role === "commander")) {
    // Transcript evidence settles a claim at any age: the confirm requires the /goal too when the handoff carried one.
    if (confirmLateClaim(root, claim, actor, snapshot, env)) { settled.push({ claim, action: "confirm" }); continue; }
    // Without it, the source confirms its own launch (after /goal, up to ten minutes); only a claim past that is the successor's to settle.
    if (isSuccessorHere(claim, pane, actor.id, env)) {
      if (!settling(claim) && confirmBySuccessor(root, claim.id, actor, claim)) settled.push({ claim, action: "confirm" });
      continue;
    }
    const reason = vacantReason(claim, snapshot, Date.now(), env);
    if (reason && voidVacantClaim(root, claim.id, actor, reason, claim)) settled.push({ claim, action: "void", reason });
  }
  return settled;
}

export const claimQuestionId = (claim) => `claim-${claim.id.slice(0, 12)}`;
const PHASE_WORDS = { active: "還沒啟動接手者", launching: "接手者啟動到一半", launched: "接手者已啟動、還沒確認接手", unknown: "不知道接手者有沒有啟動" };
const taipei = (stamp) => {
  const at = Date.parse(stamp);
  if (!Number.isFinite(at)) return "未記錄的時間";
  const local = new Date(at + 8 * 3600_000);
  const two = (n) => String(n).padStart(2, "0");
  return `${two(local.getUTCMonth() + 1)}-${two(local.getUTCDate())} ${two(local.getUTCHours())}:${two(local.getUTCMinutes())}`;
};
/** The claim's question card in the owner's words; the claim id and the commands stay in the agent-only source. */
export function claimCard(claim) {
  const chain = claim.role === "commander" ? "總指揮" : claim.role.startsWith("worker:") ? `工作線 ${claim.role.slice(7)} ` : `${claim.role} `;
  return {
    subject: `${chain}第 ${claim.generation} 代的交棒`,
    text: "這筆交棒一直沒有確認接手，要作廢還是先查接手紀錄？",
    situation: `${taipei(claim.handoffRequest?.requestedAt)} 請求交棒，${PHASE_WORDS[claim.phase] ?? "狀態不明"}。這筆沒收掉之前，同一條交棒鏈的下一次交棒會被擋`,
    options: ["作廢", "先查接手紀錄"],
    consequences: ["記下你同意作廢，總指揮作廢這筆交棒，下一次交棒照常進行", "總指揮先查目的分頁有沒有收到交棒指令：收到就確認接手，沒收到再回來問你"],
    ifUnanswered: "總指揮不動它；目的分頁已關且請求滿 30 分鐘時，現任總指揮下次交棒會自動作廢，否則交棒一直被擋",
  };
}
const CONSOLE = fileURLToPath(new URL("./console.mjs", import.meta.url));

/**
 * Puts an unsettled claim in front of the owner as a task question, once per claim: only the owner can authorise a void, and a
 * refusal shown to the blocked session alone was left unresolved five times. Returns the question id, or null.
 */
export function fileClaimQuestion(root, claim, actor, message) {
  return claimQuestion(root, claim, actor, message)?.id ?? null;
}
/** The claim's question as filed: `{id, status, answer}`; null when it could not be filed. */
const quoted = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const taskCli = () => `node ${quoted(CONSOLE)} task`;
/** The two commands that void a claim: an authorization scoped to that claim id, then the reconcile that names it. */
export function claimVoidCommands(root, claim, text, source) {
  return `${taskCli()} authorization record --dir ${quoted(root)} --scope ${claim.id} --text ${quoted(text)} --source ${quoted(source)}，再 ${taskCli()} claim reconcile --dir ${quoted(root)} --id ${claim.id} --void --authorization <授權 id> --reason <理由>`;
}
// An unconfirmed commander handoff is never put to the owner; the commander voids it.
export const COMMANDER_CLAIM_RULE = "外掛常設規則：未確認的總指揮交棒由總指揮自己作廢，不問擁有者";
export const commanderClaimVoid = (root, claim) => claimVoidCommands(root, claim, "作廢未確認的總指揮交棒", COMMANDER_CLAIM_RULE);
export function claimQuestion(root, claim, actor, message) {
  const id = claimQuestionId(claim);
  const cli = taskCli();
  const source = [message,
    `作廢：${claimVoidCommands(root, claim, `${ownerName()} 同意作廢這筆交棒`, `面板待決 ${id}`)}`,
    `確認：${cli} claim reconcile --dir ${quoted(root)} --id ${claim.id} --confirm --evidence <接手 session transcript>`].join("\n");
  try {
    const state = readTask(root);
    const existing = state.questions.find((question) => question.id === id);
    if (existing) return { id, status: existing.status, answer: existing.answer ?? null };
    executeTaskCommand(root, "question ask", { commandId: `claim-question:${claim.id}`, expectedRevision: state.revision, actor,
      data: { id, sourceRef: source, ...claimCard(claim) } });
    return { id, status: "open", answer: null };
  } catch { return null; }
}

// Legacy task folders and non-task sessions keep their existing host flow.
export function beginTaskHandoff(root, owner, requestId, hostIds, role = "commander") {
  if (!root || !fs.existsSync(path.join(root, "task-state.json"))) return null;
  const request = { owner, role, requestId, hostIds, reason: "接續任務" };
  const prove = (previous) =>
    owner.host !== "herdr" ? sameIdentity(previous.successor, owner)
      : role === "commander" ? provenCommander(root, owner, hostIds)
      : role === `${WORKER}${workerLine(root, owner, hostIds)}`;
  try {
    return { root, owner, ...reserveCommanderHandoff(root, request, prove) };
  } catch (error) {
    const pending = error.pendingClaim;
    if (!pending) throw error;
    if (confirmLateClaim(root, pending, owner, owner.host === "herdr" ? herdrSnapshot() : null)) {
      return { root, owner, ...reserveCommanderHandoff(root, request, prove), settled: { claim: pending.id, action: "confirm" } };
    }
    // The current commander settles a claim nobody else can: launched into its own pane (confirm), or into a pane now gone (void).
    if (role === "commander" && owner.host === "herdr" && provenCommander(root, owner, hostIds)) {
      if (isSuccessorHere(pending, hostIds.pane, owner.id) && !settling(pending) && confirmBySuccessor(root, pending.id, owner, pending)) return { root, owner, ...reserveCommanderHandoff(root, request, prove), settled: { claim: pending.id, action: "confirm" } };
      const reason = vacantReason(pending, herdrSnapshot());
      if (reason && voidVacantClaim(root, pending.id, owner, reason, pending)) return { root, owner, ...reserveCommanderHandoff(root, request, prove), settled: { claim: pending.id, action: "void", reason } };
    }
    if (pending.role === "commander") {
      error.message += settling(pending)
        ? "。這筆交棒剛送出、接手者可能還在啟動，30 分鐘內不作廢：等它確認後重試交棒"
        : `。未確認的總指揮交棒由現任總指揮作廢，不問 ${ownerName()}：${commanderClaimVoid(root, pending)}；作廢後重試交棒`;
      throw error;
    }
    const question = fileClaimQuestion(root, pending, owner, error.message);
    if (question) error.message += `。已登記待決題 ${question}（未確認的交棒：作廢還是先查？），${ownerName()} 答了照答案 reconcile`;
    throw error;
  }
}

// For a source the caller did not prove to be the commander. A worker's claim keeps the delegating `actor`
// (a readCommanderScope identity), the authority the source worker later closes and notifies under.
export function beginSourceHandoff(root, owner, requestId, hostIds, actor) {
  if (!root || !fs.existsSync(path.join(root, "task-state.json"))) return null;
  const role = handoffRole(root, owner, hostIds);
  if (!role) fail("CLAIM_ROLE", "無法確認交棒來源是本任務現任總指揮或哪條工作線（總指揮要綁定本任務、且是最新一代接手紀錄或之後交棒的接手者，綁定後先跑 takeover；工作線要有對得上的回條或該線交棒紀錄），未認領、未另開分頁");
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

import { normalize, taskIdentity, herdrKey } from "./commander-scope.mjs";

const WORKER = "worker:";
// A dispatch:<role> executor may be named like a line, so only the hosts a worker tab runs under count.
const TAB_HOSTS = new Set(["herdr", "claude", "agy"]);
const list = (value) => Array.isArray(value) ? value : [];

/**
 * Which live session is a running run's worker, proven from fields only (no title or name guessing).
 *
 * The executor names a line; that line's newest launcher receipt names the worker's tab. Receipts carry the notes folder while the
 * panel may be bound to the state folder, so tasks are compared by `taskIdentity`, and pane handles only count inside the herdr
 * socket scope the receipt was written for. A confirmed handoff of the line after the receipt moves the worker to the successor's tab.
 * `run.hostIds.pane` is never used: it is the tab that started the run, usually the commander's own.
 *
 * A worker that writes a handoff doc has its launch receipt replaced by a doc-only one (`folder.relays`, no worktree); it still proves
 * the tab when it is the newest and its session is the one there now. The commander's own docs for a line never do.
 *
 * `liveHandles` is the host's own tab list for the commander's herdr (undefined when the sessions come from another server).
 * Returns a function from a run to its worker's session, or null whenever the tie cannot be proven.
 */
export function workerSessionFinder({ state, folder, identity, sessions, liveHandles }) {
  const scopeKey = identity ? herdrKey([identity.socketPath, identity.socketSession, ""]) : null;
  const folderTask = folder?.dir ? taskIdentity(folder.dir) : null;
  const tasks = new Map();
  const taskOf = (task) => {
    if (!tasks.has(task)) tasks.set(task, taskIdentity(task));
    return tasks.get(task);
  };
  const here = (claim) => normalize(claim.hostIds?.socket) === identity.socketPath && (claim.hostIds?.scope ?? "") === identity.socketSession;
  const requestedAt = (claim) => Date.parse(claim.handoffRequest?.requestedAt);

  function find(run) {
    if (run.status !== "running" || !scopeKey || !folderTask || liveHandles === undefined || !TAB_HOSTS.has(run.executor?.host)) return null;
    const mine = (entry) => entry.line === run.executor.id && entry.scope === scopeKey && taskOf(entry.task) === folderTask;
    const launch = list(folder.receipts).filter(mine).sort((a, b) => (b.gen ?? 0) - (a.gen ?? 0) || (b.at ?? 0) - (a.at ?? 0))[0];
    const relay = list(folder.relays).find((entry) => mine(entry) && entry.session && entry.handle !== identity.selfHandle);
    const receipt = relay && !(launch?.at > relay.at) ? relay : launch;
    if (!receipt) return null;
    let tab = { handle: receipt.handle, sessionId: receipt.session };
    const chain = list(state?.claims).filter((claim) => claim.role === `${WORKER}${receipt.line}` && claim.phase !== "void" && here(claim));
    // A handoff asked after the receipt that nobody confirmed yet leaves it unknown who the worker is.
    if (chain.some((claim) => claim.phase !== "confirmed" && requestedAt(claim) > receipt.at)) return null;
    const handed = chain.filter((claim) => claim.phase === "confirmed").reduce((top, claim) => !top || claim.generation > top.generation ? claim : top, null);
    if (handed && requestedAt(handed) > receipt.at) tab = { handle: handed.hostIds.successorPane, sessionId: handed.successor?.id };
    if (!tab.handle || !liveHandles.has(tab.handle)) return null;
    const session = list(sessions).find((candidate) => candidate.handle === tab.handle);
    if (!session) return null;
    // A tab handle can be reused by an unrelated session: a known session id on either side must match on both, and the
    // worktree only decides when neither side names a session.
    const tabId = tab.sessionId, liveId = session.agent?.sessionId;
    return (tabId || liveId ? !!tabId && tabId === liveId : normalize(session.cwd) === receipt.worktree) ? session : null;
  }
  // A record the console cannot read only costs the tag, never the run.
  return (run) => {
    try { return find(run); } catch { return null; }
  };
}

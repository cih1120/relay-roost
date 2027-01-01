import { ownerName } from "./owner-name.mjs";
import { backgroundItems } from "../../../hooks/handoff-background.mjs";
import { checkMutation, isTakeover, newestTakeover, readCommanderScope } from "./commander-scope.mjs";
import { workerSessionFinder } from "./task-run-worker.mjs";
import { readTask } from "./task-store.mjs";

const STOPPED = new Set(["idle", "done"]);
const SHELL_PROMPT = /[$%#]\s*$/;
// Read off the screen alone, 「45%」 is progress, not a prompt.
const PERCENT = /\d\s*%\s*$/;
export const GONE = "分頁已經不在";

/**
 * Why the commander may not close this pane on its own, or null when it may: a finished or superseded pane of its own task.
 * Only the task's current commander may call it, and never on its own pane. The pane's agent, whatever its kind, must be
 * idle or done; a pane with no agent must show a shell prompt, with the shell in front where the host can tell. The bound task must own it, and no running run of the task may be on it.
 * A pane whose transcript shows a subagent still writing its record is refused; a background command (a preview server),
 * an unreadable or a missing transcript is not. A running run that cannot be placed on a live pane does not refuse; the success line names it. Never touches a worktree.
 */
export function closeRefusal(manager, handle, options = {}) {
  return refusal(manager, handle, options).why;
}

function refusal(manager, handle, { env = process.env, readState = readTask }) {
  const lost = [];
  const answer = (why) => ({ why, lost });
  if (!handle) return answer("缺少 --pane");
  const scope = readCommanderScope({ env });
  if (scope.reason) return answer(scope.reason);
  if (!scope.task) return answer("這個 session 沒有綁定任務；先 task-bind");
  let commander;
  try { commander = newestTakeover(scope.task); } catch (error) { return answer(`讀不到接手紀錄（${error.message}）`); }
  const self = { sessionId: env.CLAUDE_CODE_SESSION_ID, pane: env.HERDR_PANE_ID, socket: env.HERDR_SOCKET_PATH, scope: env.HERDR_SESSION ?? "" };
  if (!isTakeover(commander, self)) return answer("只有這個任務現任的總指揮能關分頁");
  if (handle === manager.selfHandle() || handle === scope.identity?.selfHandle || handle === commander.pane) return answer("不能關自己的分頁");
  let snap, raw;
  try { snap = manager.snapshot(); raw = manager.rawAgent(handle); } catch (error) { return answer(`讀不到分頁狀態（${error.message}）`); }
  const terminal = snap.terminals.find((t) => t.handle === handle);
  if (!terminal) return answer(GONE);
  if (raw && !STOPPED.has(raw.status)) return answer(`分頁還沒停下（${raw.agent ?? "agent"}：${raw.status}）`);
  if (!raw) {
    const shell = manager.atShell?.(handle) ?? null;
    if (shell === false) return answer(`分頁上沒有 agent，但前景還有程式在跑；交給 ${ownerName()}`);
    const screen = manager.readScreen(handle);
    const last = screen.ok ? screen.terminal.tail.filter((l) => l.trim()).at(-1) ?? "" : "";
    if (!SHELL_PROMPT.test(last) || (shell === null && PERCENT.test(last))) return answer(`分頁上沒有 agent，也看不出停在 shell 提示字元；交給 ${ownerName()}`);
  }
  const agent = raw?.agent === "claude" || raw?.agent === "agy" ? manager.agentOf(handle) : null;
  if (agent && !STOPPED.has(agent.state)) return answer(`分頁還沒停下（${agent.state}${agent.toolName ? `：${agent.toolName}` : ""}）`);
  const subagents = agent?.transcript ? (backgroundItems(agent.transcript) ?? []).filter((item) => item.alive).length : 0;
  if (subagents) return answer(`分頁還有子代理在跑（${subagents} 個）；等它跑完`);
  const owned = checkMutation(manager, { handle }, agent?.sessionId ? { sessionId: agent.sessionId } : null);
  if (!owned.ok) return answer(owned.reason);
  let state;
  try { state = readState(scope.task, () => ({ ok: true })); } catch (error) {
    if (error.code !== "ENOENT") return answer(`讀不到任務狀態（${error.message}）`);
    state = {};
  }
  const running = (state.runs ?? []).filter((run) => run?.status === "running");
  if (!running.length) return answer(null);
  const sessions = snap.terminals.map((t) => ({ handle: t.handle, cwd: t.cwd, agent: { sessionId: t.sessionId } }));
  const live = new Set(sessions.map((s) => s.handle));
  const workerOf = workerSessionFinder({ state, folder: { dir: scope.task, receipts: scope.receipts }, identity: scope.identity, sessions, liveHandles: live });
  const paneOf = (run) => workerOf(run)?.handle
    ?? scope.receipts.find((r) => r.line === run.executor?.id && live.has(r.handle))?.handle
    ?? (state.claims ?? []).find((c) => c?.role === `worker:${run.executor?.id}` && live.has(c.hostIds?.successorPane))?.hostIds.successorPane;
  const placed = running.map((run) => [run, paneOf(run)]);
  lost.push(...placed.filter(([, pane]) => !pane).map(([run]) => run.label ?? run.id));
  const onPane = placed.find(([, pane]) => pane === handle);
  return answer(onPane ? `分頁上還有執行中的工作（${onPane[0].label ?? onPane[0].id}）；先 run submit 或 run abort` : null);
}

function danglingNote(labels) {
  if (!labels.length) return "";
  const more = labels.length > 3 ? `…等 ${labels.length} 筆` : "";
  return `；有 ${labels.length} 筆執行中的 run 找不到分頁（可能就是這個分頁的）：${labels.slice(0, 3).join("、")}${more}`;
}

export function closePane(manager, handle, options = {}) {
  const { why, lost } = refusal(manager, handle, options);
  if (why === GONE) return { ok: true, line: `[${handle}] ${GONE}` };
  if (why) return { ok: false, line: `[${handle}] 未關：${why}` };
  const closed = manager.closeTab(handle);
  if (!closed.ok) return { ok: false, line: `[${handle}] 未關：關分頁失敗（${closed.code}）` };
  return { ok: true, line: `[${handle}] 已關分頁（worktree 不動）${danglingNote(lost)}` };
}

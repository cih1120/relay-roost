import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { herdr } from "../../../hooks/auto-handoff.mjs";
import { scopePaths, taskIdentity } from "./commander-scope.mjs";
import { taskFolderReason } from "./task-home.mjs";
import { holdFile } from "./task-store.mjs";
import { isConsole } from "./lib.mjs";
import { coldMinutes, received } from "./cache-idle.mjs";

// A worker's report is written into the task before anyone tries to deliver it, so a stale pane id,
// a commander stuck in a menu or a handoff in progress can delay it but never lose it.
const inboxDir = (task) => path.join(task, ".console", "inbox");
const real = (file) => { try { return fs.realpathSync(file); } catch { return null; } };

function writeAtomic(file, value) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try { fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
const readMessage = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

export function pendingInbox(task) {
  let names = [];
  try { names = fs.readdirSync(inboxDir(task)).filter((name) => name.endsWith(".json")); } catch { return []; }
  return names.map((name) => readMessage(path.join(inboxDir(task), name))).filter((message) => message?.id && !message.delivered)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// Whoever holds `<id>.sending` is the only one who may send the message or rewrite its file. The claim is the task
// transaction lock's kind: a sender releases only its own, and one is taken over only once its process is gone.
export const SEND_TIMEOUT_MS = 20_000;
export function claimMessage(task, id, fault) {
  let release;
  try { release = holdFile(path.join(inboxDir(task), `${id}.sending`), { fault }); }
  catch (error) { if (error.code === "LOCKED") return null; throw error; }
  return () => { try { release(); } catch (error) { if (error.code !== "ENOENT") throw error; } };
}

function markDelivered(task, id, delivered) {
  const file = path.join(inboxDir(task), `${id}.json`);
  const message = readMessage(file);
  if (!message || message.delivered) return false;
  writeAtomic(file, { ...message, delivered: { at: new Date().toISOString(), ...delivered } });
  return true;
}

/**
 * The watcher's turn: every pending message nobody else is sending comes back with its claim held. A submitted one the
 * commander's transcript already shows is closed here instead. Nothing is marked delivered until `ackInbox`, which the
 * watcher calls only after printing; a watcher that dies first leaves its claims to be taken over and the messages pending.
 */
export function claimInbox(task, { env = process.env } = {}) {
  const claimed = [];
  for (const { id } of pendingInbox(task)) {
    const release = claimMessage(task, id);
    if (!release) continue;
    const message = readMessage(path.join(inboxDir(task), `${id}.json`));
    if (message && !message.delivered && !(message.submitted && received(message.submitted.session, messageText(message), env))) { claimed.push({ message, release }); continue; }
    try { if (message?.submitted) markDelivered(task, id, { pane: message.submitted.pane, via: "prompt" }); }
    finally { release(); }
  }
  return claimed;
}
export function ackInbox(task, claimed) {
  for (const { message, release } of claimed) {
    try { markDelivered(task, message.id, { via: "watcher" }); } finally { release(); }
  }
}

export const messageText = (message) => `[${message.line}] ${message.text}${message.report ? `（回報：${message.report}）` : ""}`;

// The live member that took over last: `.console/takeovers.json` names each generation's pane and session. It stands only
// if no other live console bound the task after that takeover (a manual task-bind leaves no receipt).
function newestTakeover(task, live) {
  let receipts = [];
  try { receipts = JSON.parse(fs.readFileSync(path.join(task, ".console", "takeovers.json"), "utf8")); } catch {}
  if (!Array.isArray(receipts)) return null;
  const mine = (entry) => receipts.filter((r) => r?.pane === entry.handle && r.session === entry.session_id && Number.isSafeInteger(r.gen));
  const gens = live.map((entry) => Math.max(0, ...mine(entry).map((r) => r.gen)));
  const top = Math.max(0, ...gens);
  if (top === 0 || gens.filter((gen) => gen === top).length !== 1) return null;
  const winner = live[gens.indexOf(top)];
  const since = Date.parse(mine(winner).find((r) => r.gen === top).at) / 1000;
  return live.some((entry) => entry !== winner && isConsole(entry.handle) && Number(entry.at) > since) ? null : winner;
}

/**
 * The pane of this task's commander right now. Every live registry entry for the task is a member (workers bind too,
 * predecessors keep theirs). The newest takeover among them is the commander, even before its own watcher registers
 * it as a console; without one, the only member running the console. The sender's own pane is never the recipient.
 */
export function currentCommanderPane(task, env = process.env) {
  const registry = scopePaths(env).registry;
  let names = [];
  try { names = fs.readdirSync(registry).filter((name) => name.endsWith(".json")); } catch { return { reason: "讀不到總指揮登記" }; }
  const root = real(task);
  const entries = names.map((name) => readMessage(path.join(registry, name))).filter((entry) => entry && typeof entry.task === "string" && entry.session_id
    && entry.scope?.socket_path === env.HERDR_SOCKET_PATH && (entry.scope?.session ?? "") === (env.HERDR_SESSION ?? "")
    && entry.handle !== env.HERDR_PANE_ID
    && (real(entry.task) === root || real(taskIdentity(entry.task, env)) === root));
  if (!entries.length) return { reason: "這個任務沒有登記中的總指揮" };
  const snapshot = herdr(["api", "snapshot"]);
  if (!snapshot.ok) return { reason: `讀不到分頁清單（${snapshot.error?.code ?? "unreachable"}）` };
  const { panes = [], agents = [] } = snapshot.result?.snapshot ?? {};
  const live = entries.filter((entry) => panes.some((pane) => pane.pane_id === entry.handle)
    && agents.some((agent) => agent.pane_id === entry.handle && agent.agent_session?.value === entry.session_id));
  if (!live.length) return { reason: "登記的總指揮分頁已關閉或 session 已更換" };
  const consoles = live.filter((entry) => isConsole(entry.handle));
  const candidates = consoles.length ? consoles : live;
  const chosen = newestTakeover(root, live) ?? (candidates.length === 1 ? candidates[0] : null);
  if (!chosen) return { reason: `這個任務有 ${candidates.length} 個總指揮分頁，無法判斷送給誰` };
  return { pane: chosen.handle, session: chosen.session_id };
}

const ACK_STEP_MS = 250;
function awaitReceipt(session, text, env) {
  const wait = Number(env.NOTIFY_ACK_MS);
  const deadline = Date.now() + (Number.isFinite(wait) && wait >= 0 ? wait : 8000);
  for (;;) {
    if (received(session, text, env)) return true;
    if (Date.now() >= deadline) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ACK_STEP_MS);
  }
}

/** `console.mjs notify`: store first, then deliver once; only an explicit `--id` makes a resend the same message. */
export function notify({ dir, line, text, report, id }, env = process.env) {
  // A notes folder whose README points at the state folder stands for that state folder.
  const task = dir ? real(taskIdentity(real(dir) ?? dir, env)) : null;
  const reason = task ? taskFolderReason(task) : "找不到任務資料夾";
  if (reason) { console.log(`notify 失敗：${reason}`); return 1; }
  if (!line?.trim() || !text?.trim()) { console.log("用法：console.mjs notify --dir <任務資料夾> --line <工作線> --text <訊息> [--report <路徑>] [--id <訊息 id>]"); return 1; }
  if (id !== undefined && !/^[\w-]+$/.test(id)) { console.log("notify 失敗：--id 只能用英數字、底線與連字號"); return 1; }
  const messageId = id ?? `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const file = path.join(inboxDir(task), `${messageId}.json`);
  try {
    fs.mkdirSync(inboxDir(task), { recursive: true });
  } catch (error) { console.log(`notify 失敗：寫不進任務收件匣（${error.message}）`); return 1; }
  const release = claimMessage(task, messageId);
  if (!release) { console.log("這則回報正在送出，已在任務收件匣，不重送"); return 0; }
  try {
    let message = readMessage(file);
    if (message?.delivered) { console.log(`已送達過（${message.delivered.at}，${message.delivered.pane ?? message.delivered.via}）`); return 0; }
    try {
      message ??= { id: messageId, line, text, report: report ?? null, from: { pane: env.HERDR_PANE_ID ?? null, session: env.CLAUDE_CODE_SESSION_ID ?? null }, createdAt: new Date().toISOString(), delivered: null, attempts: [] };
      writeAtomic(file, message);
    } catch (error) { console.log(`notify 失敗：寫不進任務收件匣（${error.message}）`); return 1; }
    // Once typed in, a rerun only confirms: the first prompt may still be queued, and the watcher hands over the rest.
    if (message.submitted) {
      if (received(message.submitted.session, messageText(message), env)) {
        markDelivered(task, messageId, { pane: message.submitted.pane, via: "prompt" });
        console.log(`已送達總指揮（${message.submitted.pane}）`);
      } else console.log(`已送進總指揮分頁（${message.submitted.pane}，${message.submitted.at}），還沒看到它收下；不重送，watcher 會確認或轉交`);
      return 0;
    }
    const target = currentCommanderPane(task, env);
    const cold = target.pane ? coldMinutes(target.session, Date.now(), env) : null;
    if (cold != null) {
      writeAtomic(file, { ...message, attempts: [...message.attempts, { at: new Date().toISOString(), reason: `cold:${cold}` }] });
      console.log(`沒有直接送：總指揮已閒置 ${cold} 分鐘，快取多半過期（直接送會被擋下或整段重讀）。已存進任務收件匣，由它的 watcher 轉交；急的話請 Morgan 決定要不要叫醒它`);
      return 0;
    }
    const sent = target.pane ? herdr(["agent", "prompt", target.pane, messageText(message)], { timeout: SEND_TIMEOUT_MS }) : null;
    if (sent?.ok) {
      // Accepted by herdr is not taken in by the session: a prompt hook can still refuse it.
      const submitted = { at: new Date().toISOString(), pane: target.pane, session: target.session };
      writeAtomic(file, { ...message, submitted });
      if (awaitReceipt(target.session, messageText(message), env)) {
        markDelivered(task, messageId, { pane: target.pane, via: "prompt" });
        console.log(`已送達總指揮（${target.pane}）`);
      } else console.log(`已送進總指揮分頁（${target.pane}），但還沒看到它收下（可能被擋下）；留在任務收件匣，watcher 會確認或轉交`);
      return 0;
    }
    const why = target.reason ?? sent?.error?.code ?? "送出失敗";
    writeAtomic(file, { ...message, attempts: [...message.attempts, { at: new Date().toISOString(), reason: why }] });
    console.log(`已存進任務收件匣，總指揮的 watcher 會轉交（${why}）`);
    return 0;
  } finally { release(); }
}

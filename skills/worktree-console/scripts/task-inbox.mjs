import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { herdr } from "../../../hooks/auto-handoff.mjs";
import { processStamp, scopePaths, scopeStatePath, taskIdentity } from "./commander-scope.mjs";
import { taskFolderReason } from "./task-home.mjs";
import { holdFile } from "./task-store.mjs";
import { consoleHome, isConsole } from "./lib.mjs";
import { received } from "./cache-idle.mjs";

// A worker's report lives in the task until the commander's watcher hands it over, so a stale pane id,
// a commander in a menu or a handoff in progress can delay it but never lose it.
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
  return { pane: chosen.handle, session: chosen.session_id, task: chosen.task };
}

// A worker's report waits while the commander's pane is working, in a menu or a permission prompt (blocked), or unreadable
// (anomaly). With no agent to read at all there is no pane to protect, and the report is handed over.
const FREE_STATES = new Set(["done", "idle"]);
export function inboxHold(manager, handle) {
  if (!handle) return null;
  const state = manager.agentOf?.(handle)?.state;
  return state && !FREE_STATES.has(state) ? state : null;
}

/**
 * While the owner is away one wake should carry a batch: routine reports wait until the oldest has waited `interval`
 * (`WATCH_AWAY_DIGEST_MS`, 10 minutes). An urgent one (`notify --urgent`, a run anomaly) releases the whole batch at once,
 * and so does a time that cannot be read, so nothing waits forever.
 */
export function awayHold(pending, { away, now = Date.now(), interval = Number(process.env.WATCH_AWAY_DIGEST_MS || 10 * 60_000) }) {
  if (!away || pending.length === 0 || pending.some((message) => message.urgent)) return false;
  const oldest = Math.min(...pending.map((message) => Date.parse(message.createdAt)));
  return Number.isFinite(oldest) && now - oldest < interval;
}

// Only a live watcher hands reports over; one whose pid now belongs to another process does not count.
function watcherRunning(keys) {
  return keys.some((key) => {
    let lock;
    try { lock = JSON.parse(fs.readFileSync(scopeStatePath(consoleHome(), "watcher.json", { key }), "utf8")); } catch { return false; }
    return Number.isInteger(lock?.pid) && lock.pid > 1 && processStamp(lock.pid) === lock.stamp;
  });
}

/** A system notice for the commander, stored like a worker's report; the same `id` stored again is the same message. Throws when it cannot be written. */
export function storeNotice(task, { id, line, text }) {
  fs.mkdirSync(inboxDir(task), { recursive: true });
  const release = claimMessage(task, id);
  if (!release) return;
  try {
    const file = path.join(inboxDir(task), `${id}.json`);
    if (!readMessage(file)) writeAtomic(file, { id, line, text, report: null, urgent: true, from: { pane: null, session: null }, createdAt: new Date().toISOString(), delivered: null });
  } finally { release(); }
}

/** `console.mjs notify`: only stores the report; the commander's watcher hands it over once that pane is idle. Only an explicit `--id` makes a resend the same message. */
export function notify({ dir, line, text, report, id, urgent }, env = process.env) {
  // A notes folder whose README points at the state folder stands for that state folder.
  const task = dir ? real(taskIdentity(real(dir) ?? dir, env)) : null;
  const reason = task ? taskFolderReason(task) : "找不到任務資料夾";
  if (reason) { console.log(`notify 失敗：${reason}`); return 1; }
  if (!line?.trim() || !text?.trim()) { console.log("用法：console.mjs notify --dir <任務資料夾> --line <工作線> --text <訊息> [--report <路徑>] [--id <訊息 id>] [--urgent]"); return 1; }
  if (id !== undefined && !/^[\w-]+$/.test(id)) { console.log("notify 失敗：--id 只能用英數字、底線與連字號"); return 1; }
  const messageId = id ?? `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const file = path.join(inboxDir(task), `${messageId}.json`);
  try {
    fs.mkdirSync(inboxDir(task), { recursive: true });
  } catch (error) { console.log(`notify 失敗：寫不進任務收件匣（${error.message}）`); return 1; }
  const release = claimMessage(task, messageId);
  if (!release) { console.log("這則回報正在處理，已在任務收件匣，不重送"); return 0; }
  try {
    let message = readMessage(file);
    if (message?.delivered) { console.log(`已送達過（${message.delivered.at}，${message.delivered.pane ?? message.delivered.via}）`); return 0; }
    try {
      message ??= { id: messageId, line, text, report: report ?? null, ...(urgent ? { urgent: true } : {}), from: { pane: env.HERDR_PANE_ID ?? null, session: env.CLAUDE_CODE_SESSION_ID ?? null }, createdAt: new Date().toISOString(), delivered: null };
      writeAtomic(file, message);
    } catch (error) { console.log(`notify 失敗：寫不進任務收件匣（${error.message}）`); return 1; }
    // Typed in by a version that still prompted the commander: a rerun only confirms, and the watcher hands over the rest.
    if (message.submitted) {
      if (received(message.submitted.session, messageText(message), env)) {
        markDelivered(task, messageId, { pane: message.submitted.pane, via: "prompt" });
        console.log(`已送達總指揮（${message.submitted.pane}）`);
      } else console.log(`已送進總指揮分頁（${message.submitted.pane}，${message.submitted.at}），還沒看到它收下；不重送，watcher 會確認或轉交`);
      return 0;
    }
    const target = currentCommanderPane(task, env);
    const who = target.pane ? `目前判定的總指揮 ${target.pane}` : `目前找不到總指揮：${target.reason}`;
    const watching = watcherRunning([...new Set([target.task, target.task && real(target.task), task].filter(Boolean))]);
    console.log(`已存進任務收件匣（${who}）；不會打進總指揮分頁。${watching ? "這個任務的 watcher 在跑，總指揮閒置時轉交" : "這個任務現在沒有 watcher 在跑，要等總指揮重新掛上 watcher 才會轉交"}`);
    return 0;
  } finally { release(); }
}

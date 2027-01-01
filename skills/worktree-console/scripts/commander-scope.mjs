import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dataHome } from "./state-dirs.mjs";
import { ownerName } from "./owner-name.mjs";
import { isRexHandle } from "./rex.mjs";

const absolute = (v) => typeof v === "string" && path.isAbsolute(v);
const atMillis = (v) => typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
// Canonicalize existing ancestors too: receipts can name a note not written yet,
// and macOS exposes the same temporary directory via /var and /private/var.
export function normalize(v) {
  if (!absolute(v)) return null;
  let current = path.resolve(v);
  const suffix = [];
  for (;;) {
    try { return path.join(fs.realpathSync(current), ...suffix.reverse()); }
    catch (e) {
      if (!["ENOENT", "ENOTDIR"].includes(e.code)) return null;
      const parent = path.dirname(current);
      if (parent === current) return null;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}
const within = (p, root) => !!p && !!root && (p === root || p.startsWith(`${root}${path.sep}`));
const refused = (reason) => ({ ok: false, reason: `任務範圍：拒絕操作，${reason}` });

export function scopePaths(env = process.env) {
  return {
    registry: env.COMMANDER_REGISTRY_DIR || path.join(env.CLAUDE_HOME || os.homedir() + "/.claude", "commander-registry"),
    receipts: env.COMMANDER_RECEIPTS_DIR || path.join(env.TMPDIR || os.tmpdir(), "claude-handoff"),
  };
}

export const takeoverReceiptsFile = (task) => path.join(task, ".console", "takeovers.json");
export function readTakeoverReceipts(task) {
  const file = takeoverReceiptsFile(task);
  const receipts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  if (!Array.isArray(receipts) || receipts.some((r) => !Number.isSafeInteger(r.gen) || r.gen < 1)) throw new Error("takeovers.json 格式不符");
  return receipts;
}

export const newestTakeover = (task) => readTakeoverReceipts(task).reduce((top, r) => (r.gen > (top?.gen ?? 0) ? r : top), null);
export const isTakeover = (receipt, { sessionId, pane, socket, scope = "" }) =>
  !!receipt && receipt.session === sessionId && receipt.pane === pane && receipt.socket === socket && receipt.scope === scope;

/**
 * The takeover receipt that makes this session the commander of this herdr pane: the pane's own registry entry names
 * the task, and that task's newest takeover receipt names this session in this pane, socket and herdr session. A worker bound to
 * the task, or a spare session sharing the pane, has none.
 */
export function commanderReceipt(sessionId = process.env.CLAUDE_CODE_SESSION_ID, env = process.env) {
  const pane = env.HERDR_PANE_ID, socket = env.HERDR_SOCKET_PATH, scope = env.HERDR_SESSION ?? "";
  if (!sessionId || env.HERDR_ENV !== "1" || !pane || !socket) return null;
  try {
    const own = path.join(scopePaths(env).registry, `${herdrKey([socket, scope, pane])}.json`);
    const task = fs.realpathSync(JSON.parse(fs.readFileSync(own, "utf8")).task);
    // Only the newest generation: a resumed predecessor in its old pane is not the commander any more.
    const newest = newestTakeover(task);
    return isTakeover(newest, { sessionId, pane, socket, scope }) ? { task, gen: newest.gen } : null;
  } catch { return null; }
}

// Receipt values are shell-like double-quoted strings, not executable shell input.
export function parseReceipt(text) {
  const line = text.trim();
  if (!line.startsWith("handoff-receipt ") || /[\r\n]/.test(line)) throw new Error("receipt 格式錯誤");
  const fields = {};
  let rest = line.slice("handoff-receipt ".length);
  while (rest) {
    const m = rest.match(/^([a-z_]+)=("(?:[^"\\]|\\["\\])*"|[^\s"]+)(?:\s+|$)/);
    if (!m || Object.hasOwn(fields, m[1])) throw new Error("receipt 格式錯誤");
    fields[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    rest = rest.slice(m[0].length);
  }
  // `-` marks an empty field: doc-only handoffs have no worktree or generation.
  for (const [k, v] of Object.entries(fields)) if (v === "-") fields[k] = null;
  if (!absolute(fields.doc) || (fields.worktree != null && !absolute(fields.worktree))) throw new Error("receipt 缺少絕對路徑 doc／worktree");
  if (fields.gen != null && !/^\d+$/.test(fields.gen)) throw new Error("receipt gen 格式錯誤");
  return fields;
}

function files(dir, accepts) {
  try { return fs.readdirSync(dir).filter(accepts).sort().map((name) => path.join(dir, name)); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

// One bad file must not blank the board: a file whose owner can be named only
// doubts that task, and a file with no nameable owner doubts every unclaimed session.
const UNKNOWN = "\0unknown";
const isRecord = (r) => !!r && typeof r === "object" && !Array.isArray(r);
const validEntry = (r) => isRecord(r) && r.host === "herdr" && absolute(r.task) && typeof r.handle === "string" && /^\S+:\S+$/.test(r.handle) && r.scope && absolute(r.scope.socket_path) && typeof r.scope.session === "string" && (r.session_id == null || (typeof r.session_id === "string" && r.session_id)) && Number.isFinite(atMillis(r.at));
// Pre-herdr registrations carry only {task, at}; they still own their task's receipts but no pane.
export const legacyEntry = (r) => isRecord(r) && !("host" in r) && absolute(r.task) && Number.isFinite(atMillis(r.at)) && Object.keys(r).every((k) => k === "task" || k === "at");

// A fork-task commander binds the state folder while workers' receipts point into the notes folder.
// A notes README naming a state folder (`state: <path>` or 「待辦正本：魔改版任務 <path>」) makes them one owner.
const STATE_LINE = /^state:[ \t]*(\S.*?)[ \t]*$/m;
const FORK_LINE = /^待辦正本：魔改版任務[ \t]*([^\s（(]+)/m;
export function taskIdentity(task, env = process.env) {
  let readme;
  try { readme = fs.readFileSync(path.join(task, "README.md"), "utf8"); }
  catch { return task; }
  const named = (readme.match(STATE_LINE) ?? readme.match(FORK_LINE))?.[1].replace(/^~(?=\/)/, env.HOME || os.homedir());
  const state = normalize(named);
  return state && fs.existsSync(path.join(state, "task-state.json")) ? state : task;
}

const WORKTREE_LINE = /^Worktree[:：][ \t]*(\S.*?)[ \t]*$/m;

/**
 * What a task folder records about a worktree outside TMPDIR (a reboot empties the receipts there): handoff docs under
 * lines/<line>/, whose `Worktree:` spawn-handoff requires to equal the receipt's, and task-state.json lines.
 * `current`: the newest doc of a line, or a line, names it and is not older than the checkout now at that path.
 * `mentioned`: the path, or one inside it, appears anywhere. Throws when a record cannot be read.
 */
function worktreeRecord(task, root, env) {
  const born = fs.statSync(path.join(root, ".git")).birthtimeMs;
  const home = env.HOME || os.homedir();
  const spellings = [root, ...(within(root, home) ? [`~${root.slice(home.length)}`] : [])];
  const pattern = new RegExp(`(?:${spellings.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}_-])`, "u");
  let current = false;
  let mentioned = false;
  for (const dir of files(path.join(task, "lines"), () => true)) {
    if (!fs.statSync(dir).isDirectory()) continue;
    let newest = null;
    for (const file of files(dir, (n) => /^handoff.*\.md$/.test(n))) {
      const text = fs.readFileSync(file, "utf8");
      const value = text.match(WORKTREE_LINE)?.[1];
      const worktree = normalize(value);
      if (within(worktree, root) || pattern.test(text)) mentioned = true;
      const gen = Number(path.basename(file).match(/^handoff-v(\d+)\.md$/)?.[1] ?? 0);
      if (value && gen > (newest?.gen ?? 0)) newest = { gen, worktree, file };
    }
    if (newest?.worktree === root && fs.statSync(newest.file).mtimeMs >= born) current = true;
  }
  const state = path.join(task, "task-state.json");
  if (fs.existsSync(state)) {
    for (const line of JSON.parse(fs.readFileSync(state, "utf8")).lines ?? []) {
      const worktree = normalize(line.worktree);
      if (worktree === root && !(atMillis(line.closedAt) < born)) current = true;
      if (within(worktree, root)) mentioned = true;
    }
  }
  return { current, mentioned };
}

/** Task notes folders that registrations and handoff receipts point at; the caller decides which one it wants. */
export function noteFolderCandidates(env = process.env) {
  const folders = new Set();
  for (const entry of readCommanderScope({ env }).entries) folders.add(entry.task);
  const { receipts } = scopePaths(env);
  const names = [];
  for (const dir of [path.join(receipts, "spawned"), receipts]) {
    try { for (const name of fs.readdirSync(dir)) if (/\.(receipt|handed-off)$/.test(name)) names.push(path.join(dir, name)); } catch {}
  }
  for (const file of names) {
    let receipt;
    try { receipt = parseReceipt(fs.readFileSync(file, "utf8")); } catch { continue; }
    const at = receipt.doc.lastIndexOf(`${path.sep}lines${path.sep}`);
    folders.add(at > 0 ? receipt.doc.slice(0, at) : path.dirname(receipt.doc));
  }
  return [...folders];
}

export function readCommanderScope({ env = process.env, selfHandle = env.HERDR_PANE_ID || env.ORCA_TERMINAL_HANDLE, sessionId = env.CLAUDE_CODE_SESSION_ID, socketPath = env.HERDR_SOCKET_PATH, socketSession = env.HERDR_SESSION ?? "", ownPane = true } = {}) {
  const { registry, receipts } = scopePaths(env);
  let entries = [];
  // Before one pane's newest binding hides the tasks it named earlier.
  let registered = [];
  const legacy = [];
  const latest = new Map();
  const relays = new Map();
  const doubt = new Map();
  const identities = new Map();
  const owner = (t) => {
    if (t === UNKNOWN) return t;
    if (!identities.has(t)) identities.set(t, taskIdentity(t, env));
    return identities.get(t);
  };
  const doubtOf = (task, why) => { if (!doubt.has(owner(task))) doubt.set(owner(task), why); };
  let reason = null;
  try {
    for (const file of files(registry, (n) => n.endsWith(".json"))) {
      let r;
      try { r = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch { doubtOf(UNKNOWN, `registry 無法解析：${file}`); continue; }
      if (legacyEntry(r)) { if (normalize(r.task)) legacy.push({ task: normalize(r.task) }); continue; }
      if (!validEntry(r) || !normalize(r.task) || !normalize(r.scope.socket_path)) {
        doubtOf(isRecord(r) && absolute(r.task) && normalize(r.task) ? normalize(r.task) : UNKNOWN, `registry 格式錯誤：${file}`);
        continue;
      }
      entries.push({ ...r, task: normalize(r.task), scope: { ...r.scope, socket_path: normalize(r.scope.socket_path) } });
    }
    registered = [...entries];
    const current = new Map();
    for (const entry of entries.sort((a, b) => atMillis(b.at) - atMillis(a.at))) {
      const key = `${entry.scope.socket_path}\0${entry.scope.session}\0${entry.handle}`;
      if (!current.has(key)) current.set(key, entry);
    }
    entries = [...current.values()];
    const tasks = [...new Set([...entries, ...legacy].map((e) => e.task))];
    for (const file of [...files(path.join(receipts, "spawned"), (n) => n.endsWith(".receipt")), ...files(receipts, (n) => n.endsWith(".handed-off"))]) {
      let text, r, mtime;
      try { text = fs.readFileSync(file, "utf8"); mtime = fs.statSync(file).mtimeMs; }
      catch (e) { if (e.code === "ENOENT") continue; doubtOf(UNKNOWN, `receipt 無法讀取：${file}`); continue; }
      try { r = parseReceipt(text); }
      catch (e) {
        // Only a receipt that points into a registered task's lines/ can change who owns what.
        for (const task of tasks) if (text.includes(path.join(task, "lines") + path.sep)) doubtOf(task, `${e.message}：${file}`);
        continue;
      }
      const doc = normalize(r.doc);
      const worktree = r.worktree == null ? null : normalize(r.worktree);
      for (const task of tasks) {
        const root = path.join(task, "lines");
        if (!doc || !within(doc, root) || doc === root) continue;
        const parts = path.relative(root, doc).split(path.sep);
        if (parts.length < 2) { doubtOf(task, `receipt doc 不在工作線資料夾內：${file}`); continue; }
        if (r.worktree != null && !worktree) { doubtOf(task, `receipt 路徑無法確認：${file}`); continue; }
        const key = `${task}\0${parts[0]}`;
        // A doc-only receipt replaces its tab's launch receipt; it proves no worktree, so ownership never reads it.
        if (!worktree) {
          if (!(relays.get(key)?.at > mtime)) relays.set(key, { ...r, worktree: null, task, line: parts[0], gen: 0, at: mtime, file });
          continue;
        }
        const candidate = { ...r, worktree, task, line: parts[0], gen: Number(r.gen || 0), at: mtime, file };
        const old = latest.get(key);
        if (!old || candidate.gen > old.gen || (candidate.gen === old.gen && candidate.at > old.at)) latest.set(key, candidate);
      }
    }
  } catch (e) { reason = `無法確認歸屬（${e.message}）`; }
  // The default herdr server sets no HERDR_SESSION; registrations record that as "".
  const socketMatches = (r) => !!socketPath && normalize(r.scope.socket_path) === normalize(socketPath) && r.scope.session === socketSession;
  // Session ids are globally unique; pane handles are only unique inside a socket scope.
  const mine = entries.filter((r) => (sessionId && r.session_id === sessionId) || (selfHandle && r.handle === selfHandle && socketMatches(r))).sort((a, b) => atMillis(b.at) - atMillis(a.at))[0];
  const task = reason ? null : mine?.task ?? null;
  const self = task && owner(task);
  const receiptsByTask = new Map();
  for (const r of latest.values()) {
    if (!receiptsByTask.has(owner(r.task))) receiptsByTask.set(owner(r.task), new Set());
    receiptsByTask.get(owner(r.task)).add(r.worktree);
  }
  function owners(target) {
    const cwd = normalize(target.cwd || target.worktreePath || target.path);
    const handle = target.handle || target.paneKey;
    const alive = target.alive ?? !!target.agent;
    const byPane = entries.filter((r) => handle === r.handle && (!socketPath || socketMatches(r))).map((r) => owner(r.task));
    const byReceipt = alive ? [...receiptsByTask].filter(([, set]) => set.has(cwd)).map(([t]) => t) : [];
    return new Set([...byPane, ...byReceipt]);
  }
  // Only for closing: a worktree no receipt names any more is this task's when its own records say so and no other task's do.
  function closable(target, worktree) {
    const root = normalize(worktree);
    if (!root || !within(normalize(target.cwd || target.path), root)) return refused("目標不在要關閉的 worktree 內");
    if (target.sessionId && registered.some((r) => r.session_id === target.sessionId && owner(r.task) !== self)) return refused("這個 session 屬於其他已登記任務");
    let recorded = false;
    try {
      for (const folder of new Set([...registered, ...legacy].map((r) => r.task))) {
        const { current, mentioned } = worktreeRecord(folder, root, env);
        if (owner(folder) === self) recorded ||= current;
        else if (mentioned) return refused(`這個 worktree 也記在其他已登記任務（${folder}）`);
      }
    } catch (e) { return refused(`worktree 的記錄無法確認（${e.message}）`); }
    return recorded ? { ok: true } : null;
  }
  // For opening/starting a pane in a worktree: allow a freshly created worktree (`creating === "new"`) or an active
  // (non-closed) line registered in this task's task-state.json (`creating === "open"`), provided no other task mentions it.
  function openable(target, creating) {
    if (creating !== "new" && creating !== "open") return null;
    const root = normalize(target.path || target.cwd);
    if (!root) return refused("目標工作目錄無法確認");
    const hasGit = fs.existsSync(path.join(root, ".git"));
    try {
      const foreignFolders = new Set();
      for (const folder of new Set([...registered, ...legacy].map((r) => r.task))) {
        if (owner(folder) === self) continue;
        foreignFolders.add(folder);
        const resolvedOwner = owner(folder);
        if (resolvedOwner && resolvedOwner !== UNKNOWN) foreignFolders.add(resolvedOwner);
      }
      for (const folder of foreignFolders) {
        if (hasGit && worktreeRecord(folder, root, env).mentioned) {
          return refused(`這個 worktree 也記在其他已登記任務（${folder}）`);
        }
      }
      if (creating === "new") return { ok: true };
      const stateFile = path.join(self, "task-state.json");
      if (fs.existsSync(stateFile)) {
        for (const line of JSON.parse(fs.readFileSync(stateFile, "utf8")).lines ?? []) {
          if (line.status !== "closed" && !line.closedAt && normalize(line.worktree) === root) return { ok: true };
        }
      }
    } catch (e) { return refused(`worktree 的記錄無法確認（${e.message}）`); }
    return null;
  }
  // The owners of the pane an unregistered session is standing in, or null: own live pane, matching session id, no unreadable records.
  function ownPaneOwners(target, claimed = owners(target)) {
    if (!ownPane || task || doubt.size || !selfHandle || target.handle !== selfHandle || !(target.alive ?? !!target.agent)) return null;
    if (!sessionId || sessionId !== target.sessionId) return null;
    return claimed;
  }
  function mutation(target, { closing = null, creating = null } = {}) {
    if (reason) return refused(reason);
    const cwd = target.cwd || target.worktreePath || target.path;
    if (cwd && !normalize(cwd)) return refused("目標工作目錄無法確認");
    const claimed = owners(target);
    // A lone owning task may be worked on from its own pane even when this session is not registered yet.
    const sole = ownPaneOwners(target, claimed)?.size === 1 ? true : null;
    if (sole === null && [...claimed].some((t) => t !== self)) return refused("這個 session 屬於其他已登記任務");
    const own = target.handle === selfHandle && (target.alive ?? !!target.agent);
    if (task && doubt.has(self) && !own) return refused(`本任務的歸屬資料有問題（${doubt.get(self)}）`);
    // A doubted other task may own a session nobody claims right now.
    const foreign = [...doubt].find(([t]) => t !== self);
    if (foreign && !claimed.has(self) && !own) return refused(`無法確認這個 session 是否屬於其他任務（${foreign[1]}）`);
    if (!task) return { ok: true };
    if ((target.handle === selfHandle && (target.alive ?? !!target.agent)) || claimed.has(self)) return { ok: true };
    // Path-only checks also protect a worktree after its last agent has exited.
    if (!target.handle && receiptsByTask.get(self)?.has(normalize(target.path || target.cwd))) return { ok: true };
    const closed = closing && closable(target, closing);
    if (closed) return closed;
    const opened = !target.handle && creating && openable(target, creating);
    if (opened) return opened;
    return refused(`這個 session 不在本任務內：它若是本任務的工作線，請它執行 console.mjs task-bind <任務資料夾> 後再送；要改用 herdr agent prompt 等方式繞過，先問 ${ownerName()}`);
  }
  function visible(target) {
    if (reason) return false;
    if (!task) return true;
    const claimed = owners(target);
    return ![...claimed].some((t) => t !== self) && (target.handle === selfHandle || claimed.has(self));
  }
  function continuation(origin, target) {
    const decision = mutation(origin);
    if (!decision.ok) return decision;
    if (!normalize(origin.cwd) || normalize(origin.cwd) !== normalize(target.cwd)) return refused("交棒目標的工作目錄已變更");
    const targetOwners = owners(target);
    // Own-pane handoff inside one owning task: the successor may be a fresh, unregistered session there.
    const sole = ownPaneOwners(origin);
    if (!(sole?.size === 1 && [...targetOwners].every((t) => sole.has(t))) && [...targetOwners].some((t) => t !== self)) return refused("交棒目標屬於其他已登記任務");
    return { ok: true, sessionId: target.sessionId };
  }
  const notice = doubt.size ? `${doubt.size} 筆歸屬資料無法讀取，相關操作暫停（${[...doubt.values()][0]}）` : null;
  return { task, key: task || "global", reason, notice, identity: mine ? { selfHandle: mine.handle, sessionId: mine.session_id, socketPath: mine.scope.socket_path, socketSession: mine.scope.session } : null, entries, receipts: [...latest.values()], relays: [...relays.values()], sameTask: (other) => !!self && owner(other) === self, mutation, visible, continuation };
}

// The same proof a commander has for its own pane: the pane is bound to this task in the registry,
// and the host shows this exact session alive in that pane. `snapshot` is herdr's `api snapshot` from that socket.
export function currentCommander(task, { pane, session, socket, scope = "" } = {}, snapshot, env = process.env) {
  if (!pane || !session || !normalize(socket) || !normalize(task)) return false;
  const registry = readCommanderScope({ env, selfHandle: pane, sessionId: session, socketPath: socket, socketSession: scope });
  if (registry.reason) return false;
  const binding = registry.entries.find((r) => r.handle === pane && r.scope.socket_path === normalize(socket) && r.scope.session === scope);
  if (!binding || binding.session_id !== session || taskIdentity(binding.task, env) !== taskIdentity(normalize(task), env)) return false;
  const agent = snapshot?.agents?.find((entry) => entry.pane_id === pane);
  return agent?.agent_session?.kind === "id" && agent.agent_session.value === session;
}

// Python's json.dumps (ensure_ascii, ", " separators) of the values, hashed: the launcher's scope and registry keys.
export function herdrKey(values) {
  const json = `[${values.map((v) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)).join(", ")}]`;
  return createHash("sha256").update(json, "utf8").digest("hex");
}

export function scopeName(key) {
  return key === "global" ? "global" : createHash("sha256").update(key).digest("hex").slice(0, 24);
}

export function scopeStatePath(home, name, scope = readCommanderScope()) {
  return scope.key === "global" ? path.join(home, name) : path.join(home, "scopes", scopeName(scope.key), name);
}

export function targetFromTerminal(t, agent = null) {
  return { handle: t.handle, paneKey: `${t.tabId}:${t.leafId}`, cwd: t.cwd || t.worktreePath, agent, alive: t.agentAlive ?? !!agent, sessionId: t.sessionId ?? agent?.sessionId };
}

// Take a fresh snapshot and registry on every action, never trust a previous listing.
export function checkMutation(manager, target, expected = null, actor = null) {
  let scope = readCommanderScope(actor ?? {});
  if (scope.reason) return scope.mutation(target);
  // Without ownership data only the identity of a targeted session is left to check.
  if (!scope.entries.length && !scope.receipts.length && !scope.notice && !expected?.sessionId) return { ok: true };
  let snap;
  try { snap = manager.snapshot(); }
  catch { return refused("無法重新讀取 session 身分"); }
  const targets = snap.terminals.map((t) => targetFromTerminal(t, snap.ps.flatMap((w) => w.agents || []).find((a) => a.paneKey === `${t.tabId}:${t.leafId}`)));
  scope = readCommanderScope(actor ?? { sessionId: targets.find((t) => t.handle === manager.selfHandle())?.sessionId || process.env.CLAUDE_CODE_SESSION_ID });
  if (scope.reason) return scope.mutation(target);
  if (target.handle) {
    const live = targets.find((t) => t.handle === target.handle);
    if (!live) return refused("session 已離線，無法確認歸屬");
    if (expected?.sessionId && expected.sessionId !== live.sessionId) return refused(`session 身分已變更（預期 ${expected.sessionId}、herdr 回報 ${live.sessionId || "（空）"}）`);
    if (target.continuationOf) {
      const origin = targets.find((t) => t.handle === target.continuationOf);
      if (!origin || (expected?.sourceSessionId && origin.sessionId !== expected.sourceSessionId)) return refused("交棒來源的 session 身分已變更");
      return scope.continuation(origin, live);
    }
    return scope.mutation(live, { closing: target.closing });
  }
  const p = normalize(target.path || target.cwd);
  if (!p) return refused("缺少目標的絕對路徑");
  const live = targets.filter((t) => normalize(t.cwd) && within(normalize(t.cwd), p));
  for (const t of live) { const decision = scope.mutation(t, { closing: target.closing }); if (!decision.ok) return decision; }
  // A path belongs to every receipt pointing at it, even after the pane closes.
  const owned = scope.receipts.filter((r) => r.worktree === p);
  if (owned.some((r) => !scope.sameTask(r.task))) return refused("這個 worktree 屬於其他已登記任務");
  return scope.mutation({ path: p, alive: true }, { closing: target.closing, creating: target.creating });
}

// Cache handoff is a continuation of a console action, not a new global action
// by the worker. Only the handing record for this exact session delegates it.
export function cacheHandoffActor(handle, sessionId, env = process.env) {
  const registry = readCommanderScope({ env });
  if (registry.reason) return null;
  const home = dataHome(env, os.homedir());
  for (const task of new Set(registry.entries.map((r) => r.task))) {
    let state;
    try { state = JSON.parse(fs.readFileSync(scopeStatePath(home, "keepalive.json", { key: task }), "utf8")); }
    catch { continue; }
    for (const rec of Object.values(state)) {
      if (rec?.phase !== "handing" || rec.handle !== handle || !sessionId || rec.sessionId !== sessionId || !rec.authority || Date.now() - rec.handAt > 24 * 60 * 60 * 1000) continue;
      const scope = readCommanderScope({ env, ...rec.authority });
      if (!scope.reason && scope.task === task) return rec.authority;
    }
  }
  return null;
}

// ps dates follow the caller's language, and a Rex tab and a herdr pane may differ: one language makes one stamp.
export function processStamp(pid) {
  const res = spawnSync("ps", ["-o", "lstart=", "-o", "command=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
  return res.status === 0 ? res.stdout.trim() : null;
}

function newestInRex(task) {
  try { const newest = newestTakeover(task); return isRexHandle(newest?.pane) ? newest : null; } catch { return null; }
}

const GUARD_STALE_MS = 30_000;

export function acquireWatcher(home, scope, { takeover = false } = {}) {
  if (scope.reason) return refused(scope.reason);
  // A commander left open in herdr would otherwise re-arm over the one that moved to Rex.
  const current = scope.task && newestInRex(taskIdentity(scope.task));
  if (current && current.pane !== process.env.HERDR_PANE_ID) return refused(`總指揮已由 v${current.gen} 在 Rex 接手，本 session 不是現任，不掛 watcher`);
  const file = scopeStatePath(home, "watcher.json", scope);
  const guard = `${file}.guard`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.mkdirSync(guard); }
  catch (e) {
    // The guard lives only for one read-and-replace; an old one is left by a crash.
    let stale = false;
    try { stale = e.code === "EEXIST" && Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS; } catch {}
    if (!stale) return refused(`watcher 鎖正在更新，請幾秒後再試（${e.code}）`);
    try { fs.rmdirSync(guard); fs.mkdirSync(guard); }
    catch (again) { return refused(`watcher 鎖無法取得，可刪除 ${guard} 後再試（${again.code}）`); }
  }
  const token = `${process.pid}:${randomUUID()}`;
  try {
    let old = null;
    try { old = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (e) { if (e.code !== "ENOENT") return refused("watcher 鎖無法讀取"); }
    if (old) {
      if (!Number.isInteger(old.pid) || old.pid <= 1 || typeof old.token !== "string" || typeof old.stamp !== "string" || old.scope !== scope.key) return refused("watcher 鎖身分不符");
      let alive = false;
      try { process.kill(old.pid, 0); alive = true; } catch (e) { alive = e.code !== "ESRCH"; }
      if (alive) {
        const stamp = processStamp(old.pid);
        if (!stamp) return refused("無法確認 watcher 程序身分");
        // PID reuse leaves a stale lock; it does not authorize killing that process.
        if (stamp === old.stamp) {
          if (!takeover) return { ok: false, running: true };
          if (old.pid === process.pid) return refused("watcher 鎖身分不符");
          try { process.kill(old.pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") return refused("無法停止本任務 watcher"); }
        }
      }
      fs.unlinkSync(file);
    }
    const stamp = processStamp(process.pid);
    if (!stamp) return refused("無法確認新 watcher 程序身分");
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token, scope: scope.key, stamp }), { flag: "wx" });
    const release = () => {
      try { fs.mkdirSync(guard); } catch { return; }
      try { if (JSON.parse(fs.readFileSync(file, "utf8")).token === token) fs.unlinkSync(file); }
      catch {}
      finally { fs.rmdirSync(guard); }
    };
    return { ok: true, file, release };
  } finally { fs.rmdirSync(guard); }
}

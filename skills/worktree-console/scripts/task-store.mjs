import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { validateTaskState } from "./task-core-schema.mjs";

export function fail(code, message) { throw Object.assign(new Error(message), { code }); }
export function checked(state, validate = validateTaskState) {
  const result = validate(state);
  if (!result.ok) throw Object.assign(new Error(result.errors.map(({ path, message }) => `${path.replace(/^\$\./, "")}：${message}`).join("\n")), { code: "INVALID_STATE", errors: result.errors });
  return state;
}
function identity(pid) {
  try { return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).trim() || null; }
  catch { return null; }
}
let ownStart;
function processStart() { return ownStart ??= identity(process.pid); }
function syncDir(dir) {
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function atomicWrite(file, content, fault = () => {}) {
  const start = processStart();
  if (!start) fail("LOCK_IDENTITY", "無法核對程序啟動身分");
  const temp = path.join(path.dirname(file), `.wtc-${process.pid}-${Buffer.from(start).toString("base64url")}-${randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temp, "wx", 0o600);
    fault("write", file);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fault("beforeRename", file);
    fs.renameSync(temp, file);
    fault("afterRename", file);
    syncDir(path.dirname(file));
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
}
// Reads regenerate snapshots on every call; comparing content keeps unchanged files untouched while a missing or damaged one is still rewritten.
export function writeIfChanged(file, content, fault) {
  try { if (fs.readFileSync(file, "utf8") === content) return; } catch {}
  atomicWrite(file, content, fault);
}
// Reject symlinks, including intermediate directories; writes stay inside this task.
export function taskPath(root, relative, createParents = false) {
  if (typeof relative !== "string" || !relative || relative.includes("\\") || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) fail("UNSAFE_PATH", "必須使用任務內相對路徑，不可包含反斜線");
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) fail("UNSAFE_PATH", "路徑不可越界");
  let current = fs.realpathSync(root);
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || (i < parts.length - 1 && !stat.isDirectory())) fail("UNSAFE_PATH", "路徑不可經過連結或非目錄");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (i < parts.length - 1 && createParents) {
        try { fs.mkdirSync(current); }
        catch (created) {
          if (created.code !== "EEXIST") throw created;
          const stat = fs.lstatSync(current);
          if (stat.isSymbolicLink() || !stat.isDirectory()) fail("UNSAFE_PATH", "路徑不可經過連結或非目錄");
        }
      }
    }
  }
  return current;
}
const OLDER_BACKUPS = 20;
function dead(owner) {
  if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.start !== "string" || !owner.start) return false;
  const observed = identity(owner.pid);
  if (observed) return observed !== owner.start;
  try { process.kill(owner.pid, 0); return false; }
  catch (error) { return error.code === "ESRCH"; }
}
function pruneBackups(root, previousRevision) {
  const dir = taskPath(root, ".console");
  const older = fs.readdirSync(dir).filter((name) => /^previous-\d+\.json$/.test(name))
    .map((name) => ({ name, revision: Number(name.slice(9, -5)) }))
    .filter(({ revision }) => revision < previousRevision).sort((a, b) => b.revision - a.revision);
  for (const { name } of older.slice(OLDER_BACKUPS)) {
    const file = taskPath(root, `.console/${name}`);
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
  }
}
// Only a holder verified alive is worth waiting for; a lock of unknown or uncertain ownership is refused at once.
// A read regenerates every view under the lock; on a task with many items that can take a second or more while the panel and
// watcher poll, so a writer waits up to ~10 s before reporting LOCKED.
const LOCK_TRIES = 20;
function lock(root, fault = () => {}) {
  for (let attempt = 1; ; attempt++) {
    try { return holdFile(taskPath(root, ".console/transaction.lock", true), { fault }); }
    catch (error) {
      if (!error.live || attempt >= LOCK_TRIES) throw error;
      const wait = Number(process.env.TASK_LOCK_RETRY_MS);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number.isFinite(wait) && wait >= 0 ? wait : 500);
    }
  }
}
/** Holds `file` for this process until the returned release runs; a holder is replaced only once its process is gone. */
export function holdFile(file, { fault = () => {} } = {}) {
  const owner = { pid: process.pid, start: processStart(), token: randomUUID() };
  if (!owner.start) fail("LOCK_IDENTITY", "無法核對程序啟動身分");
  const candidate = `${file}.${owner.token}.owner`;
  atomicWrite(candidate, JSON.stringify(owner));
  try {
    try { fs.linkSync(candidate, file); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      let previous;
      let stat;
      try {
        stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink()) fail("LOCKED", "交易鎖身分不明");
        previous = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch { fail("LOCKED", "交易鎖身分不明，拒絕搶鎖"); }
      if (!Number.isSafeInteger(previous.pid) || previous.pid <= 0 || !previous.start || !previous.token) fail("LOCKED", "交易鎖身分不明");
      const observed = identity(previous.pid);
      if (observed === previous.start) throw Object.assign(new Error("另一個交易仍在執行"), { code: "LOCKED", live: true });
      if (!observed) {
        try { process.kill(previous.pid, 0); fail("LOCKED", "程序仍存活但無法核對啟動身分"); }
        catch (probe) { if (probe.code !== "ESRCH") throw probe; }
      }
      fault("beforeReclaim", file);
      // Arbitration belongs to this exact inode, never a replacement lock.
      const prefix = `${path.basename(file)}.reclaim-${stat.dev}-${stat.ino}-`;
      // The mkdir name itself carries identity: no empty-owner crash window.
      const gate = path.join(path.dirname(file), `${prefix}${owner.pid}-${Buffer.from(owner.start).toString("base64url")}-${owner.token}`);
      fs.mkdirSync(gate);
      try {
        fault("afterReclaimGate", file);
        for (const name of fs.readdirSync(path.dirname(file))) {
          if (!name.startsWith(prefix) || name === path.basename(gate)) continue;
          const match = name.slice(prefix.length).match(/^(\d+)-([A-Za-z0-9_-]+)-([0-9a-f-]{36})$/);
          if (!match || !dead({ pid: Number(match[1]), start: Buffer.from(match[2], "base64url").toString() })) fail("LOCKED", "另一個程序正在回收交易鎖");
          // UUID names are never reused; only remove our empty arbitration directories.
          fs.rmdirSync(path.join(path.dirname(file), name));
        }
        let fresh, freshOwner;
        // Gone means another reclaimer took it and already let go: this round lost, like any other replacement.
        try { fresh = fs.lstatSync(file); freshOwner = JSON.parse(fs.readFileSync(file, "utf8")); }
        catch (gone) { if (gone.code === "ENOENT") fail("LOCKED", "交易鎖已換代，拒絕回收"); throw gone; }
        if (fresh.dev !== stat.dev || fresh.ino !== stat.ino || freshOwner.token !== previous.token) fail("LOCKED", "交易鎖已換代，拒絕回收");
        fs.unlinkSync(file);
        try { fs.linkSync(candidate, file); } catch { fail("LOCKED", "另一個交易已取得鎖"); }
      } finally { fs.rmdirSync(gate); }
    }
    syncDir(path.dirname(file));
    // Preserve orphan files: Node cannot portably unlink relative to a verified
    // directory descriptor, and even the task root can be replaced by a symlink.
  } finally { fs.rmSync(candidate, { force: true }); }
  return () => {
    const current = JSON.parse(fs.readFileSync(file, "utf8"));
    if (current.token === owner.token) { fs.unlinkSync(file); syncDir(path.dirname(file)); }
  };
}
export function readTask(root, validate = validateTaskState) {
  return checked(JSON.parse(fs.readFileSync(taskPath(root, "task-state.json"), "utf8")), validate);
}
function commitLocked(root, { commandId, expectedRevision, actor, requestHash, apply, fault = () => {}, generate, validate = validateTaskState, command }) {
  if (typeof commandId !== "string" || !commandId.trim()) fail("COMMAND_ID", "必須提供 commandId");
  const old = readTask(root, validate);
  const replay = old.events.find((event) => event.commandId === commandId && event.result !== undefined);
  if (replay) {
    if (replay.requestHash !== requestHash) fail("COMMAND_ID_CONFLICT", "同一 commandId 不可用於不同指令內容或身分");
    return { result: replay.result, revision: replay.revision, replay: true, viewErrors: generate ? generate(old) : [] };
  }
  if (expectedRevision !== old.revision) fail("REVISION_CONFLICT", "revision 已改變，請重讀後重新判斷");
  const next = structuredClone(old);
  const now = new Date().toISOString();
  const result = apply(next, now);
  next.revision++;
  next.updatedAt = now;
  next.events.push({ id: randomUUID(), revision: next.revision, entity: { type: "task", id: next.taskId }, actor, occurredAt: now, recordedAt: now, commandId, ...(command ? { command } : {}), requestHash, result });
  checked(next, validate);
  atomicWrite(taskPath(root, `.console/previous-${old.revision}.json`), JSON.stringify(old, null, 2) + "\n", fault);
  // Events and command receipts share the atomic snapshot's commit point.
  atomicWrite(taskPath(root, "task-state.json"), JSON.stringify(next, null, 2) + "\n", fault);
  pruneBackups(root, old.revision);
  const viewErrors = generate ? generate(next) : [];
  return { result, revision: next.revision, replay: false, viewErrors };
}
export function commitTask(root, transaction) {
  const release = lock(root, transaction.fault);
  try { return commitLocked(root, transaction); } finally { release(); }
}
/**
 * Many commands in one write: each step still records its own event and revision (the timeline and staleness read
 * per-command events), but the snapshot is written once, so a failing step leaves nothing behind. A thrown error
 * carries `batchIndex`. A resent batch (same batchId) replays when its hash matches.
 */
export function commitTaskBatch(root, { batchId, batchHash, expectedRevision, steps, fault = () => {}, generate, validate = validateTaskState }) {
  if (typeof batchId !== "string" || !batchId.trim()) fail("COMMAND_ID", "必須提供 batchId");
  const release = lock(root, fault);
  try {
    const old = readTask(root, validate);
    const recorded = old.events.filter((event) => event.batch?.id === batchId);
    if (recorded.length) {
      if (recorded[0].batch.hash !== batchHash) fail("COMMAND_ID_CONFLICT", "同一 batchId 不可用於不同指令清單");
      return { results: recorded.map((event) => event.result), revision: recorded.at(-1).revision, replay: true, viewErrors: generate ? generate(old) : [] };
    }
    if (expectedRevision !== old.revision) fail("REVISION_CONFLICT", "revision 已改變，請重讀後重新判斷");
    const next = structuredClone(old);
    const now = new Date().toISOString();
    const results = [];
    steps.forEach((step, index) => {
      try {
        const { command, actor, requestHash, result } = step(next, now, results);
        next.revision++;
        next.events.push({ id: randomUUID(), revision: next.revision, entity: { type: "task", id: next.taskId }, actor, occurredAt: now, recordedAt: now,
          commandId: `${batchId}:${index}`, command, requestHash, batch: { id: batchId, hash: batchHash, index, count: steps.length }, result });
        checked(next, validate);
        results.push(result);
      } catch (error) { error.batchIndex = index; throw error; }
    });
    next.updatedAt = now;
    atomicWrite(taskPath(root, `.console/previous-${old.revision}.json`), JSON.stringify(old, null, 2) + "\n", fault);
    atomicWrite(taskPath(root, "task-state.json"), JSON.stringify(next, null, 2) + "\n", fault);
    pruneBackups(root, old.revision);
    return { results, revision: next.revision, replay: false, viewErrors: generate ? generate(next) : [] };
  } finally { release(); }
}
export function withTaskLock(root, action, validate = validateTaskState) {
  const release = lock(root);
  try { return action(readTask(root, validate), (transaction) => commitLocked(root, { validate, ...transaction })); } finally { release(); }
}

export function readSmallFile(file) {
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 1024 * 1024) return;
      const bytes = Buffer.alloc(stat.size + 1);
      if (fs.readSync(fd, bytes) !== stat.size || fs.fstatSync(fd).mtimeMs !== stat.mtimeMs) return;
      return bytes.subarray(0, stat.size);
    } finally { fs.closeSync(fd); }
  } catch { return undefined; }
}

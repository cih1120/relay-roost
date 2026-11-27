import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { noteFolderCandidates, taskIdentity } from "./commander-scope.mjs";
import { dataHome, logHome } from "./state-dirs.mjs";

export const CLOSED_DAYS = 14;
export const OWN_DAYS = 30;
export const NO_STATE_DAYS = 30;
export const ROUNDS_KEEP = 3;
// A superseded round still being looked at (a review in progress) stays until it has sat this long.
export const ROUND_IDLE_DAYS = 3;
export const PRUNE_DAYS = 14;
export const AUDIT_ROTATE_BYTES = 10 * 1048576;
const AUDIT_FILE = "herdr-audit.jsonl";
const DAY = 24 * 60 * 60 * 1000;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const LOG = /\.log$/i;
const PROFILE = /^\.?r\d+-chrome-|chrome.*profile/i;
const KEEP = /keep/i;
const PROTECTED_FILE = [/^readme/i, /^policy\.md$/i, /^decision-notes.*\.md$/i, /^decisions\.md$/i, /^handoff-v/i, KEEP];
const PROTECTED_DIR = [/^history$/i, KEEP];
const ROUND = /^(.+)-(\d+)$/;
const VENDORED = new Set([".git", "node_modules"]);

export const mib = (bytes) => `${(bytes / 1048576).toFixed(1)} MiB`;
const within = (root, target) => target === root || target.startsWith(root + path.sep);
const unix = (value) => value.split(path.sep).join("/");

function readState(dir) {
  for (const root of new Set([dir, taskIdentity(dir)])) {
    try { return { root, state: JSON.parse(fs.readFileSync(path.join(root, "task-state.json"), "utf8")) }; } catch {}
  }
  return null;
}

function measure(dir) {
  let bytes = 0, files = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { const inner = measure(full); bytes += inner.bytes; files += inner.files; }
    else { bytes += fs.lstatSync(full).size; files++; }
  }
  return { bytes, files };
}

/** Newest mtime of any file (or symlink) inside `dir`; directories only count when they hold nothing. `skip(full)` leaves a path out. */
function newestMtime(dir, skip = () => false) {
  let newest = -Infinity;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (skip(full)) continue;
    try { newest = Math.max(newest, entry.isDirectory() && !entry.isSymbolicLink() ? newestMtime(full, skip) : fs.lstatSync(full).mtimeMs); } catch {}
  }
  if (newest === -Infinity) { try { return fs.lstatSync(dir).mtimeMs; } catch { return -Infinity; } }
  return newest;
}

function hasKeep(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).some((entry) => KEEP.test(entry.name) || (entry.isDirectory() && hasKeep(path.join(dir, entry.name))));
}

const MD_LIMIT = 4 * 1048576;

function markdownIn(dir, out = { texts: [], oversized: false }) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) markdownIn(full, out);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      try {
        if (fs.statSync(full).size > MD_LIMIT) out.oversized = true;
        else out.texts.push(fs.readFileSync(full, "utf8"));
      } catch { out.oversized = true; }
    }
  }
  return out;
}

const decoded = (text) => text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => { try { return decodeURIComponent(run); } catch { return run; } });
const forms = (text) => [...new Set([text, decoded(text)].map((t) => t.normalize("NFC")))];

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

/** Notes folders (with lines/) whose README names `state` as their task state; TASK_CLEAN_NOTES_CANDIDATES (path list) replaces the registry lookup. */
function notesFor(state, env) {
  const listed = env.TASK_CLEAN_NOTES_CANDIDATES;
  const candidates = listed !== undefined ? listed.split(path.delimiter).filter(Boolean) : noteFolderCandidates(env);
  const found = new Set();
  for (const candidate of candidates) {
    const folder = real(candidate);
    if (folder && isDir(path.join(folder, "lines")) && real(taskIdentity(folder, env)) === state) found.add(folder);
  }
  return [...found];
}

/** id or label first, worktree basename only when neither hits; among several matches an unclosed line wins, else the latest close. */
function lineFor(lines, name) {
  let hits = lines.filter((l) => l.id === name || l.label === name);
  if (!hits.length) hits = lines.filter((l) => typeof l.worktree === "string" && path.basename(l.worktree) === name);
  const open = hits.find((l) => l.status !== "closed");
  if (open) return open;
  return hits.reduce((best, l) => (!best || Date.parse(l.closedAt) > Date.parse(best.closedAt) || !Number.isFinite(Date.parse(best.closedAt)) ? l : best), undefined);
}

/** Read-only: what a clean would move, and why everything else stays. */
export function planTaskClean({ dir, now = Date.now(), days = CLOSED_DAYS, env = process.env } = {}) {
  const plan = { dir, notes: null, resolvedFrom: null, notice: null, candidates: [], protectedSkipped: [], skippedLines: [], unsupported: null, files: 0, bytes: 0 };
  let notes;
  try { notes = fs.realpathSync(dir); } catch { plan.unsupported = `讀不到任務資料夾：${dir}`; return plan; }
  let found = readState(notes);
  if (found && !Array.isArray(found.state.lines)) { plan.unsupported = "task-state.json 沒有工作線清單，無法判定工作線結案時間，整個任務略過。"; return plan; }
  if (!found) {
    if (!isDir(path.join(notes, "lines"))) { plan.unsupported = "沒有任務狀態檔（task-state.json），也沒有 lines/，無法掃描，整個任務略過。"; return plan; }
    // .console/ is rewritten by every board refresh, so it says nothing about whether anyone still works in the folder.
    const quiet = now - newestMtime(notes, (full) => full === path.join(notes, ".console"));
    const idle = Math.max(Math.floor(quiet / DAY), 0);
    if (quiet < NO_STATE_DAYS * DAY) { plan.unsupported = `沒有任務狀態檔，最近 ${idle} 天內有更動（滿 ${NO_STATE_DAYS} 天沒更動才掃描），整個任務略過。`; return plan; }
    plan.notice = `沒有任務狀態檔，整個任務資料夾已 ${idle} 天沒更動，每個工作線資料夾都照未登記工作線的規則判斷。`;
    found = { root: notes, state: { lines: [] } };
  }
  if (!isDir(path.join(notes, "lines"))) {
    const matches = notesFor(real(found.root) ?? found.root, env).filter((folder) => folder !== notes);
    if (matches.length !== 1) {
      plan.unsupported = matches.length
        ? `${dir} 是任務狀態資料夾、沒有 lines/，但有多個筆記資料夾指向它，無法自動選：${matches.join("、")}。請改給其中一個筆記資料夾。`
        : `${dir} 是任務狀態資料夾、沒有 lines/，找不到對應的筆記資料夾，請改給筆記資料夾。`;
      return plan;
    }
    plan.resolvedFrom = notes;
    notes = matches[0];
  }
  plan.notes = notes;
  const blob = JSON.stringify(found.state);
  const linesRoot = path.join(notes, "lines");
  // A file named in the task's README, board.md or any note under lines/ is still in use by that text; unreadable or oversized notes protect everything.
  const docs = markdownIn(linesRoot);
  for (const name of fs.readdirSync(notes).filter((n) => /^(readme.*|board)\.md$/i.test(n))) {
    try { if (fs.statSync(path.join(notes, name)).size > MD_LIMIT) docs.oversized = true; else docs.texts.push(fs.readFileSync(path.join(notes, name), "utf8")); } catch { docs.oversized = true; }
  }
  const haystacks = forms(docs.texts.join("\n"));
  const referenced = (full) => [unix(path.relative(notes, full)), unix(path.relative(found.root, full)), full].some((ref) => ref && !ref.startsWith("..") && blob.includes(ref))
    || [unix(path.relative(notes, full)), path.basename(full)].flatMap(forms).some((ref) => haystacks.some((text) => text.includes(ref)));
  const unsure = () => (docs.oversized ? "引用文件過大或讀不到，無法核對，整批保護" : null);
  let folders = [];
  try { folders = fs.readdirSync(linesRoot, { withFileTypes: true }); } catch {}
  const add = (full, kind, bytes, files, why) => {
    const rel = unix(path.relative(notes, full));
    plan.candidates.push({ from: full, rel, trashRel: `${path.basename(notes)}/${rel}`, kind, bytes, files, why });
    plan.files += files;
    plan.bytes += bytes;
  };
  const skip = (full, why) => plan.protectedSkipped.push({ rel: unix(path.relative(notes, full)), why });
  // unregistered: browser profiles are judged by their own newest file; profilesOnly: the rest of the folder is still active.
  const walk = (current, inherited, why, { unregistered = false, profilesOnly = false } = {}) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) { if (!profilesOnly && (IMAGE.test(entry.name) || LOG.test(entry.name) || PROFILE.test(entry.name))) skip(full, "符號連結"); continue; }
      if (entry.isDirectory()) {
        if (claimed.has(full)) continue;
        const guarded = inherited ?? (PROTECTED_DIR.some((re) => re.test(entry.name)) ? "保護目錄" : null);
        if (PROFILE.test(entry.name)) {
          const reason = guarded ?? (hasKeep(full) ? "內含 keep 標記" : unsure() ?? (referenced(full) ? "任務狀態引用" : null));
          if (reason) { skip(full, reason); continue; }
          let reasonWhy = `${why}：瀏覽器 profile`;
          if (unregistered) {
            const quiet = now - newestMtime(full);
            if (quiet < days * DAY) continue;
            const idle = Math.floor(quiet / DAY);
            reasonWhy = `瀏覽器 profile 閒置 ${idle} 天`;
          }
          const size = measure(full);
          add(full, "profile", size.bytes, size.files, reasonWhy);
        } else walk(full, guarded, why, { unregistered, profilesOnly });
        continue;
      }
      if (profilesOnly || !entry.isFile() || !(IMAGE.test(entry.name) || LOG.test(entry.name))) continue;
      const reason = inherited ?? (PROTECTED_FILE.some((re) => re.test(entry.name)) ? "保護檔名" : unsure() ?? (referenced(full) ? "任務狀態引用" : null));
      if (reason) { skip(full, reason); continue; }
      add(full, IMAGE.test(entry.name) ? "screenshot" : "log", fs.lstatSync(full).size, 1, `${why}：${IMAGE.test(entry.name) ? "截圖" : "日誌"}`);
    }
  };
  const claimed = new Set();
  const sweepRound = (round, n, guard) => {
    const why = `被取代的輪次（保留最新 ${ROUNDS_KEEP} 輪）`;
    claimed.add(round);
    if (guard) { skip(round, guard); return; }
    if (unsure()) { skip(round, unsure()); return; }
    const idle = Math.floor((now - newestMtime(round)) / DAY);
    if (idle < ROUND_IDLE_DAYS) { skip(round, `被取代的輪次，但最近 ${Math.max(0, idle)} 天內有更動`); return; }
    const files = [];
    const collect = (current, inherited) => {
      let entries;
      try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { files.push({ full: current, reason: "讀不到" }); return; }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isSymbolicLink()) { files.push({ full, reason: "符號連結" }); continue; }
        if (entry.isDirectory()) { collect(full, inherited ?? (PROTECTED_DIR.some((re) => re.test(entry.name)) ? "保護目錄" : VENDORED.has(entry.name) ? "版本庫或套件目錄" : null)); continue; }
        if (!entry.isFile()) continue;
        const reason = inherited ?? (PROTECTED_FILE.some((re) => re.test(entry.name)) ? "保護檔名" : /\.md$/i.test(entry.name) ? "Markdown 文件" : referenced(full) ? "任務狀態引用" : null);
        files.push({ full, reason });
      }
    };
    collect(round, null);
    if (!files.length) return;
    if (files.every((f) => !f.reason)) { const size = measure(round); add(round, "round-dir", size.bytes, size.files, why); return; }
    for (const f of files) { if (f.reason) skip(f.full, f.reason); else add(f.full, "round-file", fs.lstatSync(f.full).size, 1, why); }
  };
  // Siblings `<name>-<N>` form one series; every round older than the newest ROUNDS_KEEP distinct N is superseded.
  const sweepRounds = (current, guard) => {
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    const series = new Map();
    for (const entry of entries) {
      const match = entry.isDirectory() && !PROFILE.test(entry.name) ? ROUND.exec(entry.name) : null;
      // `2026-11-01` is a date, not round 1 of `2026-11`: a series name needs something other than digits and dashes.
      if (match && /[^\d-]/.test(match[1])) series.set(match[1], [...(series.get(match[1]) ?? []), { entry, n: Number(match[2]) }]);
    }
    const old = new Set();
    for (const rounds of series.values()) {
      const kept = new Set([...new Set(rounds.map((r) => r.n))].sort((a, b) => b - a).slice(0, ROUNDS_KEEP));
      for (const round of rounds) {
        if (kept.has(round.n)) continue;
        old.add(round.entry.name);
        sweepRound(path.join(current, round.entry.name), round.n, guard ?? (PROTECTED_DIR.some((re) => re.test(round.entry.name)) ? "保護目錄" : null));
      }
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || old.has(entry.name) || PROFILE.test(entry.name) || VENDORED.has(entry.name)) continue;
      const inner = guard ?? (PROTECTED_DIR.some((re) => re.test(entry.name)) ? "保護目錄" : null);
      if (!inner) sweepRounds(path.join(current, entry.name), null);
    }
  };
  for (const folder of folders) {
    if (!folder.isDirectory() && !folder.isSymbolicLink()) continue;
    const rel = `lines/${folder.name}`;
    const full = path.join(linesRoot, folder.name);
    const line = lineFor(found.state.lines, folder.name);
    if (folder.isSymbolicLink()) { plan.skippedLines.push({ rel, why: "符號連結" }); continue; }
    if (KEEP.test(folder.name)) { plan.skippedLines.push({ rel, why: "路徑含 keep，整個資料夾保護" }); continue; }
    let real;
    try { real = fs.realpathSync(full); } catch { continue; }
    if (!within(notes, real)) { plan.skippedLines.push({ rel, why: "在任務資料夾之外" }); continue; }
    if (!line) {
      // Folder names are hand-picked and rarely match a registered line, so an unregistered folder is judged by its newest file.
      const quiet = now - newestMtime(full);
      const idle = Math.floor(quiet / DAY);
      if (quiet < days * DAY) {
        plan.skippedLines.push({ rel, why: `未登記工作線，最近 ${Math.max(idle, 0)} 天內有檔案更動` });
        sweepRounds(full, null);
        walk(full, null, "", { unregistered: true, profilesOnly: true });
        continue;
      }
      walk(full, null, `未登記工作線，資料夾閒置 ${idle} 天`, { unregistered: true });
      continue;
    }
    if (line.status !== "closed") { plan.skippedLines.push({ rel, why: "尚未結案" }); sweepRounds(full, null); continue; }
    const closed = Date.parse(line.closedAt);
    if (!Number.isFinite(closed)) { plan.skippedLines.push({ rel, why: "已結案但沒有可用的結案時間，無法判定" }); continue; }
    const age = Math.floor((now - closed) / DAY);
    if (now - closed < days * DAY) { plan.skippedLines.push({ rel, why: `結案才 ${age} 天，未滿 ${days} 天` }); continue; }
    walk(full, null, `工作線 ${line.id} 結案 ${age} 天`);
  }
  return plan;
}

export function renderPlan(plan, { limit = 30, hint = "確認後執行：console.mjs task-clean --yes" } = {}) {
  const out = [`清理預覽（${plan.dir}）`];
  if (plan.unsupported) return [...out, plan.unsupported];
  if (plan.notes) out.push(plan.resolvedFrom ? `掃描的筆記資料夾：${plan.notes}（由狀態資料夾 ${plan.resolvedFrom} 反查）` : `掃描的筆記資料夾：${plan.notes}`);
  if (plan.notice) out.push(plan.notice);
  const prune = plan.trashPrune?.batches ?? [];
  if (!plan.candidates.length && !plan.audit && !prune.length) out.push("沒有需要清理的檔案。");
  out.push(`會搬到垃圾桶：${plan.files} 個檔、${mib(plan.bytes)}（只讀，尚未動任何檔案）`);
  const sorted = [...plan.candidates].sort((a, b) => b.bytes - a.bytes);
  for (const c of sorted.slice(0, limit)) { const dirLike = c.kind === "profile" || c.kind === "round-dir"; out.push(`  ${c.rel}${dirLike ? "/" : ""}  ${mib(c.bytes)}${dirLike ? `（${c.files} 檔）` : ""}  ${c.why}`); }
  if (plan.audit) out.push(`  ${AUDIT_FILE}  ${mib(plan.audit.total)}，超過 ${mib(AUDIT_ROTATE_BYTES)}：前 ${plan.audit.lines} 行（${mib(plan.audit.bytes)}）搬到垃圾桶，留下最近 ${OWN_DAYS} 天`);
  if (sorted.length > limit) out.push(`  還有 ${sorted.length - limit} 項（--json 看全部）`);
  if (plan.protectedSkipped.length) {
    out.push(`保護略過 ${plan.protectedSkipped.length} 項：`);
    for (const p of plan.protectedSkipped.slice(0, 10)) out.push(`  ${p.rel}  ${p.why}`);
    if (plan.protectedSkipped.length > 10) out.push(`  還有 ${plan.protectedSkipped.length - 10} 項`);
  }
  if (plan.skippedLines.length) {
    const groups = new Map();
    for (const s of plan.skippedLines) { const key = s.why.replace(/\d+/g, "N"); groups.set(key, (groups.get(key) ?? 0) + 1); }
    out.push(`略過 ${plan.skippedLines.length} 個工作線：`);
    for (const [reason, count] of [...groups].sort((a, b) => b[1] - a[1])) out.push(`  ${count} 個：${reason}`);
    out.push("  例子：");
    for (const s of plan.skippedLines.slice(0, 10)) out.push(`    ${s.rel}  ${s.why}`);
    if (plan.skippedLines.length > 10) out.push(`  還有 ${plan.skippedLines.length - 10} 個（--json 看全部）`);
  }
  if (prune.length) {
    out.push(`垃圾桶裡超過 ${PRUNE_DAYS} 天的清理批次會永久刪除：${prune.length} 批、${prune.reduce((n, b) => n + b.files, 0)} 個檔、${mib(prune.reduce((n, b) => n + b.bytes, 0))}（只讀，尚未刪除）`);
    for (const b of prune) out.push(`  ${b.id}  ${b.createdAt.slice(0, 10)} 建立（${b.ageDays} 天前）  ${mib(b.bytes)}（${b.files} 檔）  ${b.root}`);
    out.push("  永久刪除後 --restore 無法還原；只刪本工具建立、有清單紀錄的批次，垃圾桶裡其他東西不動。");
  }
  if (plan.candidates.length || plan.audit || prune.length) out.push(hint);
  return out;
}

const logDir = (env) => path.resolve(logHome(env, os.homedir()));

/** Byte offset where the kept part of the audit log starts: the first line from the last `days` days, else the last `max` bytes. */
export function auditSplit(buffer, { now, days = OWN_DAYS, max = AUDIT_ROTATE_BYTES } = {}) {
  if (buffer.length <= max) return 0;
  const cutoff = now - days * DAY;
  let offset = 0, last = -Infinity, dated = false;
  const starts = [];
  while (offset < buffer.length) {
    const end = buffer.indexOf(10, offset);
    const next = end === -1 ? buffer.length : end + 1;
    starts.push(offset);
    const stamp = /"ts":"([^"]+)"/.exec(buffer.toString("utf8", offset, next))?.[1];
    const time = stamp ? Date.parse(stamp) : NaN;
    if (Number.isFinite(time)) { last = time; dated = true; }
    if (dated && last >= cutoff) return offset;
    offset = next;
  }
  if (dated) return buffer.length;
  return starts.find((start) => buffer.length - start <= max) ?? 0;
}

/** Read-only: the tool's own records past their age (transcript copies) and an over-size audit log. */
export function planOwnClean({ env = process.env, now = Date.now() } = {}) {
  const plan = { dir: "本工具自己的紀錄", candidates: [], protectedSkipped: [], skippedLines: [], unsupported: null, files: 0, bytes: 0, audit: null };
  const transcripts = path.join(logDir(env), "transcripts");
  let names = [];
  try { names = fs.readdirSync(transcripts, { withFileTypes: true }); } catch {}
  for (const entry of names) {
    if (!entry.isFile()) continue;
    const full = path.join(transcripts, entry.name);
    const stat = fs.lstatSync(full);
    const age = Math.floor((now - stat.mtimeMs) / DAY);
    if (age < OWN_DAYS) continue;
    plan.candidates.push({ from: full, rel: `transcripts/${entry.name}`, trashRel: `own/transcripts/${entry.name}`, kind: "transcript", bytes: stat.size, files: 1, why: `對話紀錄副本，${age} 天沒更新` });
    plan.files++;
    plan.bytes += stat.size;
  }
  const audit = path.join(homeDir(env), AUDIT_FILE);
  try {
    const buffer = fs.readFileSync(audit);
    const offset = auditSplit(buffer, { now });
    if (offset > 0) {
      const lines = buffer.subarray(0, offset).toString("utf8").split("\n").length - 1;
      plan.audit = { file: audit, bytes: offset, lines, total: buffer.length };
      plan.files++;
      plan.bytes += offset;
    }
  } catch {}
  return plan;
}

const homeDir = (env) => path.resolve(dataHome(env, os.homedir()));
const trashDir = (env) => path.resolve(env.WORKTREE_CONSOLE_TRASH_DIR || path.join(os.homedir(), ".Trash"));
const manifestFile = (id, env) => path.join(homeDir(env), "cleanups", `${id}.json`);
const stamp = (now) => new Date(now).toISOString().replace(/[-:.]/g, "");
const ID = /^\d{8}T\d{9}Z$/;

function digest(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1 << 20);
  const fd = fs.openSync(file, "r");
  try { for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return hash.digest("hex");
}

function signature(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return [`L ${fs.readlinkSync(target)}`];
  if (!stat.isDirectory()) return [`F ${stat.size} ${digest(target)}`];
  return fs.readdirSync(target).sort().flatMap((name) => signature(path.join(target, name)).map((line) => `${name}/${line}`));
}

/** rename first; across devices copy, verify the copy matches, and only then drop the source. */
export function moveEntry(from, to, { rename = fs.renameSync } = {}) {
  if (fs.existsSync(to)) throw new Error(`目的地已存在：${to}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { rename(from, to); return; } catch (error) { if (error.code !== "EXDEV") throw error; }
  fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true });
  if (signature(from).join("\n") !== signature(to).join("\n")) {
    fs.rmSync(to, { recursive: true, force: true });
    throw new Error("複製後核對不一致，原檔保留");
  }
  fs.rmSync(from, { recursive: true });
}

const publish = (file, parts) => {
  const temp = `${file}.tmp-clean-${process.pid}`;
  fs.writeFileSync(temp, Buffer.concat(parts));
  fs.renameSync(temp, file);
};

/** Archives the old part first, then replaces the log by temp+rename; lines appended meanwhile are carried over. */
function splitAuditFile(entry, now) {
  const buffer = fs.readFileSync(entry.from);
  const offset = auditSplit(buffer, { now });
  if (offset === 0) throw new Error("紀錄檔已不需要輪替");
  const removed = buffer.subarray(0, offset);
  fs.mkdirSync(path.dirname(entry.to), { recursive: true });
  if (fs.existsSync(entry.to)) throw new Error(`目的地已存在：${entry.to}`);
  fs.writeFileSync(entry.to, removed);
  if (fs.statSync(entry.to).size !== removed.length) throw new Error("垃圾桶備份大小不符，原檔保留");
  const current = fs.readFileSync(entry.from);
  if (current.length < buffer.length) throw new Error("紀錄檔在輪替中被改動，原檔保留");
  publish(entry.from, [buffer.subarray(offset), current.subarray(buffer.length)]);
  entry.bytes = offset;
}

const writeManifest = (manifest, env) => {
  const file = manifestFile(manifest.id, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
};

/** Moves every candidate into the Trash under one folder, manifest written before the first move. */
export function applyClean(plan, { env = process.env, now = Date.now(), io = {} } = {}) {
  const id = stamp(now);
  const root = path.join(trashDir(env), `worktree-console-clean-${id}`);
  const entries = plan.candidates.map((c) => ({ from: c.from, to: path.join(root, c.trashRel), kind: c.kind, bytes: c.bytes, files: c.files, state: "planned" }));
  const manifest = { id, createdAt: new Date(now).toISOString(), trashRoot: root, entries };
  if (plan.audit) entries.push({ from: plan.audit.file, to: path.join(root, "own", AUDIT_FILE), kind: "audit-split", bytes: plan.audit.bytes, files: 1, state: "planned" });
  writeManifest(manifest, env);
  const failed = [];
  for (const entry of entries) {
    try {
      if (entry.kind === "audit-split") splitAuditFile(entry, now);
      else {
        if (fs.lstatSync(entry.from).isSymbolicLink()) throw new Error("已變成符號連結");
        moveEntry(entry.from, entry.to, io);
      }
      entry.state = "moved";
    } catch (error) { entry.state = "failed"; failed.push({ from: entry.from, why: error.message }); }
  }
  writeManifest(manifest, env);
  const moved = entries.filter((e) => e.state === "moved");
  return { id, trashRoot: root, files: moved.reduce((n, e) => n + e.files, 0), bytes: moved.reduce((n, e) => n + e.bytes, 0), failed };
}

const batchRoot = (id, env) => path.join(trashDir(env), `worktree-console-clean-${id}`);

/** Read-only: batches this tool moved into the Trash (known from its manifests) that are older than `days`. Anything without a matching manifest is never listed. */
export function planTrashPrune({ env = process.env, now = Date.now(), days = PRUNE_DAYS } = {}) {
  const plan = { batches: [] };
  let names = [];
  try { names = fs.readdirSync(path.join(homeDir(env), "cleanups")); } catch { return plan; }
  for (const name of names.sort()) {
    const id = name.replace(/\.json$/, "");
    if (!name.endsWith(".json") || !ID.test(id)) continue;
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(manifestFile(id, env), "utf8")); } catch { continue; }
    const created = Date.parse(manifest?.createdAt);
    const root = batchRoot(id, env);
    if (manifest?.id !== id || manifest.prunedAt || !Number.isFinite(created) || now - created < days * DAY || manifest.trashRoot !== root) continue;
    if (!Array.isArray(manifest.entries) || !manifest.entries.some((e) => e.state === "moved" && !e.restored)) continue;
    const stat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) continue;
    let size = { bytes: 0, files: 0 };
    try { size = measure(root); } catch {}
    plan.batches.push({ id, root, createdAt: manifest.createdAt, ageDays: Math.floor((now - created) / DAY), bytes: size.bytes, files: size.files });
  }
  return plan;
}

/** Re-plans, then really deletes each expired batch folder and records prunedAt in its manifest (the manifest stays so --restore can explain). */
export function applyTrashPrune({ env = process.env, now = Date.now() } = {}) {
  const deleted = [], failed = [];
  for (const batch of planTrashPrune({ env, now }).batches) {
    // The manifest says the batch is gone before it goes, so a restore never reports "not found" for a deleted batch.
    let before = null;
    try {
      before = fs.readFileSync(manifestFile(batch.id, env), "utf8");
      const manifest = JSON.parse(before);
      for (const entry of manifest.entries) if (entry.state === "moved" && !entry.restored) entry.pruned = true;
      manifest.prunedAt = new Date(now).toISOString();
      writeManifest(manifest, env);
      fs.rmSync(batch.root, { recursive: true });
      deleted.push(batch);
    } catch (error) {
      if (before !== null && fs.existsSync(batch.root)) { try { writeManifest(JSON.parse(before), env); } catch {} }
      failed.push({ id: batch.id, root: batch.root, why: error.message });
    }
  }
  return { deleted, failed, files: deleted.reduce((n, b) => n + b.files, 0), bytes: deleted.reduce((n, b) => n + b.bytes, 0) };
}

export function restoreClean(id, { env = process.env, io = {} } = {}) {
  if (!ID.test(id ?? "")) return { ok: false, lines: ["清理編號格式不對（例：20261112T103000123Z）。"] };
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestFile(id, env), "utf8")); } catch { return { ok: false, lines: [`找不到清理清單：${manifestFile(id, env)}`] }; }
  const lines = [];
  let restored = 0, conflicts = 0;
  const gone = manifest.entries.filter((e) => e.pruned && !e.restored);
  if (gone.length) {
    const when = String(manifest.prunedAt ?? "").slice(0, 10) || "不明日期";
    return { ok: false, restored: 0, conflicts: 0, lines: [`清單 ${id} 的垃圾桶內容已在 ${when} 永久刪除（超過 ${PRUNE_DAYS} 天），${gone.length} 項無法還原。`] };
  }
  for (const entry of manifest.entries.filter((e) => !e.restored)) {
    const inTrash = fs.lstatSync(entry.to, { throwIfNoEntry: false });
    const original = fs.lstatSync(entry.from, { throwIfNoEntry: false });
    if (entry.state === "failed" || (entry.state === "planned" && !inTrash)) continue;
    if (!inTrash) { lines.push(`${original ? "已在原處" : "垃圾桶裡找不到，無法還原"}：${entry.from}`); if (original) entry.restored = true; continue; }
    if (entry.kind === "audit-split") {
      try { publish(entry.from, [fs.readFileSync(entry.to), original ? fs.readFileSync(entry.from) : Buffer.alloc(0)]); entry.restored = true; restored++; }
      catch (error) { lines.push(`還原失敗：${entry.from}（${error.message}）`); conflicts++; }
      continue;
    }
    if (original) { lines.push(`衝突，不覆蓋：${entry.from}（原路徑已有檔案；垃圾桶版本留在 ${entry.to}）`); conflicts++; continue; }
    try { moveEntry(entry.to, entry.from, io); entry.restored = true; restored++; }
    catch (error) { lines.push(`還原失敗：${entry.from}（${error.message}）`); conflicts++; }
  }
  if (manifest.entries.every((e) => e.restored || e.state === "failed")) manifest.restoredAt = new Date().toISOString();
  writeManifest(manifest, env);
  lines.unshift(`已還原 ${restored} 項${conflicts ? `，${conflicts} 項沒還原` : ""}（清單 ${id}）`);
  return { ok: conflicts === 0, restored, conflicts, lines };
}

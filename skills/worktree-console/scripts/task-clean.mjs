import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { taskIdentity } from "./commander-scope.mjs";

export const CLOSED_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const LOG = /\.log$/i;
const PROFILE = /^\.?r\d+-chrome-|chrome.*profile/i;
const KEEP = /^\.?keep/i;
const PROTECTED_FILE = [/^readme/i, /^policy\.md$/i, /^decision-notes.*\.md$/i, /^decisions\.md$/i, /^handoff-v/i, KEEP];
const PROTECTED_DIR = [/^history$/i, KEEP];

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

function hasKeep(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).some((entry) => KEEP.test(entry.name) || (entry.isDirectory() && hasKeep(path.join(dir, entry.name))));
}

/** Read-only: what a clean would move, and why everything else stays. */
export function planTaskClean({ dir, now = Date.now(), days = CLOSED_DAYS } = {}) {
  const plan = { dir, candidates: [], protectedSkipped: [], skippedLines: [], unsupported: null, files: 0, bytes: 0 };
  let notes;
  try { notes = fs.realpathSync(dir); } catch { plan.unsupported = `讀不到任務資料夾：${dir}`; return plan; }
  const found = readState(notes);
  if (!found || !Array.isArray(found.state.lines)) { plan.unsupported = "沒有 task-state.json，無法判定工作線結案時間，整個任務略過。"; return plan; }
  const blob = JSON.stringify(found.state);
  const referenced = (full) => [unix(path.relative(notes, full)), unix(path.relative(found.root, full)), full].some((ref) => ref && !ref.startsWith("..") && blob.includes(ref));
  const linesRoot = path.join(notes, "lines");
  let folders = [];
  try { folders = fs.readdirSync(linesRoot, { withFileTypes: true }); } catch {}
  const add = (full, kind, bytes, files, why) => {
    const rel = unix(path.relative(notes, full));
    plan.candidates.push({ from: full, rel, trashRel: `${path.basename(notes)}/${rel}`, kind, bytes, files, why });
    plan.files += files;
    plan.bytes += bytes;
  };
  const skip = (full, why) => plan.protectedSkipped.push({ rel: unix(path.relative(notes, full)), why });
  const walk = (current, inherited, why) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) { if (IMAGE.test(entry.name) || LOG.test(entry.name) || PROFILE.test(entry.name)) skip(full, "符號連結"); continue; }
      if (entry.isDirectory()) {
        const guarded = inherited ?? (PROTECTED_DIR.some((re) => re.test(entry.name)) ? "保護目錄" : null);
        if (PROFILE.test(entry.name)) {
          const reason = guarded ?? (hasKeep(full) ? "內含 keep 標記" : referenced(full) ? "任務狀態引用" : null);
          if (reason) { skip(full, reason); continue; }
          const size = measure(full);
          add(full, "profile", size.bytes, size.files, `${why}：瀏覽器 profile`);
        } else walk(full, guarded, why);
        continue;
      }
      if (!entry.isFile() || !(IMAGE.test(entry.name) || LOG.test(entry.name))) continue;
      const reason = inherited ?? (PROTECTED_FILE.some((re) => re.test(entry.name)) ? "保護檔名" : referenced(full) ? "任務狀態引用" : null);
      if (reason) { skip(full, reason); continue; }
      add(full, IMAGE.test(entry.name) ? "screenshot" : "log", fs.lstatSync(full).size, 1, `${why}：${IMAGE.test(entry.name) ? "截圖" : "日誌"}`);
    }
  };
  for (const folder of folders) {
    if (!folder.isDirectory() && !folder.isSymbolicLink()) continue;
    const rel = `lines/${folder.name}`;
    const full = path.join(linesRoot, folder.name);
    const line = found.state.lines.find((l) => l.id === folder.name || l.label === folder.name);
    if (folder.isSymbolicLink()) { plan.skippedLines.push({ rel, why: "符號連結" }); continue; }
    let real;
    try { real = fs.realpathSync(full); } catch { continue; }
    if (!within(notes, real)) { plan.skippedLines.push({ rel, why: "在任務資料夾之外" }); continue; }
    if (!line) { plan.skippedLines.push({ rel, why: "任務狀態沒有這條線，無法判定結案時間" }); continue; }
    if (line.status !== "closed") { plan.skippedLines.push({ rel, why: "尚未結案" }); continue; }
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
  out.push(`會搬到垃圾桶：${plan.files} 個檔、${mib(plan.bytes)}（只讀，尚未動任何檔案）`);
  const sorted = [...plan.candidates].sort((a, b) => b.bytes - a.bytes);
  for (const c of sorted.slice(0, limit)) out.push(`  ${c.rel}${c.kind === "profile" ? "/" : ""}  ${mib(c.bytes)}${c.kind === "profile" ? `（${c.files} 檔）` : ""}  ${c.why}`);
  if (sorted.length > limit) out.push(`  還有 ${sorted.length - limit} 項（--json 看全部）`);
  if (plan.protectedSkipped.length) {
    out.push(`保護略過 ${plan.protectedSkipped.length} 項：`);
    for (const p of plan.protectedSkipped.slice(0, 10)) out.push(`  ${p.rel}  ${p.why}`);
    if (plan.protectedSkipped.length > 10) out.push(`  還有 ${plan.protectedSkipped.length - 10} 項`);
  }
  if (plan.skippedLines.length) {
    out.push("略過的工作線：");
    for (const s of plan.skippedLines) out.push(`  ${s.rel}  ${s.why}`);
  }
  if (plan.candidates.length) out.push(hint);
  return out;
}

const homeDir = (env) => path.resolve(env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console"));
const trashDir = (env) => path.resolve(env.WORKTREE_CONSOLE_TRASH_DIR || path.join(os.homedir(), ".Trash"));
const manifestFile = (id, env) => path.join(homeDir(env), "cleanups", `${id}.json`);
const stamp = (now) => new Date(now).toISOString().replace(/[-:.]/g, "");
const ID = /^\d{8}T\d{9}Z$/;

function signature(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return [`L ${fs.readlinkSync(target)}`];
  if (!stat.isDirectory()) return [`F ${stat.size}`];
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
  writeManifest(manifest, env);
  const failed = [];
  for (const entry of entries) {
    try {
      if (fs.lstatSync(entry.from).isSymbolicLink()) throw new Error("已變成符號連結");
      moveEntry(entry.from, entry.to, io);
      entry.state = "moved";
    } catch (error) { entry.state = "failed"; failed.push({ from: entry.from, why: error.message }); }
  }
  writeManifest(manifest, env);
  const moved = entries.filter((e) => e.state === "moved");
  return { id, trashRoot: root, files: moved.reduce((n, e) => n + e.files, 0), bytes: moved.reduce((n, e) => n + e.bytes, 0), failed };
}

export function restoreClean(id, { env = process.env, io = {} } = {}) {
  if (!ID.test(id ?? "")) return { ok: false, lines: ["清理編號格式不對（例：20261112T103000123Z）。"] };
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestFile(id, env), "utf8")); } catch { return { ok: false, lines: [`找不到清理清單：${manifestFile(id, env)}`] }; }
  const lines = [];
  let restored = 0, conflicts = 0;
  for (const entry of manifest.entries.filter((e) => !e.restored)) {
    const inTrash = fs.lstatSync(entry.to, { throwIfNoEntry: false });
    const original = fs.lstatSync(entry.from, { throwIfNoEntry: false });
    if (entry.state === "failed" || (entry.state === "planned" && !inTrash)) continue;
    if (!inTrash) { lines.push(`${original ? "已在原處" : "垃圾桶裡找不到，無法還原"}：${entry.from}`); if (original) entry.restored = true; continue; }
    if (original) { lines.push(`衝突，不覆蓋：${entry.from}（原路徑已有檔案；垃圾桶版本留在 ${entry.to}）`); conflicts++; continue; }
    try { moveEntry(entry.to, entry.from, io); entry.restored = true; restored++; }
    catch (error) { lines.push(`還原失敗：${entry.from}（${error.message}）`); conflicts++; }
  }
  if (manifest.entries.every((e) => e.restored || e.state === "failed")) manifest.restoredAt = new Date().toISOString();
  writeManifest(manifest, env);
  lines.unshift(`已還原 ${restored} 項${conflicts ? `，${conflicts} 項沒還原` : ""}（清單 ${id}）`);
  return { ok: conflicts === 0, restored, conflicts, lines };
}

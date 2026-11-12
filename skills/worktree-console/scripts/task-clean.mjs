import fs from "node:fs";
import path from "node:path";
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
    plan.candidates.push({ from: full, rel: unix(path.relative(notes, full)), kind, bytes, files, why });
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

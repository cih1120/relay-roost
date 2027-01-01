import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { herdrKey, legacyEntry, normalize, scopeName, scopePaths, readCommanderScope, targetFromTerminal } from "./commander-scope.mjs";
import { readTaskFolder, unacked } from "./task-board.mjs";
import { tasksDirectory } from "./task-core-home.mjs";
import { readTask } from "./task-store.mjs";
import { dataHome } from "./state-dirs.mjs";
import { PENDING_FILE } from "./owner-name.mjs";

export const taskHome = (env = process.env) => tasksDirectory(env);
const inside = (root, file) => file.startsWith(root + path.sep);
function identity(env) {
  if (!env.HERDR_PANE_ID) throw new Error("任務模式需要 herdr 或 Rex，請在 herdr 或 Rex 分頁執行。");
  if (!path.isAbsolute(env.HERDR_SOCKET_PATH || "")) throw new Error("無法確認 herdr socket 路徑。");
  return [env.HERDR_SOCKET_PATH, env.HERDR_SESSION ?? "", env.HERDR_PANE_ID];
}
export const registryKey = (env = process.env) => herdrKey(identity(env));
const ownFile = (env) => path.join(scopePaths(env).registry, registryKey(env) + ".json");
export const hasOwnEntry = (env) => fs.existsSync(ownFile(env));
export function taskFolderReason(task) {
  try {
    if (!fs.statSync(task).isDirectory()) return "任務資料夾不存在或無法讀取。";
    fs.accessSync(task, fs.constants.R_OK | fs.constants.X_OK);
    if (fs.existsSync(path.join(task, "task-state.json"))) readTask(task);
    else fs.readFileSync(path.join(task, "board.md"), "utf8");
    return null;
  } catch (error) { return `任務資料夾不存在或無法讀取：${task}（${error.code}）`; }
}
// A global console runs from a repo checkout. An unbound herdr pane sitting in a folder some commander registered as a task is
// almost surely that task's commander that skipped the bind, so board and watch refuse it instead of showing every task.
export function unboundInTaskFolder(scope, cwd = process.cwd(), env = process.env) {
  if (!env.HERDR_PANE_ID || scope.task || scope.reason) return null;
  const here = normalize(cwd);
  const task = here && scope.entries.map((e) => e.task).find((t) => here === t || here.startsWith(t + path.sep));
  return task ? `這個分頁在任務資料夾 ${task} 裡但沒有綁定：先 console.mjs task-bind ${task}` : null;
}
export function taskBoardIntro(scope, env = process.env) {
  const reason = scope.reason || (scope.task && taskFolderReason(scope.task));
  return reason ? { blocked: true, lines: [reason, "重新綁定：console.mjs task-bind <資料夾>"] } : { blocked: false, lines: !scope.task && env.HERDR_PANE_ID ? ["任務模式：console.mjs task-new <名稱> 或 task-bind <資料夾>"] : [] };
}
export function bindTask(folder, env = process.env) {
  identity(env);
  return bindPane(env.HERDR_PANE_ID, folder, { env, workspaceId: env.HERDR_WORKSPACE_ID ?? "", sessionId: env.CLAUDE_CODE_SESSION_ID || null });
}
export function bindPane(handle, folder, { env = process.env, workspaceId = "", sessionId = null } = {}) {
  if (!handle || !/^\S+:\S+$/.test(handle)) throw new Error("無法確認要綁定的分頁代號。");
  if (!path.isAbsolute(env.HERDR_SOCKET_PATH || "")) throw new Error("無法確認 herdr socket 路徑。");
  const task = fs.realpathSync(folder);
  const reason = taskFolderReason(task);
  if (reason) throw new Error(reason);
  const file = path.join(scopePaths(env).registry, herdrKey([env.HERDR_SOCKET_PATH, env.HERDR_SESSION ?? "", handle]) + ".json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ host: "herdr", handle, scope: { socket_path: env.HERDR_SOCKET_PATH, session: env.HERDR_SESSION ?? "" }, task, workspace_id: workspaceId, session_id: sessionId, at: Date.now() / 1000 }) + "\n", { flag: "wx" });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
  return task;
}
export function newTask(name, { env = process.env, cwd = process.cwd(), now = new Date() } = {}) {
  identity(env);
  name = name.trim();
  const slug = name.replace(/[\s/\\]+/g, "-").replace(/[^\p{L}\p{N}_.-]/gu, "-");
  if (!name || /[\r\n]/.test(name) || !slug || /^\.+$/.test(slug)) throw new Error("請提供單行任務名稱。");
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const folder = path.join(taskHome(env), `${date}-${slug}`);
  fs.mkdirSync(taskHome(env), { recursive: true });
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "README.md"), `home: ${fs.realpathSync(cwd)}｜現任總指揮：${env.HERDR_PANE_ID}｜總指揮 v1\n\n# ${name}\n\n- board.md：工作線、待辦與已結事項。\n- ${PENDING_FILE}：等待回答的問題。\n- lines/：工作線筆記與報告。\n`);
  fs.writeFileSync(path.join(folder, "board.md"), "## 活著的線\n\n| 白話任務名 | worktree | session | HEAD | 狀態 | 下一步 | 卡在什麼 | 最後核對 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n\n## 待辦\n\n## 已結\n");
  fs.writeFileSync(path.join(folder, PENDING_FILE), "# 等待回答\n\n（無）\n");
  fs.mkdirSync(path.join(folder, "lines"));
  return bindTask(folder, env);
}
export function unbindTask(env = process.env) {
  fs.rmSync(ownFile(env), { force: true });
}
function bound(env) {
  identity(env);
  const scope = readCommanderScope({ env });
  if (scope.reason || !scope.task) throw new Error(scope.reason || "目前沒有綁定任務。");
  const reason = taskFolderReason(scope.task);
  if (reason) throw new Error(reason);
  return scope;
}
function worktreePaths(folder, scope) {
  const receipts = scope.receipts.filter((r) => r.task === scope.task).map((r) => r.worktree);
  return [...new Set([...folder.lines.map((r) => r.worktree?.replace(/^`|`$/g, "")), ...receipts].filter((p) => p && p !== "—").map((p) => path.resolve(p.replace(/^~(?=\/)/, os.homedir()))))];
}
function inspect(manager, scope, env) {
  const live = manager.snapshot().terminals.filter((t) => t.agentAlive && scope.visible(targetFromTerminal(t)));
  const folder = readTaskFolder(scope.task);
  if (folder.problems.length) throw new Error(folder.problems.join("；"));
  const worktrees = worktreePaths(folder, scope);
  const dirty = worktrees.filter((p) => {
    const result = spawnSync("git", ["-C", p, "status", "--porcelain"], { encoding: "utf8" });
    return result.status !== 0 || result.stdout.trim();
  });
  const blocked = live.some((t) => t.handle !== env.HERDR_PANE_ID) || dirty.length > 0;
  return { live, folder, worktrees, dirty, blocked };
}
const registryFiles = (registry) => { try { return fs.readdirSync(registry).filter((n) => n.endsWith(".json")); } catch (e) { if (e.code === "ENOENT") return []; throw e; } };
function retire(registry, name) {
  const history = path.join(registry, "history");
  fs.mkdirSync(history, { recursive: true });
  if (fs.realpathSync(history) !== path.join(fs.realpathSync(registry), "history")) throw new Error("拒絕搬移至越界的 history。");
  let destination = path.join(history, name);
  if (fs.existsSync(destination)) destination = path.join(history, `${name}.${randomUUID()}`);
  fs.renameSync(path.join(registry, name), destination);
}
// Other panes once bound to a closed task would keep claiming its receipts; nothing alive can still need them because live sessions block archive.
function retireTaskEntries(task, env) {
  const registry = scopePaths(env).registry;
  const own = registryKey(env) + ".json";
  return registryFiles(registry).filter((name) => {
    if (name === own) return false;
    try { return normalize(JSON.parse(fs.readFileSync(path.join(registry, name), "utf8")).task) === task; } catch { return false; }
  }).map((name) => (retire(registry, name), name));
}
// Keepalive, handoff session and event records are rebuilt on demand; handoff notes are the user's words and stay.
function dropScopeState(task, env) {
  const name = scopeName(task);
  const consoleHome = dataHome(env, os.homedir());
  const handoffHome = env.AUTO_HANDOFF_HOME || path.join(os.homedir(), ".config", "claude-handoff");
  fs.rmSync(path.join(consoleHome, "scopes", name), { recursive: true, force: true });
  for (const part of ["sessions", "events"]) fs.rmSync(path.join(handoffHome, "scopes", name, part), { recursive: true, force: true });
  const notes = path.join(handoffHome, "scopes", name, "notes");
  return fs.existsSync(notes) ? notes : null;
}
export function archiveTask(manager, { env = process.env, yes = false } = {}) {
  const scope = bound(env);
  if (scope.notice) throw new Error(`無法安全封存：${scope.notice}`);
  const { live, folder, worktrees, dirty, blocked } = inspect(manager, scope, env);
  const lines = [`封存預覽：${scope.task}`, `存活 sessions：${live.map((t) => t.handle).join("、") || "（無）"}`, `活著的線：${folder.lines.length}`, ...folder.lines.map((r) => `  ${r.白話任務名 || r.line || "未命名"}`), `未核對報告：${unacked(scope.task).map((r) => r.path).join("、") || "（無）"}`, `未乾淨的 worktree：${dirty.join("、") || "（無）"}`, "保留 worktrees，請自行處理：", ...worktrees];
  const refusal = "拒絕封存：仍有存活工作 session 或未乾淨／無法確認的 worktree。";
  if (blocked) return { ok: false, lines: [...lines, refusal] };
  if (!yes) return { ok: true, lines: [...lines, "確認後執行：console.mjs task-archive --yes"] };
  // The preview may be minutes old: a worker can start or a worktree get dirty while git runs.
  const latest = bound(env);
  if (latest.task !== scope.task || latest.notice) throw new Error("任務綁定或歸屬已變更，請重新預覽。");
  if (inspect(manager, latest, env).blocked) return { ok: false, lines: [...lines, refusal] };
  const originalState = path.join(scope.task, ".console");
  if (fs.existsSync(originalState) && fs.realpathSync(originalState) !== originalState) throw new Error("拒絕清除越界的 .console 狀態。");
  const home = normalize(taskHome(env));
  let destination = scope.task;
  if (inside(home, scope.task) && !inside(path.join(home, "archive"), scope.task)) {
    const archive = path.join(home, "archive");
    fs.mkdirSync(archive, { recursive: true });
    if (fs.realpathSync(archive) !== archive) throw new Error("拒絕搬移至越界的 archive。");
    destination = path.join(archive, path.basename(scope.task));
    if (fs.existsSync(destination)) throw new Error("封存資料夾已存在，未覆寫。");
    fs.renameSync(scope.task, destination);
    lines.push(`已移至：${destination}`);
  } else lines.push("外部任務資料夾不搬移，只解除本分頁綁定。");
  const state = path.join(destination, ".console");
  if (fs.existsSync(state) && fs.realpathSync(state) !== path.join(fs.realpathSync(destination), ".console")) throw new Error("拒絕清除越界的 .console 狀態。");
  fs.rmSync(path.join(state, "live-state.json"), { force: true });
  const retired = retireTaskEntries(scope.task, env);
  if (retired.length) lines.push(`其他分頁的舊綁定移至 history：${retired.join("、")}`);
  const notes = dropScopeState(scope.task, env);
  if (notes) lines.push(`交棒筆記保留在：${notes}`);
  unbindTask(env);
  return { ok: true, lines: [...lines, "已解除本分頁綁定；筆記與報告完整保留。"] };
}
function sessionMtime(entry, env) {
  if (!entry.session_id || /[/\\]/.test(entry.session_id)) return null;
  const projects = path.join(env.CLAUDE_HOME || path.join(os.homedir(), ".claude"), "projects");
  try {
    const times = fs.readdirSync(projects).flatMap((name) => {
      try { return [fs.statSync(path.join(projects, name, `${entry.session_id}.jsonl`)).mtimeMs]; } catch { return []; }
    });
    return times.length ? Math.max(...times) : null;
  } catch { return null; }
}
export function gcTasks(manager, { env = process.env, yes = false, now = Date.now() } = {}) {
  identity(env);
  const snapshot = manager.snapshot({ agents: false });
  const registry = scopePaths(env).registry;
  const names = registryFiles(registry);
  const lines = [];
  for (const name of names) {
    const file = path.join(registry, name);
    let entry;
    try { entry = JSON.parse(fs.readFileSync(file, "utf8")); } catch { lines.push(`無法解析，保留：${name}`); continue; }
    const legacy = legacyEntry(entry);
    let reason = legacy ? "舊格式" : null;
    if (!legacy && entry?.host === "herdr" && path.isAbsolute(entry.task || "")) {
      try { fs.statSync(entry.task); } catch (e) { if (e.code === "ENOENT") reason = "任務資料夾已不存在"; }
      const sameScope = normalize(entry.scope?.socket_path) === normalize(env.HERDR_SOCKET_PATH) && entry.scope?.session === (env.HERDR_SESSION ?? "");
      const mtime = sessionMtime(entry, env);
      if (!reason && sameScope && !snapshot.terminals.some((t) => t.handle === entry.handle) && mtime != null && now - mtime > 7 * 86400000) reason = "分頁已離線且 session 超過七天";
    }
    if (!reason) continue;
    lines.push(`${reason}：${name}${yes ? " → history/" : "（預覽，未搬移）"}`);
    if (yes) retire(registry, name);
  }
  return lines;
}

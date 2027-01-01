import fs from "node:fs";
import path from "node:path";
import { COMMANDER_SUCCESSOR_ARGS, CONSOLE_SCRIPT, TAKEOVER_HEAD, herdr, paneTranscript, received, until } from "../../../hooks/auto-handoff.mjs";
import { boundConsoleText, quote } from "../../../hooks/console-handoff-role.mjs";
import { displayWidth, graphemes } from "./display-width.mjs";
import { readTask } from "./task-store.mjs";
import { promptText } from "./task-claims.mjs";
import { normalize, scopePaths } from "./commander-scope.mjs";
import { notesFoldersFor } from "./task-names.mjs";
import { isConsole } from "./lib.mjs";
import { isRexHandle } from "./rex.mjs";
import { configText, userConfig } from "./user-config.mjs";
import { bindTask, hasOwnEntry, registryKey, taskFolderReason, unbindTask } from "./task-home.mjs";

const NAME_CELLS = 12;
const SUFFIX = "｜總指揮 v";

export function taskTitle(task) {
  try {
    if (fs.existsSync(path.join(task, "task-state.json"))) return String(readTask(task).title ?? "").trim();
    return /^# +(.+)$/m.exec(fs.readFileSync(path.join(task, "README.md"), "utf8"))?.[1].trim() ?? "";
  } catch { return ""; }
}

// Relay launch names a task's tabs from the notes README's 任務／Task field, else the folder name.
export function notesLabel(notes) {
  let text = "";
  try { text = fs.readFileSync(path.join(notes, "README.md"), "utf8"); } catch {}
  const field = (key) => new RegExp(`^${key}[:：]\\s*(.+)$`, "m").exec(text)?.[1].trim();
  return field("任務") || field("Task") || path.basename(path.resolve(notes));
}

// A title wider than the limit shows as 11 cells plus an ellipsis, the way the other tab labels are clipped.
export function shortName(text, cells = NAME_CELLS) {
  if (displayWidth(text) <= cells) return text;
  let out = "";
  for (const cluster of graphemes(text)) {
    if (displayWidth(out + cluster) > cells - 1) break;
    out += cluster;
  }
  return `${out}…`;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Generations already open under this name, in any label shape the commanders have used (a handed-off tab counts).
export function openGenerations(snapshot, name) {
  const shape = new RegExp(`^${escapeRegExp(name)}｜?總指揮 ?v(\\d+)(（已交接）)?$`);
  return (snapshot?.tabs ?? []).flatMap((tab) => {
    const hit = typeof tab.label === "string" ? shape.exec(tab.label) : null;
    return hit ? [Number(hit[1])] : [];
  });
}

// A skill of the user's own that adds to the built-in takeover card; named in config.json, none by default.
function commanderSkill() {
  const name = configText(userConfig().commanderSkill);
  return name ? `載入 ${name} skill，` : "";
}
export function takeoverText(task, tabName, notes, handoff) {
  const script = quote(CONSOLE_SCRIPT);
  const naming = notes ? `筆記資料夾是 ${notes}：把 ${path.join(notes, "README.md")} 第 1 行改成你的分頁名「${tabName}」。` : "";
  const reading = handoff ? `接手前先讀交接文件 ${handoff}（${path.basename(handoff) === "handoff-rolling.md" ? "hook 每回合自動更新的滾動交接" : "上一任寫的正式交接"}，兩種裡較新的那份）。` : "";
  return `${TAKEOVER_HEAD}你是 ${tabName}。你是這個任務的總指揮：${reading}${commanderSkill()}照接手卡接手：${boundConsoleText(task, CONSOLE_SCRIPT)}${naming}`;
}

// README line 1 of a task's notes: 「home: <path>｜現任總指揮：<label>｜總指揮 v8（herdr w8:p4，session …）」.
export function readmeCommander(notes) {
  let line = "";
  try { line = fs.readFileSync(path.join(notes, "README.md"), "utf8").split(/\r?\n/)[0] ?? ""; } catch { return {}; }
  const gen = /總指揮\s*v(\d+)/.exec(line)?.[1];
  return {
    home: /^home[:：]\s*([^｜]+?)\s*(?:｜|$)/.exec(line)?.[1],
    label: /現任總指揮[:：]\s*([^｜]+?)\s*｜/.exec(line)?.[1],
    gen: gen === undefined ? undefined : Number(gen),
    pane: /herdr\s+([A-Za-z0-9]+:[A-Za-z0-9]+)/.exec(line)?.[1],
  };
}

// Where the task's own commander lives: the caller when it is that commander,
// else a live console pane the registry binds to the task, else the pane README line 1 names (or its workspace when the pane
// is gone). A task with neither opens beside the caller.
export function commanderPlace({ task, notes, snapshot, env }) {
  const panes = snapshot?.panes ?? [];
  const sameScope = (entry) => normalize(entry.scope?.socket_path ?? "") === normalize(env.HERDR_SOCKET_PATH ?? "") && (entry.scope?.session ?? "") === (env.HERDR_SESSION ?? "");
  let bound = [];
  try {
    const dir = scopePaths(env).registry;
    bound = fs.readdirSync(dir).filter((name) => name.endsWith(".json")).flatMap((name) => {
      try { return [JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"))]; } catch { return []; }
    }).filter((entry) => entry.task && normalize(entry.task) === normalize(task) && sameScope(entry));
  } catch {}
  // The caller bound to this very task is its commander (limit relay): open beside it, as before. Otherwise the
  // task's console members; workers and predecessors are registry members too and must not decide the place.
  const caller = bound.find((entry) => entry.handle === env.HERDR_PANE_ID) && panes.find((p) => p.pane_id === env.HERDR_PANE_ID);
  const readme = notes ? readmeCommander(notes) : {};
  if (caller && isRexHandle(caller.pane_id)) return { rex: caller.pane_id, self: true };
  if (caller) return { workspace: caller.workspace_id ?? env.HERDR_WORKSPACE_ID ?? null, cwd: null, gen: readme.gen, named: true, self: true };
  const live = bound.map((entry) => ({ entry, pane: panes.find((p) => p.pane_id === entry.handle) })).filter((hit) => hit.pane && isConsole(hit.entry.handle))
    .sort((a, b) => (b.entry.at ?? 0) - (a.entry.at ?? 0))[0]?.pane;
  if (isRexHandle(live?.pane_id)) return { rex: live.pane_id, unread: snapshot.agents?.find((a) => a.pane_id === live.pane_id)?.agent_status === "unknown" };
  const named = readme.pane && panes.find((p) => p.pane_id === readme.pane);
  const namedWorkspace = readme.pane?.split(":")[0];
  const known = new Set([...panes.map((p) => p.workspace_id), ...(snapshot?.workspaces ?? []).map((w) => w.workspace_id)]);
  const pane = live ?? named;
  const workspace = pane?.workspace_id ?? (namedWorkspace && known.has(namedWorkspace) ? namedWorkspace : null);
  const home = readme.home && fs.existsSync(readme.home) ? readme.home : null;
  return { workspace, cwd: home ?? pane?.cwd ?? null, gen: readme.gen, named: !!(readme.pane || bound.length) };
}

// Only an entry nobody has claimed yet is ours to remove: once it carries a session id the new session bound itself.
function undoPreBinding(paneEnv) {
  try {
    const file = path.join(scopePaths(paneEnv).registry, `${registryKey(paneEnv)}.json`);
    if (JSON.parse(fs.readFileSync(file, "utf8")).session_id != null) return false;
    unbindTask(paneEnv);
    return true;
  } catch { return false; }
}

// Opens a bound commander tab beside the caller's. Returns the process exit code and prints its own report.
export async function commanderOpen({ dir, name, gen, notes, handoff, env = process.env, cwd = process.cwd() }) {
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID || !path.isAbsolute(env.HERDR_SOCKET_PATH || "")) {
    console.log("commander-open 只能在 Herdr 或 Rex 分頁裡用（Herdr 需要 HERDR_ENV、HERDR_PANE_ID 與絕對路徑的 HERDR_SOCKET_PATH）。");
    return 1;
  }
  let created = null;
  let preBound = false;
  let paneEnv = null;
  const fail = (step, reason) => {
    const undone = preBound && undoPreBinding(paneEnv);
    console.log(`commander-open 失敗：${step}：${reason}${created ? `（分頁 ${created} 留著供檢視${undone ? "，已移除這次的預綁定" : ""}）` : ""}`);
    return 1;
  };
  if (!dir) return fail("核對任務資料夾", "缺少 --dir <任務資料夾>");
  let task;
  try { task = fs.realpathSync(dir); } catch (error) { return fail("核對任務資料夾", `${dir}（${error.code}）`); }
  const reason = taskFolderReason(task);
  if (reason) return fail("核對任務資料夾", reason);
  if (gen !== undefined && !/^[1-9]\d*$/.test(String(gen))) return fail("決定分頁名稱", "--gen 要是正整數");

  const snapshot = herdr(["api", "snapshot"]);
  if (!snapshot.ok) return fail("讀取分頁清單", snapshot.error?.code ?? "unreachable");
  // Without --notes, the notes folder whose README points at this state names the tab and its generation.
  if (!notes) { try { const found = notesFoldersFor(task, env); if (found.length === 1) notes = found[0]; } catch {} }
  const place = commanderPlace({ task, notes, snapshot: snapshot.result?.snapshot, env });
  if (place.rex) return fail("找總指揮的工作區", place.self ? "Rex 裡的總指揮不換代，不開下一任" : `這個任務的總指揮在 Rex 分頁 ${place.rex}，不另開${place.unread ? "（Rex 現在讀不到那個分頁，不確定它還在不在；確定不在了，就在要用的分頁直接跑 console.mjs takeover）" : ""}`);
  if (place.named && !place.workspace) return fail("找總指揮的工作區", `README 第 1 行或登記指到的總指揮分頁都不在了，也找不到它的工作區；不開在你目前的工作區`);
  const base = (name ?? shortName(notes ? notesLabel(notes) : taskTitle(task) || path.basename(task), NAME_CELLS)).trim();
  if (!base) return fail("決定分頁名稱", "名稱是空的");
  const open = openGenerations(snapshot.result?.snapshot, base);
  if (gen !== undefined && open.includes(Number(gen))) return fail("決定分頁名稱", `${base} 的 v${gen} 已存在`);
  // The generation continues README line 1's 「總指揮 v<N>」 as well as any tab still open under the name.
  const latest = Math.max(0, ...open, place.gen ?? 0);
  const tabName = `${base}${SUFFIX}${gen ?? latest + 1}`;

  const ws = place.workspace ?? env.HERDR_WORKSPACE_ID;
  const tab = herdr(["tab", "create", ...(ws ? ["--workspace", ws] : []), "--cwd", place.self ? cwd : place.cwd ?? cwd, "--no-focus"]);
  const pane = tab.ok ? tab.result?.root_pane?.pane_id : null;
  if (!pane) return fail("開新分頁", tab.error?.code ?? "no-pane");
  created = pane;

  // Same rule as the handoff hook: a file already on this pane's key is not ours to overwrite or to remove.
  paneEnv = { ...env, HERDR_PANE_ID: pane, CLAUDE_CODE_SESSION_ID: "" };
  try {
    if (!hasOwnEntry(paneEnv)) { bindTask(task, paneEnv); preBound = true; }
  } catch (error) { return fail("綁定任務", error.message); }

  const instruction = takeoverText(task, tabName, notes, handoff);
  const agentName = `h-${pane.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 32);
  const ready = herdr(["agent", "start", agentName, "--kind", "claude", "--pane", pane, "--timeout", String(Number(env.AUTO_HANDOFF_READY_MS || 60000)), "--", "-n", tabName, ...COMMANDER_SUCCESSOR_ARGS]);
  if (!ready.ok) return fail("等新分頁就緒", ready.error?.code ?? "not-ready");

  const fresh = herdr(["api", "snapshot"]);
  const tabId = fresh.result?.snapshot?.panes?.find((p) => p.pane_id === pane)?.tab_id;
  if (!tabId) return fail("命名新分頁", fresh.error?.code ?? "找不到新分頁");
  const renamed = herdr(["tab", "rename", tabId, tabName]);
  if (!renamed.ok) return fail("命名新分頁", renamed.error?.code ?? "rename-failed");

  const sent = herdr(["agent", "prompt", pane, instruction]);
  if (!sent.ok) return fail("送出接手指令", sent.error?.code ?? "not-accepted");
  const arrived = await until(() => received(paneTranscript(pane).entries, instruction), Number(env.AUTO_HANDOFF_DELIVER_MS || 60000));
  if (!arrived) {
    const { entries } = paneTranscript(pane);
    if (!entries.length) return fail("確認接手指令送達", `讀不到新 session 的 transcript，無法確認是否送達（分頁 ${pane} 留著，請直接看畫面）`);
    const different = entries.some((entry) => {
      if (entry.type !== "user" || entry.isMeta) return false;
      const text = promptText(entry).trim();
      return text.startsWith(TAKEOVER_HEAD) && text !== instruction.trim();
    });
    return fail("確認接手指令送達", different ? `新 session 收到的接手指令與送出內容不同（可能被截斷），請在分頁 ${pane} 核對` : "新 session 沒收到接手指令");
  }

  console.log(`terminal: ${pane}`);
  console.log(`name: ${tabName}`);
  return 0;
}

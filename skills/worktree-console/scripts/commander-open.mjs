import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDER_SUCCESSOR_ARGS, TAKEOVER_HEAD, herdr, paneTranscript, received, until } from "../../../hooks/auto-handoff.mjs";
import { boundConsoleText, quote } from "../../../hooks/console-handoff-role.mjs";
import { displayWidth, graphemes } from "./display-width.mjs";
import { readTask } from "./task-store.mjs";
import { bindTask, hasOwnEntry, taskFolderReason, unbindTask } from "./task-home.mjs";

const CONSOLE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "console.mjs");
const NAME_CELLS = 12;
const SUFFIX = "｜總指揮 v";

function taskTitle(task) {
  try {
    if (fs.existsSync(path.join(task, "task-state.json"))) return String(readTask(task).title ?? "").trim();
    return /^# +(.+)$/m.exec(fs.readFileSync(path.join(task, "README.md"), "utf8"))?.[1].trim() ?? "";
  } catch { return ""; }
}

function cut(text, cells) {
  let out = "";
  for (const cluster of graphemes(text)) {
    if (displayWidth(out + cluster) > cells) break;
    out += cluster;
  }
  return out;
}

// Labels come from tabs and, because a tab shows its panes' label, from panes too.
function nextGeneration(snapshot, name) {
  const prefix = `${name}${SUFFIX}`;
  const labels = [...(snapshot?.tabs ?? []), ...(snapshot?.panes ?? [])].map((x) => x.label).filter((l) => typeof l === "string");
  const found = labels.flatMap((label) => (label.startsWith(prefix) && /^\d+$/.test(label.slice(prefix.length)) ? [Number(label.slice(prefix.length))] : []));
  return found.length ? Math.max(...found) + 1 : 1;
}

function takeoverText(task) {
  const digest = `node ${quote(CONSOLE_SCRIPT)} task digest --section lines --dir ${quote(task)}`;
  return `${TAKEOVER_HEAD}你是這個任務的總指揮：載入 commander skill，照它的 Takeover 接手：${boundConsoleText(task, CONSOLE_SCRIPT)}接手後用 \`${digest}\` 讀任務現況。`;
}

// Opens a bound commander tab beside the caller's. Returns the process exit code and prints its own report.
export async function commanderOpen({ dir, name, gen, env = process.env, cwd = process.cwd() }) {
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID) {
    console.log("commander-open 只能在 Herdr 分頁裡用。");
    return 1;
  }
  let created = null;
  let preBound = false;
  let paneEnv = null;
  const fail = (step, reason) => {
    if (preBound) {
      try { unbindTask(paneEnv); } catch {}
    }
    console.log(`commander-open 失敗：${step}：${reason}${created ? `（分頁 ${created} 留著供檢視${preBound ? "，已移除這次的預綁定" : ""}）` : ""}`);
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
  const base = (name ?? cut(taskTitle(task) || path.basename(task), NAME_CELLS)).trim();
  if (!base) return fail("決定分頁名稱", "名稱是空的");
  const tabName = `${base}${SUFFIX}${gen ?? nextGeneration(snapshot.result?.snapshot, base)}`;

  const ws = env.HERDR_WORKSPACE_ID;
  const tab = herdr(["tab", "create", ...(ws ? ["--workspace", ws] : []), "--cwd", cwd, "--no-focus"]);
  const pane = tab.ok ? tab.result?.root_pane?.pane_id : null;
  if (!pane) return fail("開新分頁", tab.error?.code ?? "no-pane");
  created = pane;

  // Same rule as the handoff hook: a file already on this pane's key is not ours to overwrite or to remove.
  paneEnv = { ...env, HERDR_PANE_ID: pane, CLAUDE_CODE_SESSION_ID: "" };
  try {
    if (!hasOwnEntry(paneEnv)) { bindTask(task, paneEnv); preBound = true; }
  } catch (error) { return fail("綁定任務", error.message); }

  const instruction = takeoverText(task);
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
  if (!arrived) return fail("確認接手指令送達", "新 session 沒收到接手指令");

  console.log(`terminal: ${pane}`);
  console.log(`name: ${tabName}`);
  return 0;
}

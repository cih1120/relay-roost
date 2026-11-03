import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { COMMANDER_SUCCESSOR_ARGS, herdr } from "../../../hooks/auto-handoff.mjs";
import { quote } from "../../../hooks/console-handoff-role.mjs";
import { notesLabel, taskTitle, shortName, openGenerations, takeoverText } from "./commander-open.mjs";
import { bindTask, registryKey, taskFolderReason } from "./task-home.mjs";
import { processStamp, readCommanderScope, scopePaths, scopeStatePath } from "./commander-scope.mjs";
import { withTaskLock } from "./task-store.mjs";
import { consoleHome } from "./lib.mjs";

const scripts = path.dirname(fileURLToPath(import.meta.url));
function atomic(file, text) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, text, { flag: "wx" }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
function snapshot() {
  const result = herdr(["api", "snapshot"]);
  if (!result.ok || !result.result?.snapshot) throw new Error(result.error?.code ?? "無法讀取分頁清單");
  return result.result.snapshot;
}
function updateNotes(notes, name, gen, session, pane) {
  const file = path.join(notes, "README.md");
  const before = fs.readFileSync(file, "utf8");
  const lines = before.split("\n");
  const segment = /現任總指揮：[^｜\r\n]*｜總指揮 v\d+/;
  const already = lines[0].includes(`現任總指揮：${name}`);
  if (!segment.test(lines[0]) && !already) return "略過（第 1 行格式不符，未改）";
  lines[0] = lines[0].replace(segment, `現任總指揮：${name}`);
  if (lines[1]?.startsWith("現任總指揮 session：")) {
    const prefix = `現任總指揮 session：${session || "未知"}（v${gen}，pane ${pane}，`;
    if (!lines[1].startsWith(prefix)) {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const time = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      lines[1] = `${prefix}${time} takeover 指令接手）${lines[1].endsWith("\r") ? "\r" : ""}`;
    }
  }
  const after = lines.join("\n");
  if (after !== before) atomic(file, after);
  return "ok";
}

const registryFile = (env) => path.join(scopePaths(env).registry, `${registryKey(env)}.json`);
function readEntry(env) {
  try { return JSON.parse(fs.readFileSync(registryFile(env), "utf8")); } catch { return null; }
}
function herdrSession(pane) {
  const got = herdr(["agent", "get", pane]);
  return got.ok && got.result?.agent?.agent_session?.kind === "id" ? got.result.agent.agent_session.value : null;
}
/** The three places that name this pane's session: the registry entry, herdr's agent record and the running session itself. */
export function identityOf(env = process.env) {
  return { registry: readEntry(env)?.session_id ?? null, herdr: herdrSession(env.HERDR_PANE_ID), session: env.CLAUDE_CODE_SESSION_ID || null };
}
export const identityText = ({ registry, herdr: live, session }) => `登記檔 ${registry ?? "（空）"}、herdr ${live ?? "（空）"}、本 session ${session ?? "（未知）"}`;
const agreed = (ids) => !!ids.session && ids.registry === ids.session && ids.herdr === ids.session;

// A pane whose Claude session was replaced keeps the old id in herdr until something reports the new one;
// this is the report herdr's own SessionStart hook sends, made by the session that owns the pane.
export function syncIdentity(task, env = process.env) {
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (!session) throw new Error("不知道本 session 的 id（CLAUDE_CODE_SESSION_ID 未設定）");
  const entry = readEntry(env);
  if (task && (!entry || entry.session_id !== session || fs.realpathSync(entry.task) !== task)) bindTask(task, env);
  if (herdrSession(env.HERDR_PANE_ID) !== session) {
    const reported = herdr(["pane", "report-agent-session", env.HERDR_PANE_ID, "--source", "herdr:claude", "--agent", "claude", "--seq", String(BigInt(Date.now()) * 1000000n), "--agent-session-id", session]);
    if (!reported.ok) throw new Error(`herdr 不接受 session 回報（${reported.error?.code ?? "unknown"}）；${identityText(identityOf(env))}`);
  }
  const ids = identityOf(env);
  if (!agreed(ids)) throw new Error(`身分不一致：${identityText(ids)}`);
  return ids;
}

/** `console.mjs identity [--sync]`: prints the three ids; --sync rebinds this pane's own entry and reports the session to herdr. */
export function identityCommand({ sync = false }, env = process.env) {
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID || !path.isAbsolute(env.HERDR_SOCKET_PATH || "")) {
    console.log("identity 只能在 Herdr 分頁裡用。");
    return 1;
  }
  const before = identityOf(env);
  console.log(`現在：${identityText(before)}`);
  if (agreed(before)) { console.log("三者一致。"); return 0; }
  if (!sync) {
    console.log(`不一致：總指揮動作與自動交棒會被「session 身分已變更」拒絕。本 session 確實是這個分頁的總指揮時，執行 node ${quote(path.join(scripts, "console.mjs"))} identity --sync。`);
    return 1;
  }
  const entry = readEntry(env);
  if (!entry?.task) { console.log("本分頁沒有綁定任務，先 task-bind 或 takeover。"); return 1; }
  try { console.log(`已同步：${identityText(syncIdentity(fs.realpathSync(entry.task), env))}`); return 0; }
  catch (error) { console.log(`同步失敗：${error.message}`); return 1; }
}

// Markdown tasks have no transaction lock. The owner file names this run; a dead owner's lock is taken over by renaming it
// away first, so of two runs reclaiming the same lock only one wins, and a run removes the lock only while it is still its own.
function ownerAlive(owner) {
  if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 1) return false;
  const stamp = processStamp(owner.pid);
  if (stamp) return stamp === owner.stamp;
  try { process.kill(owner.pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}
function takeLock(lock) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: process.pid, stamp: processStamp(process.pid), token }));
      return () => {
        try { if (JSON.parse(fs.readFileSync(path.join(lock, "owner.json"), "utf8")).token !== token) return; } catch { return; }
        fs.rmSync(lock, { recursive: true, force: true });
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let owner = null;
      try { owner = JSON.parse(fs.readFileSync(path.join(lock, "owner.json"), "utf8")); } catch {}
      let young = false;
      try { young = !owner && Date.now() - fs.statSync(lock).mtimeMs < 30_000; } catch (stat) { if (stat.code === "ENOENT") continue; throw stat; }
      if (ownerAlive(owner) || young) throw new Error(`另一個 takeover 正在分配代數（${owner ? `pid ${owner.pid}` : "剛建立"}）；確定沒有在跑就 rm -r ${lock}`);
      const stale = `${lock}.stale-${randomUUID()}`;
      try { fs.renameSync(lock, stale); } catch (taken) { if (taken.code === "ENOENT") continue; throw taken; }
      fs.rmSync(stale, { recursive: true, force: true });
    }
  }
  throw new Error(`無法取得代數鎖 ${lock}`);
}

export async function takeover({ dir, notes, name, launch = false }, env = process.env) {
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID || !path.isAbsolute(env.HERDR_SOCKET_PATH || "")) {
    console.log("takeover 只能在 Herdr 分頁裡用（需要 HERDR_ENV、HERDR_PANE_ID 與絕對路徑的 HERDR_SOCKET_PATH）。");
    return 1;
  }
  let failed = false, count = 0, ok = 0, task, gen, tabName, base, verified = false;
  const pane = env.HERDR_PANE_ID, session = env.CLAUDE_CODE_SESSION_ID || "";
  const step = (label, action) => {
    count++;
    try {
      const result = action() ?? "ok";
      if (result.startsWith("ok") || result.startsWith("略過")) ok++;
      console.log(`- ${label}：${result}`);
    } catch (error) { failed = true; console.log(`- ${label}：失敗（${error.message}）`); }
  };
  step("核對任務資料夾", () => {
    if (!dir) throw new Error("缺少 --dir <任務資料夾>");
    const root = fs.realpathSync(dir);
    const reason = taskFolderReason(root);
    if (reason) throw new Error(reason);
    task = root;
  });
  if (task) {
    step("綁定", () => {
      const entry = readEntry(env);
      let same = false;
      try { same = fs.realpathSync(entry.task) === task && (entry.session_id ?? "") === session; } catch {}
      if (!same) bindTask(task, env);
    });
    // Before the README names this session the commander, the registry and herdr must both name it too.
    if (!launch) step("身分核對", () => {
      const ids = syncIdentity(task, env);
      verified = true;
      return `ok（${identityText(ids)}）`;
    });
    step("代數", () => {
      base = (name ?? shortName(notes ? notesLabel(notes) : taskTitle(task) || path.basename(task))).trim();
      if (!base) throw new Error("名稱是空的");
      const folder = path.join(task, ".console");
      fs.mkdirSync(folder, { recursive: true });
      const allocate = () => {
        const file = path.join(folder, "takeovers.json");
        const receipts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
        if (!Array.isArray(receipts) || receipts.some((r) => !Number.isSafeInteger(r.gen) || r.gen < 1)) throw new Error("takeovers.json 格式不符");
        const existing = session && receipts.find((r) => r.session === session && r.pane === pane && r.socket === env.HERDR_SOCKET_PATH && r.scope === (env.HERDR_SESSION ?? ""));
        if (existing) {
          gen = existing.gen;
          tabName = name === undefined ? existing.name : `${base}｜總指揮 v${gen}`;
          if (tabName !== existing.name) { existing.name = tabName; atomic(file, JSON.stringify(receipts, null, 2) + "\n"); }
          return;
        }
        let noted = 0;
        if (notes) {
          try { noted = Number(/總指揮 v(\d+)/.exec(fs.readFileSync(path.join(notes, "README.md"), "utf8").split("\n")[0])?.[1] || 0); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
        }
        gen = 1 + Math.max(0, noted, ...receipts.map((r) => r.gen), ...openGenerations(snapshot(), base));
        tabName = `${base}｜總指揮 v${gen}`;
        // The launched session runs takeover itself and arrives at this same number; the launcher only names it.
        if (launch) return;
        receipts.push({ gen, session, pane, socket: env.HERDR_SOCKET_PATH, scope: env.HERDR_SESSION ?? "", at: new Date().toISOString(), name: tabName });
        atomic(file, JSON.stringify(receipts, null, 2) + "\n");
      };
      if (fs.existsSync(path.join(task, "task-state.json"))) withTaskLock(task, allocate);
      else {
        const lock = path.join(folder, "takeover.lock");
        const release = takeLock(lock);
        try { allocate(); } finally { release(); }
      }
    });
    if (tabName && !launch) step("分頁名稱", () => {
      const fresh = snapshot();
      const tabId = fresh.panes.find((p) => p.pane_id === pane)?.tab_id;
      if (!tabId) throw new Error("找不到本 pane 的分頁");
      if (fresh.panes.filter((p) => p.tab_id === tabId).length !== 1) return "略過（共用分頁）";
      if (fresh.tabs.find((t) => t.tab_id === tabId)?.label === tabName) return "ok";
      const result = herdr(["tab", "rename", tabId, tabName]);
      if (!result.ok) throw new Error(result.error?.code ?? "分頁改名失敗");
    });
    step("筆記 README", () => !notes ? "略過（未指定 --notes）" : !tabName ? "略過（代數未確認）" : launch ? "略過（新 session 接手時由它的 takeover 寫入）"
      : !verified ? "略過（身分未核對，不宣告新任）" : updateNotes(notes, tabName, gen, session, pane));
    if (!launch) step("watcher", () => {
      const scope = readCommanderScope({ env, selfHandle: pane, sessionId: session });
      const file = scopeStatePath(consoleHome(), "watcher.json", scope);
      try {
        const { pid, stamp } = JSON.parse(fs.readFileSync(file, "utf8"));
        // A recycled pid is not the watcher; the lock records the process start to tell them apart.
        if (Number.isInteger(pid) && pid > 0 && stamp && processStamp(pid) === stamp) return "ok";
      } catch {}
      return `要你做：在背景執行 node ${quote(path.join(scripts, "watch.mjs"))} --takeover`;
    });
    if (tabName) step("Claude session 名稱", () => launch ? "ok" : `要你做：/rename ${tabName}`);
    step("前任", () => {
      if (!gen) return "略過（代數未確認）";
      const fresh = snapshot();
      const labels = fresh.tabs.filter((tab) => openGenerations({ tabs: [tab] }, base).some((n) => n < gen));
      return labels.length ? `略過（${labels.map((tab) => `保留：${tab.label}（${fresh.panes.filter((p) => p.tab_id === tab.tab_id).map((p) => p.pane_id).join("、")}）`).join("；")}）` : "略過（沒有前任分頁）";
    });
    if (!launch) step("現況", () => {
      if (!fs.existsSync(path.join(task, "task-state.json"))) return "略過（Markdown 任務）";
      const result = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), "task", "digest", "--dir", task], { env, encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.error?.message ?? (result.stderr.trim().split("\n").slice(-5).join("\n") || "digest 失敗"));
      process.stdout.write(result.stdout);
    });
  }
  console.log(`takeover-receipt: gen=${gen ?? "未知"} pane=${pane} session=${session || "未知"} ok=${ok}/${count}`);
  if (launch && !failed && tabName) {
    const result = spawnSync(env.WTC_CLAUDE_BIN || "claude", ["-n", tabName, ...COMMANDER_SUCCESSOR_ARGS, takeoverText(task, tabName, notes)], { env, stdio: "inherit" });
    if (result.error) console.error(`啟動 Claude 失敗：${result.error.message}`);
    return result.status ?? 1;
  }
  return failed ? 1 : 0;
}

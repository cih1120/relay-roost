import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { COMMANDER_SUCCESSOR_ARGS, herdr } from "../../../hooks/auto-handoff.mjs";
import { quote } from "../../../hooks/console-handoff-role.mjs";
import { notesLabel, taskTitle, shortName, openGenerations, takeoverText } from "./commander-open.mjs";
import { bindTask, registryKey, taskFolderReason } from "./task-home.mjs";
import { commanderReceipt, noteFolderCandidates, readTakeoverReceipts, takeoverReceiptsFile, processStamp, readCommanderScope, scopePaths, scopeStatePath, taskIdentity } from "./commander-scope.mjs";
import { holdFile, readTask, withTaskLock } from "./task-store.mjs";
import { staleItems, staleSummary } from "./task-staleness.mjs";
import { pendingClaim, unsettledClaims } from "./task-claims.mjs";
import { claimQuestion, isSuccessorHere, settleCommanderClaims, settling } from "./task-handoff.mjs";
import { adoptConsole, consoleHome } from "./lib.mjs";
import { loadFocus, modsActive, modsActiveIn, pollSeen } from "./focus.mjs";
import { transcriptOf } from "./cache-idle.mjs";
import { ownerName } from "./owner-name.mjs";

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

// Allocating a generation and announcing it in the README share one lock: the task transaction lock, or for a Markdown
// task a file lock of the same kind, taken over only once its holder's process is gone.
function underGenerationLock(task, action) {
  if (fs.existsSync(path.join(task, "task-state.json"))) return withTaskLock(task, () => action());
  const lock = path.join(task, ".console", "takeover.lock");
  let release;
  try { release = holdFile(lock); }
  catch (error) { throw error.code === "LOCKED" ? new Error(`另一個 takeover 正在分配代數（${error.message}）；確定沒有在跑就 rm ${lock}`) : error; }
  try { return action(); } finally { release(); }
}
function notedGeneration(notes) {
  if (!notes) return 0;
  try { return Number(/總指揮 v(\d+)/.exec(fs.readFileSync(path.join(notes, "README.md"), "utf8").split("\n")[0])?.[1] || 0); }
  catch (error) { if (error.code !== "ENOENT") throw error; return 0; }
}

// The name /rename gave this Claude session, as its transcript recorded it.
// The whole file: a /rename near the start of a long session would be outside any tail.
function sessionTitle(session, env) {
  const file = transcriptOf(session, env);
  let text = "";
  try { text = file ? fs.readFileSync(file, "utf8") : ""; } catch {}
  const entries = text.split("\n").filter((line) => line.includes('"custom-title"')).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  return entries.findLast((e) => e?.type === "custom-title" && (!e.sessionId || e.sessionId === session))?.customTitle ?? null;
}

const HOME_LINE = /^home:[ \t]*([^｜\r\n]+?)[ \t]*(?:｜|$)/;
const within = (dir, root) => dir === root || dir.startsWith(root + path.sep);
/**
 * `takeover --locate`: task notes folders whose README line 1 names this directory (or one above it) as `home:`, found
 * through the commander registry and the handoff receipts. Only lists them; picking one is the caller's call.
 */
export function locate(env = process.env, cwd = process.cwd()) {
  const here = fs.realpathSync(cwd);
  const folders = noteFolderCandidates(env);
  const found = [];
  for (const folder of folders) {
    let first, mtime;
    try { first = fs.readFileSync(path.join(folder, "README.md"), "utf8").split("\n")[0]; mtime = fs.statSync(path.join(folder, "README.md")).mtimeMs; } catch { continue; }
    const home = HOME_LINE.exec(first)?.[1].replace(/^~(?=\/)/, env.HOME || os.homedir());
    let root;
    try { root = home && fs.realpathSync(home); } catch { continue; }
    if (!root || !within(here, root)) continue;
    const handoffs = fs.readdirSync(folder).map((name) => [name, Number(/^handoff-v(\d+)(?:-.*)?\.md$/.exec(name)?.[1])]).filter(([, n]) => Number.isFinite(n)).sort((a, b) => b[1] - a[1]);
    found.push({ folder, state: taskIdentity(folder, env), first, mtime, handoff: handoffs[0] ? path.join(folder, handoffs[0][0]) : null });
  }
  if (!found.length) { console.log(`找不到 home 指向 ${here} 的任務筆記（從總指揮登記與交接回條找）；請直接給 --dir／--notes。`); return 1; }
  console.log(`home 指向 ${here} 的任務筆記，共 ${found.length} 個（只列出，不自動選）：`);
  for (const f of found.sort((a, b) => b.mtime - a.mtime)) {
    const state = f.state !== f.folder ? f.state : null;
    console.log([`- 筆記：${f.folder}`, `  第 1 行：${f.first}`, ...(state ? [`  正本：${state}`] : []), `  最新交接：${f.handoff ?? "（沒有）"}`,
      `  接手：node ${quote(path.join(scripts, "console.mjs"))} takeover --dir ${quote(state ?? f.folder)} --notes ${quote(f.folder)}`].join("\n"));
  }
  return 0;
}

// Rows only the owner can do start with this marker; the printed heading uses the configured name.
const OWNER_ONLY = "owner-only:";
const PANEL_WAIT_MS = 20_000;

// The receipt registers this pane as a console itself, then watches a little while for the mod's next poll to draw the
// band instead of asking the model to load a skill and rerun. An inactive pane is polled once a minute, so a poll seen
// without the band yet still counts: the next one draws it.
async function panelRow(env, pane, session, verified) {
  const scope = readCommanderScope({ env, selfHandle: pane, sessionId: session });
  const receipt = verified && commanderReceipt(session, env);
  if (receipt) adoptConsole(pane);
  const until = Date.now() + Number(env.TAKEOVER_PANEL_WAIT_MS ?? PANEL_WAIT_MS);
  let focus = loadFocus(scope);
  // A poll is the mod asking for data; it does not prove the band was drawn.
  while (!modsActiveIn(focus, pane) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    focus = loadFocus(scope);
  }
  if (modsActiveIn(focus, pane)) return "ok（本分頁最近有面板輪詢；只代表面板在要資料，不代表畫面已畫出）";
  if (!pollSeen(pane)) return `${OWNER_ONLY}/reload-plugins（這個分頁 90 秒內沒有面板輪詢，這個 session 沒有載入魔改版 mod）${modsActive(focus) ? "（目前在輪詢的是同任務的別的分頁）" : ""}`;
  if (receipt) return "ok（已登記為中控台；這個分頁的 mod 有在輪詢，下一次輪詢、最多 60 秒內畫出面板）";
  return `要你做：${verified ? "載入 worktree-console skill 讓面板開始輪詢（本 session 不是最新一代的接手紀錄，無法自動登記）" : "先讓身分核對通過（console.mjs identity --sync）"}，幾秒後重跑 takeover 確認`;
}

export async function takeover({ dir, notes, name, launch = false, locate: locating = false }, env = process.env) {
  if (locating) return locate(env);
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID || !path.isAbsolute(env.HERDR_SOCKET_PATH || "")) {
    console.log("takeover 只能在 Herdr 分頁裡用（需要 HERDR_ENV、HERDR_PANE_ID 與絕對路徑的 HERDR_SOCKET_PATH）。");
    return 1;
  }
  let failed = false, count = 0, ok = 0, task, gen, tabName, base, verified = false, since = null;
  const pane = env.HERDR_PANE_ID, session = env.CLAUDE_CODE_SESSION_ID || "";
  // Rows only the owner can do (a slash command) are listed apart and never hold the status at incomplete.
  const forOwner = [];
  const step = (label, action) => {
    try {
      const result = action() ?? "ok";
      if (result.startsWith(OWNER_ONLY)) { forOwner.push(`- ${label}：${result.slice(OWNER_ONLY.length)}`); return; }
      count++;
      if (result.startsWith("ok") || result.startsWith("略過")) ok++;
      console.log(`- ${label}：${result}`);
    } catch (error) { count++; failed = true; console.log(`- ${label}：失敗（${error.message}）`); }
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
      fs.mkdirSync(path.join(task, ".console"), { recursive: true });
      underGenerationLock(task, () => {
        const receipts = readTakeoverReceipts(task);
        const existing = session && receipts.find((r) => r.session === session && r.pane === pane && r.socket === env.HERDR_SOCKET_PATH && r.scope === (env.HERDR_SESSION ?? ""));
        if (existing) {
          gen = existing.gen;
          since = Date.parse(existing.at);
          tabName = name === undefined ? existing.name : `${base}｜總指揮 v${gen}`;
          if (tabName !== existing.name) { existing.name = tabName; atomic(takeoverReceiptsFile(task), JSON.stringify(receipts, null, 2) + "\n"); }
          return;
        }
        gen = 1 + Math.max(0, notedGeneration(notes), ...receipts.map((r) => r.gen), ...openGenerations(snapshot(), base));
        tabName = `${base}｜總指揮 v${gen}`;
        // The launched session runs takeover itself and arrives at this same number; the launcher only names it.
        if (launch) return;
        const at = new Date().toISOString();
        since = Date.parse(at);
        receipts.push({ gen, session, pane, socket: env.HERDR_SOCKET_PATH, scope: env.HERDR_SESSION ?? "", at, name: tabName });
        atomic(takeoverReceiptsFile(task), JSON.stringify(receipts, null, 2) + "\n");
      });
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
      : !verified ? "略過（身分未核對，不宣告新任）" : underGenerationLock(task, () => {
        // A rerun keeps its old receipt, so an older commander could otherwise announce itself over a newer one.
        const newest = Math.max(notedGeneration(notes), ...readTakeoverReceipts(task).map((r) => r.gen));
        if (newest > gen) throw new Error(`已有較新的總指揮 v${newest}，不改 README`);
        return updateNotes(notes, tabName, gen, session, pane);
      }));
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
    if (!launch) {
      const panel = await panelRow(env, pane, session, verified);
      step("面板", () => panel);
    }
    if (tabName) step("Claude session 名稱", () => launch || sessionTitle(session, env) === tabName ? "ok" : `${OWNER_ONLY}/rename ${tabName}`);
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
    // Every stale item is either touched in this generation or legitimately waiting/parked before the takeover is done.
    // A long queue is a backlog, not a takeover's job: it stays in digest and sweep only.
    if (!launch) step("過時項目", () => {
      if (!fs.existsSync(path.join(task, "task-state.json"))) return "略過（Markdown 任務）";
      if (since === null) return "略過（代數未確認）";
      const left = staleItems(readTask(task)).filter((entry) => entry.cls !== "queued-long" && entry.touchedAt < since);
      return left.length ? `要你做：node ${quote(path.join(scripts, "console.mjs"))} task sweep --dir ${quote(task)}，逐項處置（${left.length} 項：${staleSummary(left)}）` : "ok";
    });
    // An unsettled claim blocks every later handoff on its chain; a takeover is not done while one is left. The handoff
    // that brought this session here is still being confirmed by its source, and a fresh one may still be launching.
    if (!launch) step("未確認交棒", () => {
      if (!fs.existsSync(path.join(task, "task-state.json"))) return "略過（Markdown 任務）";
      const actor = { host: "herdr", id: session };
      const newest = Math.max(0, ...readTakeoverReceipts(task).map((r) => r.gen));
      const settled = verified && gen === newest ? settleCommanderClaims(task, actor, pane, snapshot(), env) : [];
      const voided = settled.filter((entry) => entry.action === "void").length, confirmed = settled.length - voided;
      const auto = [voided && `已自動作廢 ${voided} 筆目的分頁已不在的`, confirmed && `已確認 ${confirmed} 筆接到本分頁的`].filter(Boolean).map((text) => `，${text}`).join("");
      const open = unsettledClaims(readTask(task));
      const fresh = open.filter((claim) => isSuccessorHere(claim, pane, session, env) || settling(claim));
      const left = open.filter((claim) => !fresh.includes(claim));
      const note = fresh.length ? `，另 ${fresh.length} 筆剛送出、還在確認（含接到本分頁的）` : "";
      if (!left.length) return `ok（0 筆${auto}${note}）`;
      const listed = left.map((claim) => {
        const question = claimQuestion(task, claim, actor, pendingClaim(claim));
        const asked = !question ? "→ 待決題登記失敗" : question.status === "open" ? `→ 待決題 ${question.id}` : `→ 待決題 ${question.id} 已答「${question.answer ?? question.status}」，照答案 claim reconcile`;
        return `claim ${claim.id.slice(0, 12)}（${claim.role} 第 ${claim.generation} 代，目的 pane ${claim.hostIds?.successorPane ?? "未記錄"}）${asked}`;
      });
      return `${left.length} 筆${auto}${note}；要你做：等 ${ownerName()} 在待決回答後照答案 claim reconcile（${listed.join("；")}）`;
    });
  }
  if (forOwner.length) console.log([`請 ${ownerName(env)} 做（只有本人能打，不算進 status）：`, ...forOwner].join("\n"));
  // Exit codes stay as they were; whether anything is left to do is on the receipt line.
  console.log(`takeover-receipt: gen=${gen ?? "未知"} pane=${pane} session=${session || "未知"} ok=${ok}/${count} owner=${forOwner.length} status=${failed ? "failed" : ok === count ? "complete" : "incomplete"}`);
  if (launch && !failed && tabName) {
    const result = spawnSync(env.WTC_CLAUDE_BIN || "claude", ["-n", tabName, ...COMMANDER_SUCCESSOR_ARGS, takeoverText(task, tabName, notes)], { env, stdio: "inherit" });
    if (result.error) console.error(`啟動 Claude 失敗：${result.error.message}`);
    return result.status ?? 1;
  }
  return failed ? 1 : 0;
}

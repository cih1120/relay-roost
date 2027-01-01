#!/usr/bin/env node
import { nameTableFor } from "./task-names.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { legacyHint } from "./state-dirs.mjs";
import { ownerName } from "./owner-name.mjs";
import { parseArgs } from "node:util";
import {
  LABELS,
  afterSendLines,
  aligningRow,
  promptFile,
  archivedLines,
  boardLines,
  childAnswer,
  adoptConsole,
  isConsole,
  isMenuTool,
  isRecommended,
  readArchive,
  writeArchive,
  collect,
  consoleHome,
  deliveryVerdict,
  fillTitle,
  git,
  gitFacts,
  mainCheckout,
  matchSessions,
  needsYou,
  pendingBlock,
  pendingItems,
  parseQuery,
  readDisposable,
  readTasks,
  repoLead,
  sessionHint,
  TASK_MAX,
  writeDisposable,
  writeTasks,
  realpath,
  reportLines,
  gitWorktrees,
  screenRunning,
  stageOf,
  selfInfo,
  sessionTag,
  stripRef,
  todoLines,
  UNSEEN,
  ALIAS,
  nameLines,
  readNames,
  writeNames,
} from "./lib.mjs";
import { consoleSessionOk, focusPayload, notePoll, focusPick, focusReplied, focusSkip, loadFocus, modsActive, saveFocus, saveTitles, syncFocus, waitLine } from "./focus.mjs";
import { usageLines } from "./console-usage.mjs";
import { forgetWorktree, recordMisjudge, recordWorktree, rememberRepo, repoByName, worktreeHome, runHerdr } from "./herdr.mjs";
import { herdrReport } from "./herdr-report.mjs";
import { alreadyIn } from "./git-scene.mjs";
import { handoffSource, maybeTerminals, runOrca, terminalKind, terminals } from "./terminals.mjs";
import { commitsSince, dropBranch } from "./disposable.mjs";
import { checkMutation, commanderReceipt, normalize, readCommanderScope } from "./commander-scope.mjs";
import { ackReport, readTaskFolder, reportsOf, unacked, writeLiveState, freshness } from "./task-board.mjs";
import { taskBoardModel, taskBoardText, rekeyBuckets } from "./task-view.mjs";
import { refreshEvidence } from "./overview.mjs";
import { newTask, bindTask, bindPane, unbindTask, archiveTask, gcTasks, taskBoardIntro, unboundInTaskFolder } from "./task-home.mjs";
import { commanderAction } from "./commander-actions.mjs";
import { readTaskTodos, renderTodos } from "./task-todos.mjs";
import { beginSourceHandoff, recordTaskPane, markTaskHandoffUnknown, inspectTaskHandoff, handoffPayloadHash, confirmTaskHandoff, closeTaskSource } from "./task-handoff.mjs";
import { readTask } from "./task-store.mjs";
import { quotaLine, quotaRefusal, tightQuota } from "./quota.mjs";
import { presenceMain, presenceTrigger, readPresence } from "./presence.mjs";
import { coldMinutes } from "./cache-idle.mjs";
import { dispatchBlock, enterHandoff, flagKeptNotice, flagPath, releaseFlag } from "../../../hooks/handoff-dispatch.mjs";

function requireMutation(target, expected = null) {
  const decision = checkMutation(manager(), target, expected);
  if (!decision.ok) fail(decision.reason);
}
import {
  archiveAll,
  clip,
  lastStop,
  logEvent,
  markDistilled,
  parseSince,
  readEvents,
  readManaged,
  readTokens,
  registerConsole,
  reportLines as logReportLines,
  sessionFor,
} from "./log.mjs";

const [command, ...rest] = process.argv.slice(2);
// process.exit drops whatever a piped stdout has not flushed yet; a large `task read` was cut at 64 KiB.
async function exitFlushed(code) {
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((resolve) => stream.write("", resolve))));
  process.exit(code);
}
// presence parses its own flags; the shared parser below would reject --no-handoff and --reason.
if (command === "owner") await exitFlushed(presenceMain(rest));
if (command === "notify") {
  let parsed;
  try { parsed = parseArgs({ args: rest, strict: true, options: { dir: { type: "string" }, line: { type: "string" }, text: { type: "string" }, report: { type: "string" }, id: { type: "string" }, urgent: { type: "boolean" } } }); }
  catch (error) { console.log(`用法：console.mjs notify --dir <任務資料夾> --line <工作線> --text <訊息> [--report <路徑>] [--id <訊息 id>] [--urgent]（${error.message}）`); process.exit(1); }
  await exitFlushed((await import("./task-inbox.mjs")).notify(parsed.values));
}
if (command === "task-upgrade") process.exit((await import("./task-upgrade.mjs")).taskUpgradeMain(rest));
if (["task", "task-mode", "task-new", "task-bind", "task-todos"].includes(command)) {
  if (command === "task" && (rest[0] === "help" || rest.includes("--help") || rest.includes("-h"))) {
    console.log((await import("./task-help.mjs")).TASK_HELP);
    await exitFlushed(0);
  }
  const { coreTaskMain, parseCoreTaskArgs } = await import("./task-core-cli.mjs");
  const { readTaskMode } = await import("./task-core-home.mjs");
  const mode = readTaskMode();
  const scope = process.env.HERDR_PANE_ID ? readCommanderScope() : null;
  if (scope?.reason && ["task", "task-todos"].includes(command)) {
    console.error(`任務綁定失效：${scope.reason}；請重新 task-bind。`);
    process.exit(1);
  }
  if (process.env.HERDR_PANE_ID && command === "task-mode" && rest[0] === "disable") {
    try {
      const parsed = parseCoreTaskArgs(rest);
      if (parsed.positionals.length !== 1) throw new Error("用法：task-mode disable");
      unbindTask();
      await exitFlushed(await coreTaskMain(command, rest, { parsed }));
    } catch (error) { console.error(error.message); process.exit(1); }
  }
  // Every Herdr spelling of task-bind replaces only this pane's registry entry; the global selection belongs to non-Herdr use.
  if (process.env.HERDR_PANE_ID && command === "task-bind") {
    let bindArgs;
    try { bindArgs = parseArgs({ args: rest, allowPositionals: true, strict: true, options: { json: { type: "boolean" } } }); }
    catch (error) { console.error(`用法：console.mjs task-bind <資料夾> [--json]（${error.message}）`); process.exit(1); }
    if (bindArgs.positionals.length !== 1) { console.error("用法：console.mjs task-bind <資料夾> [--json]"); process.exit(1); }
    try {
      const task = bindTask(bindArgs.positionals[0]);
      if (bindArgs.values.json || fs.existsSync(path.join(task, "task-state.json"))) console.log(JSON.stringify({ task }));
      else {
        console.log(task);
        console.log("下一步：console.mjs task-todos；舊 Markdown 任務需預覽匯入後才用 typed commands。");
      }
      process.exit(0);
    } catch (error) { console.error(error.message); process.exit(1); }
  }
  if (command === "task" || command === "task-todos") {
    let parsed;
    const { parseTaskArgs, needsUpgrade, upgradeMessage } = await import("./task-fork-commands.mjs");
    try { parsed = parseTaskArgs(rest); }
    catch { await exitFlushed(await coreTaskMain(command, rest)); }
    if (command === "task" && parsed.positionals.join(" ") === "question ask") {
      const { wordingWarnings } = await import("./question-wording.mjs");
      for (const warning of wordingWarnings({ text: parsed.values.text, options: parsed.values.option ?? [] })) console.error(`提醒（照樣登記）：${warning}`);
    }
    // A Herdr pane acts only on its own binding; the global selection belongs to whichever pane chose last.
    if (process.env.HERDR_PANE_ID && !parsed.values.dir) {
      if (!scope.task) {
        console.error("本 pane 尚未綁定任務：請先 task-bind <資料夾> 或 task-new <名稱>，或以 --dir 指定任務。");
        process.exit(1);
      }
      if (fs.existsSync(path.join(scope.task, "task-state.json"))) parsed.values.dir = scope.task;
      else if (command === "task") {
        console.error("本 pane 綁定的是舊 Markdown 任務；typed commands 需先匯入正本，待辦請用 task-todos。");
        process.exit(1);
      }
    }
    const legacyTodos = process.env.HERDR_PANE_ID ? !parsed.values.dir : !(mode.enabled && !(mode.forkLegacy && mode.task && !fs.existsSync(path.join(mode.task, "task-state.json"))));
    if (command === "task" || !legacyTodos) {
      const root = parsed.values.dir ?? mode.task;
      let fork = false;
      try { fork = root && readTask(root).runs !== undefined; } catch {}
      if (command === "task") {
        if (fork) {
          const { taskMain } = await import("./task-commands.mjs");
          await exitFlushed(await taskMain(rest, { parsed }));
        }
        const operation = parsed.positionals.join(" ");
        if (needsUpgrade(operation, parsed.values)) { console.log(JSON.stringify({ ok: false, code: "UPGRADE_REQUIRED", message: upgradeMessage(operation) })); process.exit(1); }
        const { checkItemShape, executeCoreOrRename, forkFlagEnvelope } = await import("./task-fork-commands.mjs");
        const { DIGEST_COMMANDS } = await import("./task-digest.mjs");
        await exitFlushed(await coreTaskMain(command, rest, { parsed, extraCommands: DIGEST_COMMANDS, execute: executeCoreOrRename, flagEnvelope: (op, v, state) => (op === "rename" ? forkFlagEnvelope(op, v, state) : (op === "item add" && !v.file && checkItemShape(v, op), null)) }));
      }
      let execute, view;
      const { renderForkTaskGraph: render, forkTaskStateView } = await import("./task-generated.mjs");
      if (fork) {
        ({ executeTaskCommand: execute } = await import("./task-commands.mjs"));
        view = forkTaskStateView;
      }
      await exitFlushed(await coreTaskMain(command, rest, { execute, parsed, render, view }));
    }
  } else await exitFlushed(await coreTaskMain(command, rest, process.env.HERDR_PANE_ID && command === "task-new" ? { bindCreated: bindTask } : {}));
}
const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    repo: { type: "string" },
    path: { type: "string" },
    expect: { type: "string" },
    interview: { type: "boolean", default: false },
    timeout: { type: "string", default: "60" },
    aligning: { type: "string", multiple: true, default: [] },
    terminal: { type: "string" },
    tag: { type: "string" },
    round: { type: "string" },
    from: { type: "string" },
    pane: { type: "string" },
    file: { type: "string" },
    since: { type: "string" },
    session: { type: "string" },
    "pane-open": { type: "boolean", default: false },
    branch: { type: "string" },
    dir: { type: "string" },
    ticket: { type: "string" },
    name: { type: "string" },
    continue: { type: "boolean", default: false },
    kind: { type: "string" },
    out: { type: "string" },
    notes: { type: "string" },
    handoff: { type: "string" },
    "over-quota": { type: "boolean", default: false },
    launch: { type: "boolean", default: false },
    locate: { type: "boolean", default: false },
    sync: { type: "boolean", default: false },
    target: { type: "string" },
    nickname: { type: "string" },
    title: { type: "string" },
    to: { type: "string" },
    yes: { type: "boolean", default: false },
    expand: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    columns: { type: "string" },
    apply: { type: "boolean", default: false },
    gen: { type: "string" },
    own: { type: "boolean", default: false },
    restore: { type: "string" },
    approve: { type: "boolean", default: false },
    prune: { type: "boolean", default: false },
    text: { type: "string" },
    id: { type: "string" },
    all: { type: "boolean", default: false },
  },
});

function fail(message) {
  console.log(message);
  process.exit(1);
}

function manager() {
  try {
    return terminals();
  } catch (error) {
    fail(error.message);
  }
}

// herdr mode remembers every repo it meets, so after one full path the repo's name is enough.
function repoArg() {
  if (!values.repo || manager().name !== "herdr") return values.repo ?? null;
  if (fs.existsSync(values.repo)) {
    const main = mainCheckout(realpath(values.repo));
    rememberRepo(main);
    return main;
  }
  return repoByName(values.repo) ?? fail(`找不到 repo「${values.repo}」：第一次請用主 checkout 的完整路徑`);
}

function load(opts, { repoOptional = false } = {}) {
  if (!values.repo && !repoOptional) fail("缺少 --repo <主 checkout 絕對路徑>");
  try {
    return collect(repoArg(), opts);
  } catch (error) {
    if (error.unsupported) fail(error.message);
    if (error.terminal) fail(`[console] ${error.terminal}-unreachable`);
    throw error;
  }
}

function screenHint(handle) {
  return manager().name === "herdr" ? `herdr pane read ${handle} --source visible` : `orca terminal read --terminal ${handle} --screen`;
}

// `[<repo>/]<票號>=<票名>`; without a repo the row goes to the launch repo's table.
function aligning(data) {
  return values.aligning.map((v) => {
    const i = v.indexOf("=");
    const head = (i < 0 ? v : v.slice(0, i)).trim();
    const title = i < 0 ? "" : v.slice(i + 1).trim();
    const slash = head.lastIndexOf("/");
    const repo = slash > 0 ? head.slice(0, slash) : data.launchRepo;
    return aligningRow(head.slice(slash + 1), title, repo);
  });
}

function taskModel(data) {
  if (!data.scope.task) return null;
  try {
    fs.accessSync(data.scope.task, fs.constants.R_OK);
    if (!fs.statSync(data.scope.task).isDirectory()) return null;
    const now = Date.now();
    const folder = readTaskFolder(data.scope.task);
    if (folder.view) folder.names = nameTableFor(data.scope.task);
    folder.receipts = data.scope.receipts;
    folder.relays = data.scope.relays;
    folder.notice = data.scope.notice;
    const sessions = data.rows.flatMap((row) => row.sessions.map((session) => ({ ...session, cwd: row.path, branch: row.branch })));
    const reports = folder.view ? folder.view.reports.map(report => ({ ...report, path: report.id })) : reportsOf(data.scope.task);
    const terminals = data.scope.identity?.socketPath === normalize(process.env.HERDR_SOCKET_PATH) && data.scope.identity?.socketSession === (process.env.HERDR_SESSION ?? "") ? data.terminals : [];
    const model = taskBoardModel({ folder, reports, unackedPaths: unacked(data.scope.task, reports).map((report) => report.path), sessions, terminals, self: data.self, scope: data.scope, now });
    // Canonical boards carry no session facts and take freshness from now, so only Markdown tasks keep a heartbeat.
    if (!folder.view) writeLiveState(data.scope.task, model.facts, now);
    model.freshness = folder.view ? { observedAt: now, observedAgoMs: 0, boardEditedAt: null, boardAgoMs: null, unacked: model.unacked, stale: false } : freshness(data.scope.task, now, reports);
    return model;
  } catch (error) {
    if (["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes(error.code)) return null;
    throw error;
  }
}

// Outside Orca and herdr there is no commander scope: the selected canonical task is the whole board.
async function standaloneTaskModel() {
  if (terminalKind()) return null;
  const { readTaskMode, selectedTask } = await import("./task-core-home.mjs");
  if (readTaskMode().forkLegacy) return null;
  const root = selectedTask();
  if (!root) return null;
  const folder = readTaskFolder(root);
  if (folder.view) folder.names = nameTableFor(root);
  const { facts, ...model } = taskBoardModel({ folder });
  return { ...model, freshness: { stale: false, observedAgoMs: 0, boardAgoMs: null } };
}

async function board() {
  const hint = legacyHint(process.env, os.homedir(), fs.existsSync);
  if (hint) console.log(hint);
  let standalone;
  try { standalone = await standaloneTaskModel(); }
  catch (error) { fail(`讀取任務失敗：${error.message}`); }
  if (standalone) return console.log(taskBoardText(standalone, process.stdout.columns || 46).join("\n"));
  manager();
  const intro = taskBoardIntro(readCommanderScope());
  if (intro.blocked) {
    intro.lines.forEach((line) => console.log(line));
    return;
  }
  const misplaced = unboundInTaskFolder(readCommanderScope());
  if (misplaced) fail(misplaced);
  const data = load({ withTitles: true, register: true });
  registerConsole({ handle: data.self.handle, paneKey: data.self.paneKey, repo: data.launchRepo });
  if (data.scope.task) {
    const model = taskModel(data);
    if (!model) return;
    for (const line of taskBoardText(model, process.stdout.columns || 46)) console.log(line);
    return;
  }
  const list = pendingBlock(data.rows);
  const names = nameLines(data.rows);
  for (const line of [...boardLines(data.rows, aligning(data)), ...(list.length > 0 ? ["", ...list] : []), ...(names.length > 0 ? ["", ...names] : [])]) console.log(line);
  intro.lines.forEach((line) => console.log(line));
}

function afterSend() {
  if (positionals.length === 0) fail("缺少剛送出的票號");
  const data = load({ withTitles: true });
  const hits = positionals.flatMap((q) => matchSessions(data.rows, q)).filter((h) => h.session);
  if (modsActive(loadFocus(data.scope))) {
    const view = syncFocus(data.rows, { scope: data.scope, change: (state, entries, now) => focusReplied(state, entries, hits.map(focusSession), now) });
    for (const line of [waitLine(view), ...nameLines(data.rows)]) console.log(line);
    return;
  }
  const exclude = new Set(hits.map(({ row, session }) => sessionTag(row, session)));
  const names = nameLines(data.rows);
  for (const line of [...afterSendLines(data.rows, exclude, aligning(data)), ...(names.length > 0 ? ["", ...names] : [])]) console.log(line);
}

// Stores the nickname the console's model gave a worktree; it must be 3–5 lowercase letters and unused in every repo.
function nickname() {
  const [query, nick = ""] = positionals;
  if (!query || !nick) fail("用法：console.mjs nickname --repo R <branch 或代號> <暱稱>");
  if (!ALIAS.test(nick)) fail(`[${nick}] 暱稱要 3～5 個英文小寫字母`);
  const { rows } = load({ withStage: false }, { repoOptional: true });
  const hits = [...new Set(matchSessions(rows, query).map((h) => h.row))];
  if (hits.length === 0) fail(`[${query}] 找不到這個 worktree`);
  if (hits.length > 1) fail(`[${query}] 對到多個 worktree：${hits.map((r) => r.branch).join("、")}`);
  const row = hits[0];
  // A nickname belongs to a worktree; naming one another task claimed is a mutation like archive.
  const handled = row.sessions.filter((s) => s.handle);
  if (handled.length === 0) requireMutation({ path: row.path });
  for (const session of handled) requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
  const names = Object.fromEntries(Object.entries(readNames()).filter(([p]) => p !== row.path && fs.existsSync(p)));
  const taken = [
    ...Object.values(names).map((n) => n.nickname),
    ...rows.filter((r) => r !== row).flatMap((r) => [r.label, r.base, r.nickname, r.displayName, r.branch.replace(/^(.*\/)?ask-/, "")]),
  ];
  if (taken.some((t) => (t ?? "").toLowerCase() === nick)) fail(`[${nick}] 暱稱已被使用，請換一個`);
  writeNames({ ...names, [row.path]: { nickname: nick, branch: row.branch, repo: row.repo, at: Date.now() } });
  console.log(`[${nick}] 已存暱稱：${row.branch}（${row.repo}）`);
}

const focusSession = ({ row, session }) => ({ paneKey: session.paneKey, handle: session.handle, tag: sessionTag(row, session) });

// Remembers a reply for the focus band, whether the console or a band button sent it; `at` is when it was sent, so a stop after that is not taken as answered. A failure here never fails the send.
function noteReply(session) {
  const scope = readCommanderScope();
  if (!modsActive(loadFocus(scope))) return;
  try {
    const { rows } = collect(repoArg(), { withStage: true });
    syncFocus(rows, { scope, change: (state, entries, now) => focusReplied(state, entries, [session], now) });
  } catch {}
}

function archive() {
  const query = positionals[0];
  if (!query) fail("缺少代號");
  const { rows } = load({ withStage: false, withTitles: true });
  const hits = matchSessions(rows, query).filter((h) => h.session);
  if (hits.length === 0) fail(`[${query}] 找不到對應的 session`);
  const list = readArchive();
  for (const { row, session } of hits) {
    requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
    const tag = sessionTag(row, session);
    if (!list.some((a) => a.path === row.path && a.paneKey === session.paneKey)) {
      list.push({ path: row.path, paneKey: session.paneKey, handle: session.handle, sessionId: session.agent?.sessionId, source: manager().name, tag, title: row.title ?? null, at: Date.now(), kind: session.status.kind, since: session.agent?.stateStartedAt ?? null });
    }
    console.log(`[${tag}] 已封存`);
  }
  writeArchive(list);
}

// Also the 封存 tab's 取消封存 button on the focus pane, which runs it without --repo.
function unarchive() {
  const query = positionals[0];
  if (!query) fail("缺少代號");
  const { rows } = load({ withStage: false }, { repoOptional: true });
  const hits = matchSessions(rows, query).filter((h) => h.session);
  if (hits.length === 0) fail(`[${query}] 找不到對應的 session`);
  const list = readArchive();
  const drop = (row, session) => (a) => a.path === row.path && a.paneKey === session.paneKey;
  let left = list;
  for (const { row, session } of hits) {
    requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
    const tag = sessionTag(row, session);
    console.log(left.some(drop(row, session)) ? `[${tag}] 已取消封存` : `[${tag}] 沒有封存`);
    left = left.filter((a) => !drop(row, session)(a));
  }
  writeArchive(left);
}

function archived() {
  const { rows } = load({ withStage: false, withTitles: true });
  for (const line of archivedLines(rows)) console.log(line);
}

// The focus band's data for the mod, as JSON; only the console's own screen gets it, and each poll marks the band as drawn.
async function focusOut(data, { change = null } = {}) {
  const { keys, self } = data;
  // Task boards need the self session to label 本視窗; the band must never show its own command turns.
  const rows = data.rows.map(row => ({ ...row, sessions: row.sessions.filter(session => !(self.handle && session.handle === self.handle || self.paneKey && session.paneKey === self.paneKey)) }));
  const now = Date.now();
  const view = syncFocus(rows, { now, change, heartbeat: true, scope: data.scope });
  const { payload, titles, firsts } = focusPayload(rows, view, { now, keys });
  const liveSessions = new Map(rows.flatMap(row => row.sessions.map(session => [session.paneKey, { session, worktree: row.path }])));
  payload.sessions = payload.sessions.map(card => {
    const live = liveSessions.get(card.key.split("@")[0]);
    return { ...card, at: live?.session.agent?.stateStartedAt ?? null, activityAt: live?.session.agent?.stateStartedAt ?? null, sessionId: live?.session.agent?.sessionId ?? null, worktree: live?.worktree ?? "" };
  });
  if (data.rows.scopeReason) payload.scopeReason = `任務範圍：${data.rows.scopeReason}；不顯示其他 session。`;
  const quota = tightQuota();
  if (quota) payload.quota = quotaLine(quota);
  const presence = readPresence();
  payload.presence = { away: presence.away, since: presence.since, noHandoff: presence.noHandoff };
  const model = taskModel(data);
  // Without this the panel reads "no task board" as unbound and drops the board it has.
  if (!model && data.scope.task) {
    payload.taskReadFailed = normalize(data.scope.task) ?? data.scope.task;
    payload.scopeReason = "綁定的任務讀取失敗，請確認任務資料夾";
  }
  if (values["pane-open"] && model?.overview) refreshEvidence(data.scope.task, { now });
  // facts feed live-state.json only; the pane never reads them.
  if (model) {
    const { facts, ...board } = model;
    const sessionKeys = new Map([view.current, ...view.queue].filter(Boolean).map(entry => [entry.item.session.paneKey, entry.key]));
    payload.taskBoard = { ...board, buckets: board.buckets && rekeyBuckets(board.buckets, sessionKeys), sections: board.sections.map((section) => ({ ...section, cards: section.cards.map(({ session, ...card }) => ({ ...card, key: sessionKeys.get(session?.paneKey) ?? card.key })) })) };
  }
  const commander = await commanderAction(manager(), "poll", { deliver, snapshot: data.terminalSnapshot });
  if (commander.ok || commander.lastAction) {
    const { ok, reason, ...status } = commander;
    payload.commander = status;
  }
  saveTitles(titles, firsts, data.scope);
  console.log(JSON.stringify(payload));
}

async function focus() {
  let taskBoard = null;
  // A broken binding is reported by board and task commands; the polled band just stays off.
  try { taskBoard = await standaloneTaskModel(); } catch {}
  if (taskBoard) return console.log(JSON.stringify({ active: true, home: consoleHome(), sessions: [], queue: [], taskBoard }));
  const handle = maybeTerminals()?.selfHandle(), sessionId = values.session ?? process.env.CLAUDE_CODE_SESSION_ID;
  if (process.env.HERDR_ENV === "1") notePoll(process.env.HERDR_PANE_ID);
  if (!isConsole(handle) && commanderReceipt(sessionId)) adoptConsole(handle);
  if (!isConsole(handle) || !consoleSessionOk(sessionId)) return console.log(JSON.stringify({ active: false }));
  return focusOut(load({}, { repoOptional: true }));
}

async function commanderCommand() {
  const kind = command.slice("commander-".length);
  const result = await commanderAction(manager(), kind, { pin: positionals[0] === "on" ? true : positionals[0] === "off" ? false : undefined, say: values.text, questionId: values.id, round: values.round, reportId: values.id, expect: values.expect, deliver });
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}

// A queue button, or a card picked on the pane's 待回覆 tab: that question goes on screen.
function focusPickCommand() {
  if (!positionals[0]) fail("缺少題目代號");
  return focusOut(load({}, { repoOptional: true }), { change: (state) => focusPick(state, positionals[0]) });
}

// 8 on the band: the question on screen goes behind the queue and the first one in the queue comes up.
function focusLater() {
  return focusOut(load({}, { repoOptional: true }), { change: (state) => focusSkip(state) });
}

function detail() {
  const query = positionals[0];
  if (!query) fail("缺少票號或數字");
  const { rows, keys } = load({ withStage: false, withTitles: true });
  const specific = parseQuery(query).n !== null;
  const hits = matchSessions(rows, query);
  if (hits.length === 0) fail(`[${query}] 找不到對應的 worktree 或 session`);
  const seen = new Set();
  for (const { row, session } of hits) {
    if (!specific && seen.has(row)) continue;
    seen.add(row);
    fillTitle(row, keys);
    console.log(`[${specific ? sessionTag(row, session) : row.label}] 詳情`);
    console.log(`摘要：${row.title ?? "—"}`);
    console.log(`repo: ${row.repo}`);
    console.log(`branch: ${row.branch}`);
    console.log(`worktree: ${row.path}`);
    const many = !specific && row.sessions.length >= 2;
    if (many) {
      console.log("sessions:");
      for (const s of row.sessions) {
        const prompt = (s.agent?.prompt || "").replace(/\s+/g, " ").trim();
        const said = prompt ? `最後指令：${prompt}` : sessionHint(s.agent);
        console.log(`#${s.n} ${LABELS[s.status.kind]}｜${s.handle ?? "（無 handle）"}｜${said}`);
      }
    } else {
      console.log(`terminal: ${session?.handle ?? "（無 claude 分頁）"}`);
      if (session) console.log(`狀態：${LABELS[session.status.kind]}`);
    }
    for (const s of many ? row.sessions : session ? [session] : []) {
      if (!needsYou(s.status.kind)) continue;
      console.log("");
      for (const line of reportLines(row, s.status, s)) console.log(line);
    }
  }
}

function resolve() {
  const query = positionals[0];
  if (!query) fail("缺少票號或數字");
  const { rows } = load({ withStage: false });
  const out = matchSessions(rows, query).map(({ row, session }) => ({
    repo: row.repo,
    main: row.main,
    ticket: row.ticket,
    branch: row.branch,
    path: row.path,
    handle: session?.handle ?? null,
    session: session?.n ?? null,
    tag: sessionTag(row, session),
    status: LABELS[(session?.status ?? row.status).kind],
    prompt: session ? sessionHint(session.agent) : null,
  }));
  const match = out.length === 0 ? "none" : out.length === 1 ? "one" : "many";
  console.log(JSON.stringify({ match, rows: out }));
}

function closeCheck() {
  if (!values.path) fail("缺少 --path");
  const { reasons, ignored } = closeReasons(realpath(values.path));
  console.log(reasons.length ? `blocked:${reasons.join("；")}` : "ok");
  for (const line of ignored) console.log(line);
  process.exit(reasons.length ? 1 : 0);
}

function closeReasons(target) {
  const reasons = [];
  const main = mainCheckout(target);
  if (target === main) reasons.push("這是主 checkout");
  const m = manager();
  const term = m.terminalList();
  const self = selfInfo(term.ok ? term.terminals : [], m.selfHandle());
  if (self.worktreePath === target) reasons.push("這是中控台所在的 worktree");
  if (git(target, ["status", "--porcelain"]).out !== "") reasons.push("工作區有未 commit 的改動");
  const ps = m.ps();
  if (!ps.ok) reasons.push(`${m.name} 無法查詢 session 狀態`);
  const row = ps.ok ? ps.worktrees.find((w) => realpath(w.path) === target) : null;
  if (row?.agents?.some((a) => a.paneKey !== self.paneKey && a.state === "working")) reasons.push("session 執行中");
  const ignored = git(target, ["status", "--porcelain", "--ignored"]).out.split("\n").filter((l) => l.startsWith("!!"));
  return { reasons, ignored };
}

// What the ticket left in git before its worktree goes: commits and diff against base, pushed or not, stage.
function gitOutput(target, row, facts) {
  const { base } = facts;
  const stat = base ? git(target, ["diff", "--shortstat", `${base}...HEAD`]).out : "";
  const num = (re) => Number(stat.match(re)?.[1] ?? 0);
  let stage = null;
  try {
    stage = row ? stageOf(row) : null;
  } catch {}
  return {
    base,
    commits: facts.ahead,
    files: num(/(\d+) files? changed/),
    insertions: num(/(\d+) insertions?/),
    deletions: num(/(\d+) deletions?/),
    pushed: facts.ahead > 0 && facts.unpushed === 0,
    stage,
  };
}

// close-check, close every tab, check again, then remove the worktree; the branch always stays.
function close() {
  if (!values.path) fail("缺少 --path");
  const target = realpath(values.path);
  const main = mainCheckout(target);
  let row = null;
  try {
    row = collect(main, { withStage: false }).rows.find((r) => r.path === target) ?? null;
  } catch {}
  const label = row?.label ?? path.basename(target);
  const branch = row?.branch ?? git(target, ["branch", "--show-current"]).out;
  const facts = gitFacts(target, row?.baseRef ?? null);
  const output = gitOutput(target, row, facts);
  const { unpushed } = facts;
  const done = (ok, line, reason = null, extra = []) => {
    logEvent("close", { repo: row?.repo ?? path.basename(main), ticket: label, path: target, ok, reason, output });
    for (const l of [line, ...extra]) console.log(l);
    process.exit(ok ? 0 : 1);
  };
  const first = closeReasons(target);
  if (first.reasons.length) done(false, `[${label}] 未關閉：${first.reasons.join("；")}`, first.reasons.join("；"), first.ignored);
  const closed = manager().closeWorktree(target);
  if (!closed.ok) done(false, `[${label}] 未關閉：關分頁失敗（${closed.code}）`, `關分頁失敗：${closed.code}`);
  const again = closeReasons(target);
  if (again.reasons.length) done(false, `[${label}] 未關閉：分頁已關，但${again.reasons.join("；")}`, again.reasons.join("；"), again.ignored);
  const temp = readDisposable().find((d) => d.kind === "worktree" && d.path === target) ?? null;
  const commits = temp ? commitsSince(temp) : 0;
  requireMutation({ path: target, closing: target });
  const removed = git(main, ["worktree", "remove", target], { timeout: 120_000 });
  if (!removed.ok) done(false, `[${label}] 未關閉：分頁已關，移除 worktree 失敗：${removed.err}`, `移除 worktree 失敗：${removed.err}`);
  try {
    writeArchive(readArchive().filter((a) => a.path !== target));
  } catch {}
  forgetWorktree(target);
  if (temp) {
    const dropped = dropBranch(temp, commits);
    try {
      writeDisposable(readDisposable().filter((d) => d.path !== target));
    } catch {}
    if (dropped || !temp.branch) done(true, `[${label}] 已關閉：暫存 worktree 已移除`);
    done(true, `[${label}] 已關閉：暫存 worktree 已移除，branch ${temp.branch} 保留${commits > 0 ? `（含 ${commits} 個 commit）` : ""}`);
  }
  done(true, `[${label}] 已關閉：worktree 已移除，branch ${branch} 保留${unpushed > 0 ? `（含 ${unpushed} 個未 push commit）` : ""}`);
}

const TRUST = /trust (the files|this folder)|Do you trust/i;
const ONBOARDING = /Choose the text style|Select login method|Let's get started|Welcome to Claude Code/i;
// The child read the console prompt (its 需求訪談 section) before anything else.
const PROMPT_READ = /Read\([^)]*prompt\.md|Read \d+ files?/;

async function awaitStart() {
  if (!values.path || !values.expect) fail("缺少 --path 或 --expect");
  const target = realpath(values.path);
  const { ok, label, repo, reason } = await waitStart(target, values.expect, values.interview);
  logEvent("start", { repo, ticket: label, path: target, ok, reason: ok ? null : reason, interview: values.interview });
  print(ok ? `[${label}] 已開工` : `[${label}] 未開工：${reason}`, ok ? 0 : 1);
}

async function waitStart(target, expect, interview = false) {
  const deadline = Date.now() + Number(values.timeout) * 1000;
  const interval = Number(process.env.AWAIT_INTERVAL_MS || 2000);
  let label = target;
  let repo = path.basename(mainCheckout(target));
  let started = false;
  let reason = "逾時";
  for (;;) {
    let data;
    try {
      data = collect(mainCheckout(target), { withStage: false });
    } catch (error) {
      if (!error.terminal) throw error;
      reason = `${error.terminal} 無法連線`;
      break;
    }
    const row = data.rows.find((r) => r.path === target);
    if (row) label = row.label;
    const agent = row?.agents.find((a) => (a.prompt || "").startsWith(expect));
    if (agent && agent.state !== "idle") started = true;
    const screen = row?.handles[0] ? screenText(row.handles[0].handle) : "";
    if (!started && TRUST.test(screen)) reason = "卡在 trust 對話框";
    else if (!started && ONBOARDING.test(screen)) reason = "卡在 onboarding 對話框";
    if (row) repo = row.repo;
    if (started && !interview) return { ok: true, label, repo, reason: null };
    if (started && interview) {
      const asked = agent.state === "done" && /[?？]/.test(agent.lastAssistantMessage || "");
      if (PROMPT_READ.test(screen) || asked) return { ok: true, label, repo, reason: null };
      if (agent.state === "done") {
        reason = "需求訪談未啟動";
        break;
      }
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, interval));
  }
  return { ok: false, label, repo, reason };
}

const EXPECT_MAX = 40;

function paneOf(handle) {
  const term = manager().terminalList();
  const t = term.ok ? term.terminals.find((x) => x.handle === handle) : null;
  return t ? `${t.tabId}:${t.leafId}` : null;
}

function saveTask(paneKey, title, handle) {
  if (!paneKey) return;
  writeTasks({ ...readTasks(), [paneKey]: { title: Array.from(title.trim()).slice(0, TASK_MAX).join(""), handle, source: manager().name, at: Date.now() } });
}

// The task title of a session the console just opened, for its focus card.
function title() {
  const text = positionals.join(" ").trim();
  if (!values.terminal || !text) fail("用法：console.mjs title --terminal <handle> -- <任務標題>");
  const paneKey = paneOf(values.terminal);
  if (!paneKey) fail(`找不到分頁 ${values.terminal}`);
  saveTask(paneKey, text, values.terminal);
}

function repoMatch() {
  if (!positionals[0]) fail("用法：console.mjs repo-match --repo R <開頭那個字>");
  const data = load({ withStage: false });
  const hit = repoLead(positionals[0], data.repos, data.rows);
  console.log(JSON.stringify({ match: hit.match, ...(hit.repo ? { repo: hit.repo.name } : {}), ...(hit.repos ? { repos: hit.repos.map((r) => r.name) } : {}) }));
}

// 「問 <repo>：…」: a temporary worktree with the question as its first instruction. Orca cannot open a tab in a detached
// worktree, so it gets a throwaway branch that goes with it when it is removed.
async function ask() {
  if (manager().name !== "orca") fail("「問 <repo>：…」目前只支援 Orca");
  const question = positionals.join(" ").trim();
  const nick = values.nickname ?? "";
  if (!values.target || !nick || !values.title || !question) fail("用法：console.mjs ask --repo R --target <repo> --nickname <暱稱> --title <任務標題> -- <問題>");
  if (!ALIAS.test(nick)) fail(`[${nick}] 暱稱要 3～5 個英文小寫字母`);
  const data = load({ withStage: false });
  const lead = repoLead(values.target, data.repos);
  if (lead.match === "many") fail(`「${values.target}」對到多個 repo：${lead.repos.map((r) => r.name).join("、")}`);
  if (lead.match !== "one") fail(`找不到 repo「${values.target}」`);
  const saved = Object.entries(readNames()).filter(([p]) => fs.existsSync(p)).map(([, n]) => n.nickname);
  if (saved.includes(nick) || data.rows.some((r) => r.label.toLowerCase() === nick || (r.branch === `ask-${nick}` || r.branch.endsWith(`/ask-${nick}`)))) fail(`[${nick}] 暱稱已被使用，請換一個`);
  const created = runOrca(["worktree", "create", "--repo", `path:${lead.repo.main}`, "--name", `ask-${nick}`, "--no-parent", "--setup", "skip", "--agent", "claude", "--prompt", question]);
  const made = created.ok ? created.result?.worktree?.path : null;
  if (!made) fail(`[${nick}] 未開工：開 worktree 失敗（${created.error?.code ?? "沒有路徑"}）`);
  const target = realpath(made);
  const rec = {
    kind: "worktree",
    source: manager().name,
    path: target,
    main: lead.repo.main,
    repo: lead.repo.name,
    branch: git(target, ["branch", "--show-current"]).out || null,
    start: git(target, ["rev-parse", "HEAD"]).out || null,
    nickname: nick,
    title: Array.from(values.title.trim()).slice(0, TASK_MAX).join(""),
    at: Date.now(),
  };
  writeDisposable([...readDisposable().filter((d) => d.path !== target), rec]);
  runOrca(["worktree", "set", "--worktree", `path:${target}`, "--display-name", nick]);
  const handle = created.result?.agentTerminalHandle ?? created.result?.startupTerminal?.handle ?? null;
  if (handle) saveTask(paneOf(handle), rec.title, handle);
  const { ok, reason } = await waitStart(target, Array.from(question).slice(0, EXPECT_MAX).join(""));
  if (ok) writeDisposable(readDisposable().map((d) => (d.path === target ? { ...d, seen: true } : d)));
  print(ok ? `[${nick}] 已開暫存 worktree（${lead.repo.name}），問題已送出` : `[${nick}] 未開工：${reason}`, ok ? 0 : 1);
}

// 「<代號> 問：…」: one more tab in that worktree, marked throwaway, with the question as its first instruction.
async function askTab() {
  const [query, ...words] = positionals;
  const question = words.join(" ").trim();
  if (!query || !question || !values.title) fail("用法：console.mjs ask-tab --repo R --title <任務標題> <代號> -- <問題>");
  const data = load({ withStage: false });
  const rows = [...new Set(matchSessions(data.rows, query).map((h) => h.row))];
  if (rows.length === 0) fail(`[${query}] 找不到這個代號`);
  if (rows.length > 1) fail(`[${query}] 對到多個 worktree：${rows.map((r) => r.label).join("、")}`);
  const row = rows[0];
  if (row.isMain) fail(`[${row.label}] 主 checkout 不開臨時分頁，改用「問 ${row.repo}：…」`);
  const m = manager();
  const created = m.create(row.path);
  if (!created.ok) fail(`[${row.label}] 未開臨時分頁：${created.code}`);
  const handle = created.handle;
  const idle = m.waitReady(handle, 60000);
  if (!idle.ok) fail(`[${row.label}] 未開臨時分頁：等分頁就緒（${idle.code}）`);
  const paneKey = paneOf(handle);
  writeDisposable([...readDisposable(), { kind: "tab", source: m.name, paneKey, handle, path: row.path, title: values.title.trim(), at: Date.now() }]);
  saveTask(paneKey, values.title, handle);
  let tag = row.label;
  try {
    const now = load({ withStage: false }).rows.find((r) => r.path === row.path);
    const s = now?.sessions.find((x) => x.paneKey === paneKey);
    if (s) tag = sessionTag(now, s);
  } catch {}
  const result = await deliver(handle, question);
  if (landed(result)) return print(`[${tag}] 已開臨時分頁，問題已送出`, 0);
  print(`[${tag}] 未送達：${result.reason}`, 1);
}

function screenText(handle) {
  const res = manager().readScreen(handle);
  return res.ok ? (res.terminal?.tail ?? []).join("\n") : "";
}

function print(line, code) {
  console.log(line);
  process.exit(code);
}

function parseAnswers(text) {
  return text.split(/[；;]/).map((part) => {
    const t = part.trim();
    if (/^\d+$/.test(t)) return { pick: Number(t) };
    if (/^[a-z]$/i.test(t)) return { pick: t.toLowerCase().charCodeAt(0) - 96 };
    const other = t.match(/^其他\s*[:：]\s*([\s\S]+)$/);
    return other ? { other: other[1].trim() } : { bad: t };
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ALLOW = /^(允許|1|allow|yes|y)$/i;
const DENY = /^(拒絕|deny|no|n|esc)$/i;

async function answer() {
  const [query, ...words] = positionals;
  if (!query || words.length === 0) fail("用法：console.mjs answer --repo R <票號>[#n] <編號｜其他：文字｜允許｜拒絕>[；…]");
  const { rows } = load({ withStage: false }, { repoOptional: true });
  const hits = matchSessions(rows, query).filter((h) => h.session);
  if (hits.length !== 1) fail(`[${query}] ${hits.length === 0 ? "找不到對應的 session" : `對應到 ${hits.length} 個 session，請加 #n`}`);
  return answerSession(hits[0].row, hits[0].session, words.join(" "));
}

async function answerSession(row, session, said) {
  requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
  const tag = sessionTag(row, session);
  if (!session.handle) fail(`[${tag}] 找不到這個 session 的終端機`);
  const at = Date.now();
  const record = (fields) => {
    logEvent("answer", { repo: row.repo, ticket: tag, handle: session.handle, paneKey: session.paneKey, ...fields });
    if (fields.delivery === "delivered") noteReply({ paneKey: session.paneKey, handle: session.handle, tag, at });
  };
  if (session.status.kind === "permission") return permit(tag, session, said.trim(), record);
  const questions = session.status.menu;
  if (session.status.kind !== "waiting" || !questions) fail(`[${tag}] 目前沒有開著的選單或授權請求`);
  if (questions.some((q) => q.multiSelect)) fail(`[${tag}] 可複選題不代按，請改用文字轉達`);
  const answers = parseAnswers(said);
  if (answers.length !== questions.length) fail(`[${tag}] 選單有 ${questions.length} 題，收到 ${answers.length} 個答案`);
  const keys = [];
  const picked = [];
  let off = false;
  const recs = questions.map((q) => (q.options ?? []).findIndex(isRecommended));
  answers.forEach((a, i) => {
    const options = questions[i].options ?? [];
    const name = questions[i].header || `第 ${i + 1} 題`;
    if (a.bad !== undefined) fail(`[${tag}] 看不懂「${a.bad}」：請給編號或「其他：<文字>」`);
    if (a.pick === options.length + 1) fail(`[${tag}] ${name} 選「其他」時請寫成「其他：<文字>」`);
    if (a.pick !== undefined && (a.pick < 1 || a.pick > options.length)) fail(`[${tag}] ${name} 沒有第 ${a.pick} 項`);
    // A question with previews only moves the cursor on a digit, and its 其他 has no text box to type into.
    const preview = options.some((o) => o.preview);
    if (preview && a.other !== undefined) fail(`[${tag}] ${name} 有預覽框，選「其他」不代按：請改用文字轉達`);
    if (recs[i] >= 0 && a.pick !== recs[i] + 1) off = true;
    if (a.pick !== undefined) {
      keys.push(...(preview ? [{ key: String(a.pick) }, { key: "enter" }] : [{ key: String(a.pick) }]));
      picked.push(`${name}→${options[a.pick - 1].label}`);
    } else {
      keys.push({ key: String(options.length + 1) }, { text: a.other }, { key: "enter" });
      picked.push(`${name}→其他「${a.other}」`);
    }
  });
  if (questions.length > 1) keys.push({ key: "1" });
  const suggestion = recs.some((r) => r >= 0) ? clip(recs.map((r, i) => (r >= 0 ? questions[i].options[r].label : "—")).join("；")) : null;
  const fields = { via: "menu", suggestion, answer: clip(picked.join("；")), offSuggestion: off };
  const gap = Number(process.env.ANSWER_KEY_DELAY_MS || 600);
  const m = manager();
  for (const k of keys) {
    requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
    const res = k.text !== undefined ? m.type(session.handle, k.text) : m.key(session.handle, k.key);
    if (!res.ok) {
      record({ ...fields, delivery: `failed: 送出失敗：${res.code}` });
      fail(`[${tag}] 送出失敗：${res.code}`);
    }
    await sleep(gap);
  }
  if (await leftWaiting(session, (a) => !(["waiting", "blocked"].includes(a.state) && isMenuTool(a.toolName)))) {
    record({ ...fields, delivery: "delivered" });
    return print(`[${tag}] 已選擇：${picked.join("；")}`, 0);
  }
  record({ ...fields, delivery: "failed: 選單還開著" });
  print(`[${tag}] 已送出，但選單還開著：請用 \`${screenHint(session.handle)}\` 看畫面`, 1);
}

// 🔐: allow presses 1, deny presses Esc; anything else is not an answer to a permission prompt.
async function permit(tag, session, word, record) {
  const allow = ALLOW.test(word);
  if (!allow && !DENY.test(word)) fail(`[${tag}] 授權請求只能回「允許」或「拒絕」；要改說別的請先拒絕再用文字轉達`);
  const fields = { via: "permission", suggestion: null, answer: allow ? "允許" : "拒絕" };
  requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
  const res = manager().key(session.handle, allow ? "1" : "esc");
  if (!res.ok) {
    record({ ...fields, delivery: `failed: 送出失敗：${res.code}` });
    fail(`[${tag}] 送出失敗：${res.code}`);
  }
  if (await leftWaiting(session, (a) => !["waiting", "blocked"].includes(a.state))) {
    record({ ...fields, delivery: "delivered" });
    return print(`[${tag}] ${allow ? "已允許" : "已拒絕"}`, 0);
  }
  record({ ...fields, delivery: "failed: 授權請求還開著" });
  print(`[${tag}] 已送出，但授權請求還開著：請用 \`${screenHint(session.handle)}\` 看畫面`, 1);
}

async function leftWaiting(session, gone) {
  const deadline = Date.now() + Number(values.timeout) * 1000;
  for (;;) {
    const agent = manager().agentAt(session.paneKey);
    if (agent && gone(agent)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(Number(process.env.AWAIT_INTERVAL_MS || 2000));
  }
}

const landed = (result) => ["delivered", "queued"].includes(result.verdict);
const SCREEN_TAIL = 8;

async function deliver(handle, text) {
  const m = manager();
  const res = m.send(handle, text, { enter: true });
  if (!res.ok) return { verdict: "failed", accepted: false, reason: `送出失敗：${res.code}`, lines: [] };
  const tries = Number(process.env.SEND_CHECK_TRIES || 3);
  const gap = Number(process.env.SEND_CHECK_MS ?? 1000);
  let result = { verdict: "failed", reason: "讀不到畫面", lines: [] };
  for (let i = 0; i < tries; i++) {
    await sleep(gap);
    const read = m.readScreen(handle);
    if (!read.ok) {
      result = { verdict: "failed", reason: `讀不到畫面：${read.code}`, lines: [] };
      continue;
    }
    result = { ...deliveryVerdict(read.terminal, text), lines: read.terminal?.tail ?? [] };
    if (landed(result)) break;
  }
  return { ...result, accepted: true };
}

async function send() {
  const handle = values.terminal;
  const text = positionals.join(" ");
  if (!handle || !text.trim()) fail("用法：console.mjs send --terminal <handle> --tag <代號> -- <文字>");
  const tag = values.tag ?? handle;
  // The recipient's cache guard would refuse it on its own screen, where the sender never looks.
  requireMutation({ handle });
  const m = manager();
  const cold = coldMinutes((m.sessionOf ? m.sessionOf(handle) : m.agentOf?.(handle)?.sessionId) ?? null);
  if (cold != null) {
    console.log(`[${tag}] 未送出：對方已閒置 ${cold} 分鐘，快取多半過期（送了會被擋下或整段重讀）。改開新 session 接手（handoff），brief 帶上這則訊息：${text}`);
    process.exit(1);
  }
  return sendText(handle, tag, text);
}

const IDLE_STATES = new Set(["done", "idle"]);

// Unknown counts as running: Esc on a running session interrupts its work.
function childRunning(handle, lines) {
  if (screenRunning(lines)) return true;
  return !IDLE_STATES.has(manager().agentOf(handle)?.state);
}

async function sendText(handle, tag, text) {
  // Only the owner flips their own presence; a session that typed the switch word into another pane would flip it for them.
  if (presenceTrigger(text)) {
    console.log(`[${tag}] 未送出：「${text.trim()}」是 ${ownerName()} 本人的離座開關，只能由本人在分頁打或按面板按鈕`);
    process.exit(1);
  }
  const at = Date.now();
  let result = await deliver(handle, text);
  let note = "";
  const unseen = result.verdict === "retry" || result.reason === UNSEEN;
  if (unseen && childRunning(handle, result.lines)) result = { verdict: "unconfirmed", lines: result.lines };
  else if (result.verdict === "retry") {
    const reason = result.reason;
    const esc = manager().key(handle, "esc");
    if (!esc.ok) result = { verdict: "failed", reason: `${reason}，送 Esc 失敗：${esc.code}`, lines: result.lines };
    else {
      await sleep(Number(process.env.SEND_CHECK_MS ?? 1000));
      result = await deliver(handle, text);
      note = "（已按 Esc 退回對話後重送）";
      if (!landed(result)) result = { ...result, reason: `${reason}，按 Esc 退回對話重送後仍沒看到這句話` };
    }
  }
  const stop = lastStop(handle);
  const known = readManaged()?.handles?.[handle] ?? null;
  logEvent("answer", {
    repo: stop?.repo ?? known?.repo ?? null,
    ticket: stop?.ticket ?? known?.ticket ?? tag,
    handle,
    paneKey: stop?.paneKey ?? known?.paneKey ?? null,
    via: "text",
    suggestion: stop?.suggestion ?? null,
    answer: clip(text),
    delivery: landed(result) || result.verdict === "unconfirmed" ? result.verdict : `failed: ${result.reason}`,
  });
  if (landed(result) || result.verdict === "unconfirmed") noteReply({ paneKey: stop?.paneKey ?? known?.paneKey ?? null, handle, tag, at });
  if (result.verdict === "delivered") return print(`[${tag}] 已送出${note}`, 0);
  if (result.verdict === "queued") return print(`[${tag}] 已送出（排隊中）${note}`, 0);
  if (result.verdict === "unconfirmed") return print(`[${tag}] 已送出（子 session 執行中，畫面上還沒看到這句，等它停下再確認）`, 0);
  console.log(`[${tag}] 未送達：${result.reason}`);
  const tail = result.lines.filter((l) => l.trim()).slice(-SCREEN_TAIL);
  if (tail.length > 0) console.log(["畫面最後幾行：", "```", ...tail, "```"].join("\n"));
  process.exit(1);
}

// Focus mode: a message that starts with a waiting session's tag goes there, anything else to the question on the band; a, b, c become the child's own codes.
async function reply() {
  const text = positionals.join(" ").trim();
  if (!text) fail("用法：console.mjs reply --repo R -- <整則訊息>");
  const { rows, scope } = load({}, { repoOptional: true });
  const head = text.split(/\s+/)[0];
  const rest = text.slice(head.length).trim();
  const sessions = matchSessions(rows, head).map((h) => h.session);
  const named = rest ? pendingItems(rows).filter((x) => sessions.includes(x.session)) : [];
  if (named.length > 1) fail(`「${head}」對應到 ${named.length} 個在等你的 session，請加 #n`);
  let item = named[0] ?? null;
  if (!item) {
    item = syncFocus(rows, { scope }).current?.item ?? null;
    if (!item) fail("橫條上目前沒有題目：請在開頭寫代號");
  }
  const said = childAnswer(item, item === named[0] ? rest : text);
  if (item.kind === "anomaly") return sendRaw(item, said);
  if (item.kind === "text") {
    if (!item.session.handle) fail(`[${item.tag}] 找不到這個 session 的終端機`);
    return sendText(item.session.handle, item.tag, said);
  }
  return answerSession(item.row, item.session, said);
}

// ⚠️: nobody knows what the child waits on, so the reply is typed verbatim and Enter pressed, past herdr's blocked guard.
function sendRaw(item, text) {
  const { tag, row, session } = item;
  if (!session.handle) fail(`[${tag}] 找不到這個 session 的終端機`);
  const m = manager();
  requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
  const typed = m.type(session.handle, text);
  requireMutation({ handle: session.handle }, { sessionId: session.agent?.sessionId });
  const res = typed.ok ? m.key(session.handle, "enter") : typed;
  logEvent("answer", { repo: row.repo, ticket: tag, handle: session.handle, paneKey: session.paneKey, via: "raw", suggestion: null, answer: clip(text), delivery: res.ok ? "unconfirmed" : `failed: 送出失敗：${res.code}` });
  if (!res.ok) fail(`[${tag}] 送出失敗：${res.code}`);
  print(`[${tag}] 已原文送出（session 異常，請到分頁確認）`, 0);
}

const GOAL_SET = /Goal set/;
const PASTED_GOAL = /Pasted text|paste again to expand/;

// 需求訪談 → execution: open a new tab in the worktree, send the /goal text, and close the interview tab once it took.
async function handoff() {
  if (!values.path || !values.from || !values.file) fail("用法：console.mjs handoff --path <worktree> --from <訪談 handle> --file <\/goal 暫存檔>");
  const target = realpath(values.path);
  let row = null;
  try {
    row = collect(mainCheckout(target), { withStage: false }).rows.find((r) => r.path === target) ?? null;
  } catch {}
  const label = row?.label ?? path.basename(target);
  const goal = fs.readFileSync(values.file, "utf8").trim();
  const m = manager();
  const taskScope = readCommanderScope();
  // A confirmed claim remains recoverable from its survivor even after the source is gone.
  const recovery = m.name === "herdr" && taskScope.task && fs.existsSync(path.join(taskScope.task, "task-state.json"))
    ? readTask(taskScope.task).claims.find((claim) => claim.phase === "confirmed"
      && claim.owner.host === m.name && claim.hostIds.pane === values.from
      && claim.hostIds.socket === (process.env.HERDR_SOCKET_PATH ?? "")
      && claim.hostIds.scope === (process.env.HERDR_SESSION ?? "")
      && ((m.selfHandle() === claim.hostIds.successorPane && m.sessionOf(m.selfHandle()) === claim.successor.id)
        || (m.selfHandle() === values.from && m.sessionOf(values.from) === claim.owner.id)))
    : null;
  if (recovery) {
    requireMutation({ handle: m.selfHandle() }, { sessionId: m.selfHandle() === recovery.hostIds.successorPane ? recovery.successor.id : recovery.owner.id });
    const protection = await closeTaskSource({ root: taskScope.task, owner: recovery.owner, claim: recovery }, { external: true });
    if (protection.notificationErrors?.length) fail(`原交棒通知未送達，請明確重播：${protection.notificationErrors.join("；")}`);
    console.log(`[${label}] 已恢復原交棒${protection.keepPane ? `；${protection.reason}，舊分頁保留` : ""}`);
    if (protection.dispatchBlocked) console.log(flagKeptNotice(flagPath(recovery.owner.id)));
    return;
  }
  requireMutation({ handle: values.from });
  requireMutation({ path: target });
  let handle = null;
  let taskHandoff = null;
  let flag = null;
  let started = false;
  let dispatchBlocked = false;
  const done = (ok, line, reason = null) => {
    if (flag && ((ok && !dispatchBlocked) || !started)) releaseFlag(flag);
    else if (flag) line = `${line}\n${flagKeptNotice(flag)}`;
    if (!ok) {
      try { markTaskHandoffUnknown(taskHandoff); } catch (error) { reason = `${reason ?? ""}；${error.message}`; }
    }
    logEvent("handoff", {
      repo: row?.repo ?? path.basename(mainCheckout(target)),
      ticket: label,
      path: target,
      kind: "interview",
      ok,
      reason,
      oldHandle: values.from,
      newHandle: handle,
      oldSessionId: sessionFor(values.from),
      newSessionId: sessionFor(handle),
      terminal: m.name,
      goalLength: Array.from(goal).length,
    });
    console.log(line);
    if (!ok) console.log(["\/goal 原文：", "```", goal, "```"].join("\n"));
    process.exit(ok ? 0 : 1);
  };
  const historicalSession = sessionFor(values.from);
  const source = handoffSource(m, values.from, historicalSession);
  if (!source.ok) fail("交棒來源 session 身分未確認：宿主與歷史記錄不符或宿主無法確認");
  const sourceSession = source.session;
  const guardSession = sourceSession;
  const entered = enterHandoff(guardSession);
  if (!entered.ok) done(false, `[${label}] ${entered.notice}`, "外派執行中");
  flag = entered.flag;
  try {
    // The interview source is usually a line's worker, not this console: its own role picks the chain.
    taskHandoff = beginSourceHandoff(taskScope.task, { host: m.name, id: sourceSession }, `handoff:${sourceSession}`, {
      pane: values.from, session: sourceSession, socket: process.env.HERDR_SOCKET_PATH ?? "", scope: process.env.HERDR_SESSION ?? "",
      promptHash: handoffPayloadHash(goal),
    }, taskScope.identity);
  } catch (error) { done(false, `[${label}] 交棒失敗：認領交棒（${error.message}），訪談分頁保留`, `認領交棒：${error.message}`); }
  if (taskHandoff && !taskHandoff.launch) {
    started = true;
    if (taskHandoff.claim.phase === "confirmed") {
      handle = taskHandoff.claim.hostIds.successorPane;
      return finish(true);
    }
    const snapshot = runHerdr(["api", "snapshot"]);
    const observed = inspectTaskHandoff(taskHandoff, snapshot.ok ? snapshot.result?.snapshot : null);
    handle = observed?.pane ?? null;
    if (observed?.successor && taskHandoff.claim.hostIds.promptHash === handoffPayloadHash(goal) && GOAL_SET.test(screenText(handle))) return finish();
    done(false, `[${label}] 原交棒結果未確認，未另開分頁`);
  }
  const workspace = taskHandoff && m.name === "herdr" ? runHerdr(["api", "snapshot"]).result?.snapshot?.panes?.find((pane) => pane.pane_id === values.from)?.workspace_id : null;
  if (taskHandoff && !workspace) done(false, `[${label}] 來源工作區未確認，舊分頁保留`);
  const created = m.create(target, { label: taskHandoff?.claim.hostIds.launchLabel ?? label, ...(workspace ? { workspace } : {}) });
  started = created.ok || created.launchStage !== "not-started";
  handle = created.ok ? created.handle : null;
  if (!handle) done(false, `[${label}] 交棒失敗：開新分頁（${created.code}），${started ? "啟動結果不明" : "接手者未啟動"}，訪談分頁保留`, `開新分頁：${created.code}`);
  recordTaskPane(taskHandoff, handle);
  const idle = m.waitReady(handle, 60000);
  if (!idle.ok) done(false, `[${label}] 交棒失敗：等新分頁就緒（${idle.code}），訪談分頁保留`, "等新分頁就緒");
  const sent = m.send(handle, goal, { enter: true });
  if (!sent.ok) done(false, `[${label}] 交棒失敗：送出 \/goal（${sent.code}），訪談分頁保留`, `送出 /goal：${sent.code}`);
  let screen = "";
  for (let i = 0; i < Number(process.env.SEND_CHECK_TRIES || 5); i++) {
    await sleep(Number(process.env.SEND_CHECK_MS ?? 2000));
    screen = screenText(handle);
    if (GOAL_SET.test(screen)) break;
  }
  if (!GOAL_SET.test(screen)) {
    const pasted = PASTED_GOAL.test(screen) || /<pasted_content/.test(m.lastPrompt?.(handle) ?? "");
    const why = pasted ? "被當成貼上內容收起，請先清空新分頁的輸入框再貼" : "畫面沒看到 Goal set";
    done(false, `[${label}] 交棒失敗：${why}，訪談分頁保留`, why);
  }
  return finish();
  async function finish(recovering = false) {
  const task = readTasks()[paneOf(values.from)];
  if (task && !recovering) saveTask(paneOf(handle), task.title, handle);
  if (taskHandoff && !recovering) {
    const successorSession = sessionFor(handle);
    if (!successorSession) done(false, `[${label}] 新 session 身分未確認，舊分頁保留`);
    confirmTaskHandoff(taskHandoff, { host: m.name, id: successorSession });
  }
  const protection = await closeTaskSource(taskHandoff, {
    external: !!taskHandoff,
    close() {
      const late = dispatchBlock(guardSession);
      if (late) done(false, `[${label}] 新分頁已接手，訪談分頁保留：\n${late}`, "外派執行中");
      const closed = m.closeTab(values.from);
      if (!closed.ok) done(false, `[${label}] 交棒失敗：新分頁已接手，關訪談分頁失敗（${closed.code}）`, `關訪談分頁：${closed.code}`);
    },
  });
  dispatchBlocked = !!protection.dispatchBlocked;
  for (const notice of protection.notices ?? []) console.log(`工作 ${notice.runId}｜${notice.status === "interrupted" ? "執行中斷" : "外派查不到"}\n下一步：${notice.nextAction}`);
  if (protection.keepPane) done(true, `[${label}] 已交棒執行；${protection.reason}，舊分頁保留`);
  done(true, `[${label}] 已交棒執行`);
  }
}

function report() {
  let since;
  try {
    since = parseSince(values.since);
  } catch (error) {
    fail(error.message);
  }
  archiveAll();
  for (const line of [...logReportLines(readEvents(since), readTokens(), since), "", ...usageLines(since)]) console.log(line);
}

function distilled() {
  console.log(markDistilled());
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(consoleHome(), "config.json"), "utf8"));
  } catch {
    return null;
  }
}

function todo() {
  if (!values.repo) fail("缺少 --repo <主 checkout 絕對路徑>");
  const config = readConfig();
  if (!config) return print("skip:no-config", 0);
  const prefixes = config.titlePrefixes ?? [];
  if (prefixes.length === 0) return print("skip:disabled", 0);
  const excluded = new Set(config.excludeLabels ?? []);
  const m = manager();
  const res = m.linearTodo();
  if (!res.ok) return print(`skip:${res.code}`, 0);
  let snap;
  try {
    snap = m.snapshot({ agents: false });
  } catch {
    return print(`skip:${m.name}-unreachable`, 0);
  }
  const worktrees = snap.worktrees;
  const mains = [mainCheckout(realpath(repoArg())), ...snap.repos.map((r) => r.path)];
  const started = (id) => {
    const lower = id.toLowerCase();
    if (mains.some((m) => fs.existsSync(path.join(m, ".goals", `${lower}.md`)))) return true;
    const inBranch = new RegExp(`(^|[^a-z0-9])${lower}(?!\\d)`);
    return worktrees.some(
      (w) => (w.linkedLinearIssue ?? "").toUpperCase() === id || inBranch.test(stripRef(w.branch).toLowerCase()),
    );
  };
  const hits = res.issues.filter(
    (i) =>
      i.cycle &&
      prefixes.some((p) => i.title.startsWith(p)) &&
      !(i.labels ?? []).some((l) => excluded.has(l.name)) &&
      !started(i.identifier),
  );
  for (const line of todoLines(hits)) console.log(line);
}

// A claude tab in a worktree that has none (idle row), `--continue` picks its last conversation back up.
// A worker opened past this point would stop mid-task on the same 5-hour limit the commander shares.
function quotaGate() {
  const quota = values["over-quota"] ? null : tightQuota();
  if (quota) fail(quotaRefusal(quota, "--over-quota"));
}

function agentKind() {
  const kind = values.kind ?? "claude";
  if (kind !== "claude" && kind !== "agy") fail(`不支援的 --kind：${kind}（只支援 claude 或 agy）`);
  return kind;
}

function bindOpenedPane(m, handle) {
  if (m.name !== "herdr" || !process.env.HERDR_SOCKET_PATH) return;
  const scope = readCommanderScope();
  if (!scope.reason && scope.task) bindPane(handle, scope.task);
}

function open() {
  if (!values.path) fail("用法：console.mjs open --path <worktree> [--kind claude|agy] [--continue]");
  const kind = agentKind();
  if (kind === "claude") quotaGate();
  const target = realpath(values.path);
  const m = manager();
  const created = m.create(target, { kind, args: values.continue ? ["--continue"] : [] });
  if (!created.ok) fail(`未開分頁：${created.code}`);
  bindOpenedPane(m, created.handle);
  const ready = m.waitReady(created.handle, 60000);
  if (!ready.ok) fail(`未就緒：${ready.code}（terminal ${created.handle}）`);
  console.log(`terminal: ${created.handle}`);
}

// herdr mode's 開工: git worktree, the console's own ticket record, a tab running claude/agy, then the first instruction.
function start() {
  const text = positionals.join(" ").trim();
  if (!values.repo || !values.branch || !values.dir || !text) {
    fail("用法：console.mjs start --repo R --branch B --dir <資料夾名稱> [--kind claude|agy] [--ticket KEY-n | --name <暱稱>] [--interview] [--path P] -- <首則指令>");
  }
  const kind = agentKind();
  if (kind === "claude") quotaGate();
  const m = manager();
  if (m.name !== "herdr") fail("Orca 模式照 kickoff.md 用 orca worktree create 開工");
  const main = mainCheckout(realpath(repoArg()));
  rememberRepo(main);
  const label = values.ticket?.toUpperCase() ?? values.name ?? values.branch;
  let target = gitWorktrees(main).find((w) => w.branch === values.branch)?.path ?? null;
  let createdWorktree = false;
  if (target) {
    requireMutation({ path: target, creating: "open" });
  } else {
    const want = values.path ? path.resolve(values.path) : path.join(worktreeHome(), path.basename(main), values.dir);
    requireMutation({ path: want, creating: "new" });
    const has = git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${values.branch}`]).ok;
    fs.mkdirSync(path.dirname(want), { recursive: true });
    const add = git(main, ["worktree", "add", ...(has ? [want, values.branch] : ["-b", values.branch, want])], { timeout: 120_000 });
    if (!add.ok) fail(`[${label}] 未開工：建 worktree 失敗：${add.err}`);
    target = realpath(want);
    createdWorktree = true;
    recordWorktree(target, { ticket: values.ticket?.toUpperCase() ?? null, displayName: values.name ?? null, interview: values.interview, repo: path.basename(main) });
  }
  const opened = m.create(target, { label, kind, scopeCreate: createdWorktree ? "new" : "open" });
  if (!opened.ok) fail(`[${label}] 未開工：開分頁失敗（${opened.code}）`);
  bindOpenedPane(m, opened.handle);
  console.log(`worktree: ${target}`);
  console.log(`terminal: ${opened.handle}`);
  if (!opened.ready) fail(`[${label}] 未開工：新分頁沒就緒（${opened.code}），用 \`${screenHint(opened.handle)}\` 看畫面`);
  const sent = m.send(opened.handle, text, { enter: true });
  if (!sent.ok) fail(`[${label}] 未開工：送首則指令失敗（${sent.code}）`);
}

const UNMOVABLE = { working: "正在執行", blocked: "在等你回應或授權", anomaly: "session 異常" };

// 「把 <代號> 搬到 <工作區>」: the same conversation resumed in a tab of the target workspace, then the old tab closed.
async function move() {
  const query = positionals[0];
  if (!query) fail("用法：console.mjs move --repo R <代號>[#n] [--to <工作區名稱>]");
  const m = manager();
  if (m.name !== "herdr") fail("只有 herdr 模式能搬 session");
  const { rows } = load({ withStage: false }, { repoOptional: true });
  const hits = matchSessions(rows, query).filter((h) => h.session?.handle);
  if (hits.length !== 1) fail(`[${query}] ${hits.length === 0 ? "找不到對應的 session" : `對應到 ${hits.length} 個 session，請加 #n`}`);
  const { row, session } = hits[0];
  const tag = sessionTag(row, session);
  const state = session.agent?.state;
  if (state !== "done" && state !== "idle") fail(`[${tag}] 未搬：${UNMOVABLE[state] ?? "狀態不明"}，等它停下來再搬`);
  const kind = session.agent?.kind ?? "claude";
  const transcript = session.agent.transcript;
  const sessionId = kind === "agy" ? session.agent.sessionId : transcript ? path.basename(transcript, ".jsonl") : null;
  if (!sessionId) fail(`[${tag}] 未搬：讀不到對話紀錄`);
  const dest = m.moveTarget(session.handle, row.path, values.to ?? null);
  if (!dest.ok) fail(`[${tag}] 未搬：${dest.code === "no-workspace" ? `沒有叫「${dest.name}」的工作區` : dest.code}`);
  if (dest.already) return print(`[${tag}] 已在工作區「${dest.name}」，不用搬`, 0);
  const old = session.handle;
  requireMutation({ handle: old }, { sessionId: session.agent?.sessionId });
  const created = m.create(row.path, { kind, args: [kind === "agy" ? "-r" : "--resume", sessionId], label: tag, workspace: dest.workspace });
  if (!created.ok) fail(`[${tag}] 未搬：開新分頁失敗（${created.code}），舊分頁保留`);
  const handle = created.handle;
  const abort = (why) => {
    m.closeTab(handle);
    fail(`[${tag}] 未搬：${why}，舊分頁保留`);
  };
  if (!created.ready) abort(`新分頁沒就緒（${created.code}）`);
  const ready = m.waitReady(handle, 60000);
  if (!ready.ok) abort(`新分頁沒就緒（${ready.code}）`);
  let attached = false;
  for (let i = 0; i < Number(process.env.MOVE_CHECK_TRIES || 15); i++) {
    if (m.sessionOf(handle) === sessionId || sessionFor(handle) === sessionId) {
      attached = true;
      break;
    }
    await sleep(Number(process.env.MOVE_CHECK_MS ?? 1000));
  }
  if (!attached) abort("新分頁沒接上原對話");
  logEvent("session", { repo: row.repo, ticket: tag, handle, paneKey: handle, sessionId, role: "child", source: "move", transcript, path: row.path, cwd: row.path });
  const task = readTasks()[session.paneKey];
  if (task) saveTask(paneOf(handle), task.title, handle);
  const closed = m.closeTab(old);
  logEvent("move", { repo: row.repo, ticket: tag, path: row.path, sessionId, oldHandle: old, newHandle: handle, workspace: dest.name, ok: closed.ok });
  if (!closed.ok) fail(`[${tag}] 已在工作區「${dest.name}」接上（${handle}），但關舊分頁 ${old} 失敗（${closed.code}）`);
  console.log(`[${tag}] 已搬到工作區「${dest.name}」：新分頁 ${handle}，舊分頁 ${old} 已關`);
}

const ACTUAL = [
  [/授權|允許|permission/i, "permission"],
  [/選單|回應|回答|問|waiting/i, "waiting"],
  [/執行|在跑|working|busy/i, "busy"],
  [/完畢|回完|done/i, "done"],
  [/閒置|idle/i, "idle"],
];

// 「<代號> 狀態錯了，其實是 X」: what the board showed next to what the user saw, for the herdr evaluation.
function misjudge() {
  const [query, ...words] = positionals;
  const actual = words.join(" ").trim();
  if (!query || !actual) fail("用法：console.mjs misjudge --repo R <代號>[#n] <實際狀態>");
  const m = manager();
  const { rows } = load({ withStage: false }, { repoOptional: true });
  const hits = matchSessions(rows, query).filter((h) => h.session);
  if (hits.length !== 1) fail(`[${query}] ${hits.length === 0 ? "找不到對應的 session" : `對應到 ${hits.length} 個 session，請加 #n`}`);
  const { row, session } = hits[0];
  const tag = sessionTag(row, session);
  const shown = session.status.kind;
  recordMisjudge({
    terminal: m.name,
    repo: row.repo,
    ticket: tag,
    handle: session.handle,
    shown,
    herdr: session.agent?.herdr?.raw ?? null,
    inferred: session.agent?.herdr?.inferred ?? null,
    actual,
    actualKind: ACTUAL.find(([re]) => re.test(actual))?.[1] ?? null,
  });
  console.log(`[${tag}] 已記下誤判：看板顯示 ${LABELS[shown]}，實際是「${actual}」`);
}

function promptCommand() {
  const { file, custom, interview } = promptFile();
  console.log(`檔案：${file}`);
  console.log(`來源：${custom ? "自訂" : "內建"}`);
  console.log(`需求訪談：${interview ? "有" : "無"}`);
  const hint = legacyHint(process.env, os.homedir(), fs.existsSync);
  if (hint) console.log(hint);
}

function herdrReportCommand() {
  let since;
  try {
    since = parseSince(values.since);
  } catch (error) {
    fail(error.message);
  }
  const { file, conclusion } = herdrReport({ since, out: values.out, notes: values.notes });
  console.log(`報告：${file}`);
  for (const line of conclusion) console.log(line);
}

function taskTodos() {
  const scope = readCommanderScope();
  if (!scope.task || scope.reason) fail(`無法讀取待辦：${scope.reason || "尚未綁定任務，請先 task-bind。 "}`);
  const columns = values.columns === undefined ? process.stdout.columns || 46 : Number(values.columns);
  if (!Number.isSafeInteger(columns) || columns < 1) fail("欄寬必須是正整數。");
  try {
    const tree = readTaskTodos(scope.task);
    console.log(values.json ? JSON.stringify(tree, null, 2) : renderTodos(tree, { columns, expand: values.expand }));
  } catch (error) { fail(`讀取待辦失敗：${error.message}`); }
}

function taskAck() {
  const scope = readCommanderScope();
  if (!scope.task || scope.reason) fail("拒絕核對：無法解析目前任務。");
  if (positionals.length !== 1) fail("用法：console.mjs task-ack <lines/工作線/report.md>");
  try {
    ackReport(scope.task, positionals[0]);
    console.log(`已核對報告：${positionals[0]}`);
  } catch (error) {
    fail(`核對失敗：${error.message}`);
  }
}

function taskHomeCommand() {
  try {
    if (command === "task-new") {
      const folder = newTask(positionals.join(" "));
      console.log(folder);
      console.log("下一步：編輯 board.md 加入工作線，再執行 console.mjs board。");
    } else if (command === "task-bind") {
      if (positionals.length !== 1) throw new Error("用法：console.mjs task-bind <資料夾>");
      console.log(`已綁定：${bindTask(positionals[0])}`);
    } else if (command === "task-unbind") {
      unbindTask();
      console.log("已解除本分頁任務綁定。");
    } else if (command === "task-archive") {
      const result = archiveTask(manager(), { yes: values.yes });
      result.lines.forEach((line) => console.log(line));
      if (!result.ok) process.exitCode = 1;
    } else {
      const lines = gcTasks(manager(), { yes: values.yes });
      (lines.length ? lines : ["沒有需要整理的任務登記。"]).forEach((line) => console.log(line));
    }
  } catch (error) { fail(`任務操作失敗：${error.message}`); }
}

// The default branch and the refs to compare against: the local one and origin's, whichever exist.
function pruneBases(main) {
  const head = git(main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const exists = (ref) => git(main, ["rev-parse", "--verify", "--quiet", ref]).ok;
  const name = head.ok ? head.out.replace(/^origin\//, "") : ["main", "master"].find((n) => exists(`refs/heads/${n}`));
  const refs = name ? [name, `origin/${name}`].filter((r) => exists(`${r}^{commit}`)) : [];
  return refs.length ? { name, refs } : null;
}

// How a local branch relates to the default branch: landed by ancestor or squash proof, or why it stays.
function pruneLanding(main, refs, branch) {
  const ref = `refs/heads/${branch}`;
  const tip = git(main, ["rev-parse", ref]).out;
  const same = refs.find((b) => git(main, ["rev-parse", `${b}^{commit}`]).out === tip);
  if (same) return { keep: `和 ${same} 指向同一個 commit，沒有自己的 commit（可能剛開，不當成已合併）` };
  const ancestor = refs.find((b) => git(main, ["merge-base", "--is-ancestor", ref, b]).ok);
  if (ancestor) return { via: "ancestor", base: ancestor, why: `已合進 ${ancestor}（branch 是它的祖先）` };
  const squash = refs.find((b) => alreadyIn(main, b, ref));
  if (squash) return { via: "squash", base: squash, why: `squash 合併進 ${squash}（合併結果與 ${squash} 相同；刪除要用 -D，刪前會再確認一次）` };
  return { keep: `還沒合進 ${refs[0]}` };
}

// One row per local branch, plus one per detached worktree: CANDIDATE rows carry `via`, KEEP rows carry `keep`.
function prunePlan(main, bases) {
  const trees = gitWorktrees(main);
  const here = realpath(git(process.cwd(), ["rev-parse", "--show-toplevel"]).out || process.cwd());
  const m = maybeTerminals();
  const ps = m ? m.ps() : null;
  const sessionKeep = (p) => {
    if (!ps) return null;
    if (!ps.ok) return `${m.name} 無法查詢 session 狀態`;
    return ps.worktrees.some((w) => realpath(w.path) === p && w.agents?.length) ? "有 session 開著（先用 close 關掉）" : null;
  };
  const byBranch = new Map(trees.filter((t) => t.branch).map((t) => [t.branch, t]));
  const branches = git(main, ["for-each-ref", "--format=%(refname)", "refs/heads"]).out.split("\n").filter(Boolean).map(stripRef);
  const rows = branches.map((branch) => {
    const tree = byBranch.get(branch) ?? null;
    const path = tree?.path ?? null;
    const keep =
      (branch === bases.name && "預設分支") ||
      (tree?.isMain && "主 checkout 目前所在的 branch") ||
      (path === here && "你現在所在的 worktree") ||
      (path && git(path, ["status", "--porcelain"]).out !== "" && "工作區有未 commit 的改動") ||
      (path && sessionKeep(path)) ||
      null;
    return { branch, path, ...(keep ? { keep } : pruneLanding(main, bases.refs, branch)) };
  });
  for (const t of trees.filter((x) => !x.branch)) rows.push({ branch: null, path: t.path, keep: "detached HEAD，沒有 branch" });
  return rows;
}

// Dry run by default; --apply removes CANDIDATE worktrees (never forced) and deletes their local branches, never remote ones.
function prune() {
  const repo = values.repo ? (fs.existsSync(values.repo) ? values.repo : repoByName(values.repo) ?? fail(`找不到 repo「${values.repo}」`)) : process.cwd();
  const main = mainCheckout(realpath(repo));
  if (!git(main, ["rev-parse", "--git-dir"]).ok) fail(`不是 git repo：${main}`);
  const bases = pruneBases(main) ?? fail("找不到預設分支（origin/HEAD、main、master 都沒有）");
  const rows = prunePlan(main, bases);
  console.log(`[prune] 預設分支 ${bases.name}；比對 ${bases.refs.join("、")}`);
  for (const r of rows) {
    const where = r.path ? `（worktree：${r.path}）` : "";
    console.log(`${r.via ? "CANDIDATE" : "KEEP     "}  ${r.branch ?? "（detached）"}${where}  ${r.why ?? r.keep}`);
  }
  const candidates = rows.filter((r) => r.via);
  if (!values.apply) {
    console.log(candidates.length ? `預覽：${candidates.length} 個可清理、${rows.length - candidates.length} 個保留；沒有刪任何東西，確認要清理再加 --apply` : "沒有可清理的");
    return;
  }
  let failed = 0;
  for (const r of candidates) {
    if (r.path) {
      // Outside Orca and herdr there is no manager to re-read sessions from: with ownership records present the check
      // then refuses, and with none it passes.
      const decision = checkMutation(maybeTerminals(), { path: r.path });
      if (!decision.ok) {
        console.log(`[${r.branch}] 未清理：${decision.reason}`);
        failed++;
        continue;
      }
      const removed = git(main, ["worktree", "remove", r.path], { timeout: 120_000 });
      if (!removed.ok) {
        console.log(`[${r.branch}] 未清理：移除 worktree 失敗：${removed.err}`);
        failed++;
        continue;
      }
      forgetWorktree(r.path);
      try {
        writeArchive(readArchive().filter((a) => a.path !== r.path));
      } catch {}
    }
    const squash = r.via === "squash";
    // The proof is read again right before -D: the branch may have gained commits since the listing.
    if (squash && !alreadyIn(main, r.base, `refs/heads/${r.branch}`)) {
      console.log(`[${r.branch}] branch 保留：刪除前重新確認，內容已不在 ${r.base} 裡（之後又有新 commit）${r.path ? "；worktree 已移除" : ""}`);
      failed++;
      continue;
    }
    const dropped = git(main, ["branch", squash ? "-D" : "-d", r.branch], { timeout: 120_000 });
    if (!dropped.ok) {
      console.log(`[${r.branch}] branch 保留：${dropped.err}${r.path ? "；worktree 已移除" : ""}`);
      failed++;
      continue;
    }
    console.log(`[${r.branch}] 已清理：${r.path ? "worktree 已移除，" : ""}branch 已刪${squash ? `（squash 合併，改用 -D；刪前已重新確認內容在 ${r.base} 裡）` : ""}`);
  }
  if (failed) process.exit(1);
}

async function commanderOpenCommand() {
  const { commanderOpen } = await import("./commander-open.mjs");
  process.exit(await commanderOpen({ dir: values.dir, name: values.name, gen: values.gen, notes: values.notes, handoff: values.handoff }));
}

const commands = {
  "commander-open": commanderOpenCommand,
  takeover: async () => exitFlushed(await (await import("./takeover.mjs")).takeover(values)),
  identity: async () => process.exit((await import("./takeover.mjs")).identityCommand({ sync: values.sync })),
  "task-new": taskHomeCommand,
  "task-bind": taskHomeCommand,
  "task-unbind": taskHomeCommand,
  "task-archive": taskHomeCommand,
  "task-gc": taskHomeCommand,
  "task-clean": async () => exitFlushed((await import("./task-clean-cli.mjs")).taskCleanCommand(values)),
  "task-ack": taskAck,
  "task-todos": taskTodos,
  "commander-ping": commanderCommand,
  "commander-pin": commanderCommand,
  "commander-handoff": commanderCommand,
  "commander-status": commanderCommand,
  "commander-say": commanderCommand,
  "commander-recommend": commanderCommand,
  "commander-accept": commanderCommand,
  "commander-return": commanderCommand,
  board,
  todo,
  "after-send": afterSend,
  detail,
  resolve,
  answer,
  send,
  "close-check": closeCheck,
  close,
  "close-pane": async () => {
    const { closePane } = await import("./close-pane.mjs");
    const result = closePane(manager(), values.pane);
    console.log(result.line);
    process.exit(result.ok ? 0 : 1);
  },
  "await-start": awaitStart,
  prompt: promptCommand,
  handoff,
  report,
  archive,
  unarchive,
  archived,
  focus,
  "focus-pick": focusPickCommand,
  "focus-later": focusLater,
  reply,
  distilled,
  open,
  start,
  move,
  misjudge,
  "herdr-report": herdrReportCommand,
  title,
  "repo-match": repoMatch,
  ask,
  "ask-tab": askTab,
  nickname,
  prune,
};
const OFFLINE = new Set(["board", "task-todos", "task-new", "task-bind", "task-unbind", "task-archive", "task-gc", "task-clean", "task-ack", "report", "distilled", "herdr-report", "focus", "prompt", "prune", "commander-open", "takeover", "identity"]);
if (!commands[command]) fail(`未知指令：${command ?? "（未指定）"}\n用法：console.mjs <${Object.keys(commands).join("|")}> ...`);
if (!OFFLINE.has(command)) manager();
await commands[command]();

import path from "node:path";
import os from "node:os";
import { normalize } from "./commander-scope.mjs";
import { displayWidth as cells, graphemes } from "./display-width.mjs";
import { activeRun, runLiveness } from "./task-runs.mjs";
import { groupNameOf, queuePreview } from "./task-fork-lines.mjs";
import { workerSessionFinder } from "./task-run-worker.mjs";
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from "./task-schema.mjs";
import { TODO_GLYPHS, STAR } from "./fork-glyphs.mjs";
import { ownerName, waitsOnOwnerPattern } from "./owner-name.mjs";
import { itemTouchedAt } from "./task-staleness.mjs";
import { expandCodes } from "./task-names.mjs";
import { acceptableIndex } from "./task-accept.mjs";
import { foldPending, pendingForOwner, pendingRow, statusCounts } from "./question-card.mjs";
import { overviewModel, readEvidence } from "./overview.mjs";
import { backgroundRunning } from "../../../hooks/handoff-background.mjs";

const groups = [["waiting", "◊", "等你"], ["permission", "⊛", "等待授權"], ["blocked", "!", "卡住"], ["anomaly", "!", "異常"], ["busy", "✳", "工作中"], ["idle", "-", "閒置"], ["offline", "◌", "未連"], ["unknown", "?", "不明"], ["done", "✓", "完成／已交接"]];
// Item statuses share the session sections; parked and cancelled keep their own word in the card detail.
const ITEM_SECTION = { queued: "idle", todo: "idle", parked: "idle", unset: "idle", doing: "busy", waiting: "waiting", blocked: "blocked", review: "review", done: "done", cancelled: "done", dropped: "done" };
const ITEM_SECTION_LABEL = { idle: ["◦", "待辦"], busy: ["✳", "工作中"], waiting: ["◊", "等你"], blocked: ["!", "卡住"], review: ["⍚", "待驗收"], done: ["✓", "已完成"] };
const URGENCY = ["waiting", "blocked", "review", "doing", "queued", "todo", "parked", "unset"];
// A tree is drawn whole: it takes the most urgent status among its unfinished members, so a waiting child lifts its
// parent into 等你 instead of hanging under it in another section; only an all-finished tree counts as done.
function treeStatus(item) {
  const statuses = new Set();
  (function walk(node) { statuses.add(node.status); node.children.forEach(walk); })(item);
  return URGENCY.find(status => statuses.has(status)) ?? "done";
}
const ITEM_STATUS_NOTE = { parked: "停泊", cancelled: "已取消" };
const STATE_SECTION_ORDER = { waiting: 0, permission: 1, blocked: 2, anomaly: 3, review: 4, busy: 5, idle: 6, offline: 7, unknown: 8, done: 9 };
const value = (text) => text && text !== "—" ? text.replace(/<!--\s*line=[^\s>]+\s*-->/g, "").trim().replace(/^`|`$/g, "") : "";
const physical = (text) => text ? normalize(text.replace(/^~(?=\/|$)/, os.homedir())) : null;
const isSelf = (session, self) => !!session && !!self && (session.handle === self.handle || !!self.paneKey && session.paneKey === self.paneKey);


const list = (value) => Array.isArray(value) ? value : [];
// Keyed the way Array#find resolves an id: the first record wins.
const firstById = (records) => {
  const byId = new Map();
  for (const record of list(records)) if (!byId.has(record.id)) byId.set(record.id, record);
  return byId;
};
// Leaves an earlier round handed to this one (item.merged): cancelled, never accepted, so the new round says how many it took over.
const mergedNote = (nodes) => {
  const count = nodes.flatMap((node) => node.children ?? []).filter((child) => child.merged && child.status === "cancelled").length;
  return count ? `併入前一輪 ${count} 項（未驗收）` : "";
};

// The 工作線 tab's buckets: 待決 rows and 外派 runs. Reduced states (items/reports/events only) carry no runs or questions, so every
// collection is read defensively.
// A waiting session only asks the owner something while it shows a menu; a pane that ended its turn is not 待決.
const MENU_TOOLS = new Set(["AskUserQuestion", "ask_question"]);
const asksHer = (session) => !!session.status?.menu || (MENU_TOOLS.has(session.agent?.toolName) && session.agent?.state !== "done");
const kindOf = (session) => session.status?.kind;
const sessionRow = (session, name) => session.status?.kind === "permission"
  ? pendingRow("要看一眼", name, "分頁在等你授權")
  : pendingRow("要看一眼", name, `分頁開著選單${session.status?.menu?.[0]?.question ? `：${session.status.menu[0].question}` : ""}`);
const anomalyRow = (session, name) => pendingRow("要看一眼", name, session.status?.raw === "blocked" ? "分頁停住了，讀不出在等什麼" : "讀不到分頁在做什麼");
// A pane that ended its turn and is not waiting on a menu: the worker stopped.
const quiet = (session) => ["idle", "done"].includes(kindOf(session)) || (kindOf(session) === "waiting" && !asksHer(session));

// What sessions put on the 待決 frame, as `{ key, session, name }` entries: a menu or a permission prompt, and a pane the console cannot read.
// Every other state (busy, idle, done, unknown, offline) is no row. An archived session is gone on purpose, so its
// unreadable state asks nothing.
function glanceRows(entries) {
  const row = ({ key, session, name }, kind, text) => ({ key, kind, group: "glance", name: text, sessionId: session.agent?.sessionId ?? null });
  return {
    asking: entries.filter(({ session }) => (kindOf(session) === "waiting" && asksHer(session)) || kindOf(session) === "permission")
      .map((entry) => row(entry, kindOf(entry.session), sessionRow(entry.session, entry.name))),
    unreadable: entries.filter(({ session }) => kindOf(session) === "anomaly" && !session.archived).map((entry) => row(entry, "anomaly", anomalyRow(entry.session, entry.name))),
  };
}

function panelBuckets({ folder, sessions, self, scope, lineOf, say = (text) => text, liveHandles, now = Date.now(), pending }) {
  const state = folder.state ?? {};
  const items = list(state.items);
  const titleOf = (id) => { const item = items.find((entry) => entry.id === id); return say(item?.titleFull ?? item?.title ?? ""); };
  const others = sessions.filter((session) => !isSelf(session, self));
  const nameOf = (session, line) => session.branch ?? line?.["白話任務名"] ?? "session";
  const runs = list(state.runs);
  // 待決 is what waits on the owner, in the three groups 「狀況」 lists (question-card.mjs): a group's name, an idle pane or
  // another session's stop is never a question.
  const dependents = new Map();
  for (const item of items) {
    if (!item || ["done", "cancelled"].includes(item.status)) continue;
    for (const id of list(item.blockedBy)) dependents.set(id, [...(dependents.get(id) ?? []), say(item.titleFull ?? item.title ?? "")]);
  }
  // Why a row cannot wait: its due date, a passed look-again time, and who is held up by it. Such a row never folds away.
  const impactOf = (row) => {
    const members = row.items ?? (row.item ? [row.item] : []);
    return members.flatMap((item) => {
      const prefix = members.length > 1 ? `${titleOf(item.id)} · ` : "";
      const waiting = dependents.get(item.id);
      return [
        item.dueAt && `${prefix}${Date.parse(item.dueAt) < now ? "交期已過" : "交期"} ${new Date(item.dueAt).toLocaleString("sv-SE").slice(0, 16)}`,
        Date.parse(item.revisitAt) <= now && `${prefix}已到回看時間`,
        waiting && `${prefix}等這件完成：${waiting.join("、")}`,
      ].filter(Boolean);
    });
  };
  const entry = (group) => (row) => {
    const impact = impactOf(row);
    return { key: row.key, kind: row.kind, group, name: row.row, ...(row.wholeTitle ? { wholeTitle: true } : row.asks ? { asks: row.asks } : {}), ...(row.members ? { members: row.members } : {}), ...(row.under ? { under: row.under } : {}),
      card: [row.card[0], ...impact, ...row.card.slice(1)], sessionId: null, ...(impact.length ? { urgent: true } : {}) };
  };
  const { asking, unreadable } = glanceRows(others.map((session) => ({ key: session.paneKey, session, name: nameOf(session, lineOf(session)) })));
  const attention = [
    ...pending.answer.map(entry("answer")),
    ...pending.accept.map(entry("accept")),
    ...asking,
    ...pending.glance.map(entry("glance")),
    ...unreadable,
  ];
  const workerOf = workerSessionFinder({ state, folder, identity: scope?.identity, sessions: others, liveHandles });
  // The tab's own state change time says how long the worker has been quiet; a reused tab never shows longer than the run itself.
  // A run is recorded before its new worker's receipt exists, so a tab quiet before the run started may still be the previous worker.
  const LAUNCH_GRACE_MS = 5 * 60_000;
  const stoppedAtOf = (run) => {
    const worker = workerOf(run);
    const since = worker?.agent?.stateStartedAt;
    if (!worker || !quiet(worker) || !Number.isFinite(since)) return null;
    const started = Date.parse(run.startedAt);
    if (Number.isFinite(started) && since < started && now - started < LAUNCH_GRACE_MS) return null;
    // A tab that ended its turn while its own background work is still unfinished has not stopped; an unknown
    // transcript is not proof either. Checked last so the file is only read for an otherwise qualifying worker.
    if (backgroundRunning(worker.agent?.transcript) !== 0) return null;
    return Number.isFinite(started) ? Math.max(since, started) : since;
  };
  const runCards = runs.filter((run) => run.status === "queued" || (RUN_STATUSES.includes(run.status) && !TERMINAL_RUN_STATUSES.includes(run.status))).map((run) => {
    const title = titleOf(run.itemId);
    const label = say(run.labelFull ?? run.label ?? run.launchLabel ?? title);
    // An unknown run shows what its fields still prove: the executor writing since (外派中), its pane gone, or nothing found.
    const live = run.status === "unknown" ? runLiveness(run, state, { liveHandles }) : null;
    const shown = live ? (live.state === "running" ? "running" : live.state === "gone" ? "gone" : "lost") : run.status;
    const stoppedAt = stoppedAtOf(run);
    return {
      key: `run:${run.id}`, name: title || label, state: shown,
      detail: shown === "running" || !run.nextAction ? (label === title ? "" : label) : run.nextAction,
      at: run.status === "queued" || !run.startedAt ? null : Date.parse(run.startedAt),
      ...(stoppedAt === null ? {} : { stoppedAt }),
    };
  });
  return { attention, runs: runCards };
}

// The focus payload names a session `paneKey@<since|kind:question>`; the panel matches its rows against those keys, so session rows take them too.
export function rekeyBuckets(buckets, sessionKeys) {
  const rekey = (rows) => rows.map((row) => ({ ...row, key: sessionKeys.get(row.key) ?? row.key }));
  return { ...buckets, attention: rekey(buckets.attention) };
}

export const TIMELINE_VERB = { "report submit": "交付", "report accept": "驗收通過", "report reject": "退回", "run start": "開始", "item cancel": "取消", "item reopen": "重開" };
// 「HH:MM 項目名 · 動作」 for the events a reader cares about; add, update and move are bookkeeping and stay out.
function timelineRows(state, events) {
  const items = firstById(state?.items);
  const reports = firstById(state?.reports);
  const runs = firstById(state?.runs);
  const itemOf = (event) => {
    const id = event.result?.id;
    return items.get(reports.get(id)?.itemId ?? runs.get(id)?.itemId ?? id);
  };
  return list(events).flatMap((event) => {
    const proxied = event.command === "report accept" && reports.get(event.result?.id)?.acceptance?.via === "proxy";
    const verb = proxied ? "總指揮代驗" : TIMELINE_VERB[event.command];
    const item = verb && itemOf(event);
    if (!item) return [];
    const at = new Date(event.occurredAt);
    return [{ id: event.id, time: Number.isNaN(at.getTime()) ? "" : at.toTimeString().slice(0, 5), text: `${item.title} · ${verb}` }];
  });
}

// Like the buckets, the timeline is extra to the board: a malformed event leaves it empty instead of failing the board.
function safeTimelineRows(state, events) {
  try { return timelineRows(state, events); } catch { return []; }
}

function safeOverview({ folder, attention, pending, glance, now, say, groupOf }) {
  try {
    const listed = new Set([...pending.accept.flatMap((row) => [...row.items, ...row.replaced]), ...glance].map((entry) => entry.id).concat([...pending.covered]));
    return overviewModel({ items: folder.state.items, attention, listed, evidence: readEvidence(folder.dir), now, say, groupOf });
  } catch { return null; }
}

export function taskBoardModel({ folder, reports = [], unackedPaths = [], sessions = [], terminals = sessions.map(s => ({ handle: s.handle, sessionId: s.agent?.sessionId, agentAlive: !!s.agent })), self, scope, now = Date.now() }) {
  const waitsOnOwner = waitsOnOwnerPattern(ownerName());
  const unread = new Set(unackedPaths);
  const used = new Set();
  const cards = [];
  const facts = {};
  const identity = scope?.identity;
  const commanderSession = identity && terminals.find(t => t.handle === identity.selfHandle && t.agentAlive && t.sessionId && t.sessionId === identity.sessionId);
  const commander = { label: folder.commander ?? null, sessionId: commanderSession?.sessionId ?? null, offline: !commanderSession };
  if (folder.view) {
    const view = folder.view;
    const sections = [];
    const unreadOf = item => view.reports.filter(report => report.itemId === item.id && report.unread).length;
    const itemById = firstById(folder.state.items);
    const changedAt = itemTouchedAt({ items: folder.state.items, reports: view.reports, events: view.timeline, createdAt: folder.state.createdAt });
    // Full wording, with ids named from the notes' name table; the panel clips what does not fit.
    const say = (text) => expandCodes(text, folder.names);
    const titleText = (item) => say(item.titleFull ?? item.title);
    const lineById = firstById(folder.state.lines);
    const groupOf = (item) => groupNameOf(folder.state, item, { items: itemById, lines: lineById, say });
    const delegated = new Set(list(folder.state.runs).filter(run => run && (activeRun(run) || run.status === "queued")).map(run => run.itemId));
    const own = folder.state.items.filter(item => item.kind === "leaf" && !delegated.has(item.id));
    const doing = own.filter(item => item.status === "doing").map(item => ({
      key: `doing:${item.id}`, name: titleText(item), ...(groupOf(item) ? { under: groupOf(item) } : {}), state: "doing", detail: say(item.nextActionFull ?? item.nextAction ?? ""), at: null,
    }));
    const all = pendingForOwner(folder.state, { now, say, ownTitles: true });
    const pending = foldPending(folder.state, all, { say });
    const { queued, note, label, planned, hasPlan } = queuePreview(folder.state, { now, glance: all.glance, leaves: own });
    // Rails grow by one column group per depth, so a grandchild keeps its parent's trunk instead of restarting at ├─.
    function addItem(section, item, rails = "", continuation = "") {
      const at = changedAt(item);
      // A group shows its tree's status, the same one that placed it in this section; its children keep their own.
      section.cards.push({ key: `${view.taskId}:item:${item.id}`, name: titleText(item), rails, status: item.children.length ? treeStatus(item) : item.status, progress: item.progress ? { done: item.progress.done, total: item.progress.total, review: item.progress.review } : null, line: item.lineId ?? null, state: ITEM_SECTION[item.status], lineState: item.status === "done" ? "done" : item.status, detail: item.status === "done" ? "" : item.merged ? `已併入新一輪（未驗收）` : [mergedNote([item]), say(item.review ? `待驗收：${item.review.reviewer}；${item.review.nextAction}` : [ITEM_STATUS_NOTE[item.status], item.nextActionFull ?? item.nextAction].filter(Boolean).join("："))].filter(Boolean).join("｜"), star: unreadOf(item), at, reportAt: at, attemptId: item.attemptId });
      // A live tree leaves its cancelled children out, as 待辦 does; they show only inside a tree that folded into 已完成.
      item.children.filter(child => section.key === "done" || child.status !== "cancelled").forEach((child, index, shown) => {
        const last = index === shown.length - 1;
        addItem(section, child, continuation + (last ? "╰─ " : "├─ "), continuation + (last ? "   " : "│  "));
      });
    }
    for (const item of view.tree) {
      const key = ITEM_SECTION[treeStatus(item)];
      let section = sections.find(section => section.key === key);
      if (!section) {
        const [symbol, label] = ITEM_SECTION_LABEL[key];
        sections.push(section = { key, symbol, label, cards: [] });
      }
      addItem(section, item);
    }
    const acceptableFor = acceptableIndex(folder.state);
    const positions = new Map(hasPlan ? queued.map(item => [item.id, label(item, titleText)]) : []);
    const todoOf = item => ({
      id: item.id, title: positions.get(item.id) ?? titleText(item), status: item.status, tone: treeStatus(item), stars: unreadOf(item),
      progress: item.progress ? { done: item.progress.done, total: item.progress.total } : null, at: changedAt(item),
      blockers: (item.blockedBy ?? []).map(id => itemById.get(id)).filter(blocker => blocker && !["done", "cancelled"].includes(blocker.status))
        .map(titleText),
      // What the owner could accept from the panel under this row, and how many leaves an earlier round handed over (fields only).
      accept: item.parentId === undefined ? acceptableFor(item.id).map((entry) => entry.reportId) : [],
      merged: item.children.filter((child) => child.merged && child.status === "cancelled").length,
      children: item.children.map(todoOf),
    });
    function lineOf(session) {
      const cwd = physical(session?.cwd);
      if (!cwd) return null;
      const receipt = (folder.receipts ?? []).find(receipt => receipt.task === folder.dir && physical(receipt.worktree) === cwd);
      const receiptLine = receipt && path.basename(path.dirname(receipt.doc));
      return folder.lines.find(line => line.line === receiptLine) ?? folder.lines.find(line => physical(line.worktree) === cwd);
    }
    const currentLine = lineOf(sessions.find(session => isSelf(session, self)));
    for (const session of sessions.filter(session => !isSelf(session, self))) {
      const key = ["busy", "waiting", "permission", "anomaly", "idle", "offline"].includes(session.status?.kind) ? session.status.kind : "unknown";
      let section = sections.find(section => section.key === key);
      if (!section) {
        const [, symbol, label] = groups.find(group => group[0] === key);
        sections.push(section = { key, symbol, label, cards: [] });
      }
      const line = lineOf(session);
      const items = folder.state.items.filter(item => item.kind === "leaf" && (item.lineId ?? null) === (line?.line ?? null));
      section.cards.push({ key: session.paneKey, name: session.branch ?? line?.["白話任務名"] ?? "session", line: line?.line ?? null, lineState: items.length && items.every(item => item.status === "done") ? "done" : "unknown", sessionState: key, detail: session.status?.raw ?? "", star: 0, session, sessionId: session.agent?.sessionId, at: session.agent?.stateStartedAt ?? null });
    }
    // The 工作線 rows are extra to the board: one record they cannot read leaves them empty instead of failing the text board and the events too.
    let buckets;
    const liveHandles = terminals.length ? new Set(terminals.map((terminal) => terminal.handle).filter(Boolean)) : undefined;
    try { buckets = panelBuckets({ folder, sessions, self, scope, lineOf, say, liveHandles, now, pending }); } catch { buckets = null; }
    const attention = buckets?.attention ?? [];
    const problems = buckets ? folder.problems : [...folder.problems, "待處理與外派資料讀取失敗，請核對任務紀錄"];
    sections.sort((a, b) => STATE_SECTION_ORDER[a.key] - STATE_SECTION_ORDER[b.key]);
    // Each unread report belongs to exactly one item card, so the section total is the sum.
    for (const section of sections) section.stars = section.cards.reduce((total, card) => total + card.star, 0);
    const countedSessions = sessions.filter(session => !isSelf(session, self));
    const sessionHandles = new Set(countedSessions.map(session => session.handle).filter(Boolean));
    const independentWorkers = list(folder.state.runs).filter(run =>
      run?.status === "running" && run.mode === "independent" &&
      !(run.hostIds?.ownerPane && run.hostIds.pane && run.hostIds.pane !== run.hostIds.ownerPane && sessionHandles.has(run.hostIds.pane))).length;
    return {
      key: physical(folder.dir), taskId: view.taskId, revision: view.revision,
      execution: { doing, planned, parallel: list(folder.state.runs).filter(run => run?.status === "running").length, preview: queued.slice(0, 3).map(item => label(item, titleText)), previewUnder: queued.slice(0, 3).map(groupOf), total: queued.length, note },
      commander, name: view.title, todos: view.tree.map(todoOf), buckets: buckets ?? { attention: [], runs: [] }, timelineRows: safeTimelineRows(folder.state, view.timeline),
      // Without its 待決 rows the list would say nothing waits on the owner, so a failed bucket falls back to the tree.
      overview: buckets && safeOverview({ folder, attention, pending, glance: all.glance, now, say, groupOf }),
      pending: attention.filter((row) => row.group === "answer").map((row) => row.name), unacked: view.reports.filter(report => report.unread).length,
      orphanReports: [], workers: countedSessions.length + independentWorkers,
      sections, current: currentLine?.line ?? "總指揮", now, freshness: folder.freshness, notice: folder.notice, summary: { ...statusCounts(folder.state, { now }), glance: pending.glance.length },
      runAlerts: folder.runAlerts ?? [], problems: [...problems, ...(folder.runAlerts ?? []).flatMap(run => [`${run.status === "interrupted" ? "! 執行中斷" : "? 外派查不到"} ${run.id} ${run.title}`, `下一步：${run.nextAction}`])], facts,
    };
  }
  let current = null;
  const cwdOf = new Map(sessions.map((s) => [s, physical(s.cwd)]));
  function add(row, matches, key) {
    const report = row.line ? reports.find((r) => r.line === row.line) : null;
    const blocked = value(row["卡在什麼"]);
    const next = value(row["下一步"]);
    const name = value(row["白話任務名"]) || row.line || matches[0]?.branch || "未命名 session";
    const star = report && unread.has(report.path) ? 1 : 0;
    const shown = matches.filter((s) => !isSelf(s, self));
    if (shown.length < matches.length) current = name;
    for (const session of matches.length && !shown.length ? [] : shown.length ? shown : [null]) {
      const kind = session?.status?.kind ?? "offline";
      const lineState = report?.done ? "done" : report?.status || report?.done === false ? "busy" : "unknown";
      const sessionState = kind === "done" ? "idle" : ["busy", "waiting", "permission", "anomaly", "idle", "offline"].includes(kind) ? kind : "unknown";
      const state = ["busy", "waiting", "permission", "anomaly"].includes(sessionState) ? sessionState : waitsOnOwner.test(blocked) ? "waiting" : blocked ? "blocked" : session ? sessionState : lineState === "done" ? "done" : "offline";
      cards.push({ key: session?.paneKey ?? `line:${key}`, name, line: row.line ?? null, state, lineState, sessionState, detail: sessionState === "permission" ? `等待授權${blocked || next ? `：${blocked || next}` : ""}` : sessionState === "anomaly" ? `異常：${[session?.status?.raw, blocked].filter(Boolean).join("；") || "需手動排程"}` : blocked || next, star, session, reportPath: report?.path ?? null, reportAt: report?.mtime ?? null, worktree: session?.cwd ?? value(row.worktree), sessionId: session?.agent?.sessionId ?? null, at: session?.agent?.stateStartedAt ?? null, activityAt: session?.agent?.stateStartedAt ?? null });
    }
    const observed = (matches.length ? matches : [null]).map((session) => ({ handle: session?.handle ?? null, alive: !!session, kind: session?.status?.kind ?? null, reportHash: report?.hash ?? null }));
    facts[key] = observed.length === 1 ? observed[0] : { sessions: observed };
  }
  const rows = folder.lines.map((row, index) => ({ row, index, worktree: physical(value(row.worktree)), receipts: new Set((folder.receipts ?? []).filter((r) => r.task === folder.dir && row.line && path.basename(path.dirname(r.doc)) === row.line).map((r) => physical(r.worktree))) }));
  const claim = (test) => {
    const found = new Map(rows.map((r) => [r, []]));
    for (const session of sessions) {
      if (used.has(session)) continue;
      const owner = rows.find((r) => test(r, cwdOf.get(session)));
      if (owner) { used.add(session); found.get(owner).push(session); }
    }
    return found;
  };
  // Receipts name the working line exactly; the worktree column is only a fallback when lines share a checkout.
  const byReceipt = claim((r, cwd) => !!cwd && r.receipts.has(cwd));
  const byWorktree = claim((r, cwd) => !!cwd && r.worktree === cwd);
  const shared = (line) => folder.lines.filter((row) => row.line === line).length > 1;
  for (const r of rows) add(r.row, [...byReceipt.get(r), ...byWorktree.get(r)], r.row.line && !shared(r.row.line) ? r.row.line : `row-${r.index}`);
  for (const session of sessions) if (!used.has(session) && !isSelf(session, self)) add({}, [session], `session:${session.handle}`);
  const lineReports = new Set(folder.lines.map((row) => row.line).filter(Boolean));
  // Several sessions on one line repeat that line's report, so count each unread report once.
  const sections = groups.map(([key, symbol, label]) => ({ key, symbol, label, cards: cards.filter((c) => c.state === key) })).filter((s) => s.cards.length).map((s) => ({ ...s, stars: new Set(s.cards.filter((c) => c.star).map((c) => c.reportPath)).size }));
  const unreadLines = new Set(reports.filter((r) => unread.has(r.path)).map((r) => r.line));
  const todoOf = (item) => ({
    id: item.id, title: item.title, status: item.status, tone: treeStatus(item), stars: Number(unreadLines.has(item.line)),
    progress: item.children.length ? { done: item.children.filter((child) => child.status === "done").length, total: item.children.filter((child) => child.status !== "dropped").length } : null,
    at: null, blockers: [], ambiguous: !!item.ambiguous, children: item.children.map(todoOf),
  });
  // The 工作線 tab has no canonical state to read here: its 待決 rows come from the cards above, from the sessions that ask the owner or cannot be read.
  const { asking, unreadable } = glanceRows(cards.filter((card) => card.session).map((card) => ({ key: card.key, session: card.session, name: card.name })));
  const buckets = { attention: [...asking, ...unreadable], runs: [] };
  return { key: physical(folder.dir), commander, name: folder.name, todos: (folder.todos ?? []).map(todoOf), buckets, pending: folder.pending ?? [], unacked: unread.size, orphanReports: reports.filter((r) => !lineReports.has(r.line)).map((r) => r.path), workers: sessions.filter((s) => !isSelf(s, self)).length, sections, current: current ?? "總指揮", now, freshness: folder.freshness, problems: folder.problems ?? [], ...(folder.runAlerts ? { runAlerts: folder.runAlerts } : {}), notice: folder.notice, facts };
}

function truncate(text, width) {
  text = String(text).replace(/[\r\n\t]/g, " ");
  if (cells(text) <= width) return text;
  if (width < 1) return "";
  let out = "", size = 0;
  for (const char of graphemes(text)) {
    const step = cells(char);
    if (size + step > width - 1) break;
    out += char;
    size += step;
  }
  return out + "…";
}
const pad = (text, width) => " ".repeat(Math.max(0, width - cells(text))) + text;
function elapsed(at, now) {
  if (at == null) return "";
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  return minutes < 1 ? "剛剛" : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

export function taskBoardText(model, width = 46) {
  width = Math.max(1, Math.floor(width));
  const age = Math.max(0, Math.floor((model.freshness?.observedAgoMs ?? 0) / 60000));
  const clock = model.freshness?.stale ? `資料 ${age} 分前` : new Date(model.now).toTimeString().slice(0, 5);
  const title = truncate(model.name, Math.max(0, width - cells(clock) - 1));
  const boardAge = model.freshness?.boardAgoMs;
  // Judgement columns are hand-written; say so once they are old enough to mislead next to a live clock.
  const boardNote = boardAge != null && boardAge >= 60 * 60000 ? `（看板 ${elapsed(model.now - boardAge, model.now)} 前改）` : "";
  const out = [title + " ".repeat(Math.max(1, width - cells(title) - cells(clock))) + clock, `本任務：總指揮＋${model.workers} 個 worker${boardNote}`];
  if (model.revision !== undefined) out.push(`revision ${model.revision}`);
  if (model.revision !== undefined) out.push(...model.problems);
  if (model.pending.length) out.push(`待你決定 ${model.pending.length}`, ...model.pending.slice(0, 3).map((text, i) => `${i + 1} ${text}`));
  if (model.unacked) out.push(`${STAR} ${model.unacked} 份回報未核對`);
  if (model.orphanReports?.length) out.push(`未歸線報告 ${model.orphanReports.length}`, ...model.orphanReports.slice(0, 2).map((p) => `   ${p}`));
  if (model.notice) out.push(`任務範圍：${model.notice}`);
  if (model.revision === undefined) out.push(...model.problems);
  for (const section of model.sections) {
    out.push(`${section.symbol} ${section.label} ${section.cards.length}${section.key === "done" && section.stars ? ` ${STAR}${section.stars}` : ""}`);
    if (section.key === "done") continue;
    for (const card of section.cards) {
      // Item rows carry their own glyph under the section's, so a tree shows each member's state.
      const lead = card.status ? `${card.rails}${TODO_GLYPHS[card.status]}` : section.symbol;
      const nameWidth = Math.max(0, width - 14 - cells(lead));
      const marker = card.lineState === "done" && card.state !== "done" && !card.status ? " ✓" : "";
      const progress = card.progress ? ` ${card.progress.done}/${card.progress.total} 項${card.progress.review ? ` ${TODO_GLYPHS.review}${card.progress.review}` : ""}` : "";
      const name = truncate(card.name + progress, Math.max(0, nameWidth - cells(marker))) + marker;
      out.push(` ${lead} ${name}${" ".repeat(Math.max(0, nameWidth - cells(name)))} ${pad(card.star ? `${STAR}${card.star}` : "", 3)} ${pad(truncate(elapsed(card.at, model.now), 6), 6)} `);
      if (card.detail) out.push(`   ${card.detail}`);
    }
  }
  out.push("", "本視窗", `⋄ ${model.current}`);
  out.push("◊ 等你  ⊛ 授權  ! 卡住／異常  ✳ 工作中", "- 閒置  ◌ 未連  ? 不明  ✓ 完成  ↪ 已交接", "➞ 進行  ◦ 待辦  ⍚ 待驗收  = 停泊  ✗ 取消", `${STAR} 未核對回報  本視窗  時間：距狀態變化`);
  return out.map((line) => truncate(line, width));
}

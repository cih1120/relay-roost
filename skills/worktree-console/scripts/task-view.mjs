import path from "node:path";
import os from "node:os";
import { normalize } from "./commander-scope.mjs";
import { displayWidth as cells, graphemes } from "./display-width.mjs";
import { activeRun, runLiveness, RUN_START_NEXT } from "./task-runs.mjs";
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from "./task-schema.mjs";
import { effectiveLineId } from "./task-fork-lines.mjs";
import { TODO_GLYPHS, STAR } from "./fork-glyphs.mjs";
import { ownerName, waitsOnOwnerPattern } from "./owner-name.mjs";
import { itemTouchedAt } from "./task-staleness.mjs";
import { expandCodes } from "./task-names.mjs";
import { acceptableIndex } from "./task-accept.mjs";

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
// task-core writes the first three onto a group (they restate the criterion or the n/m the row already shows); `run start` writes the last onto a leaf.
const FILLER_NEXT = new Set(["依完成條件執行", "完成剩餘有效子項", "所有有效子項已完成", RUN_START_NEXT]);
const LINE_STATE = { doing: "working", review: "review", queued: "queued", todo: "queued", unset: "queued", blocked: "blocked" };
const SESSION_STATE = { busy: "working", waiting: "decision", permission: "authorization", anomaly: "anomaly", idle: "idle", offline: "offline" };
const leavesOf = (node) => node.children.length ? node.children.flatMap(leavesOf) : [node];
// Leaves an earlier round handed to this one (item.merged): cancelled, never accepted, so the new round says how many it took over.
const mergedNote = (nodes) => {
  const count = nodes.flatMap((node) => node.children ?? []).filter((child) => child.merged && child.status === "cancelled").length;
  return count ? `併入前一輪 ${count} 項（未驗收）` : "";
};
const nodesOf = (node) => [node, ...node.children.flatMap(nodesOf)];

// The 工作線 tab's buckets: 待決 rows, 進行中 lines, 會話 sessions, 外派 runs. Reduced states (items/reports/events only) carry no
// lines, runs or questions, so every collection is read defensively and a top-level group stands in for a line.
function panelBuckets({ folder, view, sessions, self, changedAt, lineOf, say = (text) => text, liveHandles }) {
  const state = folder.state ?? {};
  const items = list(state.items);
  const titleOf = (id) => { const item = items.find((entry) => entry.id === id); return say(item?.titleFull ?? item?.title ?? ""); };
  const others = sessions.filter((session) => !isSelf(session, self));
  const kindOf = (session) => session.status?.kind;
  const nameOf = (session, line) => session.branch ?? line?.["白話任務名"] ?? "session";
  const runs = list(state.runs);
  const activeRunOf = (nodes) => {
    const ids = new Set(nodes.flatMap(nodesOf).map((node) => node.id));
    return runs.find((run) => ids.has(run.itemId) && activeRun(run));
  };
  const lineCard = (key, name, nodes, line, progress) => {
    const leaves = nodes.flatMap(leavesOf).filter((node) => !line || node.kind === "leaf");
    // A waiting leaf does not hide its line: the line takes the state of the leaves that are not waiting, and one with none is not a line.
    const statuses = new Set(leaves.map((leaf) => leaf.status));
    const status = ["blocked", "doing", "review", "queued", "todo", "unset", "parked"].find((candidate) => statuses.has(candidate));
    const state = LINE_STATE[status];
    if (!state) return null;
    const counted = leaves.filter((leaf) => leaf.status !== "cancelled" && leaf.status !== "dropped");
    const current = leaves.find((leaf) => leaf.status === status);
    // The leaf that set the state names the detail; the leaf of a group with a stated next action only fills in the placeholder the group's own text would otherwise replace.
    const useful = (text) => text && !FILLER_NEXT.has(text) ? text : undefined;
    const fullNext = (node) => useful(node?.nextAction) && (node.nextActionFull ?? node.nextAction);
    const next = fullNext(current) || (nodes.length === 1 ? fullNext(nodes[0]) : undefined) || undefined;
    const run = activeRunOf(nodes);
    const live = line && others.find((session) => lineOf(session)?.line === line.line && kindOf(session) !== "offline");
    return {
      key, name: say(name), state, detail: [mergedNote(nodes), say(state === "review" && current?.review ? `待驗收：${current.review.reviewer}；${current.review.nextAction}` : next ?? current?.titleFull ?? current?.title ?? "")].filter(Boolean).join("｜"),
      executor: run?.executor?.id ?? (live ? "Claude" : null),
      at: state === "queued" ? null : Math.max(...nodes.map(changedAt)),
      progress: progress ?? { done: counted.filter((leaf) => leaf.status === "done").length, total: counted.length },
    };
  };
  const stateLines = list(state.lines);
  const itemById = firstById(items);
  const itemOf = (node) => itemById.get(node.id) ?? node;
  const lineIds = new Map();
  const lineIdOf = (item) => {
    if (!lineIds.has(item)) lineIds.set(item, effectiveLineId(state, item));
    return lineIds.get(item);
  };
  const onLine = (node, lineId) => {
    if (lineIdOf(itemOf(node)) !== lineId) return null;
    return { ...node, children: node.children.flatMap((child) => {
      const bound = onLine(child, lineId);
      return bound ? [bound] : [];
    }) };
  };
  const candidates = stateLines.length
    ? stateLines.flatMap((line) => {
      const bound = view.tree.flatMap(nodesOf).filter((node) => {
        const item = itemOf(node);
        return lineIdOf(item) === line.id && lineIdOf(itemById.get(item.parentId)) !== line.id;
      });
      return bound.length ? [{ key: `line:${line.id}`, name: line.labelFull ?? line.label ?? line.id, nodes: bound.map((node) => onLine(node, line.id)), line: { line: line.id } }] : [];
    })
    : view.tree.map((node) => ({ key: `${view.taskId}:item:${node.id}`, name: node.titleFull ?? node.title, nodes: [node], line: null, progress: node.progress ? { done: node.progress.done, total: node.progress.total } : undefined }));
  const carded = candidates.map((candidate) => ({ candidate, card: lineCard(candidate.key, candidate.name, candidate.nodes, candidate.line, candidate.progress) }));
  const lines = carded.flatMap(({ card }) => card ? [card] : []);
  const lineOrder = { blocked: 0, review: 1, working: 2, queued: 3 };
  lines.sort((a, b) => lineOrder[a.state] - lineOrder[b.state]);
  // A group that waits on the owner and has no line card, waiting session or open question behind it would otherwise appear nowhere.
  const asked = new Set(list(state.questions).filter((question) => question.status === "open").flatMap((question) => list(question.affectedItemIds)));
  const waitingGroups = carded.filter(({ candidate, card }) => {
    return !card && candidate.nodes.flatMap(leavesOf).some((leaf) => leaf.status === "waiting")
      && !candidate.nodes.flatMap(nodesOf).some((node) => asked.has(node.id))
      // Without state lines a session cannot be tied to a group, so one that carries the group's name counts as the group asking.
      && !others.some((session) => ["waiting", "permission"].includes(kindOf(session)) && (candidate.line ? lineOf(session)?.line === candidate.line.line : nameOf(session, lineOf(session)) === candidate.name));
  }).map(({ candidate }) => ({ key: `group:${candidate.key}`, kind: "question", name: candidate.name, sessionId: null }));
  const attention = [
    ...others.filter((session) => kindOf(session) === "waiting").map((session) => ({ key: session.paneKey, kind: "waiting", name: nameOf(session, lineOf(session)), sessionId: session.agent?.sessionId ?? null })),
    ...others.filter((session) => kindOf(session) === "permission").map((session) => ({ key: session.paneKey, kind: "permission", name: nameOf(session, lineOf(session)), sessionId: session.agent?.sessionId ?? null })),
    ...waitingGroups,
    ...list(state.questions).filter((question) => question.status === "open").map((question) => ({ key: `question:${question.id}`, kind: "question", name: String(question.text ?? "").replace(/[\r\n\t]/g, " "), sessionId: null })),
  ];
  const shown = new Set([...attention.map((row) => row.key), ...others.filter((session) => stateLines.some((line) => lineOf(session)?.line === line.id)).map((session) => session.paneKey)]);
  const sessionCards = others.filter((session) => !shown.has(session.paneKey)).map((session) => ({
    key: session.paneKey, name: nameOf(session, lineOf(session)), state: SESSION_STATE[kindOf(session)] ?? "unknown",
    detail: session.status?.raw ?? "", at: session.agent?.stateStartedAt ?? null,
  }));
  const runCards = runs.filter((run) => run.status === "queued" || (RUN_STATUSES.includes(run.status) && !TERMINAL_RUN_STATUSES.includes(run.status))).map((run) => {
    const title = titleOf(run.itemId);
    const id = String(run.id ?? "").slice(0, 8);
    // An unknown run shows what its fields still prove: the executor writing since (外派中), its pane gone, or nothing found.
    const live = run.status === "unknown" ? runLiveness(run, state, { liveHandles }) : null;
    const shown = live ? (live.state === "running" ? "running" : live.state === "gone" ? "gone" : "lost") : run.status;
    return {
      key: `run:${run.id}`, name: say(run.labelFull ?? run.label ?? run.launchLabel ?? title), state: shown,
      detail: shown === "running" || !run.nextAction ? [title, id].filter(Boolean).join(" · ") : run.nextAction,
      at: run.status === "queued" || !run.startedAt ? null : Date.parse(run.startedAt),
    };
  });
  return { attention, lines, sessions: sessionCards, runs: runCards };
}

// The focus payload names a session `paneKey@<since|kind:question>`; the panel matches its rows against those keys, so session rows take them too.
export function rekeyBuckets(buckets, sessionKeys) {
  const rekey = (rows) => rows.map((row) => ({ ...row, key: sessionKeys.get(row.key) ?? row.key }));
  return { ...buckets, attention: rekey(buckets.attention), sessions: rekey(buckets.sessions) };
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
    const verb = TIMELINE_VERB[event.command];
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
    const todoOf = item => ({
      id: item.id, title: titleText(item), status: item.status, tone: treeStatus(item), stars: unreadOf(item),
      progress: item.progress ? { done: item.progress.done, total: item.progress.total } : null, at: changedAt(item),
      blockers: (item.blockedBy ?? []).map(id => itemById.get(id)).filter(blocker => blocker && !["done", "cancelled"].includes(blocker.status))
        .map(blocker => (blocker.parentId ?? blocker.id) === (item.parentId ?? item.id) || !itemById.get(blocker.parentId) ? blocker.title : `${itemById.get(blocker.parentId).title}/${blocker.title}`),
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
    try { buckets = panelBuckets({ folder, view, sessions, self, changedAt, lineOf, say, liveHandles }); } catch { buckets = { attention: [], lines: [], sessions: [], runs: [] }; }
    sections.sort((a, b) => STATE_SECTION_ORDER[a.key] - STATE_SECTION_ORDER[b.key]);
    // Each unread report belongs to exactly one item card, so the section total is the sum.
    for (const section of sections) section.stars = section.cards.reduce((total, card) => total + card.star, 0);
    const countedSessions = sessions.filter(session => !isSelf(session, self));
    const sessionHandles = new Set(countedSessions.map(session => session.handle).filter(Boolean));
    const independentWorkers = list(folder.state.runs).filter(run =>
      run.status === "running" && run.mode === "independent" &&
      !(run.hostIds?.ownerPane && run.hostIds.pane && run.hostIds.pane !== run.hostIds.ownerPane && sessionHandles.has(run.hostIds.pane))).length;
    return {
      key: physical(folder.dir), taskId: view.taskId, revision: view.revision,
      commander, name: view.title, todos: view.tree.map(todoOf), buckets, timelineRows: safeTimelineRows(folder.state, view.timeline),
      pending: view.pending, unacked: view.reports.filter(report => report.unread).length,
      orphanReports: [], workers: countedSessions.length + independentWorkers,
      sections, current: currentLine?.line ?? "總指揮", now, freshness: folder.freshness, notice: folder.notice,
      runAlerts: folder.runAlerts ?? [], problems: [...folder.problems, ...(folder.runAlerts ?? []).flatMap(run => [`${run.status === "interrupted" ? "! 執行中斷" : "? 外派查不到"} ${run.id} ${run.title}`, `下一步：${run.nextAction}`])], facts,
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
  // The 工作線 tab has no canonical state to read here, so its rows come from the cards above: a live session by its status, a session-less unfinished line as a line.
  const buckets = { attention: [], lines: [], sessions: [], runs: [] };
  for (const card of cards) {
    if (card.session) {
      const kind = card.session.status?.kind;
      if (kind === "waiting" || kind === "permission") buckets.attention.push({ key: card.key, kind, name: card.name, sessionId: card.sessionId });
      else buckets.sessions.push({ key: card.key, name: card.name, state: SESSION_STATE[kind] ?? "unknown", detail: card.detail, at: card.at });
    } else if (card.state !== "done") {
      buckets.lines.push({ key: card.key, name: card.name, state: { busy: "working", waiting: "decision", blocked: "blocked" }[card.state] ?? "queued", detail: card.detail, executor: null, at: null, progress: null });
    }
  }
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

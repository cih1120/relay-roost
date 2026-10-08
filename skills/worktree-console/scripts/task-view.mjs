import path from "node:path";
import os from "node:os";
import { normalize } from "./commander-scope.mjs";
import { displayWidth as cells, graphemes } from "./display-width.mjs";

const groups = [["waiting", "◆", "等你"], ["permission", "!", "等待授權"], ["blocked", "!", "卡住"], ["anomaly", "!", "異常"], ["busy", "✳", "工作中"], ["idle", "○", "閒置"], ["offline", "◌", "未連"], ["unknown", "?", "不明"], ["done", "✓", "完成／已交接"]];
// Item statuses share the session sections; parked and cancelled keep their own word in the card detail.
const ITEM_SECTION = { queued: "idle", parked: "idle", doing: "busy", waiting: "waiting", blocked: "blocked", review: "review", done: "done", cancelled: "done" };
const ITEM_SECTION_LABEL = { idle: ["○", "待辦"], busy: ["✳", "工作中"], waiting: ["◆", "等你"], blocked: ["!", "卡住"], review: ["◇", "待驗收"], done: ["✓", "已完成"] };
const ITEM_STATUS_NOTE = { parked: "停泊", cancelled: "已取消" };
const STATE_SECTION_ORDER = { waiting: 0, permission: 1, blocked: 2, anomaly: 3, review: 4, busy: 5, idle: 6, offline: 7, unknown: 8, done: 9 };
const value = (text) => text && text !== "—" ? text.replace(/<!--\s*line=[^\s>]+\s*-->/g, "").trim().replace(/^`|`$/g, "") : "";
const physical = (text) => text ? normalize(text.replace(/^~(?=\/|$)/, os.homedir())) : null;
// A row that waits on Morgan says so (「Morgan（pending-hannah.md）」「Morgan 試用」「等 Morgan」); one that only mentions her (who paused it) does not.
const WAITS_ON_HUMAN = /pending-hannah|^\s*Morgan\s*(?:[（(]|試用|決定|確認|回覆|批准|選)|等\s*Morgan/i;
const isSelf = (session, self) => !!session && !!self && (session.handle === self.handle || !!self.paneKey && session.paneKey === self.paneKey);

export function taskBoardModel({ folder, reports = [], unackedPaths = [], sessions = [], terminals = sessions.map(s => ({ handle: s.handle, sessionId: s.agent?.sessionId, agentAlive: !!s.agent })), self, scope, now = Date.now() }) {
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
    function addItem(item, prefix = "") {
      const key = ITEM_SECTION[item.status];
      const [symbol, label] = ITEM_SECTION_LABEL[key];
      let section = sections.find(section => section.key === key);
      if (!section) sections.push(section = { key, symbol, label, cards: [] });
      const unreadReports = view.reports.filter(report => report.itemId === item.id && report.unread);
      const event = view.timeline.findLast(event => {
        if (event.command === "report ack") return false;
        const report = view.reports.find(report => report.id === event.result?.id);
        if (report?.historical) return false;
        const affected = folder.state.items.find(candidate => candidate.id === (report?.itemId ?? event.result?.id ?? event.entity?.id));
        return affected?.id === item.id || item.kind === "group" && affected?.parentId === item.id;
      });
      const changedAt = Date.parse(event?.occurredAt ?? folder.state.createdAt);
      section.cards.push({ key: `${view.taskId}:item:${item.id}`, name: `${prefix}${item.title}${item.progress ? ` ${item.progress.done}/${item.progress.total}${item.progress.review ? ` ◇${item.progress.review}` : ""}` : ""}`, line: item.lineId ?? null, state: key, lineState: item.status === "done" ? "done" : item.status, detail: item.status === "done" ? "" : item.review ? `待驗收：${item.review.reviewer}；${item.review.nextAction}` : [ITEM_STATUS_NOTE[item.status], item.nextAction].filter(Boolean).join("："), star: unreadReports.length, at: changedAt, reportAt: changedAt, attemptId: item.attemptId });
      item.children.forEach((child, index) => addItem(child, index === item.children.length - 1 ? "╰─ " : "├─ "));
    }
    view.tree.forEach(item => addItem(item));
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
      const items = folder.state.items.filter(item => item.kind === "leaf" && item.lineId === line?.line);
      section.cards.push({ key: session.paneKey, name: session.branch ?? line?.["白話任務名"] ?? "session", line: line?.line ?? null, lineState: items.length && items.every(item => item.status === "done") ? "done" : "unknown", sessionState: key, detail: session.status?.raw ?? "", star: 0, session, sessionId: session.agent?.sessionId, at: session.agent?.stateStartedAt ?? null });
    }
    sections.sort((a, b) => STATE_SECTION_ORDER[a.key] - STATE_SECTION_ORDER[b.key]);
    // Each unread report belongs to exactly one item card, so the section total is the sum.
    for (const section of sections) section.stars = section.cards.reduce((total, card) => total + card.star, 0);
    return {
      key: physical(folder.dir), taskId: view.taskId, revision: view.revision, timeline: view.timeline,
      commander, name: view.title,
      pending: view.pending, unacked: view.reports.filter(report => report.unread).length,
      orphanReports: [], workers: sessions.filter(session => !isSelf(session, self)).length,
      sections, current: currentLine?.line ?? "總指揮", now, freshness: folder.freshness, notice: folder.notice,
      runAlerts: folder.runAlerts ?? [], problems: [...folder.problems, ...(folder.runAlerts ?? []).flatMap(run => [`${run.status === "interrupted" ? "! 執行中斷" : "? 執行狀態未確認"} ${run.id} ${run.title}`, `下一步：${run.nextAction}`])], facts,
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
      const state = ["busy", "waiting", "permission", "anomaly"].includes(sessionState) ? sessionState : WAITS_ON_HUMAN.test(blocked) ? "waiting" : blocked ? "blocked" : session ? sessionState : lineState === "done" ? "done" : "offline";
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
  return { key: physical(folder.dir), commander, name: folder.name, pending: folder.pending ?? [], unacked: unread.size, orphanReports: reports.filter((r) => !lineReports.has(r.line)).map((r) => r.path), workers: sessions.filter((s) => !isSelf(s, self)).length, sections, current: current ?? "總指揮", now, freshness: folder.freshness, problems: folder.problems ?? [], ...(folder.runAlerts ? { runAlerts: folder.runAlerts } : {}), notice: folder.notice, facts };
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
  if (model.unacked) out.push(`★ ${model.unacked} 份回報未核對`);
  if (model.orphanReports?.length) out.push(`未歸線報告 ${model.orphanReports.length}`, ...model.orphanReports.slice(0, 2).map((p) => `   ${p}`));
  if (model.notice) out.push(`任務範圍：${model.notice}`);
  if (model.revision === undefined) out.push(...model.problems);
  for (const section of model.sections) {
    out.push(`${section.symbol} ${section.label} ${section.cards.length}${section.key === "done" && section.stars ? ` ★${section.stars}` : ""}`);
    if (section.key === "done") continue;
    for (const card of section.cards) {
      const nameWidth = Math.max(0, width - 15);
      const marker = card.lineState === "done" && card.state !== "done" ? " ✓" : "";
      const name = truncate(card.name, Math.max(0, nameWidth - cells(marker))) + marker;
      out.push(` ${section.symbol} ${name}${" ".repeat(Math.max(0, nameWidth - cells(name)))} ${pad(card.star ? `★${card.star}` : "", 3)} ${pad(truncate(elapsed(card.at, model.now), 6), 6)} `);
      if (card.detail) out.push(`   ${card.detail}`);
    }
  }
  out.push("", "本視窗", `○ ${model.current}`);
  out.push("◆ 等你  ! 授權／卡住  ✳ 工作中", "○ 閒置  ◌ 未連  ? 不明  ! 異常", "✓ 完成  ↪ 已交接  ★ 未核對回報", "本視窗  時間：距狀態變化");
  return out.map((line) => truncate(line, width));
}

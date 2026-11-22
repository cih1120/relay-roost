import { taskStateView } from "./task-core-generated.mjs";
import { activeRun } from "./task-runs.mjs";
import { ownerName } from "./owner-name.mjs";

const DAY = 86_400_000;
export const STALE_LIMITS = Object.freeze({ queuedDays: 14, doingDays: 3, emptyGroupHours: 1 });
// Order is priority: an item gets the first class it matches.
export const STALE_CLASSES = Object.freeze({
  "empty-group": "空大項",
  "review-overdue": "待驗收已過期",
  "says-waiting": "寫著在等",
  "self-started-idle": "自己做卻停著",
  "next-date-passed": "下一步的日期已過",
  "queued-long": "排隊太久",
});
const CLOSED = ["done", "cancelled"];
const QUEUED = ["queued", "todo"];
// A next step that says it waits on someone or something, written on an item still marked queued: it starts with 等／待,
// or says 等…之後再／才／繼續. Not 「Table 等元件的後端」 or 「timeout 等 error 再 retry」.
const SAYS_WAITING = /^(等|待)|等[^，。；]{1,20}?之?後(再|才|繼續)/;

/**
 * When each item was last touched, read from the committed events: its own events and its current reports' events (an
 * ack is reading, not moving it), and for a group also its children's. Never touched means the task's creation time.
 * `reports` carry `historical` as taskStateView marks them.
 */
export function itemTouchedAt({ items, reports, events, createdAt }) {
  const itemById = new Map(items.map((item) => [item.id, item]));
  const reportById = new Map(reports.map((report) => [report.id, report]));
  const lastOwn = new Map();
  const lastChild = new Map();
  events.forEach((event, index) => {
    if (event.command === "report ack") return;
    const report = reportById.get(event.result?.id);
    if (report?.historical) return;
    const affected = itemById.get(report?.itemId ?? event.result?.id ?? event.entity?.id);
    if (!affected) return;
    lastOwn.set(affected.id, index);
    lastChild.set(affected.parentId, index);
  });
  return (item) => {
    const index = Math.max(lastOwn.get(item.id) ?? -1, item.kind === "group" ? lastChild.get(item.id) ?? -1 : -1);
    return Date.parse(events[index]?.occurredAt ?? createdAt);
  };
}

// Deadlines written into a next step: 2026-11-20, 11-20 or 11/20 (this year) followed by 前／止／再／後／起／到期, as in
// 「11-10 再談第二批」. A bare date is a reference and a bare 2/3 is a fraction, so neither counts.
function datesIn(text, now) {
  const year = new Date(now).getFullYear();
  const found = [];
  for (const m of String(text ?? "").matchAll(/(?<![\w./-])(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})(?![\w./-])(?=\s*(?:前|止|再|後|起|到期))/g)) {
    const [y, mo, d] = [Number(m[1] ?? year), Number(m[2]), Number(m[3])];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    found.push(new Date(y, mo - 1, d, 23, 59, 59).getTime());
  }
  return found;
}

function commands(cls, item, report) {
  const id = item.id;
  switch (cls) {
    case "empty-group": return [`item add --parent ${id} --title <小項> --criterion <完成條件> --next <下一步>`, `item cancel --id ${id} --reason <為什麼不做>`];
    case "review-overdue": return item.review?.reviewer === "總指揮" && report
      ? [`report accept --id ${report.id} --by 總指揮`, `report reject --id ${report.id} --reason <未達的條件>`]
      : [`question ask --item ${id} --text <請 ${ownerName()} 驗收什麼> --option 通過 --option 退回`, `item update --id ${id} --next <在等 ${ownerName()} 驗收什麼>`];
    case "says-waiting": return [`item wait --id ${id} --on <在等誰／什麼> --until <ISO 時間>`, `item update --id ${id} --next <現在就能做的下一步>`];
    case "self-started-idle": return [`item start --id ${id} --undo`, `item update --id ${id} --next <下一步>`];
    case "next-date-passed": return [`item update --id ${id} --next <新的下一步>`];
    case "queued-long": return [`item park --id ${id} --until <ISO 時間>`, `item cancel --id ${id} --reason <為什麼不做>`];
    default: return [];
  }
}

/**
 * Open items nobody is moving, one class each, with the commands that dispose of them. Waiting and parked items are
 * legitimately paused and never stale here; a review the commander already asked the owner about (an open question naming the
 * item) is waiting on them, not stale. Read-only: deciding is the commander's.
 */
export function staleItems(state, now = Date.now(), limits = {}) {
  const limit = { ...STALE_LIMITS, ...limits };
  const items = state.items ?? [];
  const reports = Array.isArray(state.reports) ? taskStateView(state).reports : [];
  const touchedAt = itemTouchedAt({ items, reports, events: state.events ?? [], createdAt: state.createdAt });
  const asked = new Set((state.questions ?? []).filter((q) => q.status === "open").flatMap((q) => q.affectedItemIds ?? []));
  const running = new Set((state.runs ?? []).filter(activeRun).map((run) => run.itemId));
  const out = [];
  for (const item of items) {
    if (CLOSED.includes(item.status)) continue;
    const at = touchedAt(item);
    const days = (now - at) / DAY;
    let cls = null;
    if (item.kind === "group") {
      if (!items.some((child) => child.parentId === item.id && !CLOSED.includes(child.status)) && now - at >= limit.emptyGroupHours * 3_600_000) cls = "empty-group";
    } else if (item.status === "review") {
      if (item.review?.revisitAt && Date.parse(item.review.revisitAt) <= now && !asked.has(item.id)) cls = "review-overdue";
    } else if (QUEUED.includes(item.status) && SAYS_WAITING.test(item.nextActionFull ?? item.nextAction ?? "")) cls = "says-waiting";
    else if (item.status === "doing" && !running.has(item.id) && days >= limit.doingDays) cls = "self-started-idle";
    if (!cls && item.kind === "leaf" && !running.has(item.id) && ["doing", ...QUEUED].includes(item.status) && datesIn(item.nextActionFull ?? item.nextAction, now).some((date) => date < now)) cls = "next-date-passed";
    if (!cls && item.kind === "leaf" && QUEUED.includes(item.status) && days >= limit.queuedDays) cls = "queued-long";
    if (!cls) continue;
    const report = item.review?.reportId && (state.reports ?? []).find((r) => r.id === item.review.reportId);
    out.push({ id: item.id, title: item.title, cls, label: STALE_CLASSES[cls], touchedAt: at, ageDays: Math.floor(days), commands: commands(cls, item, report) });
  }
  const rank = Object.keys(STALE_CLASSES);
  return out.sort((a, b) => rank.indexOf(a.cls) - rank.indexOf(b.cls) || a.touchedAt - b.touchedAt);
}

/** One line per class, e.g. 「待驗收已過期 13（最久 40 天）· 排隊太久 20」; empty when nothing is stale. */
export function staleSummary(stale) {
  return Object.keys(STALE_CLASSES).map((cls) => {
    const rows = stale.filter((entry) => entry.cls === cls);
    return rows.length ? `${STALE_CLASSES[cls]} ${rows.length}（最久 ${Math.max(...rows.map((entry) => entry.ageDays))} 天）` : null;
  }).filter(Boolean).join(" · ");
}

import { taskStateView } from "./task-core-generated.mjs";
import { activeRun } from "./task-runs.mjs";
import { ownerName } from "./owner-name.mjs";
import { cardInternalIds, missingCardFields } from "./question-card.mjs";
import { commanderVerified } from "./task-accept.mjs";

const DAY = 86_400_000;
export const STALE_LIMITS = Object.freeze({ queuedDays: 14, doingDays: 3, emptyGroupHours: 1, questionDays: 3 });
// Order is priority: an item gets the first class it matches.
export const STALE_CLASSES = Object.freeze({
  "empty-group": "空大項",
  "same-output": "同一成果已結",
  "review-overdue": "待驗收已過期",
  "revisit-passed": "回頭日已過",
  "self-started-idle": "自己做卻停著",
  "queued-long": "排隊太久",
  "question-moot": "題目已失效",
  "question-incomplete": "題目不完整",
  "question-old": "題目放太久",
});
const CLOSED = ["done", "cancelled"];
const QUEUED = ["queued", "todo"];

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

function commands(cls, item, report) {
  const id = item.id;
  switch (cls) {
    case "empty-group": return [`item add --parent ${id} --title <小項> --criterion <完成條件> --next <下一步>`, `item cancel --id ${id} --reason <為什麼不做>`];
    case "review-overdue": return item.review?.reviewer === "總指揮" && report
      ? [`report accept --id ${report.id} --by 總指揮`, `report reject --id ${report.id} --reason <未達的條件>`]
      : [`item update --id ${id} --next <在等 ${ownerName()} 驗收什麼>`, `（本人在狀況的「要你驗收」看得到這項，不另開題目；本人在對話說「驗收 <名稱或編號>」時你跑 report accept --by owner，別叫本人去面板按）`];
    case "revisit-passed": return item.status === "waiting"
      ? [`item resume --id ${id} --next <下一步>`, `item wait --id ${id} --on <在等誰> --until <ISO 時間>`]
      : [`item park --id ${id} --reason <為什麼先放> --until <新的回頭時間>`, `item cancel --id ${id} --reason <為什麼不做>`];
    case "self-started-idle": return [`item start --id ${id} --undo`, `item update --id ${id} --next <下一步>`];
    case "queued-long": return [`item park --id ${id} --until <ISO 時間>`, `item cancel --id ${id} --reason <為什麼不做>`];
    default: return [];
  }
}

const REF_KINDS = Object.freeze({ commit: "commit", branch: "branch", report: "報告" });
const SHA = /(?<![0-9A-Za-z])[0-9a-fA-F]{7,40}(?![0-9A-Za-z])/g;
const BRANCH = /(?:branch|分支)\s*[:：]?\s*`?([A-Za-z0-9][A-Za-z0-9._/-]*[A-Za-z0-9])/gi;
// A cited report path compares from its 「lines/」 part on, so an absolute and a task-relative path to the same file match.
const pathKey = (file) => { const at = file.lastIndexOf("lines/"); return at >= 0 ? file.slice(at) : file; };
// A done item and an open one that cite more than this many done items' worth of the same ref share a habit, not a result.
const COMMON_REF = 3;

/**
 * Every commit SHA, branch and report path an item's reports cite as evidence. Its next step and source are left out: a
 * follow-up such as 「確認 abc1234 已上線」 names the same commit without being the same result. Item and record ids are hex
 * too, so a token that starts any id in the state is not a commit.
 */
function citedRefs(state, ids) {
  const reportsOf = new Map();
  for (const report of state.reports ?? []) {
    if (!reportsOf.has(report.itemId)) reportsOf.set(report.itemId, []);
    reportsOf.get(report.itemId).push(report);
  }
  const isId = (token) => ids.some((id) => id.startsWith(token));
  return (item) => {
    const refs = new Map();
    const evidence = (reportsOf.get(item.id) ?? []).flatMap((report) => (report.evidence ?? []).filter((ref) => typeof ref === "string"));
    for (const ref of evidence) {
      if (/^[^\s]*\/[^\s]*\.[A-Za-z0-9]{1,5}$/.test(ref)) refs.set(`report:${pathKey(ref)}`, { kind: "report", ref });
      for (const [token] of ref.matchAll(SHA)) {
        const sha = token.toLowerCase();
        if (/[a-f]/.test(sha) && /[0-9]/.test(sha) && !isId(sha)) refs.set(`commit:${sha.slice(0, 7)}`, { kind: "commit", ref: sha });
      }
      for (const [, branch] of ref.matchAll(BRANCH)) refs.set(`branch:${branch}`, { kind: "branch", ref: branch });
    }
    return refs;
  };
}

/** Open leaves that cite the same commit, branch or report as a done leaf: itemId → { done, kind, ref }. */
export function sameOutput(state) {
  const items = state.items ?? [];
  const ids = [
    ...items, ...(state.reports ?? []), ...(state.questions ?? []), ...(state.decisions ?? []), ...(state.authorizations ?? []),
    ...(state.runs ?? []), ...(state.claims ?? []), ...(state.lines ?? []),
  ].map((entry) => String(entry?.id ?? "").toLowerCase()).filter(Boolean);
  const refsOf = citedRefs(state, ids);
  const doneBy = new Map();
  for (const item of items) {
    if (item.kind !== "leaf" || item.status !== "done") continue;
    for (const [key, ref] of refsOf(item)) {
      if (!doneBy.has(key)) doneBy.set(key, []);
      doneBy.get(key).push({ item, ...ref });
    }
  }
  const out = new Map();
  for (const item of items) {
    if (item.kind !== "leaf" || CLOSED.includes(item.status) || item.status === "parked") continue;
    for (const key of refsOf(item).keys()) {
      const done = doneBy.get(key);
      if (!done || done.length >= COMMON_REF) continue;
      out.set(item.id, { done: done[0].item, kind: done[0].kind, ref: done[0].ref });
      break;
    }
  }
  return out;
}

// `item close --evidence` takes a commit, a URL or an absolute path, and only for a leaf the commander verifies that is not
// already waiting on a review; anything else gets the cancel alone.
const quote = (text) => `'${String(text).replace(/'/g, "")}'`;
function closeCommands(item, { done, ref }) {
  const closable = (/^[0-9a-f]{7,40}$/.test(ref) || ref.startsWith("/")) && item.status !== "review" && commanderVerified(item);
  return [
    ...(closable ? [`item close --id ${item.id} --evidence ${quote(ref)}`] : []),
    `item cancel --id ${item.id} --reason ${quote(`與「${done.titleFull ?? done.title}」同一成果（${ref}）`)}`,
  ];
}

/**
 * Open items nobody is moving, one class each, with the commands that dispose of them. Every class but same-output reads fields
 * only (status, revisitAt, review, runs, questions, event times); same-output also reads the refs its reports cite (sameOutput). Parked items and items an open question names
 * are left out. Read-only: deciding is the commander's.
 */
export function staleItems(state, now = Date.now(), limits = {}) {
  const limit = { ...STALE_LIMITS, ...limits };
  const items = state.items ?? [];
  const reports = Array.isArray(state.reports) ? taskStateView(state).reports : [];
  const touchedAt = itemTouchedAt({ items, reports, events: state.events ?? [], createdAt: state.createdAt });
  const asked = new Set((state.questions ?? []).filter((q) => q.status === "open").flatMap((q) => q.affectedItemIds ?? []));
  const running = new Set((state.runs ?? []).filter(activeRun).map((run) => run.itemId));
  const twins = sameOutput(state);
  const out = [];
  for (const item of items) {
    if (CLOSED.includes(item.status)) continue;
    const at = touchedAt(item);
    const days = (now - at) / DAY;
    let cls = null;
    const twin = item.kind === "leaf" && !running.has(item.id) && !asked.has(item.id) && twins.get(item.id);
    if (twin) cls = "same-output";
    else if (item.kind === "group") {
      if (!items.some((child) => child.parentId === item.id && !CLOSED.includes(child.status)) && now - at >= limit.emptyGroupHours * 3_600_000) cls = "empty-group";
    } else if (item.status === "review") {
      if (item.review?.revisitAt && Date.parse(item.review.revisitAt) <= now && !asked.has(item.id)) cls = "review-overdue";
    } else if (item.status !== "parked" && item.revisitAt && Date.parse(item.revisitAt) <= now && !asked.has(item.id) && !running.has(item.id)) cls = "revisit-passed";
    else if (item.status === "doing" && !running.has(item.id) && days >= limit.doingDays) cls = "self-started-idle";
    if (!cls && item.kind === "leaf" && QUEUED.includes(item.status) && days >= limit.queuedDays) cls = "queued-long";
    if (!cls) continue;
    const report = item.review?.reportId && (state.reports ?? []).find((r) => r.id === item.review.reportId);
    if (cls === "same-output") {
      out.push({ id: item.id, title: item.titleFull ?? item.title, cls, label: STALE_CLASSES[cls], touchedAt: at, ageDays: Math.floor(days),
        detail: `與已完成的「${twin.done.titleFull ?? twin.done.title}」（${twin.done.id}）引用同一個${REF_KINDS[twin.kind]}：${twin.ref}`, commands: closeCommands(item, twin) });
      continue;
    }
    out.push({ id: item.id, title: item.titleFull ?? item.title, cls, label: STALE_CLASSES[cls], touchedAt: at, ageDays: Math.floor(days), commands: commands(cls, item, report) });
  }
  out.push(...staleQuestions(state, now, limit));
  const rank = Object.keys(STALE_CLASSES);
  return out.sort((a, b) => rank.indexOf(a.cls) - rank.indexOf(b.cls) || a.touchedAt - b.touchedAt);
}

// When a question was asked: the event that filed it, or null when that event is gone (archived, imported), which never
// makes a question look old by the task's own age.
function askedAt(state) {
  const at = new Map();
  for (const event of state.events ?? []) if (event.command === "question ask" && event.result?.id && !at.has(event.result.id)) at.set(event.result.id, Date.parse(event.occurredAt));
  return (question) => at.get(question.id) ?? null;
}
const CLAIM_QUESTION = /^claim-([0-9a-f]{12})$/;
/**
 * Open questions 待決 should not keep as they are, by fields only: a claim question whose claim is already settled, a question
 * the card rule (question-card.mjs) calls incomplete, one open for questionDays. Each comes with the commands that settle it.
 */
export function staleQuestions(state, now = Date.now(), limits = {}) {
  const limit = { ...STALE_LIMITS, ...limits };
  const asked = askedAt(state);
  const out = [];
  for (const question of state.questions ?? []) {
    if (question.status !== "open") continue;
    const at = asked(question);
    const days = at === null ? 0 : (now - at) / DAY;
    const claimId = CLAIM_QUESTION.exec(question.id)?.[1];
    const claim = claimId && (state.claims ?? []).find((entry) => String(entry.id).startsWith(claimId));
    const id = question.id;
    let cls = null;
    let commands = [];
    if (claim && ["confirmed", "void"].includes(claim.phase)) {
      cls = "question-moot";
      commands = [`question withdraw --id ${id} --reason '交棒已${claim.phase === "confirmed" ? "確認" : "作廢"}'`];
    } else if (missingCardFields(question).length || cardInternalIds(question).length) {
      cls = "question-incomplete";
      const missing = missingCardFields(question).map(([, flag]) => flag).join("、");
      commands = [`question ask --id ${id} --subject <問題本身> --text <完整題目> --situation <現況> --option <選項> --consequence <選了會怎樣>（每個選項各一組）[--recommend <選項>] --if-unanswered <不回答的話>${missing ? `（缺 ${missing}）` : "（有內部編號要改寫）"}`, `question withdraw --id ${id} --reason <為什麼不問了>`];
    } else if (at !== null && days >= limit.questionDays) {
      cls = "question-old";
      commands = [`question answer --id ${id} --answer <本人的原話>（在別處答過）`, `question withdraw --id ${id} --reason <為什麼不問了>`];
    }
    if (cls) out.push({ id, title: question.textFull ?? question.text, cls, label: STALE_CLASSES[cls], touchedAt: at ?? now, ageDays: Math.floor(days), commands, question: true });
  }
  return out;
}

/** One line per class, e.g. 「待驗收已過期 13（最久 40 天）· 排隊太久 20」; empty when nothing is stale. */
export function staleSummary(stale) {
  return Object.keys(STALE_CLASSES).map((cls) => {
    const rows = stale.filter((entry) => entry.cls === cls);
    return rows.length ? `${STALE_CLASSES[cls]} ${rows.length}（最久 ${Math.max(...rows.map((entry) => entry.ageDays))} 天）` : null;
  }).filter(Boolean).join(" · ");
}

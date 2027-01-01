import { TERMINAL_RUN_STATUSES } from "./task-schema.mjs";
import { ownerWaits } from "./owner-name.mjs";

/** Undefined inherits the nearest ancestor's line; null stops inheritance. */
export function effectiveLineId(state, item, byId) {
  const seen = new Set();
  let current = item;
  while (current && !seen.has(current.id)) {
    if (current.lineId !== undefined) return current.lineId;
    seen.add(current.id);
    current = byId ? byId.get(current.parentId) : state.items.find((entry) => entry.id === current.parentId);
  }
  return undefined;
}

/** The line or group an item sits under, "" when it has none or shares its name. */
export function groupNameOf(state, item, { items, lines, say }) {
  const line = lines.get(effectiveLineId(state, item, items));
  const parent = items.get(item.parentId);
  const group = line ? say(line.labelFull ?? line.label) : parent && say(parent.titleFull ?? parent.title);
  return group && group !== say(item.titleFull ?? item.title) ? group : "";
}

export function namedItem(state, item, sources) {
  const group = groupNameOf(state, item, sources);
  const name = sources.say(item.titleFull ?? item.title);
  return group ? `${group}：${name}` : name;
}

export function ordered(byId, items) {
  const parent = (item) => byId.get(item.parentId) ?? item;
  const compare = (a, b) => a.order - b.order || String(a.id).localeCompare(String(b.id));
  return [...items].sort((a, b) => compare(parent(a), parent(b)) || compare(a, b));
}

export function queueView(state, leaves = state.items) {
  const byId = new Map((state.items ?? []).map((item) => [item.id, item]));
  const rows = ordered(byId, leaves.filter((item) => item.kind === "leaf" && ["queued", "parked"].includes(item.status)));
  return { queued: rows.filter((item) => item.status === "queued"), parked: rows.filter((item) => item.status === "parked") };
}

/** A leaf whose next step or waiting text names the owner. `waits` is ownerWaits(), built once by a caller that asks about many. */
export function waitsOnOwner(item, next = item.nextActionFull ?? item.nextAction ?? "", waits = ownerWaits()) {
  return ["blocked", "waiting", "queued"].includes(item.status) && waits(next, item.waitingOnFull ?? item.waitingOn);
}

export function queuePreview(state, { now, glance, leaves = state.items }) {
  const excluded = new Set(glance.map((entry) => entry.id));
  for (const run of Array.isArray(state.runs) ? state.runs : []) {
    if (run && !TERMINAL_RUN_STATUSES.includes(run.status)) excluded.add(run.itemId);
  }
  const rows = queueView(state, leaves ?? []);
  const queued = rows.queued.filter((item) => !excluded.has(item.id) && !(Date.parse(item.dueAt) <= now));
  const byId = new Map(state.items.map(item => [item.id, item]));
  const decisions = Array.isArray(state.decisions) ? state.decisions.filter(Boolean) : [];
  const replaced = new Set(decisions.flatMap(d => d.supersedes ?? []));
  const plans = decisions.filter(d => Array.isArray(d.sequence) && !replaced.has(d.id));
  const plan = plans[0];
  const stale = plans.length > 1 || plan?.sequence.some(step => {
    const item = byId.get(step.id);
    return !item || item.attemptId !== step.attemptId || item.specRevision !== step.specRevision;
  });
  const ranks = new Map(stale ? [] : plan?.sequence.map((step, i) => [step.id, i + 1]));
  const prior = decisions.find(d => d.sequence && plan?.supersedes?.includes(d.id));
  const before = new Map(prior?.sequence.map((step, i) => [step.id, i + 1]));
  const rank = item => ranks.get(item.id) ?? Infinity;
  queued.sort((a, b) => rank(a) - rank(b));
  const planned = queued.filter(item => ranks.has(item.id)).length;
  const groups = new Set(queued.map(item => item.parentId ?? item.id));
  const note = stale ? "順序已變動，待核對" : plan ? `已排 ${planned} 項，未排 ${queued.length - planned} 項`
    : groups.size > 1 ? "分組清單，跨組先後未確認" : "";
  const blockers = item => (item.blockedBy ?? []).map(id => byId.get(id)).filter(other => !["done", "cancelled"].includes(other?.status));
  function label(item, named) {
    const pos = ranks.get(item.id);
    const old = before.get(item.id);
    const prefix = pos ? `第 ${pos} 步 ` : plan ? "未排 " : "";
    const change = !pos || !prior || old === pos ? "" : old ? `（原第 ${old} 步）` : "（新插入）";
    const needs = blockers(item).map(other => other ? named(other) : "前置未核對");
    return prefix + named(item) + change + (needs.length ? "｜等 " + needs.join("、") : "");
  }
  const first = queued[0];
  const pending = plan?.sequence.find(step => !["done", "cancelled"].includes(byId.get(step.id)?.status));
  const eligible = plan ? pending?.id === first?.id : groups.size === 1;
  const next = first && !stale && eligible && !blockers(first).length ? first : undefined;
  return { queued, parked: rows.parked, note, label, next, planned, hasPlan: !!plan };
}

/** One row per line: bound leaves done/total and the next action of its current leaf (a doing one first). */
export function lineRows(state) {
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const waits = ownerWaits();
  const schedule = queuePreview(state, { now: Date.now(), glance: state.items.filter(item => waitsOnOwner(item, undefined, waits)) });
  const leafLines = state.items.filter((item) => item.kind === "leaf" && item.status !== "cancelled").map((item) => [item, effectiveLineId(state, item, byId)]);
  return state.lines.filter((line) => line.status !== "closed").map((line) => {
    const leaves = ordered(byId, leafLines.filter(([, lineId]) => lineId === line.id).map(([item]) => item));
    const current = leaves.find(item => item.status === "doing") ??
      leaves.find(item => ["review", "blocked", "waiting"].includes(item.status)) ??
      (schedule.hasPlan ? leaves.find(item => item === schedule.next) : leaves.find(item => item.status === "queued"));
    return { id: line.id, label: line.label, worktree: line.worktree, done: leaves.filter((item) => item.status === "done").length, total: leaves.length, nextAction: current?.nextAction };
  });
}

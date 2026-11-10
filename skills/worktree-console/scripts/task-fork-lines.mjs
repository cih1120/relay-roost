/** Undefined inherits the nearest ancestor's line; null stops inheritance. */
export function effectiveLineId(state, item) {
  const seen = new Set();
  for (let current = item; current && !seen.has(current.id); current = state.items.find((entry) => entry.id === current.parentId)) {
    if (current.lineId !== undefined) return current.lineId;
    seen.add(current.id);
  }
  return undefined;
}
const ACTIVE = (item) => !["done", "cancelled"].includes(item.status);
const ordered = (state, items) => {
  const key = (item) => { const parent = state.items.find((entry) => entry.id === item.parentId); return [parent ? parent.order : item.order, parent ? item.order : -1]; };
  return [...items].sort((a, b) => { const [pa, ca] = key(a); const [pb, cb] = key(b); return pa - pb || ca - cb; });
};
/** One row per line: bound leaves done/total and the next action of its current leaf (a doing one first). */
export function lineRows(state) {
  const leafLines = state.items.filter((item) => item.kind === "leaf" && item.status !== "cancelled").map((item) => [item, effectiveLineId(state, item)]);
  return state.lines.filter((line) => line.status !== "closed").map((line) => {
    const leaves = ordered(state, leafLines.filter(([, lineId]) => lineId === line.id).map(([item]) => item));
    const current = leaves.find((item) => item.status === "doing") ?? leaves.find(ACTIVE);
    return { id: line.id, label: line.label, worktree: line.worktree, done: leaves.filter((item) => item.status === "done").length, total: leaves.length, nextAction: current?.nextAction };
  });
}

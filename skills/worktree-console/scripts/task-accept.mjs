import { currentReport } from "./task-completion.mjs";

const REVIEWERS = { commander: "總指揮", "總指揮": "總指揮", owner: "Morgan" };
const role = (value) => (typeof value === "string" ? REVIEWERS[value.trim().toLowerCase()] ?? null : null);

/**
 * Reports `reviewer` can accept right now, read from fields only: the report is the item's current review report, still pending,
 * not history, and the item names `reviewer` as its reviewer.
 */
export function acceptable(state, report, reviewer = "Morgan") {
  const item = (state.items ?? []).find((entry) => entry.id === report?.itemId);
  return !!item && !report.history && report.acceptance?.status === "pending" && item.status === "review"
    && item.review?.reportId === report.id && role(item.review?.reviewer) === reviewer && currentReport(item, report);
}

/** Every acceptable report under `itemId` (itself, or all its descendants for a group), in tree order. */
export function acceptableUnder(state, itemId, reviewer = "Morgan") {
  const items = state.items ?? [];
  const out = [];
  (function walk(id) {
    const item = items.find((entry) => entry.id === id);
    if (!item) return;
    const report = item.review?.reportId && (state.reports ?? []).find((entry) => entry.id === item.review.reportId);
    if (report && acceptable(state, report, reviewer)) out.push({ reportId: report.id, itemId: item.id, title: item.titleFull ?? item.title });
    for (const child of items.filter((entry) => entry.parentId === id).sort((a, b) => a.order - b.order)) walk(child.id);
  })(itemId);
  return out;
}

/** 「item close」 is only for small items the commander verifies: every completion criterion names 總指揮 (or commander). */
export const commanderVerified = (item) => item?.kind === "leaf" && Array.isArray(item.completionPolicy) && item.completionPolicy.length > 0
  && item.completionPolicy.every((criterion) => role(criterion.verifier) === "總指揮");

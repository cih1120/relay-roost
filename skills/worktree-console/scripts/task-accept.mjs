import { currentReport } from "./task-completion.mjs";
import { reviewerRole as role } from "./task-fork-commands.mjs";
import { ownerName } from "./owner-name.mjs";

/**
 * Reports `reviewer` can accept right now, read from fields only: the report is the item's current review report, still pending,
 * not history, and the item names `reviewer` as its reviewer.
 */
export function acceptable(state, report, reviewer = ownerName()) {
  const item = (state.items ?? []).find((entry) => entry.id === report?.itemId);
  return !!item && !report.history && report.acceptance?.status === "pending" && item.status === "review"
    && item.review?.reportId === report.id && role(item.review?.reviewer) === reviewer && currentReport(item, report);
}

/**
 * A lookup for every acceptable report under an item (itself, or all its descendants for a group), in tree order. Built once per
 * state with Maps, so a board of hundreds of items asks it per group without scanning the lists again.
 */
export function acceptableIndex(state, reviewer = ownerName()) {
  // A malformed record (the board tolerates them) is skipped, never thrown on.
  const items = (state.items ?? []).filter((item) => item && typeof item === "object");
  const byId = new Map(items.map((item) => [item.id, item]));
  const reports = new Map((state.reports ?? []).filter((report) => report && typeof report === "object").map((report) => [report.id, report]));
  const children = new Map();
  for (const item of [...items].sort((a, b) => a.order - b.order)) {
    if (!children.has(item.parentId)) children.set(item.parentId, []);
    children.get(item.parentId).push(item);
  }
  return (itemId) => {
    const out = [];
    (function walk(item) {
      if (!item) return;
      const report = item.review?.reportId && reports.get(item.review.reportId);
      if (report && !report.history && report.acceptance?.status === "pending" && item.status === "review" && role(item.review?.reviewer) === reviewer && currentReport(item, report))
        out.push({ reportId: report.id, itemId: item.id, title: item.titleFull ?? item.title });
      for (const child of children.get(item.id) ?? []) walk(child);
    })(byId.get(itemId));
    return out;
  };
}
export const acceptableUnder = (state, itemId, reviewer = ownerName()) => acceptableIndex(state, reviewer)(itemId);

/** 「item close」 is only for small items the commander verifies: every completion criterion names 總指揮 (or commander). */
export const commanderVerified = (item) => item?.kind === "leaf" && Array.isArray(item.completionPolicy) && item.completionPolicy.length > 0
  && item.completionPolicy.every((criterion) => role(criterion.verifier) === "總指揮");

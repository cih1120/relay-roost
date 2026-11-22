import fs from "node:fs";
import path from "node:path";
import { writeIfChanged, taskPath } from "./task-store.mjs";
import { computeProgress } from "./task-core-schema.mjs";
import { currentReport, isRemoteEvidence, superseded } from "./task-completion.mjs";

// A fork state (it has runs) treats superseded reports as history and stars only pending ones; a reduced state keeps the core rule.
const fork = (state) => Array.isArray(state.runs);
const historical = (state, report) => !!report.history || (fork(state) && superseded(state, report)) || !state.items.some((item) => item.id === report.itemId && currentReport(item, report));
// Explicit acceptance also acknowledges the report; ★ follows ack, and history never claims the current ★.
const unread = (state, report) => !report.ack && (!fork(state) || report.acceptance?.status === "pending") && !historical(state, report);

export function taskTree(state) {
  const row = (item) => ({ ...item, star: state.reports.some((report) => report.itemId === item.id && unread(state, report)), progress: item.kind === "group" ? computeProgress(state, item.id) : null, children: state.items.filter((child) => child.parentId === item.id).sort((a, b) => a.order - b.order).map(row) });
  return state.items.filter((item) => item.parentId === undefined).sort((a, b) => a.order - b.order).map(row);
}

export function taskStateView(state) {
  return {
    taskId: state.taskId, revision: state.revision, title: state.title,
    tree: taskTree(state), timeline: state.events,
    reports: state.reports.map((report) => ({ ...report, historical: historical(state, report), unread: unread(state, report) })),
    pending: (state.questions ?? []).filter((question) => question.status === "open").map((question) => question.text),
  };
}
const coreGlyphs = { queued: "○", doing: "✳", waiting: "◆", blocked: "!", parked: "·", review: "◇", done: "✓", cancelled: "×" };
/** Text graph of the task; a host may pass its own status glyphs and star, the defaults stay the core set. */
export function renderTaskGraph(state, { timeline = true, graph = true, glyphs = coreGlyphs, star = "★" } = {}) {
  const view = taskStateView(state);
  const lines = [`${view.title}（${view.taskId}）`, `revision ${view.revision}`];
  function row(item, prefix) {
    lines.push(`${prefix}${glyphs[item.status]} ${item.title}${item.progress ? ` ${item.progress.done}/${item.progress.total}` : ""}${item.star ? ` ${star}` : ""}${item.status === "review" ? " 待驗收" : ""}${item.nextAction ? ` — ${item.nextAction}` : ""}${item.review ? `；驗收者 ${item.review.reviewer}；再看 ${item.review.revisitAt}` : ""}`);
    item.children.forEach((child, index) => row(child, graph ? (index === item.children.length - 1 ? "╰─ " : "├─ ") : "  "));
  }
  view.tree.forEach((item) => row(item, ""));
  if (!view.tree.length) lines.push("尚無待辦：先 console.mjs task item add --group --title <大項> --id <大項 id>，再 task item add --parent <大項 id> --title <名稱> --criterion <完成條件> --next <下一步>");
  if (timeline) { lines.push("", "時間線（已提交事件）"); for (const event of view.timeline) lines.push(`${event.occurredAt} r${event.revision} ${event.command ?? "更新"}${event.result?.id ? `（${event.result.id}）` : ""}`); }
  return lines.join("\n");
}
export function resolvedPath(file) {
  try { return fs.realpathSync(file); }
  catch (error) {
    // Neither missing entries nor children of a regular file can exist; resolve the parent to preserve aliases.
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    return path.join(resolvedPath(path.dirname(file)), path.basename(file));
  }
}
export const GENERATED_MARKER = "<!-- GENERATED /";
export function generateCoreViews(root, state, fault = () => {}, { boardPrefix = "", extraFiles = [] } = {}) {
  const errors = [];
  let boardPath = "board.md";
  try { const file = taskPath(root, ".console/config.json"); if (fs.existsSync(file)) boardPath = JSON.parse(fs.readFileSync(file, "utf8")).boardPath ?? boardPath; } catch (error) { errors.push(`設定：${error.message}`); boardPath = null; }
  const header = `<!-- GENERATED / taskId=${state.taskId} / revision=${state.revision} / generatedAt=${state.updatedAt} / 離線快照 -->\n\n`;
  const reserved = new Set(["task-state.json", "pending-owner.md", "pending-hannah.md", "decisions.md", "readme.md", "policy.md"]);
  try {
    if (boardPath !== null) {
      const target = taskPath(root, boardPath).toLowerCase();
      const key = boardPath.toLowerCase();
      const evidence = state.reports.flatMap((report) => report.evidence);
      const collision = evidence.some((ref) => !isRemoteEvidence(ref) && resolvedPath(path.resolve(fs.realpathSync(root), ref)).toLowerCase() === target);
      if (collision || reserved.has(key) || [".console", "runs", "lines", "history"].some((dir) => key === dir || key.startsWith(`${dir}/`))) throw new Error("看板路徑不可覆寫正本、證據或其他生成文件");
    }
  } catch (error) { errors.push(`看板路徑：${error.message}`); boardPath = null; }
  for (const [relative, body] of [[boardPath, `# ${state.title}\n\n${boardPrefix}## 待辦\n\n${renderTaskGraph(state)}\n`], ...extraFiles]) {
    if (!relative) continue;
    try {
      const file = taskPath(root, relative, true);
      // A file that does not start with the marker is somebody's own; only an absent or generated file is written.
      let existing = null;
      try { existing = fs.readFileSync(file, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
      if (existing !== null) existing = existing.replace(/^\uFEFF/, "");
      if (existing !== null && existing.trim() !== "" && !existing.startsWith(GENERATED_MARKER)) { errors.push(`${relative}：既有檔案沒有生成標記，不覆寫；請改名、移走，或在 .console/config.json 改生成檔名`); continue; }
      writeIfChanged(file, header + body, fault);
    } catch (error) { errors.push(`${relative}：${error.message}`); }
  }
  return errors;
}

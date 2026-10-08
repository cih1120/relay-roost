import fs from "node:fs";
import { atomicWrite, taskPath } from "./task-store.mjs";
import { computeProgress } from "./task-core-schema.mjs";

export function taskTree(state) {
  const row = (item) => ({ ...item, star: state.reports.some((report) => report.itemId === item.id && !report.ack), progress: item.kind === "group" ? computeProgress(state, item.id) : null, children: state.items.filter((child) => child.parentId === item.id).sort((a, b) => a.order - b.order).map(row) });
  return state.items.filter((item) => item.parentId === undefined).sort((a, b) => a.order - b.order).map(row);
}
const glyphs = { queued: "○", doing: "✳", waiting: "◆", blocked: "!", parked: "·", review: "◇", done: "✓", cancelled: "×" };
export function renderTaskGraph(state, { timeline = true, graph = true } = {}) {
  const lines = [`${state.title}（${state.taskId}）`, `revision ${state.revision}`];
  function row(item, prefix) {
    lines.push(`${prefix}${glyphs[item.status]} ${item.title}${item.progress ? ` ${item.progress.done}/${item.progress.total}` : ""}${item.star ? " ★" : ""}${item.status === "review" ? " 待驗收" : ""}${item.nextAction ? ` — ${item.nextAction}` : ""}${item.review ? `；驗收者 ${item.review.reviewer}；再看 ${item.review.revisitAt}` : ""}`);
    item.children.forEach((child, index) => row(child, graph ? (index === item.children.length - 1 ? "╰─ " : "├─ ") : "  "));
  }
  taskTree(state).forEach((item) => row(item, ""));
  if (!state.items.length) lines.push("尚無待辦：console.mjs task item add --title <名稱> --criterion <完成條件>");
  if (timeline) { lines.push("", "時間線（已提交事件）"); for (const event of state.events) lines.push(`${event.occurredAt} r${event.revision} ${event.command ?? "更新"}${event.result?.id ? `（${event.result.id}）` : ""}`); }
  return lines.join("\n");
}
export function generateCoreViews(root, state, fault = () => {}, { boardPrefix = "", extraFiles = [] } = {}) {
  const errors = [];
  let boardPath = "board.md";
  try { const file = taskPath(root, ".console/config.json"); if (fs.existsSync(file)) boardPath = JSON.parse(fs.readFileSync(file, "utf8")).boardPath ?? boardPath; } catch (error) { errors.push(`設定：${error.message}`); boardPath = null; }
  const header = `<!-- GENERATED / taskId=${state.taskId} / revision=${state.revision} / generatedAt=${new Date().toISOString()} / 離線快照 -->\n\n`;
  const reserved = new Set(["task-state.json", "pending-hannah.md", "decisions.md", "readme.md", "policy.md"]);
  const key = typeof boardPath === "string" ? boardPath.toLowerCase() : null;
  if (boardPath !== null && (!key || reserved.has(key) || key.startsWith(".console/") || key.startsWith("runs/") || key.startsWith("lines/"))) { errors.push("看板路徑不可覆寫正本、證據或其他生成文件"); boardPath = null; }
  for (const [relative, body] of [[boardPath, `# ${state.title}\n\n${boardPrefix}## 待辦\n\n${renderTaskGraph(state)}\n`], ...extraFiles]) { if (!relative) continue; try { atomicWrite(taskPath(root, relative, true), header + body, fault); } catch (error) { errors.push(`${relative}：${error.message}`); } }
  return errors;
}

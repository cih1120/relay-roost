import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { displayWidth, graphemes } from "./display-width.mjs";
import { unacked, readTaskFolder } from "./task-board.mjs";
import { TODO_GLYPHS as glyphs, STAR } from "./fork-glyphs.mjs";

const STATUSES = new Set(["todo", "doing", "waiting", "blocked", "review", "parked", "done", "dropped", "unset"]);

function itemOf(text) {
  const metadata = {};
  const title = text.replace(/<!--\s*todo(?:\s+([\s\S]*?))?\s*-->/g, (_, fields = "") => {
    for (const match of fields.matchAll(/\b(id|status|line)=([^\s]+)/g)) metadata[match[1]] = match[2];
    return "";
  }).trim().replace(/\s+/g, " ");
  return { id: metadata.id || null, title, status: STATUSES.has(metadata.status) ? metadata.status : "unset", line: metadata.line ?? null, star: false, children: [] };
}

// Title-based identities survive reordering, but renaming without an explicit id changes identity.
export function parseTodos(markdown) {
  const tree = [];
  let active = false;
  let parent = null;
  const stack = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (/^##[ \t]+/.test(line)) {
      if (active) break;
      active = /^##[ \t]+待辦(?:[ \t]*[（(].*[）)])?[ \t]*$/.test(line);
      continue;
    }
    if (!active) continue;
    const top = /^\d+\.[ \t]+(.*)$/.exec(line);
    if (top) {
      parent = itemOf(top[1]);
      tree.push(parent);
      stack.length = 0;
      continue;
    }
    const child = /^([ \t]+)-[ \t]+(.*)$/.exec(line);
    if (!parent || !child) continue;
    const indent = child[1].replace(/\t/g, "    ").length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const item = itemOf(child[2]);
    (stack.at(-1)?.item ?? parent).children.push(item);
    stack.push({ indent, item });
  }
  function identify(items, parentId = "") {
    const seen = new Map();
    for (const item of items) {
      if (!item.id) {
        const base = `title-${createHash("sha256").update(JSON.stringify([parentId, item.title.normalize("NFC")])).digest("hex")}`;
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        item.id = count === 1 ? base : `${base}-${count}`;
        if (count > 1) item.ambiguous = true;
      }
      identify(item.children, item.id);
    }
  }
  identify(tree);
  return tree;
}

export function readTaskTodos(dir) {
  if (fs.existsSync(path.join(dir, "task-state.json"))) {
    const tree = readTaskFolder(dir).view.tree;
    function adapt(item) {
      item.status = ({ queued: "todo", cancelled: "dropped" })[item.status] ?? item.status;
      item.line = item.lineId ?? null;
      item.children.forEach(adapt);
    }
    tree.forEach(adapt);
    return tree;
  }
  const tree = parseTodos(fs.readFileSync(path.join(dir, "board.md"), "utf8"));
  const lines = new Set(unacked(dir).map((report) => report.line));
  function mark(item) {
    item.star = lines.has(item.line);
    item.children.forEach(mark);
  }
  tree.forEach(mark);
  return tree;
}

function truncate(text, width) {
  if (width <= 0) return "";
  if (displayWidth(text) <= width) return text;
  let result = "";
  for (const char of graphemes(text)) {
    if (displayWidth(result + char) > width - 1) break;
    result += char;
  }
  return `${result}…`;
}

export function renderTodos(tree, { columns = 46, expand = false } = {}) {
  columns = Math.max(1, Math.floor(columns));
  const output = [];
  const counts = {};
  let reportCount = 0;
  function summarize(item) {
    reportCount += Number(item.star);
    if (item.children.length) item.children.forEach(summarize);
    else if (!["done", "dropped"].includes(item.status)) counts[item.status] = (counts[item.status] ?? 0) + 1;
  }
  tree.forEach(summarize);
  const labels = { waiting: "待回答", blocked: "受阻", review: "待驗收", doing: "進行", todo: "待辦", parked: "停泊", unset: "未設定" };
  const summary = Object.entries(labels).filter(([status]) => counts[status]).map(([status, label]) =>
    `${glyphs[status]} ${counts[status]}${columns >= 80 || (columns > 36 && ["waiting", "blocked", "review"].includes(status)) ? ` ${label}` : ""}`);
  const open = summary.length ? summary.join(" · ") : "沒有未完成項目";
  const star = reportCount ? `${STAR} ${reportCount}${columns > 36 ? " 未核對" : ""}` : "";
  const gap = columns - displayWidth(open) - displayWidth(star);
  // A full-width summary right-aligns the unread count instead of chaining it, so no separator dangles before it.
  output.push(truncate(!star ? open : columns >= 80 && gap >= 2 ? open + " ".repeat(gap) + star : `${open} · ${star}`, columns), "");
  function stars(item) { return Number(item.star) + item.children.reduce((sum, child) => sum + stars(child), 0); }
  function attention(item) { return item.star || ["waiting", "blocked", "review"].includes(item.status) || item.children.some(attention); }
  function row(item, prefix, continuation = "") {
    const collapsed = item.children.length && (item.status === "done" || (!expand && !attention(item)));
    const count = collapsed ? stars(item) : Number(item.star);
    const suffix = `${item.ambiguous ? " (?)" : ""}${collapsed ? `（${item.children.length} 子項）` : ""}${count ? ` ${STAR}${count}` : ""}`;
    const lead = `${prefix}${prefix ? " " : ""}${glyphs[item.status]} `;
    const fixed = displayWidth(lead + suffix);
    if (fixed <= columns) output.push(lead + truncate(item.title, columns - fixed) + suffix);
    else output.push(truncate(`${glyphs[item.status]}${count ? ` ${STAR}${count}` : ""}`, columns));
    if (!collapsed && item.children.length) {
      item.children.forEach((node, index) => {
        const last = index === item.children.length - 1;
        row(node, continuation + (last ? "╰─" : "├─"), continuation + (last ? "  " : "│ "));
      });
    }
  }
  tree.forEach((item, index) => {
    if (index) output.push("│");
    row(item, "");
  });
  return output.join("\n");
}

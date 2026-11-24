import { nameTableFor } from "./task-names.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { executeTaskCommand } from "./task-commands.mjs";
import { executeCoreCommand } from "./task-core-commands.mjs";
import { readTask } from "./task-store.mjs";
import { PENDING_FILE, LEGACY_PENDING_FILE } from "./owner-name.mjs";
import { taskStateView } from "./task-core-generated.mjs";
import { forkTaskStateView } from "./task-generated.mjs";

function optional(file, fallback, read) {
  try { return read(file); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}
const textOf = (file) => optional(file, "", (p) => fs.readFileSync(p, "utf8"));
const entriesOf = (dir) => optional(dir, [], (p) => fs.readdirSync(p, { withFileTypes: true }));
const mtimeOf = (file) => optional(file, null, (p) => fs.statSync(p).mtimeMs);
const hashOf = (text) => createHash("sha256").update(text).digest("hex");
const inside = (root, file) => file.startsWith(`${root}${path.sep}`);

function section(text, heading) {
  const rows = text.split(/\r?\n/);
  const start = rows.findIndex((row) => new RegExp(`^##\\s+${heading}(?:$|[（(\\s])`).test(row));
  if (start < 0) return [];
  const end = rows.findIndex((row, i) => i > start && /^#{1,2}\s/.test(row));
  return rows.slice(start + 1, end < 0 ? undefined : end);
}

function cells(row) {
  return row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
}

function parseLines(board, folders, problems) {
  const rows = section(board, "活著的線");
  const start = rows.findIndex((row) => row.trim().startsWith("|"));
  if (start < 0) return [];
  const headers = cells(rows[start]);
  const divider = cells(rows[start + 1] ?? "");
  if (headers.some((h) => !h) || new Set(headers).size !== headers.length || divider.length !== headers.length || !divider.every((cell) => /^:?-{3,}:?$/.test(cell))) {
    problems.push("活著的線：表格標題或分隔列格式錯誤。");
    return [];
  }
  const result = [];
  for (const row of rows.slice(start + 2)) {
    if (!row.trim().startsWith("|")) break;
    const values = cells(row);
    if (values.length !== headers.length) {
      problems.push("活著的線：表格資料列欄位數與標題不一致。");
      return [];
    }
    const explicit = /<!--\s*line=([^\s>]+)\s*-->/.exec(row)?.[1] ?? /lines\/([^/\s`]+)\//.exec(row)?.[1];
    const line = explicit && folders.includes(explicit) ? explicit : null;
    result.push({ ...Object.fromEntries(headers.map((h, i) => [h, values[i]])), line });
  }
  return result;
}

function parseTodos(board) {
  const result = [];
  const stack = [];
  for (const row of section(board, "待辦")) {
    const match = /^(\s*)(?:\d+[a-z\d]*[.)]|[-+*])\s+(.+)$/.exec(row);
    if (!match) continue;
    const indent = match[1].replace(/\t/g, "    ").length;
    const metadata = /\s*<!--\s*(.*?)\s*-->\s*$/.exec(match[2]);
    const fields = Object.fromEntries([...(metadata?.[1] ?? "").matchAll(/(id|status|line):([^\s]+)/g)].map((m) => [m[1], m[2]]));
    const item = { text: metadata ? match[2].slice(0, metadata.index) : match[2], id: fields.id ?? null, status: fields.status ?? null, line: fields.line ?? null, children: [] };
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    if (stack.length) stack.at(-1).item.children.push(item);
    else if (/^\d/.test(row.trim())) result.push(item);
    else continue;
    stack.push({ indent, item });
  }
  return result;
}

// A read takes the transaction lock to regenerate the views, and a writer holds it for tens of milliseconds; waiting out a short hold
// keeps the polled band from failing, while a lock held for seconds still surfaces as an error.
function readUnderLock(execute, dir) {
  for (let attempt = 0; ; attempt++) {
    try { return execute(dir, "read"); }
    catch (error) {
      if (error.code !== "LOCKED" || attempt >= 20) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export function readTaskFolder(dir) {
  if (fs.existsSync(path.join(dir, "task-state.json"))) {
    const execute = readTask(dir).runs ? executeTaskCommand : executeCoreCommand;
    const result = readUnderLock(execute, dir);
    const state = result.state;
    const view = state.runs ? forkTaskStateView(state) : taskStateView(state);
    const alerts = view.runAlerts ?? [];
    return {
      dir, name: view.title, commander: null, lines: (state.lines ?? []).filter(line => line.status !== "closed").map(line => ({ line: line.id, worktree: line.worktree, "白話任務名": line.label })),
      todos: view.tree, pending: view.pending, view, state, runAlerts: alerts, names: nameTableFor(dir),
      boardEditedAt: null, problems: [...(result.collectionErrors ?? []), ...(result.viewErrors ?? [])],
    };
  }
  const readme = textOf(path.join(dir, "README.md"));
  const board = textOf(path.join(dir, "board.md"));
  const pending = textOf(path.join(dir, PENDING_FILE)) || textOf(path.join(dir, LEGACY_PENDING_FILE));
  const problems = [];
  const folders = entriesOf(path.join(dir, "lines")).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  return {
    dir,
    name: /^#[ \t]+([^\r\n]+)\r?$/m.exec(readme)?.[1] ?? path.basename(dir),
    commander: /現任總指揮：([^｜\r\n]*)/.exec(readme.split(/\r?\n/)[0])?.[1] ?? null,
    lines: parseLines(board, folders, problems),
    todos: parseTodos(board),
    pending: /^\s*（無）\s*$/m.test(pending) ? [] : [...pending.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()),
    boardEditedAt: mtimeOf(path.join(dir, "board.md")),
    problems,
  };
}

export function reportsOf(dir) {
  if (fs.existsSync(path.join(dir, "task-state.json"))) {
    const state = readTask(dir);
    return taskStateView(state).reports.map(report => ({ ...report, path: report.id, line: state.items.find(item => item.id === report.itemId)?.lineId ?? null, done: report.acceptance.status === "accepted" && !report.historical, mtime: null }));
  }
  const reports = [];
  for (const folder of entriesOf(path.join(dir, "lines"))) {
    if (!folder.isDirectory()) continue;
    const root = path.join(dir, "lines", folder.name);
    const candidates = entriesOf(root).filter((entry) => entry.isFile() && /^report.*\.md$/.test(entry.name)).map((entry) => ({ file: path.join(root, entry.name), mtime: mtimeOf(path.join(root, entry.name)) }));
    candidates.sort((a, b) => b.mtime - a.mtime || a.file.localeCompare(b.file));
    if (!candidates.length) continue;
    const newest = candidates[0];
    const content = textOf(newest.file);
    const status = /^Status:[ \t]*([^\r\n]*)/m.exec(content)?.[1].trim() ?? null;
    reports.push({ line: folder.name, path: path.relative(dir, newest.file), status, done: status?.startsWith("done") ?? false, hash: hashOf(content), mtime: newest.mtime });
  }
  return reports;
}

function readState(dir, name, fallback) {
  return optional(path.join(dir, ".console", name), fallback, (file) => JSON.parse(fs.readFileSync(file, "utf8")));
}

function writeState(dir, name, value) {
  const root = fs.realpathSync(dir);
  const home = path.join(root, ".console");
  try {
    if (!fs.lstatSync(home).isDirectory()) throw new Error("拒絕寫入：.console 必須是任務內的實體資料夾。");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    fs.mkdirSync(home);
  }
  const temp = path.join(home, `.${name}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
    fs.renameSync(temp, path.join(home, name));
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function ackReport(dir, relPath) {
  if (fs.existsSync(path.join(dir, "task-state.json"))) {
    const state = readTask(dir);
    const execute = state.runs ? executeTaskCommand : executeCoreCommand;
    return execute(dir, "report ack", { commandId: randomUUID(), expectedRevision: state.revision, actor: { host: "local", id: "task-ack" }, data: { id: relPath } });
  }
  const root = fs.realpathSync(dir);
  const requested = path.resolve(root, relPath);
  const lines = path.join(root, "lines");
  if (!inside(lines, requested)) throw new Error("拒絕核對：報告路徑必須在任務的 lines/ 內。");
  const file = fs.realpathSync(requested);
  if (!inside(lines, file) || !/^report.*\.md$/.test(path.basename(file)) || !fs.statSync(file).isFile()) throw new Error("拒絕核對：必須是任務 lines/ 內的報告檔案。");
  const key = path.relative(root, requested);
  const hash = hashOf(fs.readFileSync(file, "utf8"));
  writeState(root, "acked.json", { ...readState(root, "acked.json", {}), [key]: hash });
  return hash;
}

export function unacked(dir, reports = reportsOf(dir)) {
  if (fs.existsSync(path.join(dir, "task-state.json"))) return reports.filter(report => report.unread);
  const acked = readState(dir, "acked.json", {});
  return reports.filter((report) => acked[report.path] !== report.hash);
}

export function writeLiveState(dir, facts, now = Date.now()) {
  const old = readState(dir, "live-state.json", { lines: {} });
  const lines = Object.fromEntries(Object.entries(facts).map(([key, value]) => {
    const previous = old.lines[key];
    const { changedAt, ...priorFacts } = previous ?? {};
    return [key, { ...value, changedAt: previous && isDeepStrictEqual(priorFacts, value) ? changedAt : now }];
  }));
  const state = { observedAt: now, lines };
  writeState(dir, "live-state.json", state);
  return state;
}

export function freshness(dir, now = Date.now(), reports = reportsOf(dir)) {
  const observedAt = readState(dir, "live-state.json", { observedAt: null }).observedAt;
  const boardEditedAt = mtimeOf(path.join(dir, "board.md"));
  const observedAgoMs = observedAt == null ? null : now - observedAt;
  return { observedAt, observedAgoMs, boardEditedAt, boardAgoMs: boardEditedAt == null ? null : now - boardEditedAt, unacked: unacked(dir, reports).length, stale: observedAgoMs == null || observedAgoMs > 10 * 60 * 1000 };
}

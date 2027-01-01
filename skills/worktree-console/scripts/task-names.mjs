import fs from "node:fs";
import path from "node:path";
import { noteFolderCandidates, taskIdentity } from "./commander-scope.mjs";

// The one name table: the notes folder's names.md (the whole file is 代號 | 名稱 rows), with the README's 「## 名稱對照」 only
// filling codes names.md lacks. Names only change what is shown; nothing here decides state.
const HEADING = /^##\s*名稱對照/;
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

// Only id-shaped tokens are codes (an MR !42, #12, a key ABC-123, a ticket number 1201); a code cell often carries words
// too (「1410／1411 MR」), and those must not turn every 「MR」 into a name.
const ID = /(?<![A-Za-z0-9_\-!#])(![0-9]+|#[0-9]+|[A-Z][A-Z0-9]*-[0-9]+|[0-9]{4,5})(?![A-Za-z0-9_\-])/g;
// The shown name is the row's name up to its first note: 「管理端原型第三十四版（第二輪 worker …）」 shows 「管理端原型第三十四版」.
const shortName = (name) => name.split(/[（(；;]/)[0].trim() || name;

/**
 * `| 1201／!42 | API client／它的 MR |`: every id in the row gets the row's name (a part like 「它的 MR」 means nothing alone).
 * A README is read from its 「## 名稱對照」 heading to the next heading; `{ whole: true }` (names.md) reads every row of the file.
 */
export function parseNameTable(readme, { whole = false } = {}) {
  const names = new Map();
  const lines = String(readme ?? "").split(/\r?\n/);
  const start = whole ? -1 : lines.findIndex((line) => HEADING.test(line));
  if (start < 0 && !whole) return names;
  for (const line of lines.slice(start + 1)) {
    if (!whole && /^#/.test(line)) break;
    if (!line.trim().startsWith("|")) continue;
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim().replace(/^`|`$/g, ""));
    if (cells.length < 2 || !cells[1] || cells[0] === "代號") continue;
    const name = shortName(cells[1]);
    for (const match of cells[0].replace(/`/g, "").matchAll(ID)) if (!names.has(match[1])) names.set(match[1], name);
  }
  return names;
}

/** Notes folders whose README names `root` as their state; WORKTREE_CONSOLE_NOTES_CANDIDATES (path list) replaces the registry lookup. */
export function notesFoldersFor(root, env = process.env) {
  const listed = env.WORKTREE_CONSOLE_NOTES_CANDIDATES;
  const candidates = listed !== undefined ? listed.split(path.delimiter).filter(Boolean) : noteFolderCandidates(env);
  const state = real(root);
  return [...new Set(candidates.map(real).filter((folder) => folder && folder !== state && real(taskIdentity(folder, env)) === state))];
}

const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };

/** The name table for a task state folder; names.md wins over README rows; unreadable or missing files are empty, never an error. */
export function nameTableFor(root, env = process.env) {
  const names = new Map();
  let folders = [];
  try { folders = [root, ...notesFoldersFor(root, env)]; } catch { folders = [root]; }
  const tables = [];
  for (const folder of folders) {
    const list = readText(path.join(folder, "names.md"));
    if (list !== null) tables.push(parseNameTable(list, { whole: true }));
  }
  for (const folder of folders) {
    const readme = readText(path.join(folder, "README.md"));
    if (readme !== null) tables.push(parseNameTable(readme));
  }
  for (const table of tables) for (const [code, name] of table) if (!names.has(code)) names.set(code, name);
  return names;
}

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const EDGE = "A-Za-z0-9_\\-!#";
/** 「等 !42 合併」 → 「等 API client（!42）合併」; a code already written as 名稱（代號） stays as it is. */
export function expandCodes(text, names) {
  if (typeof text !== "string" || !names?.size) return text;
  const codes = [...names.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?<![${EDGE}])(${codes.map(escape).join("|")})(?![${EDGE}])`, "g");
  return text.replace(pattern, (code, _group, offset, whole) => {
    const name = names.get(code);
    return whole.slice(Math.max(0, offset - name.length - 1), offset).startsWith(name) ? code : `${name}（${code}）`;
  });
}

// The one rule that reads text: an MR or ticket id with no row in the name table gets a reminder, never a refusal.
const CODE = /(?<![A-Za-z0-9_\-!#])(![0-9]+|[A-Z][A-Z0-9]*-[0-9]+)(?![A-Za-z0-9_\-])/g;
export function unknownCodes(texts, names) {
  const found = new Set();
  for (const text of texts) if (typeof text === "string") for (const match of text.matchAll(CODE)) if (!names.has(match[1])) found.add(match[1]);
  return [...found];
}

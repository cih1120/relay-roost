import fs from "node:fs";
import path from "node:path";
import { taskPath, readTask, fail } from "./task-store.mjs";
import { validateTaskState } from "./task-schema.mjs";

// Outward actions (push, PR merge) are facts about the world, not task writes: the ledger lives beside live-state
// and settling only marks its own file, so an unrelated panel write can never look like a settled action.
const DIR = ".console/outward";
export const OUTWARD_ID = /^[0-9a-f]{12}$/;
const FILE = /^[0-9a-f]{12}\.json$/;
const COLLECTIONS = { item: "items", report: "reports", authorization: "authorizations" };

export function outwardDir(root, create = false) {
  const dir = taskPath(root, DIR, create);
  if (create) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Every readable ledger entry, oldest first; a damaged file is ignored rather than blocking the list. */
export function outwardEntries(root) {
  const dir = outwardDir(root);
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const entries = [];
  for (const entry of names) {
    if (!entry.isFile() || !FILE.test(entry.name)) continue;
    try { entries.push(JSON.parse(fs.readFileSync(path.join(dir, entry.name), "utf8"))); } catch {}
  }
  return entries.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export function recordOutward(root, entry) {
  if (!OUTWARD_ID.test(entry.id)) fail("INVALID_ID", "外部動作 id 必須是 12 位小寫十六進位");
  const file = path.join(outwardDir(root, true), `${entry.id}.json`);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(entry, null, 2));
  fs.renameSync(temp, file);
  return file;
}

function settle(root, values) {
  const id = values.id;
  if (typeof id !== "string" || !OUTWARD_ID.test(id)) fail("INVALID_COMMAND", "--id 必須是 12 位小寫十六進位的外部動作 id");
  const active = Object.entries(COLLECTIONS).filter(([key]) => values[key] !== undefined).map(([key]) => [key, values[key]]);
  if (active.length + (values.none !== undefined ? 1 : 0) !== 1) fail("INVALID_COMMAND", "必須指定 --item、--report、--authorization 其中一個，或 --none <原因>");
  const file = path.join(outwardDir(root), `${id}.json`);
  let entry;
  try { entry = JSON.parse(fs.readFileSync(file, "utf8")); } catch { fail("NOT_FOUND", `找不到外部動作：${id}`); }
  if (entry.settled != null) fail("ALREADY_SETTLED", `外部動作已結案：${id}`);
  let ref = null;
  let reason;
  if (active.length) {
    const [type, refId] = active[0];
    if (typeof refId !== "string" || !refId.trim()) fail("INVALID_COMMAND", `--${type} 必須是任務中的 id`);
    const state = readTask(root, validateTaskState);
    if (!state[COLLECTIONS[type]].some((row) => row.id === refId)) fail("NOT_FOUND", `任務中沒有 ${type}：${refId}`);
    ref = { type, id: refId };
  } else {
    if (typeof values.none !== "string" || !values.none.trim()) fail("INVALID_COMMAND", "--none 必須附上不指向任務項目的理由");
    reason = values.none;
  }
  const settled = { at: new Date().toISOString(), ref, ...(reason !== undefined ? { reason } : {}) };
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ ...entry, settled }, null, 2));
  fs.renameSync(temp, file);
  return { id, settled, action: { ...entry, settled } };
}

export const OUTWARD_COMMANDS = Object.freeze({
  async "outward list"({ root }) {
    const actions = outwardEntries(root).filter((entry) => entry.settled == null);
    console.log(JSON.stringify({ ok: true, actions }));
    return 0;
  },
  async "outward settle"({ root, values }) {
    console.log(JSON.stringify({ ok: true, ...settle(root, values) }));
    return 0;
  },
});

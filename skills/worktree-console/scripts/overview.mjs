import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { displayWidth } from "./display-width.mjs";
import { configText, userConfig } from "./user-config.mjs";

const STALE_AFTER_MS = 30 * 60_000;
const REFRESH_AFTER_MS = 10 * 60_000;
const RETRY_AFTER_MS = 3 * 60_000;
const CUTS = new Set(["：", "，", "（", "｜"]);
const KNOWN_VERDICTS = new Set(["ready", "wait", "review", "doing"]);
const PARKED_STATUSES = new Set(["waiting", "blocked", "parked"]);
const isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);

export function readEvidence(dir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, ".console", "item-evidence.json"), "utf8"));
    return Number.isFinite(data.at) && isRecord(data.items) ? data : null;
  } catch {
    return null;
  }
}

// The user's own checker (docs/configuration.md); the variable wins over config.json, an empty one switches the check off.
function evidenceTool(env) {
  const set = env.RELAY_ROOST_EVIDENCE_TOOL ?? env.WORKTREE_CONSOLE_EVIDENCE_TOOL;
  const file = set !== undefined ? set.trim() : configText(userConfig(env).evidenceTool);
  return file ? file.replace(/^~(?=\/)/, os.homedir()) : null;
}

// Starts a background check when the last one is old. A task without an evidence file never opted in, so nothing runs for it.
export function refreshEvidence(dir, { now = Date.now(), env = process.env } = {}) {
  const last = readEvidence(dir);
  const tool = last && now - last.at > REFRESH_AFTER_MS ? evidenceTool(env) : null;
  if (!tool) return false;
  const marker = path.join(dir, ".console", "item-evidence.attempt");
  try {
    const tried = fs.statSync(marker, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (now - tried < RETRY_AFTER_MS) return false;
    fs.writeFileSync(marker, String(now));
    spawn(tool, ["evidence", "--task", dir], { detached: true, stdio: "ignore", env }).on("error", () => {}).unref();
    return true;
  } catch {
    return false;
  }
}

const TAGS = /^(?:(?:\[[^\]]*\]|Draft:)\s*)+/;
export function shortName(title) {
  const trimmed = title.trim();
  const text = trimmed.replace(TAGS, "") || trimmed;
  const chars = [...text];
  const cutAt = chars.findIndex((char, index) => CUTS.has(char) && [...chars.slice(0, index).join("").trim()].length >= 4);
  return cutAt < 0 ? text : chars.slice(0, cutAt).join("").trim();
}

function sectionOf(status, verdict) {
  if (verdict === "ready") return "ready";
  if (PARKED_STATUSES.has(status) || (status === "queued" && (verdict === "wait" || verdict === "review"))) return "wait";
  return "doing";
}

// A title of up to two panel lines is drawn whole; a longer one from before the title rule keeps its first part.
const WHOLE_TITLE = 60;
const rowName = (title) => (displayWidth(title) <= WHOLE_TITLE ? title.trim().replace(TAGS, "") || title.trim() : shortName(title));

// Rows waiting for the same thing become one row named by what they wait for, and siblings with the same next step one row named
// by the first of them, at the first one's place. Either way the row lists every item's own title.
function mergeAlike(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const { parentId, waits, row } = entry;
    const key = waits ? JSON.stringify(["waits", waits, row.word]) : parentId && row.detail ? JSON.stringify([parentId, row.status, row.detail, row.word]) : entry;
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.values()].map((group) => {
    const [{ waits, row }] = group;
    if (group.length < 2) return row;
    return { ...row, under: undefined, name: rowName(waits || `${row.name} 等`), full: row.detail, detail: "", word: countWord(row.word, group.length), members: group.map((one) => one.row.full) };
  });
}

const countWord = (word, n) => [word, `${n} 項`].filter(Boolean).join(" · ");

// 「要看一眼｜對象｜原因」 reads as its subject: the section already says it is the owner's to act on. A question is shown whole, as its title or, when the title is only a topic, its text: cut at a comma it stops asking.
function askRow({ key, kind, name, wholeTitle, asks, under, members = [] }) {
  const [, subject, ...rest] = name.split("｜");
  const together = members.length > 1 ? members.length : 0;
  const detail = [...(kind === "glance" && together ? [] : rest), kind === "question" && members.length ? `等這題的 ${members.length} 項` : ""].filter(Boolean).join("｜");
  return { id: key, kind, status: kind === "accept" ? "review" : "waiting", name: asks ?? (subject ? (wholeTitle ? subject : rowName(subject)) : name), full: subject ?? name,
    word: together ? countWord("", together) : "", detail, checked: true, ...(under ? { under } : {}), ...(members.length ? { members } : {}) };
}

// Only looks share a row: each question and each acceptance is its own act. The shared row still names every subject.
function askRows(attention) {
  const groups = new Map();
  for (const row of attention.map(askRow)) {
    const key = row.kind === "glance" && !row.members ? `glance:${row.name}` : row.id;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((group) => {
    const [{ kind, ...row }] = group;
    if (group.length < 2) return row;
    return { ...row, under: undefined, full: row.name, word: countWord("", group.length), detail: [...new Set(group.map((one) => one.detail).filter(Boolean))].join("；"), members: group.map((one) => one.full) };
  });
}

// What the check read about an item; the checker's `basis` builds the same text. A changed item is unchecked until the next one.
const basisOf = (item) => [item.status, ...["title", "waitingOn", "nextAction"].map((field) => item[`${field}Full`] || item[field] || "")].join("\n");

// A merge into the target branch can put an open merge request in conflict; that one is work, whether or not the ledger lists it.
function conflictRows(conflicts) {
  return (Array.isArray(conflicts) ? conflicts : []).filter((mr) => Number.isInteger(mr?.iid) && typeof mr.title === "string").map((mr) => ({
    id: `conflict:${mr.iid}`, name: rowName(mr.title), status: "queued", word: `!${mr.iid} 要 rebase`, full: mr.title,
    detail: `跟新的 ${mr.target} 衝突`, checked: true,
  }));
}

// A passing CI needs no words; a failing one keeps them.
const NOTHING_TO_SAY = /^!\d+ CI 過$/;

const isActive = (row) => row.checked || row.status !== "queued";

// `listed` holds the ids of the items the attention rows already stand for.
export function overviewModel({ items, attention, listed = new Set(), evidence, now, say = (text) => text, groupOf = () => "" }) {
  if (!evidence) return null;
  const stale = now - evidence.at > STALE_AFTER_MS;
  const entries = { ready: [], doing: [], wait: [] };
  for (const item of items) {
    if (item.kind !== "leaf" || item.status === "done" || item.status === "cancelled") continue;
    if (listed.has(item.id)) continue;
    const known = stale ? undefined : evidence.items[item.id];
    const found = known?.basis === basisOf(item) ? known : undefined;
    const checked = KNOWN_VERDICTS.has(found?.verdict) && typeof found.word === "string" && found.word !== "";
    const full = say(item.titleFull ?? item.title ?? "");
    const waits = say(item.waitingOnFull ?? item.waitingOn ?? "").trim();
    entries[sectionOf(item.status, found?.verdict)].push({
      parentId: item.parentId, waits,
      row: {
        id: item.id, name: rowName(full), ...(groupOf(item) ? { under: groupOf(item) } : {}), status: item.status, word: checked && !NOTHING_TO_SAY.test(found.word) ? found.word : "", full,
        detail: waits || say(item.nextActionFull ?? item.nextAction ?? ""), checked,
      },
    });
  }
  const ready = mergeAlike(entries.ready);
  const rank = (row) => (row.status === "doing" ? 0 : isActive(row) ? 1 : 2);
  const doing = mergeAlike(entries.doing).sort((a, b) => rank(a) - rank(b));
  const wait = mergeAlike(entries.wait).sort((a, b) => Number(b.checked) - Number(a.checked));
  const you = askRows(attention);
  const counted = [...ready, ...doing, ...wait];
  return {
    checkedAt: evidence.at, stale, checked: counted.filter((row) => row.checked).length, total: counted.length,
    sections: [
      { key: "you", label: "要你出手", rows: you },
      { key: "ready", label: "可以動了", rows: [...(now - (evidence.conflictsAt ?? 0) > STALE_AFTER_MS ? [] : conflictRows(evidence.conflicts)), ...ready] },
      { key: "doing", label: "我這邊推進", rows: doing, lead: doing.filter(isActive).length },
      { key: "wait", label: "在等", rows: wait },
    ],
  };
}

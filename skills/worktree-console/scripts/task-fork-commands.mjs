import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { fail, commitTask, readTask } from "./task-store.mjs";
import { generateCoreViews } from "./task-core-generated.mjs";
import { sameIdentity } from "./task-claims.mjs";
import { applyTaskOperation, canonical, executeCoreCommand } from "./task-core-commands.mjs";
import { displayWidth, clipWidth, hasControl } from "./display-width.mjs";
import { datetime } from "./task-core-schema.mjs";
import { DISPLAY_LIMITS } from "./task-schema.mjs";
import { effectiveLineId } from "./task-fork-lines.mjs";
import { ownerName } from "./owner-name.mjs";
import { parseCoreTaskArgs } from "./task-core-cli.mjs";
import { activeRun } from "./task-runs.mjs";
import { cardRefusal } from "./question-card.mjs";

// Fork-only typed commands for the owner-facing records; the core command set stays untouched.
export const FORK_COMMANDS = Object.freeze(["run abort", "rename", "question ask", "question withdraw", "report withdraw", "authorization record", "authorization use", "authorization revoke", "line add", "line close", "line reopen", "item wait", "item park", "item resume", "item supersede"]);
// A question or a decision can concern several items; every other command takes one --item.
const MANY_ITEMS = new Set(["question ask", "decision record"]);
const ITEMS_FLAG_OPTIONS = Object.freeze({ item: { type: "string", multiple: true } });
export const flagOptionsOf = (operation) => (MANY_ITEMS.has(operation) ? { ...FORK_FLAG_OPTIONS, ...ITEMS_FLAG_OPTIONS } : FORK_FLAG_OPTIONS);
export function parseTaskArgs(args) {
  const parsed = parseCoreTaskArgs(args, FORK_FLAG_OPTIONS);
  const operation = parsed.positionals.join(" ");
  return MANY_ITEMS.has(operation) ? parseCoreTaskArgs(args, flagOptionsOf(operation)) : parsed;
}
export const FORK_FLAG_OPTIONS = Object.freeze({
  handoff: { type: "string" }, sequence: { type: "string", multiple: true },
  "over-quota": { type: "boolean" }, "source-ref": { type: "string" },
  notes: { type: "string" }, header: { type: "boolean" },
  label: { type: "string" }, executor: { type: "string" }, mode: { type: "string" }, recommend: { type: "string" }, text: { type: "string" },
  answer: { type: "string" }, at: { type: "string" }, expires: { type: "string" }, worktree: { type: "string" }, line: { type: "string" }, scope: { type: "string" },
  summary: { type: "string" }, settled: { type: "boolean" }, "new-item": { type: "boolean" }, "allow-duplicate": { type: "boolean" },
  confirm: { type: "boolean" }, void: { type: "boolean" }, authorization: { type: "string" }, option: { type: "string", multiple: true }, supersedes: { type: "string", multiple: true }, "no-line": { type: "boolean" },
  round: { type: "string" }, via: { type: "string" }, expect: { type: "string" },
  from: { type: "string", multiple: true }, into: { type: "string" }, merge: { type: "string", multiple: true }, move: { type: "string", multiple: true }, continues: { type: "string", multiple: true },
  on: { type: "string" }, until: { type: "string" }, "wait-on": { type: "string" }, decision: { type: "string" }, resume: { type: "boolean" }, yes: { type: "boolean" }, preview: { type: "boolean" }, "blocked-by": { type: "string", multiple: true }, "clear-blocked": { type: "boolean" },
  subject: { type: "string" }, situation: { type: "string" }, consequence: { type: "string", multiple: true }, "if-unanswered": { type: "string" }, menu: { type: "boolean" }, ids: { type: "boolean" }, since: { type: "string" },
  report: { type: "string" }, none: { type: "string" }, "no-work": { type: "string" }, group: { type: "boolean" }, "group-title": { type: "string" }, class: { type: "string" },
});
const FORK_ONLY = new Set([...FORK_COMMANDS.filter((name) => name !== "rename"), "run start", "run submit", "question answer", "decision record", "claim reconcile", "item regroup", "item close",
  "run launch", "status", "brief", "handoff-doc", "archive", "batch", "snapshot", "reconcile", "notes-sync", "outward list", "outward settle"]);
/** Commands that need the full fork state; a reduced state must be upgraded first. */
export const needsUpgrade = (operation, values = {}) => FORK_ONLY.has(operation) || (operation === "item add" && values["group-title"] !== undefined) || (operation === "item update" && (values.line !== undefined || values["no-line"] || values["blocked-by"] !== undefined || values["clear-blocked"]))
  || (operation === "item cancel" && values.into !== undefined) || (operation === "report ack" && values.settled !== undefined) || (operation === "report submit" && values.summary !== undefined)
  || (["report accept", "report reject"].includes(operation) && (values.round !== undefined || values.via !== undefined || values.authorization !== undefined));
export const upgradeMessage = (operation) => `「task ${operation}」需要完整 fork 狀態；此任務是 reduced 狀態，請先執行 console.mjs task-upgrade --dir <資料夾>（--check 只檢查）。`;

const text = (value, name) => { if (typeof value !== "string" || !value.trim()) fail("INVALID_COMMAND", `${name} 必須是非空字串`); return value; };
const keys = (value, allowed) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_COMMAND", "指令資料必須是物件");
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail("INVALID_COMMAND", `不支援欄位：${key}`);
};
const find = (state, collection, id) => {
  const row = state[collection].find((entry) => entry.id === id);
  if (!row) fail("NOT_FOUND", `找不到 ${collection}：${id}`);
  return row;
};
const add = (state, collection, row) => {
  if (state[collection].some((entry) => entry.id === row.id)) fail("DUPLICATE_ID", "ID 已存在");
  state[collection].push(row);
  return { id: row.id };
};
const identity = (value, fallback) => {
  if (value === undefined) return fallback;
  const at = value.indexOf(":");
  return at > 0 && at < value.length - 1 ? { host: value.slice(0, at), id: value.slice(at + 1) } : { host: "local", id: text(value, "executor") };
};
/** --at: when a past decision was made; default now, never in the future. */
export function recordedAt(at, now) {
  if (at === undefined) return now;
  if (!datetime(at)) fail("INVALID_COMMAND", "--at 必須是含時區的有效 ISO 時間");
  const ms = Date.parse(at);
  if (ms > Date.parse(now)) fail("INVALID_COMMAND", "--at 不可是未來時間");
  return new Date(ms).toISOString();
}
const CLI_ACTOR = { host: "local", id: "task-cli" };
// The observation goes in --summary; outcome only says whether the criteria were met.
export const OUTCOMES = Object.freeze(["success", "partial", "failed"]);
export function checkOutcome(outcome) {
  if (!OUTCOMES.includes(outcome)) fail("INVALID_OUTCOME", `--outcome 只接受 ${OUTCOMES.join("|")}；觀察到的結果寫在 --summary <≤22 格>`);
}
const COMMANDER_REVIEWER = "總指揮";
// The owner is stored under the configured name.
/** The canonical reviewer for a known role name, null for anything else. */
export function reviewerRole(value) {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (key === "commander" || key === COMMANDER_REVIEWER) return COMMANDER_REVIEWER;
  const owner = ownerName();
  return key === "owner" || key === owner.toLowerCase() ? owner : null;
}
export function reviewOf(review) {
  if (review === undefined) return review;
  const reviewer = reviewerRole(review?.reviewer);
  if (!reviewer) fail("UNKNOWN_REVIEWER", `--reviewer 只接受 commander（總指揮）或 owner（${ownerName()}）`);
  return { ...review, reviewer };
}
const review = (v) => (v.reviewer ? { review: { reviewer: v.reviewer, revisitAt: v.revisit ?? new Date(Date.now() + 86400000).toISOString(), nextAction: v.next ?? "核對完成證據" } } : {});

const sameTitle = (a, b) => typeof a === "string" && typeof b === "string" && a.normalize("NFC").trim() === b.normalize("NFC").trim();
/** A resent add (after a width refusal or a lost reply) must not leave a second open copy. */
export function checkDuplicateTitle(state, row) {
  const twin = state.items.find((item) => (item.parentId ?? null) === (row.parentId ?? null) && !["done", "cancelled"].includes(item.status) && sameTitle(item.title, row.title));
  if (twin) fail("DUPLICATE_TITLE", `同一層已有未完成的同名項目「${twin.title}」（${twin.id}）；要沿用就用這個 id，確定要再加一項請加 --allow-duplicate`);
}
const needNext = (v, command) => {
  if (v.next === undefined) fail("NEXT_REQUIRED", `小項須附下一步：task ${command} --title ${v.title ?? "<名稱>"} --criterion <完成條件> --next <動詞＋對象，≤26 格>`);
};
// A group is asked for by name (--group); an add that forgot --criterion used to leave an empty group nobody closes.
// A group is named for the thing (a ticket, a page, a line), never for when or to which commander it was handed out
// (「3/14 v12 交辦」 and the like say nothing about the work).
// Product versions such as v0.7.0 or v2 are names and pass; a commander generation (v12), a date, or 交辦／新要求 do not.
// A commander generation has two or more digits (v12); v2／v3 are product majors. A date is month-day with a two-digit day.
const DATED_GROUP = /(?<![\w.])v\d{2,}(?![\w.])|(?<!\d)\d{4}-\d{1,2}-\d{1,2}(?!\d)|(?<![\w.])(?:1[0-2]|0?[1-9])[-/](?:[0-2]\d|3[01])(?![\w.])|交辦|新要求|出門前/i;
export function checkGroupTitle(title, command) {
  const found = typeof title === "string" ? DATED_GROUP.exec(title)?.[0] : null;
  if (found) fail("GROUP_TITLE_DATED", `大項名稱「${title}」有「${found}」：大項用事情命名（票名、畫面、工作線），哪天交辦、第幾任總指揮寫在小項的 --source。改名後重送：task ${command} --group-title <事情名稱> …`);
}
export function checkItemShape(v, command) {
  if (v.group) checkGroupTitle(v.title, command);
  if (v["group-title"] !== undefined) checkGroupTitle(v["group-title"], command);
  if (v.group && v.criterion) fail("INVALID_COMMAND", "--group 建的是大項，不帶 --criterion；要大項加第一個小項用 --group-title <大項名稱>");
  if (v.group && v["group-title"] !== undefined) fail("INVALID_COMMAND", "--group 與 --group-title 擇一");
  if (!v.criterion && !v.group) fail("CRITERION_REQUIRED", `小項要 --criterion <完成條件>；開大項用 --group-title <大項名稱> 與第一個小項一起建立：task ${command} --group-title <大項> --title <小項> --criterion <完成條件> --next <下一步>（只建空大項才用 --group）`);
  if (v["group-title"] !== undefined && v.parent !== undefined) fail("INVALID_COMMAND", "--group-title 與 --parent 不可同時使用：大項只在根層");
}
// Every leaf lives under a group: the task model refuses a root leaf, so no wording rule is needed to keep the panel sorted.
export const UNGROUPED_TITLE = "未分組";
const openGroups = (state) => state.items.filter((item) => item.kind === "group" && item.parentId === undefined && !["done", "cancelled"].includes(item.status));
export function groupRequired(state, command, { reduced = false } = {}) {
  const groups = openGroups(state);
  const list = groups.slice(0, 8).map((item) => `  ${item.id}  ${item.title}`);
  fail("GROUP_REQUIRED", ["小項一定要掛在大項底下，這次沒有寫入。",
    command === "item move" ? "移動小項要帶 --parent <大項 id>；在同一個大項裡排序也要帶它的 --parent。"
      : reduced ? `掛到既有大項：task ${command} --parent <大項 id> …；還沒有大項就先 task item add --group --title <大項>，或 task-upgrade 後用 --group-title。`
      : `掛到既有大項：task ${command} --parent <大項 id> …；開新大項：task ${command} --group-title <大項> --title <小項> --criterion <完成條件> --next <下一步>`,
    ...(list.length ? ["未結案的大項：", ...list, ...(groups.length > 8 ? [`  還有 ${groups.length - 8} 個`] : [])] : ["目前沒有未結案的大項。"])].join("\n"));
}
function requireGroup(v, state, command) {
  if (!v.group && v.parent === undefined && v["group-title"] === undefined) groupRequired(state, command);
}
/** The group a leaf created by an answer goes into: its question's item's group, else the one 未分組 group. */
export function answerGroup(state, question) {
  for (const id of question?.affectedItemIds ?? []) {
    const item = state.items.find((entry) => entry.id === id);
    if (item?.kind === "group" && !["done", "cancelled"].includes(item.status)) return { id: item.id };
    const parent = item?.parentId && state.items.find((entry) => entry.id === item.parentId);
    if (parent && !["done", "cancelled"].includes(parent.status)) return { id: parent.id };
  }
  const bucket = openGroups(state).find((item) => item.title === UNGROUPED_TITLE);
  return bucket ? { id: bucket.id } : { title: UNGROUPED_TITLE };
}
/**
 * One-time migration of open root leaves: each goes under its line's group, else 未分組. Fields only (the line), never the title.
 * Same-titled open root groups are reused. Done and cancelled items are never touched.
 */
export function regroupPlan(state) {
  const groups = openGroups(state);
  const moves = [];
  for (const item of [...state.items].sort((a, b) => a.order - b.order)) {
    if (item.kind !== "leaf" || item.parentId !== undefined || ["done", "cancelled"].includes(item.status)) continue;
    const line = item.lineId && state.lines?.find((entry) => entry.id === item.lineId);
    const title = item.titleFull ?? item.title;
    const [source, group] = line ? ["line", line.labelFull ?? line.label] : ["none", UNGROUPED_TITLE];
    moves.push({ id: item.id, from: title, title, group, source, groupId: groups.find((entry) => (entry.titleFull ?? entry.title) === group)?.id ?? null });
  }
  return moves;
}

export function validateSupersedeSources(state, from, into) {
  if (!Array.isArray(from) || !from.length) fail("INVALID_COMMAND", "至少要一個 --from <舊大項>");
  for (const id of new Set(from)) {
    const group = state.items.find((item) => item.id === id);
    if (!group || group.kind !== "group" || group.parentId !== undefined || ["done", "cancelled"].includes(group.status) || group.id === into) fail("INVALID_COMMAND", `--from ${id} 必須是不同於 --into 的未結案根大項`);
  }
}
export function supersedePlan(state, { from, into, merge = [], move = [] }) {
  validateSupersedeSources(state, from, into);
  if (!Array.isArray(merge) || !Array.isArray(move)) fail("INVALID_COMMAND", "--merge 與 --move 必須使用可重複的項目 ID 選項");
  const destination = state.items.find((item) => item.id === into);
  if (!destination || destination.kind !== "group" || destination.parentId !== undefined || ["done", "cancelled"].includes(destination.status)) fail("INVALID_COMMAND", "--into 必須是未結案的大項");
  const sources = [...new Set(from)];
  const overrides = new Map();
  for (const [verdict, ids] of [["merge", merge], ["move", move]]) for (const id of ids) {
    if (overrides.has(id)) fail("INVALID_COMMAND", `小項 ${id} 不可同時指定 --merge 與 --move`);
    overrides.set(id, verdict);
  }
  const rows = [];
  for (const id of sources) {
    const group = state.items.find((item) => item.id === id);
    const leaves = state.items.filter((item) => item.kind === "leaf" && item.parentId === id && !["done", "cancelled"].includes(item.status));
    for (const item of leaves) {
      // Fields only: a leaf merges when it is in review on a report still pending; a live run or anything else moves.
      const running = (state.runs ?? []).some((run) => run.itemId === item.id && activeRun(run));
      const pending = item.status === "review" && (state.reports ?? []).some((report) => report.id === item.review?.reportId && report.acceptance?.status === "pending");
      const automatic = !running && pending ? "merge" : "move";
      if (running && overrides.get(item.id) === "merge") fail("RUN_ACTIVE", `小項 ${item.id} 有在跑的外派，不能併入；外派交件或中止後再併`);
      const verdict = overrides.get(item.id) ?? automatic;
      rows.push({ id: item.id, title: item.titleFull ?? item.title, groupId: id, groupTitle: group.titleFull ?? group.title, verdict,
        why: overrides.has(item.id) ? `手動指定：${verdict === "merge" ? "併入" : "搬過去"}` : running ? "有執行中的外派" : pending ? "待驗收報告未決" : `狀態 ${item.status}，沒有待驗收報告` });
    }
  }
  for (const id of overrides.keys()) if (!rows.some((row) => row.id === id)) fail("INVALID_COMMAND", `--merge／--move ${id} 必須是 --from 大項底下的未完成小項`);
  return { destination, sources, rows };
}
// Merges are written by hand far more often than through `item supersede`, and their conditions then live only in a next step
// that the next run or the acceptance overwrites. These two find such a text; they only remind, they decide nothing.
const MERGE_WORDS = /併[入進]/;
export const saysMerged = (value) => typeof value === "string" && MERGE_WORDS.test(value);
/**
 * Copies the completion criteria of a merged leaf into the leaf that takes its work over, each naming where it came from.
 * specRevision stays: raising it would turn the target's run in flight into history when it hands in.
 */
export function moveCriteria(source, target) {
  if (target?.kind !== "leaf") fail("MERGE_TARGET", "--into 必須是接手這件事的小項（大項沒有完成條件）");
  if (target.id === source.id) fail("MERGE_TARGET", "--into 不可是自己");
  const name = target.titleFull ?? target.title;
  if (["done", "cancelled"].includes(target.status)) fail("MERGE_TARGET", `「${name}」已${target.status === "done" ? "完成" : "取消"}，不能接手；先 task item reopen --id ${target.id} --reason <理由>，或換一個未結的小項`);
  if (target.status === "review") fail("MERGE_TARGET", `「${name}」已交件等驗收，那份報告沒有涵蓋併進來的條件，一驗收就會漏掉；換一個還沒交件的小項，或先 task item reopen --id ${target.id} --reason <併入新的條件>`);
  const key = (entry) => JSON.stringify([entry.criterion, entry.target, entry.verifier]);
  const held = new Set(target.completionPolicy.map(key));
  const added = (source.completionPolicy ?? []).filter((entry) => !held.has(key(entry)));
  target.completionPolicy.push(...added.map((entry) => ({ ...entry, mergedFrom: entry.mergedFrom ?? { id: source.id, title: source.titleFull ?? source.title } })));
  return added.length;
}
const itemData = (v, state) => ({
  kind: v.criterion ? "leaf" : "group", title: v.title, nextAction: v.next ?? "依完成條件執行", sourceRef: v.source ?? "README.md",
  order: v.order === undefined ? Math.max(-1, ...state.items.filter((item) => item.parentId === v.parent).map((item) => item.order)) + 1 : Number(v.order),
  ...(v.parent ? { parentId: v.parent } : {}),
  ...(v["group-title"] !== undefined ? { group: v["group-title"] } : {}),
  ...(v.criterion ? { completionPolicy: [{ criterion: v.criterion, target: v.target ?? v.criterion, evidenceType: v["evidence-type"] ?? "report", verifier: v.verifier ?? "human" }] } : {}),
  ...(v["allow-duplicate"] ? { allowDuplicate: true } : {}),
});

// What the answer changes goes into the same transaction, so an answer never lands without the item move it implies.
function answerOperations(v) {
  const operations = [];
  const itemOps = [v.resume && "resume", v["wait-on"] !== undefined && "wait", v.next !== undefined && !v.resume && v["wait-on"] === undefined && "next"].filter(Boolean);
  if ((itemOps.length || v.next !== undefined) && !v.item) fail("INVALID_COMMAND", "--next／--resume／--wait-on 要搭配 --item <項目 id>");
  if (v.resume && v["wait-on"] !== undefined) fail("INVALID_COMMAND", "--resume 與 --wait-on 不可同時使用");
  if (itemOps.includes("resume")) operations.push({ command: "item resume", data: { id: v.item, ...(v.next !== undefined ? { next: v.next } : {}) } });
  if (itemOps.includes("wait")) operations.push({ command: "item wait", data: { id: v.item, on: v["wait-on"], ...(v.next !== undefined ? { next: v.next } : {}) } });
  if (itemOps.includes("next")) operations.push({ command: "item update", data: { id: v.item, changes: { nextAction: v.next } } });
  if (v.decision !== undefined) operations.push({ command: "decision record", data: { text: v.decision, sourceRef: `question:${v.id}`, ...(v.item ? { affectedItemIds: [v.item] } : {}), ...(v["no-work"] !== undefined ? { noWork: v["no-work"] } : {}) } });
  else if (v["no-work"] !== undefined) fail("INVALID_COMMAND", "--no-work 是決定的附註，要搭配 --decision <決定>");
  return operations.length ? { operations } : {};
}

/** Flag shortcuts: returns { operation?, data, actor? } for the commands that have flags, null for everything else. */
export function forkFlagEnvelope(operation, v, state) {
  const one = (name) => (v[name] === undefined ? {} : { [name]: v[name] });
  switch (operation) {
    case "item add":
      checkItemShape(v, "item add");
      if (v.criterion) needNext(v, "item add");
      requireGroup(v, state, "item add");
      if (v.continues?.length && v["group-title"] === undefined) fail("INVALID_COMMAND", "--continues 必須搭配 --group-title");
      return { data: { ...(v.id ? { id: v.id } : {}), ...itemData(v, state), ...(v.continues ? { continues: v.continues } : {}) } };
    case "run start": {
      const data = { itemId: v.item, executor: identity(v.executor, CLI_ACTOR), mode: v.mode ?? "independent" };
      if (v.continues?.length && !v["new-item"]) fail("INVALID_COMMAND", "run start --continues 必須搭配 --new-item --group-title");
      if (v["new-item"]) {
        if (v.item !== undefined) fail("INVALID_COMMAND", "--new-item 與 --item 不可同時使用");
        if (!v.criterion) fail("INVALID_COMMAND", "--new-item 須附 --title 與 --criterion");
        checkItemShape(v, "run start --new-item");
        needNext(v, "run start --new-item");
        requireGroup(v, state, "run start --new-item");
        delete data.itemId;
        if (v.continues?.length && v["group-title"] === undefined) fail("INVALID_COMMAND", "--continues 必須搭配 --group-title");
        data.newItem = { ...itemData(v, state), ...(v.continues ? { continues: v.continues } : {}) };
      }
      if (v.id) data.id = v.id;
      if (v.label !== undefined) data.label = v.label;
      if (v.next !== undefined) data.next = v.next;
      return { data };
    }
    case "run submit": {
      const run = state.runs?.find((entry) => entry.id === v.id);
      const data = { id: v.id, outcome: v.outcome ?? "success", ...one("summary"), evidence: v.evidence ? [v.evidence] : [], ...review(v) };
      return { data, actor: v.executor !== undefined ? identity(v.executor) : (run && sameIdentity(run.executor, CLI_ACTOR) ? run.executor : CLI_ACTOR) };
    }
    case "report submit":
      return { data: { ...(v.id ? { id: v.id } : {}), itemId: v.item, outcome: v.outcome ?? "success", ...one("summary"), evidence: v.evidence ? [v.evidence] : [],
        ...(v.attempt ? { attemptId: v.attempt } : {}), ...(v["spec-revision"] ? { specRevision: Number(v["spec-revision"]) } : {}), ...review(v) } };
    case "report ack": return v.settled ? { data: { settled: true, ...(v.id ? { id: v.id } : {}) } } : null;
    case "report accept":
    case "report reject":
      if (v.round === undefined && v.via === undefined && v.authorization === undefined) return null;
      if (v.round !== undefined && (operation === "report reject" || v.id !== undefined)) fail("INVALID_COMMAND", "--round 只搭配 report accept，且不與 --id 同用");
      if (v.expect !== undefined && v.round === undefined) fail("INVALID_COMMAND", "--expect 只搭配 --round");
      return { data: { ...(v.id !== undefined ? { id: v.id } : {}), ...(v.round !== undefined ? { round: v.round } : {}), ...(v.expect !== undefined ? { expect: v.expect.split(",").filter(Boolean) } : {}), by: v.by, ...(v.reason !== undefined ? { reason: v.reason } : {}), ...(v.via !== undefined ? { via: v.via } : {}), ...(v.authorization !== undefined ? { authorization: v.authorization } : {}) } };
    case "item cancel": return v.into === undefined ? null : { data: { id: v.id, into: v.into, ...one("reason") } };
    case "item close": return { data: { id: v.id, evidence: v.evidence, ...(v.summary !== undefined ? { summary: v.summary } : {}) } };
    case "claim reconcile":
      if (!v.confirm === !v.void) fail("INVALID_COMMAND", "用法：task claim reconcile --id <claim> (--confirm --evidence <接手 transcript> | --void --authorization <授權 id> --reason <理由> | --void 結清無人接手的工作線交棒)");
      return { data: v.confirm ? { id: v.id, action: "confirm", ...(v.evidence !== undefined ? { evidence: path.resolve(v.evidence) } : {}) }
        : { id: v.id, action: "void", ...one("reason"), ...(v.authorization !== undefined ? { authorizationId: v.authorization } : {}) } };
    case "run abort": return { data: { id: v.id, reason: v.reason } };
    case "item regroup": return { data: {} };
    case "item supersede": return { data: { from: v.from ?? [], into: v.into, merge: v.merge ?? [], move: v.move ?? [] } };
    case "rename": return { data: { title: v.title } };
    case "question ask": return { data: { text: v.text, options: v.option ?? [], ...(v.recommend !== undefined ? { recommendation: v.recommend } : {}), ...(v.source !== undefined ? { sourceRef: v.source } : {}), ...(v.item ? { affectedItemIds: [...new Set([v.item].flat())] } : {}), ...(v.id ? { id: v.id } : {}),
      ...(v.subject !== undefined ? { subject: v.subject } : {}), ...(v.situation !== undefined ? { situation: v.situation } : {}), ...(v.consequence !== undefined ? { consequences: v.consequence } : {}),
      ...(v["if-unanswered"] !== undefined ? { ifUnanswered: v["if-unanswered"] } : {}), ...(v.menu ? { via: "menu" } : {}) } };
    case "question answer": return { data: { id: v.id, answer: v.answer, ...answerOperations(v) } };
    case "question withdraw": return { data: { id: v.id, reason: v.reason } };
    case "report withdraw": return { data: { id: v.id, reason: v.reason } };
    case "decision record": return { data: { ...(v.sequence ? { sequence: v.sequence } : {}), ...(v.at !== undefined ? { at: v.at } : {}), text: v.text, sourceRef: v.source, ...(v.supersedes ? { supersedes: v.supersedes } : {}), ...(v.item ? { affectedItemIds: [...new Set([v.item].flat())] } : {}), ...(v["no-work"] !== undefined ? { noWork: v["no-work"] } : {}), ...(v.id ? { id: v.id } : {}) } };
    case "authorization record": return { data: { ...(v.at !== undefined ? { at: v.at } : {}), text: v.text, sourceRef: v.source, ...one("scope"), ...(v.expires !== undefined ? { expiresAt: v.expires } : {}), ...(v.id ? { id: v.id } : {}) } };
    case "authorization use": return { data: { id: v.id } };
    case "authorization revoke": return { data: { id: v.id, ...(v.reason !== undefined ? { reason: v.reason } : {}) } };
    case "line add": return { data: { label: v.label, ...(v.worktree !== undefined ? { worktree: v.worktree } : {}), ...(v.id ? { id: v.id } : {}) } };
    case "item update": {
      const lined = v.line !== undefined || v["no-line"];
      const blocked = v["blocked-by"] !== undefined || v["clear-blocked"];
      if (!lined && !blocked) return null;
      if (v.line !== undefined && v["no-line"]) fail("INVALID_COMMAND", "--line 與 --no-line 不可同時使用");
      if (v["blocked-by"] !== undefined && v["clear-blocked"]) fail("INVALID_COMMAND", "--blocked-by 與 --clear-blocked 不可同時使用");
      return { data: { id: v.id, changes: { ...(v.title ? { title: v.title } : {}), ...(v.next ? { nextAction: v.next } : {}),
        ...(lined ? { lineId: v["no-line"] ? null : v.line } : {}), ...(blocked ? { blockedBy: v["clear-blocked"] ? [] : v["blocked-by"] } : {}) } } };
    }
    case "item wait": return { data: { id: v.id, on: v.on, ...one("until"), ...one("next") } };
    case "item park": return { data: { id: v.id, reason: v.reason, ...one("until"), ...one("next") } };
    case "item resume": return { data: { id: v.id, ...one("next") } };
    case "line close": return { data: { id: v.id } };
    case "line reopen": return { data: { id: v.id } };
    default: return null;
  }
}

/** Item <-> line binding; lineId null unbinds. Other changes go through the core update. */
export function bindItemLine(root, state, data, now) {
  keys(data, ["id", "changes"]);
  const { lineId, ...rest } = data.changes;
  const item = find(state, "items", data.id);
  if (["done", "cancelled"].includes(item.status)) fail("REOPEN_REQUIRED", "已完成或取消項目須先重開");
  if (lineId !== null) find(state, "lines", text(lineId, "lineId"));
  if (Object.keys(rest).length) applyTaskOperation(root, state, "item update", { id: data.id, changes: rest }, now);
  item.lineId = lineId;
  return { id: item.id, lineId: lineId ?? null };
}

export function abortRun(state, data, now) {
  keys(data, ["id", "reason"]);
  const run = find(state, "runs", data.id);
  if (!["running", "unknown", "interrupted"].includes(run.status)) fail("RUN_FINISHED", "run 已結束，不可中止");
  const reason = text(data.reason, "reason");
  const item = find(state, "items", run.itemId);
  run.status = "aborted"; run.endedAt = now; run.abortReason = reason;
  delete run.nextAction; delete run.pendingNotice;
  // Only an item still waiting on this very attempt goes back; anything the owner moved on stays as it is.
  if (item.status === "doing" && item.attemptId === run.attemptId) {
    item.status = run.previousStatus ?? "queued";
    item.nextAction = run.previousNextAction ?? "依完成條件執行";
  }
  return { id: run.id, itemId: item.id, status: run.status, itemStatus: item.status };
}

const PAUSED = ["waiting", "parked"];
/** Waiting and parking remember where the item was, so resume puts it back instead of guessing. */
function pauseItem(state, data, now, status) {
  const item = find(state, "items", text(data.id, "id"));
  if (item.kind !== "leaf") fail("ITEM_KIND", "只有小項可等待或停泊；group 的狀態由子項推算");
  if (["done", "cancelled"].includes(item.status)) fail("ITEM_FINISHED", "已完成或取消的項目不可等待或停泊，先重開");
  if (item.status === "review") fail("ITEM_REVIEW", "項目正在待驗收，由驗收者 accept 或 reject，不改成等待");
  if (state.runs.some((run) => run.itemId === item.id && ["running", "unknown", "interrupted"].includes(run.status))) fail("RUN_ACTIVE", "此項目有未收回 run，run 交付或中止後再改等待／停泊");
  if (item.paused?.attemptId !== item.attemptId) {
    item.paused = { previousStatus: PAUSED.includes(item.status) ? "queued" : item.status, previousNextAction: item.nextAction, attemptId: item.attemptId };
  }
  if (data.until !== undefined) {
    if (!datetime(data.until) || Date.parse(data.until) <= Date.parse(now)) fail("INVALID_COMMAND", "--until 必須是未來、含時區的 ISO 時間");
    item.revisitAt = data.until;
    item.paused.until = data.until;
  }
  item.status = status;
  return item;
}
function waitItem(state, data, now) {
  keys(data, ["id", "on", "until", "next"]);
  const on = text(data.on, "on");
  const item = pauseItem(state, data, now, "waiting");
  delete item.parkedReason;
  putDisplay(item, "waitingOn", on, DISPLAY_LIMITS.waitingOn);
  putDisplay(item, "nextAction", data.next === undefined ? `等 ${on}` : text(data.next, "next"), DISPLAY_LIMITS.nextAction);
  return { id: item.id, status: item.status };
}
function parkItem(state, data, now) {
  keys(data, ["id", "reason", "until", "next"]);
  const reason = text(data.reason, "reason");
  const item = pauseItem(state, data, now, "parked");
  delete item.waitingOn; delete item.waitingOnFull;
  item.parkedReason = reason;
  putDisplay(item, "nextAction", data.next === undefined ? `停泊：${reason}` : text(data.next, "next"), DISPLAY_LIMITS.nextAction);
  return { id: item.id, status: item.status };
}
function resumeItem(state, data) {
  keys(data, ["id", "next"]);
  const item = find(state, "items", text(data.id, "id"));
  if (!PAUSED.includes(item.status)) fail("NOT_PAUSED", `項目目前是 ${item.status}，不是等待或停泊`);
  const paused = item.paused?.attemptId === item.attemptId ? item.paused : null;
  item.status = paused?.previousStatus ?? "queued";
  putDisplay(item, "nextAction", data.next === undefined ? paused?.previousNextAction ?? "依完成條件執行" : text(data.next, "next"), DISPLAY_LIMITS.nextAction);
  // Only the reminder this pause set goes; a revisitAt from a review or a later update stays. Pauses saved
  // before `until` held the timestamp recorded `true`.
  if (paused?.until === true || (paused?.until && item.revisitAt === paused.until)) delete item.revisitAt;
  for (const key of ["waitingOn", "waitingOnFull", "parkedReason", "paused"]) delete item[key];
  return { id: item.id, status: item.status };
}
/** What keeps a line open: unfinished leaves, reports still waiting for acceptance and runs not yet collected. */
export function lineBlockers(state, lineId) {
  const leaves = state.items.filter((item) => item.kind === "leaf" && effectiveLineId(state, item) === lineId);
  const ids = new Set(leaves.map((item) => item.id));
  return [
    ...leaves.filter((item) => !["done", "cancelled"].includes(item.status)).map((item) => `未完成：${item.title}（${item.status}，${item.id}）`),
    ...state.reports.filter((report) => ids.has(report.itemId) && !report.history && report.acceptance?.status === "pending")
      .map((report) => `待驗收報告：${leaves.find((item) => item.id === report.itemId).title}（${report.id}）`),
    ...state.runs.filter((run) => ids.has(run.itemId) && ["running", "unknown", "interrupted"].includes(run.status))
      .map((run) => `未收回 run：${leaves.find((item) => item.id === run.itemId).title}（${run.id}）`),
  ];
}

export function forkOperation(root, state, command, data, now) {
  switch (command) {
    case "item wait": return waitItem(state, data, now);
    case "item park": return parkItem(state, data, now);
    case "item resume": return resumeItem(state, data);
    case "line close": {
      keys(data, ["id"]);
      const line = find(state, "lines", text(data.id, "id"));
      if (line.status === "closed") return { id: line.id, status: "closed" };
      const blockers = lineBlockers(state, line.id);
      if (blockers.length) fail("LINE_OPEN", `工作線「${line.label}」還不能關：${blockers.join("；")}`);
      line.status = "closed"; line.closedAt = now;
      return { id: line.id, status: line.status };
    }
    case "line reopen": {
      keys(data, ["id"]);
      const line = find(state, "lines", text(data.id, "id"));
      delete line.status; delete line.closedAt;
      return { id: line.id };
    }
    case "run abort": return abortRun(state, data, now);
    case "rename": {
      keys(data, ["title"]);
      state.title = text(data.title, "title");
      return { title: state.title };
    }
    case "question ask": return askQuestion(state, data);
    // A question nobody needs answered any more leaves 待決 with its reason; it is never counted as the owner's answer.
    case "question withdraw": {
      keys(data, ["id", "reason"]);
      const question = find(state, "questions", text(data.id, "id"));
      if (question.status !== "open") fail("QUESTION_CLOSED", `問題 ${question.id} 已${question.status === "answered" ? "回答" : "撤回"}`);
      question.status = "withdrawn"; question.withdrawnReason = text(data.reason, "reason"); question.withdrawnAt = now;
      return { id: question.id, status: question.status };
    }
    // The owner is being asked to verify a version that newer work is already replacing; it leaves their queue until the new one arrives.
    case "report withdraw": {
      keys(data, ["id", "reason"]);
      const report = find(state, "reports", text(data.id, "id"));
      const item = find(state, "items", report.itemId);
      const reason = text(data.reason, "reason");
      if (report.history || report.acceptance?.status !== "pending" || item.status !== "review" || item.review?.reportId !== report.id) fail("NOT_REVIEW", "報告不是目前待驗收交付");
      const copied = item.review?.revisitAt;
      report.acceptance = { status: "withdrawn", by: "總指揮", at: now, reason };
      report.history = true;
      report.ack = true;
      item.status = "doing";
      item.nextAction = "新版完成後再交驗收";
      delete item.review;
      if (copied !== undefined && item.revisitAt === copied) delete item.revisitAt;
      return { id: report.id };
    }
    case "authorization record": {
      keys(data, ["id", "text", "sourceRef", "scope", "expiresAt", "supersedes", "affectedItemIds", "at"]);
      return add(state, "authorizations", { id: data.id ?? randomUUID(), text: text(data.text, "text"), sourceRef: text(data.sourceRef, "sourceRef"), scope: data.scope ?? "task", status: "active",
        decidedAt: recordedAt(data.at, now), supersedes: data.supersedes ?? [], affectedItemIds: data.affectedItemIds ?? [], ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}) });
    }
    case "authorization use":
    case "authorization revoke": {
      keys(data, ["id", "reason"]);
      const auth = find(state, "authorizations", data.id);
      const status = auth.status ?? "active";
      if (status !== "active") fail("AUTH_CLOSED", `授權已${status === "used" ? "使用" : "撤銷"}`);
      if (command === "authorization use" && auth.expiresAt && Date.parse(auth.expiresAt) <= Date.parse(now)) fail("AUTH_EXPIRED", "授權已過期");
      auth.status = command === "authorization use" ? "used" : "revoked"; auth.closedAt = now;
      if (data.reason !== undefined) auth.closedReason = text(data.reason, "reason");
      return { id: auth.id, status: auth.status };
    }
    case "line add": {
      keys(data, ["id", "label", "worktree", "ownerRole"]);
      return add(state, "lines", { id: data.id ?? randomUUID(), label: text(data.label, "label"), ...(data.worktree !== undefined ? { worktree: data.worktree } : {}), ...(data.ownerRole !== undefined ? { ownerRole: data.ownerRole } : {}) });
    }
    default: return fail("UNKNOWN_COMMAND", "不支援的 task 指令");
  }
}

// Panel rows have fixed widths: a longer (or multi-line) value is stored clipped, its full wording kept beside it as `<field>Full`.
export function fitDisplay(value, max) {
  if (typeof value !== "string" || (displayWidth(value) <= max && !hasControl(value))) return { shown: value };
  return { shown: clipWidth(value, max), full: value };
}
const FULL_FIELDS = { items: [["title", DISPLAY_LIMITS.title], ["nextAction", DISPLAY_LIMITS.nextAction], ["waitingOn", DISPLAY_LIMITS.waitingOn]], lines: [["label", DISPLAY_LIMITS.label]], runs: [["label", DISPLAY_LIMITS.label]], reports: [["summary", DISPLAY_LIMITS.summary]] };
/** Sets `row[field]` to the panel copy of `value` and keeps the full wording only when it was cut. */
export function putDisplay(row, field, value, max) {
  const { shown, full } = fitDisplay(value, max);
  row[field] = shown;
  if (full === undefined) delete row[`${field}Full`];
  else row[`${field}Full`] = full;
}
/** A full copy whose clipped form no longer matches the field was replaced by a later write and is dropped. */
export function pruneFullText(state) {
  for (const [collection, fields] of Object.entries(FULL_FIELDS)) for (const row of state[collection] ?? []) for (const [field, max] of fields) {
    const full = row[`${field}Full`];
    if (full !== undefined && (row[field] === undefined || fitDisplay(full, max).shown !== row[field])) delete row[`${field}Full`];
  }
  for (const question of state.questions ?? []) {
    const full = question.optionsFull;
    if (full !== undefined && (!Array.isArray(full) || full.length !== question.options.length || full.some((option, i) => fitDisplay(option, DISPLAY_LIMITS.option).shown !== question.options[i]))) delete question.optionsFull;
  }
}
function putOptions(question, options) {
  const fitted = options.map((option) => fitDisplay(text(option, "option"), DISPLAY_LIMITS.option));
  question.options = fitted.map((entry) => entry.shown);
  if (fitted.some((entry) => entry.full !== undefined)) question.optionsFull = [...options];
  else delete question.optionsFull;
}
const CARD_KEYS = ["subject", "situation", "ifUnanswered"];
const oneLineText = (value, name) => text(value, name).replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b-\u200c\u200e-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/gu, " ").replace(/ {2,}/g, " ").trim();
function questionDigest(state, question) {
  if (!Array.isArray(question.affectedItemIds) || !question.affectedItemIds.length) return;
  const scope = [...question.affectedItemIds].sort().map((id) => {
    const item = find(state, "items", id);
    const report = state.reports.findLast((entry) => entry.itemId === id && !entry.history && entry.attemptId === item.attemptId && entry.specRevision === item.specRevision);
    return [id, item.attemptId, item.specRevision, item.titleFull ?? item.title, effectiveLineId(state, item), report?.id];
  });
  const options = question.optionsFull ?? question.options;
  const { subject, situation, consequences, ifUnanswered, recommendation, via } = question;
  const text = question.text.normalize("NFC").trim().replace(/[？?]$/, "");
  return createHash("sha256").update(JSON.stringify({ scope, text, options, subject, situation, consequences, ifUnanswered, recommendation, via })).digest("hex");
}
function askQuestion(state, data) {
  keys(data, ["id", "text", "options", "recommendation", "sourceRef", "affectedItemIds", "subject", "situation", "consequences", "ifUnanswered", "via"]);
  if (data.options !== undefined && !Array.isArray(data.options)) fail("INVALID_COMMAND", "options 必須是陣列");
  if (data.consequences !== undefined && (!Array.isArray(data.consequences) || data.consequences.some((entry) => typeof entry !== "string"))) fail("INVALID_COMMAND", "consequences 必須是字串陣列");
  if (data.via !== undefined && data.via !== "menu") fail("INVALID_COMMAND", "via 只接受 menu");
  // Only the menu hook files a menu question, under its auq- id; --menu is not a way around the card rule.
  if (data.via === "menu" && !String(data.id ?? "").startsWith("auq-")) fail("INVALID_COMMAND", "--menu 只給選單 hook 用（id 以 auq- 開頭）；一般題目照題目卡寫齊");
  // Asking again under the same id is a rewrite of that question, never a second copy.
  const existing = data.id === undefined ? null : state.questions.find((entry) => entry.id === data.id);
  if (existing && existing.status !== "open") fail("QUESTION_CLOSED", `問題 ${existing.id} 已${existing.status === "answered" ? "回答" : "撤回"}，不可重問；要問新的請換 id`);
  const question = existing ? structuredClone(existing) : { id: data.id ?? randomUUID(), status: "open" };
  // The whole wording is the text: nothing is clipped, so no later commander has only a fragment to rewrite from.
  question.text = oneLineText(data.text, "text");
  delete question.textFull;
  if (!existing || data.options !== undefined) putOptions(question, data.options ?? []);
  if (!existing || data.affectedItemIds !== undefined) question.affectedItemIds = data.affectedItemIds ?? [];
  for (const key of ["recommendation", "sourceRef"]) if (data[key] !== undefined) question[key] = data[key];
  for (const key of CARD_KEYS) if (data[key] !== undefined) question[key] = oneLineText(data[key], key);
  if (data.via !== undefined) question.via = data.via;
  // New options without new consequences would pair the old consequences with options they were not written for.
  if (data.consequences !== undefined) question.consequences = data.consequences.map((entry) => oneLineText(entry, "consequence"));
  else if (existing && data.options !== undefined) delete question.consequences;
  if (question.consequences !== undefined && question.consequences.length !== question.options.length) fail("INVALID_COMMAND", `--consequence 要和 --option 一樣多（現在 ${question.consequences.length} 個後果、${question.options.length} 個選項），照選項順序各寫一個`);
  if (!question.options.length) delete question.consequences;
  // New options without a recommendation would leave the old one pointing at an option that is gone.
  if (existing && data.options !== undefined && data.recommendation === undefined) delete question.recommendation;
  const refusal = cardRefusal(question);
  if (refusal) fail("QUESTION_INCOMPLETE", refusal);
  const digest = questionDigest(state, question);
  if (digest) {
    const answered = state.questions.findLast((entry) => entry.status === "answered" && entry.questionDigest === digest);
    if (answered) fail("QUESTION_ANSWERED", `同一工作與版本已有答覆（${answered.id}），請核對原答覆；適用範圍有變請寫明差異`);
    question.questionDigest = digest;
  } else delete question.questionDigest;
  if (existing) { Object.assign(existing, question); for (const key of Object.keys(existing)) if (!(key in question)) delete existing[key]; return { id: question.id, reasked: true }; }
  return add(state, "questions", question);
}

// Reduced tasks take core envelopes (flags or --file) that never pass the fork checks; the group rule holds there too.
function rootLeafGuard(state, command, data) {
  const leaf = command === "item add" ? data.kind === "leaf" : state.items.find((item) => item.id === data.id)?.kind === "leaf";
  // For a move, a missing parentId keeps the current parent; only null takes the leaf to the root.
  if (leaf && (command === "item add" ? data.parentId == null : data.parentId === null)) groupRequired(state, command, { reduced: true });
}
/** Reduced (core) states only know the title change among the fork commands; the title is a core field. */
export function executeCoreOrRename(root, command, envelope = {}, options = {}) {
  if (command === "item add" || command === "item move") rootLeafGuard(readTask(root), command, envelope.data ?? {});
  if (command !== "rename") return executeCoreCommand(root, command, envelope, options);
  keys(envelope, ["commandId", "expectedRevision", "actor", "data"]);
  keys(envelope.actor, ["host", "id"]); text(envelope.actor.host, "actor.host"); text(envelope.actor.id, "actor.id");
  const requestHash = createHash("sha256").update(JSON.stringify(canonical({ command, actor: envelope.actor, data: envelope.data }))).digest("hex");
  return commitTask(root, { ...envelope, command, requestHash, fault: options.fault, generate: (state) => generateCoreViews(root, state, options.viewFault),
    apply: (state, now) => {
      if (displayWidth(text(envelope.data?.title, "title")) > 30) fail("INVALID_COMMAND", "標題最多 30 格；請縮短名稱");
      return forkOperation(root, state, "rename", envelope.data, now);
    } });
}

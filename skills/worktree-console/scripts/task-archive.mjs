import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { taskPath, withTaskLock, readTask, fail } from "./task-store.mjs";
import { validateTaskState } from "./task-schema.mjs";
import { generateTaskViews } from "./task-generated.mjs";
import { activeRun } from "./task-runs.mjs";
import { sameIdentity } from "./task-claims.mjs";
import { TIMELINE_VERB } from "./task-view.mjs";

const HOUR = 3_600_000;
export const ARCHIVE_FORMAT = "worktree-console-task-archive/1";
// The one-off slimming of 2026-11-11 wrote this shape ({index, record} per collection); lookups read it too.
const SLIM_FORMAT = "worktree-console-state-archive/1";
const ARCHIVE_FILE = /^archive-.*\.json$/;
export const ARCHIVE_LIMITS = Object.freeze({ recentEvents: 200, recentHours: 24, timelineEvents: 50, closedQuestionHours: 24 });
const BOOKKEEPING = new Set(["task archive", "task upgrade", "task slim"]);

/**
 * Which events every read path still needs, as indexes into state.events:
 * - itemTouchedAt (board 「幾時前」, staleness, digest, takeover): the last non-ack event per item and per report;
 * - timelineRows (Focus shows the last 20): the newest timeline-verb events;
 * - runLiveness: the executor's latest event since each active run was last judged;
 * - command replay: recent events, and every event whose commandId names a run or claim that is still open;
 * - the archive's own bookkeeping, so an archived id can always be traced to its file.
 */
function keptEventIndexes(state, now, limits) {
  const events = state.events;
  const keep = new Set();
  for (let i = Math.max(0, events.length - limits.recentEvents); i < events.length; i++) keep.add(i);
  const touched = new Set([...state.items, ...state.reports].map((row) => row.id));
  const runs = (state.runs ?? []).filter(activeRun);
  const openIds = [...runs.map((run) => run.id), ...(state.claims ?? []).filter((claim) => !["confirmed", "void"].includes(claim.phase)).map((claim) => claim.id)];
  const lastTouch = new Map();
  events.forEach((event, i) => {
    const at = Date.parse(event.occurredAt);
    if (!Number.isFinite(at) || now - at < limits.recentHours * HOUR) keep.add(i);
    const commandId = typeof event.commandId === "string" ? event.commandId : "";
    if (BOOKKEEPING.has(event.command) || commandId.startsWith("task-upgrade:") || openIds.some((id) => commandId.includes(id))) keep.add(i);
    if (event.command === "report ack") return;
    for (const id of [event.result?.id, event.entity?.id]) if (typeof id === "string" && touched.has(id)) lastTouch.set(id, i);
  });
  for (const i of lastTouch.values()) keep.add(i);
  for (let i = events.length - 1, seen = 0; i >= 0 && seen < limits.timelineEvents; i--) {
    if (Object.hasOwn(TIMELINE_VERB, events[i].command)) { keep.add(i); seen++; }
  }
  for (const run of runs) {
    const since = Date.parse(run.observedAt ?? run.startedAt);
    let latest = -1;
    events.forEach((event, i) => {
      const at = Date.parse(event.occurredAt);
      if (sameIdentity(event.actor, run.executor) && at >= since && (latest < 0 || at > Date.parse(events[latest].occurredAt))) latest = i;
    });
    if (latest >= 0) keep.add(latest);
  }
  return keep;
}

/** Closed questions nothing in the state names, closed long enough that a late hook or resend cannot look for them. */
function movableQuestions(state, now, limits) {
  const closedAt = new Map();
  for (const event of state.events) if (typeof event.result?.id === "string") closedAt.set(event.result.id, Date.parse(event.occurredAt));
  // Any mention counts, whatever the field: a question id is free text, so a reference is found by substring, not by schema.
  const haystack = JSON.stringify({ ...state, events: [], questions: [] });
  const texts = state.questions.map((question) => JSON.stringify(question));
  const named = (question, index) => {
    const needle = JSON.stringify(question.id).slice(1, -1);
    return haystack.includes(needle) || texts.some((text, other) => other !== index && text.includes(needle));
  };
  const kept = { open: 0, referenced: 0, recent: 0 };
  const movable = [];
  state.questions.forEach((question, index) => {
    if (question.status === "open") { kept.open++; return; }
    if (named(question, index)) { kept.referenced++; return; }
    const at = closedAt.get(question.id);
    if (at !== undefined && !(now - at >= limits.closedQuestionHours * HOUR)) { kept.recent++; return; }
    movable.push(question);
  });
  return { movable, kept };
}

const stateText = (state) => JSON.stringify(state, null, 2) + "\n";
const bytes = (value) => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));

function archiveFiles(root) {
  let dir;
  try { dir = taskPath(root, "history"); } catch { return []; }
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  return names.filter((entry) => entry.isFile() && ARCHIVE_FILE.test(entry.name)).map((entry) => entry.name).sort();
}
function readArchive(root, name) {
  try { return JSON.parse(fs.readFileSync(taskPath(root, `history/${name}`), "utf8")); } catch { return null; }
}
function archivedIds(root, taskId) {
  const ids = { questions: new Map(), events: new Map() };
  for (const name of archiveFiles(root)) {
    const archive = readArchive(root, name);
    if (archive?.format !== ARCHIVE_FORMAT || archive.taskId !== taskId) continue;
    for (const key of ["questions", "events"]) for (const record of archive[key] ?? []) ids[key].set(record.id, `history/${name}`);
  }
  return ids;
}

/** The archive file holding `id` of `collection`, or null; reads both this command's files and the 11-11 slimming. */
export function archivedIn(root, collection, id) {
  for (const name of archiveFiles(root).reverse()) {
    const archive = readArchive(root, name);
    const rows = archive?.format === ARCHIVE_FORMAT ? archive[collection]
      : archive?.format === SLIM_FORMAT ? (archive.collections?.[collection] ?? []).map((entry) => entry.record) : null;
    if (rows?.some((record) => record?.id === id)) return `history/${name}`;
  }
  return null;
}

export function archivePlan(state, { now = Date.now(), limits = ARCHIVE_LIMITS } = {}) {
  const { movable, kept } = movableQuestions(state, now, limits);
  const keep = keptEventIndexes(state, now, limits);
  const events = state.events.filter((_, i) => !keep.has(i));
  const questionIds = new Set(movable.map((question) => question.id));
  const eventIds = new Set(events.map((event) => event.id));
  const trimmed = { ...state, questions: state.questions.filter((question) => !questionIds.has(question.id)), events: state.events.filter((event) => !eventIds.has(event.id)) };
  return { questions: movable, events, kept: { ...kept, events: keep.size, questions: trimmed.questions.length }, trimmed };
}

function dayStamp(state, iso) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: state.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)).replaceAll("-", "");
}
// Never replaces a file: the target is linked into place, so an existing archive (say from a commit that failed) stays as it was.
function createOnce(file, content) {
  const temp = path.join(path.dirname(file), `.archive-${process.pid}-${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, "wx", 0o600);
  try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.linkSync(temp, file); } finally { fs.rmSync(temp, { force: true }); }
  const dir = fs.openSync(path.dirname(file), "r");
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}
function freshName(root, base) {
  const taken = new Set(archiveFiles(root));
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}.json` : `${base}-${n}.json`;
    if (!taken.has(name)) return name;
  }
}

const mb = (n) => `${(n / 1_048_576).toFixed(1)} MB`;
const SIZE_GOAL = 1_048_576;
function previewText(state, plan, already, currentBytes, file, limits) {
  const moving = plan.questions.length + plan.events.length;
  if (!moving) return `沒有可以搬走的資料：task-state.json 目前 ${mb(currentBytes)}（${state.events.length} 筆事件、${state.questions.length} 題，開放 ${plan.kept.open}、仍被引用 ${plan.kept.referenced}、結案未滿 ${limits.closedQuestionHours} 小時 ${plan.kept.recent}）。`;
  const afterBytes = bytes(stateText(plan.trimmed));
  const repeat = plan.questions.filter((q) => already.questions.has(q.id)).length + plan.events.filter((e) => already.events.has(e.id)).length;
  const lines = [
    `預覽（沒有寫入）：task-state.json 目前 ${mb(currentBytes)}（${state.events.length} 筆事件、${state.questions.length} 題）`,
    `會搬走：已結案題目 ${plan.questions.length} 題、舊事件 ${plan.events.length} 筆${repeat ? `（其中 ${repeat} 筆已在先前的封存檔，不重寫）` : ""}`,
    `留下：事件 ${plan.kept.events} 筆；題目 ${plan.kept.questions} 題（開放 ${plan.kept.open}、仍被引用 ${plan.kept.referenced}、結案未滿 ${limits.closedQuestionHours} 小時 ${plan.kept.recent}）`,
    `搬走後約 ${mb(afterBytes)}；封存檔 ${file ?? "不用新寫（都已在先前的封存檔）"}`,
  ];
  if (afterBytes > SIZE_GOAL) {
    const biggest = Object.entries(plan.trimmed).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, bytes(value)]).sort((a, b) => b[1] - a[1]).slice(0, 4);
    lines.push(`仍超過 1 MB，留下的大宗是 ${biggest.map(([key, size]) => `${key} ${mb(size)}`).join("、")}；這個指令只搬題目與事件。`);
  }
  lines.push("確認後加 --yes。");
  return lines.join("\n");
}

function planFor(root, state, now, limits) {
  const plan = archivePlan(state, { now, limits });
  const already = archivedIds(root, state.taskId);
  const fresh = { questions: plan.questions.filter((q) => !already.questions.has(q.id)), events: plan.events.filter((e) => !already.events.has(e.id)) };
  const name = fresh.questions.length || fresh.events.length ? freshName(root, `archive-${dayStamp(state, new Date(now).toISOString())}-r${state.revision}`) : null;
  return { plan, already, fresh, name };
}

/** `task archive [--yes]`: closed questions and events no read path needs move to history/; the dry run is the default and takes no lock. */
export function archiveTask(root, { yes = false, now = Date.now(), limits = ARCHIVE_LIMITS, fault } = {}) {
  if (!yes) {
    const state = readTask(root, validateTaskState);
    const { plan, already, name } = planFor(root, state, now, limits);
    return { preview: previewText(state, plan, already, fs.statSync(taskPath(root, "task-state.json")).size, name && `history/${name}`, limits) };
  }
  return withTaskLock(root, (state, commit) => {
    const { plan, already, fresh, name } = planFor(root, state, now, limits);
    if (!plan.questions.length && !plan.events.length) return { ok: true, archived: { questions: 0, events: 0 }, files: [], revision: state.revision };
    if (name) {
      createOnce(taskPath(root, `history/${name}`, true), JSON.stringify({
        format: ARCHIVE_FORMAT, taskId: state.taskId, sourceRevision: state.revision, createdAt: new Date(now).toISOString(),
        note: "task archive 從 task-state.json 搬出的已結案題目與舊事件；重跑時依 id 去重，還原時依 id 放回對應集合。",
        counts: { questions: fresh.questions.length, events: fresh.events.length }, questions: fresh.questions, events: fresh.events,
      }) + "\n");
    }
    const files = [...new Set([...(name ? [`history/${name}`] : []), ...[...plan.questions.map((q) => already.questions.get(q.id)), ...plan.events.map((e) => already.events.get(e.id))].filter(Boolean)])];
    const questionIds = new Set(plan.questions.map((q) => q.id));
    const eventIds = new Set(plan.events.map((e) => e.id));
    const commandId = `task-archive:${state.taskId}:${state.revision}`;
    const committed = commit({
      commandId, command: "task archive", expectedRevision: state.revision, actor: { host: "local", id: "task-archive" },
      requestHash: createHash("sha256").update(JSON.stringify([commandId, [...questionIds], [...eventIds]])).digest("hex"),
      generate: (next) => generateTaskViews(root, next), ...(fault ? { fault } : {}),
      apply(next) {
        next.questions = next.questions.filter((q) => !questionIds.has(q.id));
        next.events = next.events.filter((e) => !eventIds.has(e.id));
        return { archived: { questions: questionIds.size, events: eventIds.size }, files };
      },
    });
    return { ok: true, ...committed.result, revision: committed.revision, viewErrors: committed.viewErrors };
  }, validateTaskState);
}

export const ARCHIVE_COMMANDS = Object.freeze({
  async archive({ root, values }) {
    const result = archiveTask(root, { yes: !!values.yes });
    if (result.preview) { console.log(result.preview); return 0; }
    console.log(JSON.stringify(result));
    return result.viewErrors?.length ? 2 : 0;
  },
});

export function refuseArchivedAnswer(root, id) {
  const file = typeof id === "string" && id ? archivedIn(root, "questions", id) : null;
  if (file) fail("QUESTION_ARCHIVED", `問題 ${id} 已結案並封存到 ${file}，不能再回答；要問新的請用 question ask 另開一題`);
}

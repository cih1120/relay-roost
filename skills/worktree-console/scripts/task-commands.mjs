import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { coreTaskMain, flagCommand, CORE_FLAG_OPTIONS } from "./task-core-cli.mjs";
import { wordingWarnings } from "./question-wording.mjs";
import { withSourceRef, SOURCE_REF_COMMANDS } from "./owner-source.mjs";
import { DIGEST_COMMANDS } from "./task-digest.mjs";
import { OUTWARD_COMMANDS } from "./task-outward.mjs";
import { RECONCILE_COMMANDS } from "./task-reconcile.mjs";
import { ARCHIVE_COMMANDS, refuseArchivedAnswer } from "./task-archive.mjs";
import { atomicWrite, writeIfChanged, readSmallFile, taskPath, commitTask, commitTaskBatch, withTaskLock, readTask, checked, fail } from "./task-store.mjs";
import { evaluateCompletion, propagateCompletion, currentReport, settleReports, superseded, isMechanicalVerifier } from "./task-completion.mjs";
import { generateTaskViews } from "./task-generated.mjs";
import { checkQueueOwner, sameIdentity, prepareHandoff, acceptHandoff, reconcileClaim, lapsedWorkerClaim } from "./task-claims.mjs";
import { activeRun, launchTaskRun, RUN_START_NEXT } from "./task-runs.mjs";
import { taskRunHost } from "./task-run-host.mjs";
import { applyTaskOperation, checkSubmissionEvidence } from "./task-core-commands.mjs";
import { quotaRefusal, tightQuota } from "./quota.mjs";
import { STATUS_COMMANDS } from "./task-status.mjs";
import { validateTaskState, DISPLAY_LIMITS } from "./task-schema.mjs";
import { nameTableFor, notesFoldersFor, unknownCodes } from "./task-names.mjs";
import { acceptableUnder, commanderVerified } from "./task-accept.mjs";
import { ownerName } from "./owner-name.mjs";
import { effectiveLineId } from "./task-fork-lines.mjs";
import { FORK_FLAG_OPTIONS, flagOptionsOf, parseTaskArgs, FORK_COMMANDS, answerGroup, groupRequired, regroupPlan, supersedePlan, validateSupersedeSources, lineBlockers, forkOperation, bindItemLine, forkFlagEnvelope, recordedAt, checkOutcome, reviewerRole, reviewOf, checkDuplicateTitle, fitDisplay, putDisplay, pruneFullText, moveCriteria, saysMerged } from "./task-fork-commands.mjs";

const text = (value, name) => {
  if (typeof value !== "string" || !value.trim()) fail("INVALID_COMMAND", `${name} 必須是非空字串`);
  return value;
};
function keys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_COMMAND", "指令資料必須是物件");
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail("INVALID_COMMAND", `不支援欄位：${key}`);
}
function find(state, collection, id) {
  const row = state[collection].find((entry) => entry.id === id);
  if (!row) fail("NOT_FOUND", `找不到 ${collection}：${id}`);
  return row;
}
function add(state, collection, row) {
  text(row.id, "id");
  if (state[collection].some((entry) => entry.id === row.id)) fail("DUPLICATE_ID", "ID 已存在");
  state[collection].push(row);
  return { id: row.id };
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function requestHash(command, envelope) {
  return createHash("sha256").update(JSON.stringify(canonical({ command, actor: envelope.actor, data: envelope.data }))).digest("hex");
}
const DISPATCH_REVIEW_MS = 86_400_000;
// The hook records the start after the Bash call returns, so a dispatch that refused at once wrote its result first; a foreground
// call can run up to the Bash tool's 10 minutes. A result this much older than the recorded start still belongs to the run.
const DISPATCH_WINDOW_MS = 11 * 60_000;
/**
 * The hand-in a dispatch run's tool already wrote, as a `run submit` envelope, or null while there is none. Fields only: the
 * file names this run's item (taskItem, written by the dispatch tool on every result) and was written no earlier than the run's
 * window. `ok` is success; every other final status is a failed outcome the commander must look at.
 */
export function dispatchResult(run, now = Date.now()) {
  if (!run.resultFile) return null;
  let stat;
  try { stat = fs.statSync(run.resultFile); } catch { return null; }
  if (stat.mtimeMs < Date.parse(run.startedAt) - DISPATCH_WINDOW_MS) return null;
  let result;
  try { result = JSON.parse(fs.readFileSync(run.resultFile, "utf8")); } catch { return null; }
  if (typeof result?.status !== "string" || result.taskItem !== run.itemId) return null;
  return { commandId: `dispatch-result:${run.id}`, actor: run.executor, data: { id: run.id, outcome: result.status === "ok" ? "success" : "failed",
    summary: `外派 ${result.status}${result.model ? `（${result.model}）` : ""}`, evidence: [run.resultFile],
    review: { reviewer: "總指揮", revisitAt: new Date(now + DISPATCH_REVIEW_MS).toISOString(), nextAction: "核對外派結果" } } };
}
function durableResult(root, run) {
  const file = taskPath(root, `runs/${run.id}/result.json`);
  if (!fs.existsSync(file)) return null;
  const result = JSON.parse(fs.readFileSync(file, "utf8"));
  if (result.run?.id !== run.id || result.run.itemId !== run.itemId || result.run.attemptId !== run.attemptId || result.run.specRevision !== run.specRevision
    || result.report?.runId !== run.id || result.report.itemId !== run.itemId || result.report.attemptId !== run.attemptId || result.report.specRevision !== run.specRevision
    || result.submission?.data?.id !== run.id || !Number.isFinite(Date.parse(result.submittedAt))
    || result.requestHash !== requestHash("run submit", result.submission)) fail("INVALID_RESULT", "durable 結果的來源或指令身分不符");
  return result;
}
// Over-wide panel text is clipped on the way in; the full wording goes onto the row the command wrote.
function fitFields(source, fields) {
  const fitted = { ...source };
  const full = {};
  for (const [field, max] of fields) {
    if (typeof fitted[field] !== "string") continue;
    const fit = fitDisplay(fitted[field], max);
    fitted[field] = fit.shown;
    if (fit.full !== undefined) full[`${field}Full`] = fit.full;
  }
  return { fitted, full };
}
const ITEM_TEXT = [["title", DISPLAY_LIMITS.title], ["nextAction", DISPLAY_LIMITS.nextAction], ["waitingOn", DISPLAY_LIMITS.waitingOn]];
function fitInput(command, data) {
  const none = { data, place: () => {} };
  if (!data || typeof data !== "object" || Array.isArray(data)) return none;
  const onto = (collection, idOf, full) => (state, result) => {
    const row = Object.keys(full).length && state[collection].find((entry) => entry.id === idOf(result));
    if (row) Object.assign(row, full);
  };
  switch (command) {
    case "item add": {
      const { fitted, full } = fitFields(data, ITEM_TEXT);
      const groupFit = fitDisplay(data.group, DISPLAY_LIMITS.title);
      fitted.group = groupFit.shown;
      return { data: fitted, place(state, result) {
        if (Object.keys(full).length) { const row = state.items.find((entry) => entry.id === result.id); if (row) Object.assign(row, full); }
        if (groupFit.full !== undefined) { const row = state.items.find((entry) => entry.id === result.groupId); if (row) row.titleFull = groupFit.full; }
      } };
    }
    case "item update": {
      if (!data.changes || typeof data.changes !== "object") return none;
      const { fitted, full } = fitFields(data.changes, ITEM_TEXT);
      return { data: { ...data, changes: fitted }, place: onto("items", () => data.id, full) };
    }
    case "run start": {
      const { fitted, full } = fitFields(data, [["next", DISPLAY_LIMITS.nextAction], ["label", DISPLAY_LIMITS.label]]);
      let newItemTitle = {}, newGroupTitle;
      if (data.newItem) {
        const fittedItem = fitFields(data.newItem, ITEM_TEXT);
        fitted.newItem = fittedItem.fitted; newItemTitle = fittedItem.full;
        const groupFit = fitDisplay(data.newItem.group, DISPLAY_LIMITS.title);
        fitted.newItem.group = groupFit.shown; newGroupTitle = groupFit.full;
      }
      return { data: fitted, place(state, result) {
        const item = state.items.find((entry) => entry.id === (result.itemId ?? data.itemId));
        if (item && full.nextFull !== undefined) item.nextActionFull = full.nextFull;
        if (item && Object.keys(newItemTitle).length) Object.assign(item, newItemTitle);
        if (item && newGroupTitle !== undefined) { const group = state.items.find((entry) => entry.id === item.parentId); if (group) group.titleFull = newGroupTitle; }
        if (full.labelFull !== undefined) { const run = state.runs.find((entry) => entry.id === result.id); if (run) run.labelFull = full.labelFull; }
      } };
    }
    case "line add": { const { fitted, full } = fitFields(data, [["label", DISPLAY_LIMITS.label]]); return { data: fitted, place: onto("lines", (result) => result.id, full) }; }
    case "run submit":
    case "report submit": { const { fitted, full } = fitFields(data, [["summary", DISPLAY_LIMITS.summary]]); return { data: fitted, place: onto("reports", (result) => result.id, full) }; }
    default: return none;
  }
}
/** Unread reports that need no decision any more: history, superseded, already accepted or rejected, or no longer current. */
export const settledReports = (state) => state.reports.filter((report) => !report.ack && (report.history || superseded(state, report) || report.acceptance?.status !== "pending"
  || !currentReport(find(state, "items", report.itemId), report)));
const operationsDigest = (operations = []) => createHash("sha256").update(JSON.stringify(canonical(operations))).digest("hex");
// Most real reports cite an absolute path in the notes folder, so those are digested too; anything else absolute is not.
function evidenceFile(root, ref) {
  if (typeof ref !== "string" || !path.isAbsolute(ref)) return taskPath(root, ref);
  const file = fs.realpathSync(ref);
  return notesFoldersFor(root).some((folder) => file.startsWith(folder + path.sep)) ? file : undefined;
}
function evidenceDigest(root, evidence) {
  if (!Array.isArray(evidence) || evidence.length !== 1) return;
  try {
    const file = evidenceFile(root, evidence[0]);
    const bytes = file && readSmallFile(file);
    if (bytes?.length) return createHash("sha256").update(bytes).digest("hex");
  } catch { return undefined; }
}
// The commander may accept text-only reports for the owner under a standing authorization (scope proxy-accept), and the record
// says so — accepted by 總指揮 via proxy, never by the owner — so `task status` can still tell them what was accepted.
export const PROXY_SCOPE = "proxy-accept";
function proxyAccept(root, state, data, authorization, now) {
  keys(data, ["id", "by"]);
  if (reviewerRole(data.by) !== "總指揮") fail("INVALID_COMMAND", "--via proxy 只給總指揮代驗：--by commander");
  if (authorization === undefined) fail("AUTH_REQUIRED", `--via proxy 須帶 --authorization <授權 id>（scope ${PROXY_SCOPE}）`);
  const auth = (state.authorizations ?? []).find((entry) => entry.id === authorization);
  if (!auth) fail("AUTH_NOT_FOUND", `找不到授權：${authorization}`);
  if ((auth.status ?? "active") !== "active") fail("AUTH_CLOSED", "授權已不是 active，不可代驗");
  if (auth.expiresAt && Date.parse(auth.expiresAt) <= Date.parse(now)) fail("AUTH_EXPIRED", "授權已過期");
  if (auth.scope !== PROXY_SCOPE) fail("AUTH_SCOPE", `授權範圍是「${auth.scope}」，代驗要 scope ${PROXY_SCOPE} 的授權`);
  const report = find(state, "reports", data.id);
  const item = state.items.find((entry) => entry.id === report.itemId);
  const owner = ownerName();
  if (reviewerRole(item?.review?.reviewer) !== owner) fail("NOT_PROXY", `代驗只用在等 ${owner} 驗收的報告；總指揮自己驗收的用 --by commander`);
  const copied = item.review.revisitAt;
  item.review.reviewer = owner;
  const result = applyTaskOperation(root, state, "report accept", { id: report.id, by: owner }, now);
  if (copied !== undefined && item.revisitAt === copied) delete item.revisitAt;
  report.acceptance = { ...report.acceptance, by: "總指揮", via: "proxy", authorizationId: authorization, note: "代驗" };
  return result;
}
function typedOperation(root, state, command, data, now, actor, fault, submission, recovering = false, write = atomicWrite) {
  const input = fitInput(command, data);
  const result = applyTyped(root, state, command, input.data, now, actor, fault, submission, recovering, write);
  input.place(state, result);
  return result;
}
const isOpen = (item) => !["done", "cancelled"].includes(item.status);
/** The one leaf a merged round's criteria can go to without guessing: the new round's first leaf, else its only open leaf. */
function criteriaTarget(state, groupId, leafId) {
  if (leafId) return find(state, "items", leafId);
  const open = state.items.filter((item) => item.kind === "leaf" && item.parentId === groupId && isOpen(item));
  return open.length === 1 && open[0].status !== "review" ? open[0] : null;
}
function applySupersede(root, state, plan, now, leafId) {
  const destination = find(state, "items", plan.destination.id);
  const target = criteriaTarget(state, destination.id, leafId);
  const sourceInfo = plan.sources.map((id) => find(state, "items", id));
  const moved = [], merged = [], criteriaLeft = [];
  for (const row of plan.rows) {
    const order = Math.max(-1, ...state.items.filter((item) => item.parentId === destination.id).map((item) => item.order)) + 1;
    // A leaf that inherited its line from the old group keeps it explicitly, so the move never drops it off the line.
    const leaf = find(state, "items", row.id);
    if (leaf.lineId === undefined) { const line = effectiveLineId(state, leaf); if (line) leaf.lineId = line; }
    applyTaskOperation(root, state, "item move", { id: row.id, parentId: destination.id, order }, now);
    if (row.verdict === "merge") {
      applyTaskOperation(root, state, "item cancel", { id: row.id, reason: `併入「${destination.titleFull ?? destination.title}」` }, now);
      const item = find(state, "items", row.id);
      item.merged = { into: destination.id, from: row.groupId, fromTitle: row.groupTitle, at: now };
      merged.push(row.id);
      if (target) moveCriteria(item, target);
      else criteriaLeft.push(row.id);
    } else moved.push(row.id);
  }
  propagateCompletion(state);
  const cancelledGroups = [];
  for (const group of sourceInfo) {
    if (!state.items.some((item) => item.parentId === group.id && !["done", "cancelled"].includes(item.status))) {
      applyTaskOperation(root, state, "item cancel", { id: group.id, reason: `併入「${destination.titleFull ?? destination.title}」` }, now);
      group.merged = { into: destination.id, from: group.id, fromTitle: group.titleFull ?? group.title, at: now };
      cancelledGroups.push(group.id);
    }
  }
  return { merged, moved, cancelledGroups, ...(merged.length && target ? { criteriaInto: target.id } : {}), ...(criteriaLeft.length ? { criteriaLeft } : {}) };
}
// A request recorded as a decision with nobody's item is one nothing ever carries out.
const fromOwner = (sourceRef) => typeof sourceRef === "string" && (sourceRef.startsWith("question:") || sourceRef.includes(ownerName()) || /\bowner\b/i.test(sourceRef));
function unlinkedDecision(decision, asked) {
  const op = asked ? { op: "question answer", id: asked, answer: "<答案>", decision: decision.text } : { op: "decision record", text: decision.text, "source-ref": "last" };
  fail("DECISION_UNLINKED", [`這筆決定出自 ${ownerName()}，要寫清楚由哪個項目去做，這次沒有寫入。加上其中一種再重送：`,
    `  已經有項目：--item <項目 id>${asked ? "" : "（可重複）"}`,
    `  還沒有項目：同一批先開再指到它：task batch --file -，內容 [{"op":"item add","parent":"<大項 id>","title":"…","criterion":"…","next":"…"},${JSON.stringify({ ...op, item: "$0" })}]`,
    "  不用做任何事：--no-work \"<為什麼不用做>\"（批次寫 \"no-work\"）"].join("\n"));
}
function applyTyped(root, state, command, data, now, actor, fault, submission, recovering, write) {
  switch (command) {
    case "question answer": {
      keys(data, ["id", "answer", "operations"]);
      const question = find(state, "questions", data.id);
      if (question.status !== "open") fail("QUESTION_CLOSED", "問題已回答或撤回");
      question.answer = text(data.answer, "answer"); question.status = "answered";
      const results = [];
      if (data.operations !== undefined && !Array.isArray(data.operations)) fail("INVALID_COMMAND", "operations 必須是陣列");
      for (const op of data.operations ?? []) {
        keys(op, ["command", "data"]);
        if (!["item add", "item update", "item move", "item reopen", "item cancel", "item wait", "item park", "item resume", "decision record"].includes(op.command)) fail("INVALID_COMMAND", "回答只接受項目與決策 typed operations");
        // A leaf an answer creates is placed, never refused: under its question's item's group, else 未分組.
        const placed = op.command === "item add" && op.data?.kind === "leaf" && op.data.parentId == null && op.data.group === undefined;
        const home = placed ? answerGroup(state, question) : null;
        const order = home?.id ? Math.max(-1, ...state.items.filter((item) => item.parentId === home.id).map((item) => item.order)) + 1 : op.data?.order;
        results.push(typedOperation(root, state, op.command, placed ? { ...Object.fromEntries(Object.entries(op.data).filter(([key]) => key !== "parentId")), order, ...(home.id ? { parentId: home.id } : { group: home.title }) } : op.data, now, actor, fault));
      }
      if (results.length) question.applied = data.operations.map((op, i) => ({ command: op.command, id: results[i]?.id }));
      question.appliedDigest = operationsDigest(data.operations);
      return { id: question.id, operations: results };
    }
    case "decision record": {
      const { at, sequence, ...decision } = data;
      keys(decision, ["id", "text", "sourceRef", "supersedes", "affectedItemIds", "noWork"]);
      if (decision.noWork !== undefined) {
        text(decision.noWork, "--no-work 的理由");
        if (sequence !== undefined || decision.affectedItemIds?.length) fail("INVALID_COMMAND", "--no-work 與 --item／--sequence 只能擇一");
      }
      // An answer's decision is about the items its question was about, unless it names others.
      const asked = /^question:(.+)$/.exec(decision.sourceRef ?? "")?.[1];
      const items = decision.affectedItemIds ?? (decision.noWork === undefined && asked ? state.questions.find((entry) => entry.id === asked)?.affectedItemIds : undefined) ?? [];
      if (sequence === undefined && !items.length && decision.noWork === undefined && fromOwner(decision.sourceRef)) unlinkedDecision(decision, asked);
      if (sequence !== undefined) {
        if (data.affectedItemIds || !Array.isArray(sequence) || !sequence.length || new Set(sequence).size !== sequence.length)
          fail("INVALID_COMMAND", "請按已確認的先後列出不重複的排隊子項，不可混用 --item");
        const replaced = new Set([...state.decisions.flatMap(d => d.supersedes), ...(data.supersedes ?? [])]);
        const previous = state.decisions.find(d => d.sequence && !replaced.has(d.id));
        if (previous) fail("INVALID_COMMAND", `仍有現行順序，改序請明列 --supersedes ${previous.id}`);
        decision.sequence = sequence.map(id => {
          const item = find(state, "items", id);
          if (item.kind !== "leaf" || item.status !== "queued") fail("INVALID_COMMAND", "只能排入排隊中的子項");
          return { id, attemptId: item.attemptId, specRevision: item.specRevision };
        });
      }
      return add(state, "decisions", { ...decision, id: data.id ?? randomUUID(), decidedAt: recordedAt(at, now), supersedes: data.supersedes ?? [], affectedItemIds: sequence ?? items });
    }
    case "item add": {
      const { allowDuplicate, group, continues = [], ...row } = data ?? {};
      if (!Array.isArray(continues)) fail("INVALID_COMMAND", "continues 必須是來源大項 ID 陣列");
      if (continues.length && group === undefined) fail("INVALID_COMMAND", "--continues 必須搭配 --group-title");
      if (continues.length) validateSupersedeSources(state, continues);
      if (allowDuplicate !== undefined && typeof allowDuplicate !== "boolean") fail("INVALID_COMMAND", "allowDuplicate 必須是布林值");
      // A new group and its first leaf in one transaction, so a group is never left empty by a refused leaf.
      if (group !== undefined) {
        if (row.kind !== "leaf") fail("INVALID_COMMAND", "group 只搭配有完成條件的小項：大項與第一個小項一起建立");
        if (row.parentId !== undefined) fail("INVALID_COMMAND", "group 與 parentId 不可同時使用：大項只在根層");
        const order = Math.max(-1, ...state.items.filter((item) => item.parentId === undefined).map((item) => item.order)) + 1;
        const groupId = typedOperation(root, state, command, { kind: "group", title: text(group, "group"), nextAction: "依各小項執行", sourceRef: row.sourceRef ?? "README.md", order }, now, actor, fault).id;
        Object.assign(row, { parentId: groupId, order: 0 });
        if (!allowDuplicate) checkDuplicateTitle(state, row);
        const created = applyTaskOperation(root, state, command, row, now);
        if (!continues.length) return { ...created, groupId };
        const result = applySupersede(root, state, supersedePlan(state, { from: continues, into: groupId }), now, created.id);
        return { ...created, groupId, superseded: result };
      }
      if (row.kind === "leaf" && row.parentId === undefined) groupRequired(state, command);
      if (!allowDuplicate) checkDuplicateTitle(state, row);
      return applyTaskOperation(root, state, command, row, now);
    }
    case "item regroup": {
      keys(data, []);
      const created = new Map();
      const moved = [];
      for (const move of regroupPlan(state)) {
        let groupId = move.groupId ?? created.get(move.group);
        if (!groupId) {
          const order = Math.max(-1, ...state.items.filter((item) => item.parentId === undefined).map((item) => item.order)) + 1;
          groupId = typedOperation(root, state, "item add", { kind: "group", title: move.group, nextAction: "依各小項執行", sourceRef: "item regroup", order }, now, actor, fault).id;
          created.set(move.group, groupId);
        }
        const order = Math.max(-1, ...state.items.filter((item) => item.parentId === groupId).map((item) => item.order)) + 1;
        applyTaskOperation(root, state, "item move", { id: move.id, parentId: groupId, order }, now);
        if (move.title !== move.from) applyTaskOperation(root, state, "item update", { id: move.id, changes: { title: move.title } }, now);
        moved.push({ id: move.id, groupId });
      }
      return { moved, groups: [...created.values()] };
    }
    case "item close": {
      keys(data, ["id", "evidence", "summary"]);
      const item = find(state, "items", text(data.id, "id"));
      const refuse = (why, next = "") => fail("CLOSE_NEEDS_REVIEW", `${why}，不能一道指令結案${next ? `；${next}` : ""}`);
      if (item.kind !== "leaf") refuse("只有小項可以結案");
      if (["done", "cancelled"].includes(item.status)) refuse(`這項已經是 ${item.status}`);
      if (item.status === "review") refuse("這項已在待驗收", "總指揮驗的用 task report accept --by commander");
      if (state.runs.some((run) => run.itemId === item.id && activeRun(run))) refuse("這項還有在跑的外派", "等外派交件或 run abort 之後再收");
      if (!commanderVerified(item)) refuse("這項的完成條件不是由總指揮驗（verifier 不是 commander）", `請交報告：task report submit --item ${item.id} --evidence <報告> --reviewer owner --summary <結果>`);
      const link = text(data.evidence, "evidence").trim();
      const pathOk = link.startsWith("/") && link !== "/" && fs.existsSync(link) && fs.statSync(link).isFile();
      if (!/^[0-9a-f]{7,40}$/.test(link) && !/^https?:\/\/\S+$/.test(link) && !pathOk) fail("INVALID_COMMAND", "--evidence 要是 commit（7–40 位十六進位）、http(s) 網址，或存在的檔案絕對路徑");
      const submitted = applyTaskOperation(root, state, "report submit", { itemId: item.id, outcome: "success", evidence: [link],
        review: { reviewer: "總指揮", revisitAt: new Date(Date.parse(now) + 86_400_000).toISOString(), nextAction: "核對完成證據" } }, now);
      const report = find(state, "reports", submitted.id);
      if (data.summary !== undefined) putDisplay(report, "summary", text(data.summary, "summary"), DISPLAY_LIMITS.summary);
      applyTaskOperation(root, state, "report accept", { id: report.id, by: "總指揮" }, now);
      report.ack = true;
      delete item.revisitAt;
      return { id: item.id, reportId: report.id, status: item.status };
    }
    case "item cancel": {
      if (data?.into === undefined) return applyTaskOperation(root, state, command, data, now);
      keys(data, ["id", "into", "reason"]);
      const source = find(state, "items", data.id), target = find(state, "items", text(data.into, "into"));
      if (source.kind !== "leaf") fail("MERGE_TARGET", "大項併入另一個大項用 task item supersede --from <舊大項> --into <新大項>");
      if (source.status === "done") fail("MERGE_TARGET", "已完成的小項不用併入");
      if (state.runs.some((run) => run.itemId === source.id && activeRun(run))) fail("RUN_ACTIVE", `小項 ${source.id} 有在跑的外派，不能併入；外派交件或中止後再併`);
      const criteria = moveCriteria(source, target);
      const name = `併入「${target.titleFull ?? target.title}」`;
      applyTaskOperation(root, state, command, { id: source.id, reason: data.reason === undefined ? name : `${name}：${text(data.reason, "reason")}` }, now);
      return { id: source.id, into: target.id, criteria };
    }
    case "item supersede": {
      keys(data, ["from", "into", "merge", "move"]);
      const plan = supersedePlan(state, data);
      return applySupersede(root, state, plan, now);
    }
    case "run start": {
      keys(data, ["id", "itemId", "newItem", "executor", "mode", "owner", "hostIds", "launch", "label", "next", "resultFile"]);
      // A dispatch run names the result file its tool will write; reading the task collects it (dispatchResult below).
      if (data.resultFile !== undefined && (typeof data.resultFile !== "string" || !data.resultFile.startsWith("/"))) fail("INVALID_COMMAND", "resultFile 必須是絕對路徑");
      if (data.newItem !== undefined && data.itemId !== undefined) fail("INVALID_COMMAND", "newItem 與 itemId 不可同時使用");
      // Adding the leaf here keeps add and start one transaction: a refused start leaves no item behind.
      const { continues = [], ...newItemData } = data.newItem ?? {};
      if (!Array.isArray(continues)) fail("INVALID_COMMAND", "continues 必須是來源大項 ID 陣列");
      if (continues.length && newItemData.group === undefined) fail("INVALID_COMMAND", "--continues 必須搭配 --group-title");
      if (continues.length) validateSupersedeSources(state, continues);
      const newItemId = data.newItem === undefined ? undefined : typedOperation(root, state, "item add", newItemData, now, actor, fault).id;
      const item = find(state, "items", newItemId ?? data.itemId);
      if (item.kind !== "leaf" || ["done", "cancelled", "review"].includes(item.status)) fail("RUN_STATE", "只有未完成小項可啟動 run");
      if (state.runs.some((run) => run.itemId === item.id && run.attemptId === item.attemptId && activeRun(run))) fail("RUN_ACTIVE", "目前 attempt 已有未收回 run");
      const { next: startNext, newItem, ...runData } = data;
      if (newItemId) runData.itemId = newItemId;
      const run = { ...runData, previousStatus: item.status, previousNextAction: item.nextAction, owner: data.owner ?? actor, hostIds: data.hostIds ?? (process.env.HERDR_ENV === "1" ? { pane: process.env.HERDR_PANE_ID, session: actor.id, socket: process.env.HERDR_SOCKET_PATH, scope: process.env.HERDR_SESSION ?? "" } : {}), id: data.id ?? randomUUID(), attemptId: item.attemptId, specRevision: item.specRevision, startedAt: now, endedAt: null, resultRef: null, status: "running" };
      if (run.launch) {
        keys(run.launch, ["argv", "cwd", "report"]);
        keys(run.launch.report, ["evidence", "review"]);
        checkSubmissionEvidence(root, run.launch.report.evidence);
        if (item.completionPolicy.some((criterion) => !isMechanicalVerifier(criterion.verifier)) && !run.launch.report.review) fail("REVIEW_REQUIRED", "runner 交付須指定驗收者與下一步");
        run.launchLabel = `r-${createHash("sha256").update(JSON.stringify([state.taskId, run.id])).digest("hex").slice(0, 10)}`;
        run.hostIds.ownerPane = run.hostIds.pane;
        if (run.launch.report.review !== undefined) run.launch = { ...run.launch, report: { ...run.launch.report, review: reviewOf(run.launch.report.review) } };
      }
      checkQueueOwner(state, run.owner);
      add(state, "runs", run);
      item.status = "doing"; item.nextAction = startNext ?? RUN_START_NEXT;
      delete item.selfStarted;
      checked(state, validateTaskState);
      write(taskPath(root, `runs/${run.id}/request.json`, true), JSON.stringify(run, null, 2) + "\n", fault);
      const supersededResult = continues.length ? applySupersede(root, state, supersedePlan(state, { from: continues, into: item.parentId }), now, item.id) : undefined;
      return { id: run.id, attemptId: run.attemptId, specRevision: run.specRevision, ...(newItemId ? { itemId: newItemId } : {}), ...(supersededResult ? { superseded: supersededResult } : {}) };
    }
    case "run submit": {
      keys(data, ["id", "reportId", "outcome", "summary", "evidence", "review"]);
      const run = find(state, "runs", data.id);
      if (!activeRun(run)) fail("RUN_FINISHED", "run 已提交結果");
      if (!sameIdentity(run.executor, actor)) fail("EXECUTOR_MISMATCH", "只有原 run 執行者可提交結果");
      const item = find(state, "items", run.itemId);
      const durable = durableResult(root, run);
      // A result written before outcome and reviewer were narrowed is still collected as written.
      const legacy = recovering || !!durable;
      const outcome = legacy && data.outcome === "failure" ? "failed" : data.outcome;
      checkOutcome(outcome);
      const review = legacy && !reviewerRole(data.review?.reviewer) ? data.review : reviewOf(data.review);
      if (durable && (durable.submission.commandId !== submission.commandId || durable.requestHash !== requestHash(command, submission))) fail("DURABLE_RESULT_PENDING", "此 run 已有待補收結果，請先 read，不可另交第二份");
      const submittedAt = durable?.submittedAt ?? now;
      if (!durable) checkSubmissionEvidence(root, data.evidence);
      const report = { id: data.reportId ?? durable?.report.id ?? randomUUID(), itemId: item.id, runId: run.id, attemptId: run.attemptId, specRevision: run.specRevision, outcome, ...(data.summary !== undefined ? { summary: data.summary } : {}), evidence: data.evidence, ack: false, acceptance: { status: "pending" }, history: !currentReport(item, run) };
      if (outcome === "success" && review) {
        const digest = legacy ? durable?.report.evidenceDigest : evidenceDigest(root, data.evidence);
        if (typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)) report.evidenceDigest = digest;
      }
      add(state, "reports", report);
      run.endedAt = submittedAt; run.status = "completed";
      delete run.nextAction;
      delete run.pendingNotice;
      run.resultRef = `runs/${run.id}/result.json`;
      evaluateCompletion(root, item, report, submittedAt, review);
      checked(state, validateTaskState);
      if (!durable) write(taskPath(root, run.resultRef, true), JSON.stringify({ run, report, submittedAt, submission, requestHash: requestHash(command, submission) }, null, 2) + "\n", fault);
      return { id: report.id, history: report.history, status: item.status };
    }
    case "report submit": {
      const { summary, ...core } = data;
      checkOutcome(core.outcome);
      if (core.review !== undefined) core.review = reviewOf(core.review);
      const item = find(state, "items", core.itemId);
      const digest = core.outcome === "success" && core.review && evidenceDigest(root, core.evidence);
      if (digest) {
        const previous = state.reports.find((report) => report.itemId === item.id && !report.history
          && report.attemptId === (core.attemptId ?? item.attemptId) && report.specRevision === (core.specRevision ?? item.specRevision)
          && report.evidenceDigest === digest && report.evidence[0] === core.evidence[0]
          && (report.acceptance.status === "accepted" ? report.acceptance.by === core.review.reviewer || (report.acceptance.via === "proxy" && core.review.reviewer === ownerName())
            : item.review?.reportId === report.id && item.review.reviewer === core.review.reviewer));
        if (previous) fail("DUPLICATE_REPORT", `同版報告已送驗（${previous.id}），保留原驗收紀錄`);
      }
      const result = applyTaskOperation(root, state, command, core, now);
      const report = find(state, "reports", result.id);
      if (digest) report.evidenceDigest = digest;
      if (summary !== undefined) report.summary = summary;
      return result;
    }
    case "claim reconcile": return reconcileClaim(state, data, now, actor);
    case "report accept":
    case "report reject": {
      const { via, round, expect, authorization, ...rest } = data ?? {};
      if (via !== undefined && !["panel", "merge", "proxy"].includes(via)) fail("INVALID_COMMAND", "--via 只接受 panel（面板按的）、merge（擁有者核准的合併，帶 --authorization）或 proxy（總指揮代驗純文字報告，帶 --authorization）");
      if (["merge", "proxy"].includes(via) && command !== "report accept") fail("INVALID_COMMAND", `--via ${via} 只搭配 report accept`);
      if (via === "merge") {
        if (authorization === undefined) fail("AUTH_REQUIRED", "--via merge 須帶 --authorization <授權 id>");
        const auth = (state.authorizations ?? []).find((entry) => entry.id === authorization);
        if (!auth || auth.status === "revoked") fail("AUTH_NOT_FOUND", `找不到授權：${authorization}`);
      }
      if (authorization !== undefined && !["merge", "proxy"].includes(via)) fail("INVALID_COMMAND", "--authorization 只搭配 --via merge 或 --via proxy");
      if (via === "proxy" && (round !== undefined || expect !== undefined)) fail("INVALID_COMMAND", "代驗一次一份：用 --id，不接 --round");
      if (via === "proxy") return proxyAccept(root, state, rest, authorization, now);
      // A whole round in one transaction: every report under the group the reviewer can accept now, all or nothing.
      if (round !== undefined) {
        keys(data, ["round", "by", "via", "expect", "authorization"]);
        const by = reviewerRole(rest.by) ?? text(rest.by, "by");
        const group = find(state, "items", text(round, "round"));
        const reports = acceptableUnder(state, group.id, by);
        if (!reports.length) fail("NOTHING_TO_ACCEPT", `「${group.titleFull ?? group.title}」底下沒有等 ${by} 驗收的報告`);
        // What was on screen when the owner pressed: a report that arrived since is never accepted in their name.
        if (data.expect !== undefined && [...reports.map((entry) => entry.reportId)].sort().join() !== [...data.expect].sort().join()) fail("ROUND_CHANGED", "這一輪的待驗收報告已經變了，沒有寫入；看過新的再按");
        const accepted = reports.map(({ reportId }) => applyTyped(root, state, command, { id: reportId, by, ...(via !== undefined ? { via } : {}), ...(authorization !== undefined ? { authorization } : {}) }, now, actor, fault, submission, recovering).id);
        return { id: group.id, accepted };
      }
      const report = find(state, "reports", rest.id);
      const item = state.items.find((entry) => entry.id === report.itemId);
      const review = item?.review;
      const copied = review?.revisitAt;
      if (reviewerRole(review?.reviewer)) review.reviewer = reviewerRole(review.reviewer);
      const result = applyTaskOperation(root, state, command, { ...rest, by: reviewerRole(rest.by) ?? rest.by }, now);
      // The review's revisit time was copied onto the item; once the review is over it is not the item's own any more.
      if (item && copied !== undefined && item.revisitAt === copied) delete item.revisitAt;
      if (via !== undefined) report.acceptance.via = via;
      if (authorization !== undefined) report.acceptance.authorizationId = authorization;
      report.ack = true;
      return result;
    }
    case "report ack": {
      if (data?.settled === undefined) return applyTaskOperation(root, state, command, data, now);
      keys(data, ["settled"]);
      if (data.settled !== true) fail("INVALID_COMMAND", "settled 必須是 true");
      const acked = settledReports(state);
      for (const report of acked) report.ack = true;
      return { acked: acked.map((report) => report.id) };
    }
    default:
      if (FORK_COMMANDS.includes(command)) return forkOperation(root, state, command, data, now);
      if (command === "item update" && data?.changes && "lineId" in data.changes) return bindItemLine(root, state, data, now);
      if (command === "item move" && data?.parentId === null && state.items.find((item) => item.id === data.id)?.kind === "leaf") groupRequired(state, command);
      if (command === "item reopen" && data.attemptId && state.runs.some((run) => run.itemId === data.id && run.attemptId === data.attemptId)) fail("REUSED_ATTEMPT", "重開不可重用 attempt");
      const copied = command === "item reopen" ? state.items.find((item) => item.id === data?.id)?.review?.revisitAt : undefined;
      const result = applyTaskOperation(root, state, command, data, now);
      if (command === "item reopen") {
        const item = find(state, "items", data.id);
        delete item.merged;
        if (copied !== undefined && item.revisitAt === copied) delete item.revisitAt;
      }
      return result;
  }
}
function transaction(root, command, envelope, options) {
  keys(envelope, ["commandId", "expectedRevision", "actor", "data"]);
  if (command !== "read") {
    keys(envelope.actor, ["host", "id"]);
    text(envelope.actor.host, "actor.host"); text(envelope.actor.id, "actor.id");
  }
  const generate = (state) => {
    const errors = [];
    try { writeIfChanged(taskPath(root, ".console/events.json"), JSON.stringify(state.events, null, 2) + "\n", options.fault); }
    catch (error) { errors.push(`事件鏡像：${error.message}`); }
    return [...errors, ...generateTaskViews(root, state, options.viewFault)];
  };
  return { ...envelope, command, validate: validateTaskState, requestHash: requestHash(command, envelope), fault: options.fault, generate, apply(state, now) {
    if (command !== "run submit") checkQueueOwner(state, envelope.actor);
    const result = typedOperation(root, state, command, envelope.data, now, envelope.actor, options.fault, envelope, options.recovering, options.write);
    propagateCompletion(state);
    settleReports(state);
    pruneFullText(state);
    return result;
  } };
}
export function executeTaskCommand(root, command, envelope = {}, options = {}) {
  if (command === "handoff prepare") return { result: prepareHandoff(root, { ...envelope.data, owner: envelope.actor }), revision: readTask(root, validateTaskState).revision, viewErrors: [] };
  if (command === "handoff accept") return { result: acceptHandoff(root, envelope.data.id, envelope.actor), revision: readTask(root, validateTaskState).revision, viewErrors: [] };
  if (["read", "validate"].includes(command)) return withTaskLock(root, (initial, commit) => {
    const collectionErrors = [];
    for (const run of initial.runs.filter(activeRun)) {
      try {
        const durable = durableResult(root, run);
        let submission = durable?.submission;
        const pendingPath = taskPath(root, `runs/${run.id}/submission.json`);
        if (!submission && fs.existsSync(pendingPath)) {
          const pending = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
          if (pending.run?.id !== run.id || pending.run.itemId !== run.itemId || pending.run.attemptId !== run.attemptId || pending.run.specRevision !== run.specRevision || pending.submission?.data?.id !== run.id) fail("INVALID_RESULT", "runner 結果來源身分不符");
          submission = pending.submission;
        }
        if (!submission) {
          const handed = dispatchResult(run);
          if (!handed) continue;
          const current = readTask(root, validateTaskState);
          commit(transaction(root, "run submit", { ...handed, expectedRevision: current.revision }, options));
          continue;
        }
        const current = readTask(root, validateTaskState);
        commit(transaction(root, "run submit", { ...submission, expectedRevision: current.revision }, { ...options, recovering: true }));
      } catch (error) { collectionErrors.push(`run ${run.id}：${error.message}`); }
    }
    // A worker handoff nobody took over (or whose line closed) is settled here, as a run result is collected: it never
    // waits in alerts for an authorisation the owner has to give.
    const opened = new Date().toISOString();
    for (const claim of (initial.claims ?? []).filter((entry) => lapsedWorkerClaim(initial, entry, opened))) {
      try {
        const current = readTask(root, validateTaskState);
        const live = current.claims.find((entry) => entry.id === claim.id);
        if (!live || !lapsedWorkerClaim(current, live, new Date().toISOString())) continue;
        commit(transaction(root, "claim reconcile", { commandId: `claim:${claim.id}:lapse`, expectedRevision: current.revision, actor: { host: "local", id: "task-reconcile" }, data: { id: claim.id, action: "void" } }, options));
      } catch (error) { collectionErrors.push(`claim ${claim.id}：${error.message}`); }
    }
    const state = readTask(root, validateTaskState);
    const viewErrors = transaction(root, "read", {}, options).generate(state);
    return command === "read" ? { state, revision: state.revision, viewErrors, collectionErrors } : { ok: collectionErrors.length === 0, revision: state.revision, viewErrors, collectionErrors };
  }, validateTaskState);
  return commitTask(root, transaction(root, command, envelope, options));
}
// Commands a batch may carry: plain record writes. Previews, launches, handoffs and reads stay single calls.
export const BATCH_COMMANDS = Object.freeze(["item add", "item update", "item move", "item start", "item cancel", "item reopen", "item wait", "item park", "item resume", "item close",
  "decision record", "question ask", "question answer", "question withdraw", "run start", "run submit", "run abort",
  "report submit", "report accept", "report reject", "report ack", "report withdraw", "authorization record", "authorization use", "authorization revoke", "line add", "rename"]);
const NOT_IN_BATCH = new Set(["handoff", "dir", "file", "json", "tasks-dir", "columns", "section", "todo-graph", "expand", "timeline", "over-quota", "yes", "preview", "ids", "header", "notes", "since", "class", "menu"]);
const BATCH_REF = /^\$(\d+)$/;
/** One batch entry `{ op, ...flags }` as parsed flag values; `"$N"` stands for the id entry N returned. Throws INVALID_COMMAND naming the field. */
export function batchValues(entry, index, results = []) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail("INVALID_COMMAND", "每一筆必須是物件 { op, ...旗標 }");
  const { op, ...flags } = entry;
  if (!BATCH_COMMANDS.includes(op)) fail("INVALID_COMMAND", `op 必須是 ${BATCH_COMMANDS.join("、")} 之一（收到 ${JSON.stringify(op)}）`);
  const values = {};
  const options = { ...CORE_FLAG_OPTIONS, ...flagOptionsOf(op) };
  for (const [key, raw] of Object.entries(flags)) {
    const option = options[key];
    if (!option || NOT_IN_BATCH.has(key)) fail("INVALID_COMMAND", `不支援欄位：${key}`);
    const ref = (value) => {
      const match = BATCH_REF.exec(value);
      if (!match) return value;
      const target = Number(match[1]);
      if (target >= index) fail("INVALID_COMMAND", `${key}：${value} 只能指向前面的指令`);
      // A run started with a new item answers with both ids; "item" means the item.
      const id = (key === "item" && results[target]?.itemId) || results[target]?.id;
      if (typeof id !== "string") fail("INVALID_COMMAND", `${key}：第 ${target} 筆沒有回傳 id`);
      return id;
    };
    if (option.type === "boolean") {
      if (typeof raw !== "boolean") fail("INVALID_COMMAND", `${key} 必須是 true／false`);
      values[key] = raw;
    } else if (option.multiple) {
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.every((value) => typeof value === "string")) fail("INVALID_COMMAND", `${key} 必須是字串或字串陣列`);
      values[key] = list.map(ref);
    } else {
      if (typeof raw !== "string" && typeof raw !== "number") fail("INVALID_COMMAND", `${key} 必須是字串`);
      values[key] = ref(String(raw));
    }
  }
  // The panel's acceptance button is the owner's; a batch file must not carry what the panel-only hook keeps off the command line.
  if (values.via === "panel") fail("INVALID_COMMAND", "面板驗收只由面板按鈕寫入");
  return { op, values };
}
/** All entries in one write, or none. Returns per-entry results; a failure carries `batchIndex`. */
export function executeTaskBatch(root, entries, { batchId = randomUUID(), options = {}, env = process.env } = {}) {
  if (!Array.isArray(entries) || !entries.length) fail("INVALID_COMMAND", "批次內容必須是非空陣列");
  const echoes = [];
  const resolved = entries.map((entry, index) => {
    if (entry?.["source-ref"] === undefined) return entry;
    try {
      const { values, echo } = withSourceRef(entry.op, entry, env);
      echoes.push({ index, source: echo });
      return values;
    } catch (error) { error.batchIndex = index; throw error; }
  });
  const state = readTask(root, validateTaskState);
  // Run request and result files wait for the snapshot: a later entry's failure must not leave a result the next read collects.
  const files = [];
  const deferred = { ...options, write: (file, content) => files.push([file, content]) };
  // A group-title an earlier entry already opened in this batch names that group: its twin exists only inside the batch.
  const opened = new Map();
  const steps = resolved.map((entry, index) => (current, now, results) => {
    const { op, values } = batchValues(entry, index, results);
    const title = values["group-title"]?.normalize("NFC").trim();
    if (title && opened.has(title) && !values.continues) { delete values["group-title"]; values.parent = opened.get(title); }
    if (op === "question answer" && !current.questions.some((question) => question.id === values.id)) refuseArchivedAnswer(root, values.id);
    const built = flagCommand(op, values, current, forkFlagEnvelope);
    const tx = transaction(root, built.operation, { commandId: `${batchId}:${index}`, expectedRevision: current.revision, actor: built.actor, data: built.data }, deferred);
    const result = tx.apply(current, now);
    if (title && result?.groupId && !opened.has(title)) opened.set(title, result.groupId);
    return { command: built.operation, actor: built.actor, requestHash: tx.requestHash, result };
  });
  const batchHash = createHash("sha256").update(JSON.stringify(canonical(entries))).digest("hex");
  const generate = (current) => transaction(root, "read", {}, options).generate(current);
  const outcome = commitTaskBatch(root, { batchId, batchHash, expectedRevision: state.revision, steps, generate, validate: validateTaskState, fault: options.fault });
  if (!outcome.replay) for (const [file, content] of files) atomicWrite(file, content, options.fault);
  return { ...outcome, echoes };
}
const BATCH_COMMAND = Object.freeze({
  batch({ root, values }) {
    if (!values.file) fail("INVALID_COMMAND", "用法：task batch --file <ops.json|->（內容是 [{\"op\":\"item add\", ...旗標}, ...]）");
    let entries;
    try { entries = JSON.parse(fs.readFileSync(values.file === "-" ? 0 : values.file, "utf8")); }
    catch (error) { fail("INVALID_COMMAND", `批次內容不是 JSON：${error.message}`); }
    if (!Array.isArray(entries)) fail("INVALID_COMMAND", "批次內容必須是陣列");
    for (const entry of entries) if (entry?.op === "question ask") for (const warning of wordingWarnings({ text: entry.text, options: [entry.option ?? []].flat() })) console.error(`提醒（照樣登記）：${warning}`);
    const reminders = mergeReminders(root, entries.map((entry) => ({ command: entry?.op, data: { ...entry, into: entry?.into } })));
    let outcome;
    try { outcome = executeTaskBatch(root, entries, values.id ? { batchId: values.id } : {}); }
    catch (error) {
      if (error.batchIndex === undefined) throw error;
      console.log(JSON.stringify({ ok: false, written: 0, failed: { index: error.batchIndex, op: entries[error.batchIndex]?.op, code: error.code ?? "ERROR", message: error.message, ...(error.errors ? { errors: error.errors } : {}) },
        notRun: entries.length - error.batchIndex - 1, note: "整批沒有寫入；修正這一筆後重送整批" }));
      return 1;
    }
    for (const line of outcome.replay ? [] : reminders) console.error(line);
    for (const entry of entries) if (["item add", "item update", "run start"].includes(entry.op)) codeReminder(root, { title: entry.title, nextAction: entry.next, label: entry.label, group: entry["group-title"] });
    console.log(JSON.stringify({ ok: true, written: entries.length, revision: outcome.revision, ids: outcome.results.map((result) => result?.id ?? null), ...(outcome.echoes.length ? { sources: outcome.echoes } : {}), ...(outcome.replay ? { replay: true } : {}), ...(outcome.viewErrors.length ? { viewErrors: outcome.viewErrors } : {}) }));
    return outcome.viewErrors.length ? 2 : 0;
  },
});
// The same path coreTaskMain takes for a flag command, for the commands below that first decide whether to write at all.
async function runFlagCommand(root, operation, values, execute) {
  const state = readTask(root);
  const custom = values.file ? null : forkFlagEnvelope(operation, values, state) ?? { data: { id: values.id } };
  const envelope = values.file ? JSON.parse(fs.readFileSync(values.file, "utf8")) : { commandId: randomUUID(), expectedRevision: state.revision, actor: custom.actor ?? { host: "local", id: "task-cli" }, data: custom.data };
  const result = await execute(root, operation, envelope);
  console.log(JSON.stringify(result));
  return result.viewErrors?.length || result.collectionErrors?.length ? 2 : 0;
}
// Closing a line and settling acks change what the panel shows; both preview first and write only when asked.
const PREVIEW_COMMANDS = Object.freeze({
  async "item supersede"({ root, values, execute }) {
    if (values.yes || values.file) return runFlagCommand(root, "item supersede", values, execute);
    const state = readTask(root, validateTaskState);
    const plan = supersedePlan(state, { from: values.from ?? [], into: values.into, merge: values.merge ?? [], move: values.move ?? [] });
    if (!plan.rows.length) { console.log("預覽（沒有寫入）：舊大項沒有未完成小項；確認後加 --yes 封存空大項。"); return 0; }
    const target = criteriaTarget(state, plan.destination.id);
    console.log([`預覽（沒有寫入）：${plan.rows.length} 個未完成小項移至「${plan.destination.titleFull ?? plan.destination.title}」；確認後加 --yes。`,
      ...plan.rows.map((row) => `  ${row.id}  ${row.verdict === "merge" ? "併入" : "搬過去"} · ${row.why} · ${row.title}`),
      ...(plan.rows.some((row) => row.verdict === "merge") ? [target ? `併入的完成條件會寫進「${target.titleFull ?? target.title}」（${target.id}）。`
        : "併入的完成條件不會搬：新大項沒有唯一一個還沒交件的小項可以接。先開好接手的小項，或之後逐項 task item cancel --id <舊> --into <接手的小項 id>。"] : [])].join("\n"));
    return 0;
  },
  async "item regroup"({ root, values, execute }) {
    if (values.yes || values.file) return runFlagCommand(root, "item regroup", values, execute);
    const moves = regroupPlan(readTask(root, validateTaskState));
    if (!moves.length) { console.log("沒有未掛大項的未完成小項。"); return 0; }
    const by = new Map();
    for (const move of moves) by.set(move.group, [...(by.get(move.group) ?? []), move]);
    const why = { line: "工作線", none: "無工作線" };
    console.log([`預覽（沒有寫入）：${moves.length} 個未掛大項的未完成小項 → ${by.size} 個大項；確認後加 --yes。已完成與取消的不動。`,
      ...[...by].flatMap(([group, list]) => [`【${group}】${list[0].groupId ? `沿用 ${list[0].groupId}` : "新建"}（${why[list[0].source]}）· ${list.length} 項`,
        ...list.map((move) => `  ${move.id}  ${move.from}${move.title !== move.from ? ` → ${move.title}` : ""}`)])].join("\n"));
    return 0;
  },
  async "line close"({ root, values, execute }) {
    if (values.yes || values.file) return runFlagCommand(root, "line close", values, execute);
    const state = readTask(root, validateTaskState);
    const line = find(state, "lines", text(values.id, "--id"));
    const blockers = lineBlockers(state, line.id);
    console.log(JSON.stringify({ ok: true, preview: true, line: { id: line.id, label: line.label, status: line.status ?? "open" }, blockers,
      next: blockers.length ? "先處理以上項目；關線不會代為驗收或取消" : "確認後加 --yes 關線" }));
    return 0;
  },
  // A lost reply makes the commander answer again; the same answer to an answered question is not a second write.
  async "question answer"({ root, values, execute }) {
    if (!values.file) {
      const state = readTask(root, validateTaskState);
      const question = state.questions.find((entry) => entry.id === values.id);
      if (!question) refuseArchivedAnswer(root, values.id);
      if (question?.status === "answered" && question.answer === values.answer) {
        // A replay only when the resend asks for the same changes; different item flags are a new request, not a lost reply.
        const asked = operationsDigest(forkFlagEnvelope("question answer", values, state).data.operations);
        // Answers recorded before the digest existed can be matched only when neither side changed anything.
        if (asked !== (question.appliedDigest ?? (question.applied?.length ? null : operationsDigest()))) {
          fail("QUESTION_CLOSED", "這題已用同一答案回答過，但這次要求的項目變更不同；改用 task item 指令直接改項目");
        }
        console.log(JSON.stringify({ ok: true, replay: true, id: question.id, applied: question.applied ?? [], revision: state.revision }));
        return 0;
      }
    }
    return runFlagCommand(root, "question answer", values, execute);
  },
  async "report ack"({ root, values, execute }) {
    if (!values.preview) return runFlagCommand(root, "report ack", values, execute);
    if (!values.settled) fail("INVALID_COMMAND", "--preview 只搭配 --settled");
    const state = readTask(root, validateTaskState);
    const titleOf = (report) => state.items.find((item) => item.id === report.itemId)?.title ?? report.itemId;
    console.log(JSON.stringify({ ok: true, preview: true, wouldAck: settledReports(state).map((report) => ({ id: report.id, item: titleOf(report), acceptance: report.acceptance?.status, history: report.history === true })) }));
    return 0;
  },
});
/**
 * What a write is about to hide, read before it happens: an accepted (or closed) item whose next step still says other work was
 * merged into it, and a hand-written merge that leaves the merged item's completion criteria behind. Reminders only.
 */
export function mergeReminders(root, writes) {
  try {
    const watched = writes.filter(({ command }) => ["report accept", "item close", "item cancel"].includes(command));
    if (!watched.length) return [];
    const state = readTask(root);
    const items = new Map(state.items.map((item) => [item.id, item])), reports = new Map((state.reports ?? []).map((report) => [report.id, report]));
    const name = (item) => item.titleFull ?? item.title;
    return watched.flatMap(({ command, data }) => {
      if (command === "item cancel") {
        const item = items.get(data?.id);
        if (item?.kind !== "leaf" || data.into || !saysMerged(data.reason)) return [];
        return [`提醒（照樣取消）：「${name(item)}」的理由寫著併入，但完成條件沒有跟過去；補一次 task item cancel --id ${item.id} --into <接手的小項 id>，條件會寫進那一項的完成條件。`];
      }
      const closing = command === "item close" ? [items.get(data?.id)]
        : data?.round ? acceptableUnder(state, data.round, reviewerRole(data.by) ?? ownerName()).map((entry) => items.get(entry.itemId)) : [items.get(reports.get(data?.id)?.itemId)];
      return closing.filter((item) => item && saysMerged(item.nextActionFull ?? item.nextAction))
        .map((item) => `提醒（照樣驗收）：「${name(item)}」的下一步還寫著併入別的工作，驗收後就看不到了：「${item.nextActionFull ?? item.nextAction}」。沒做完的現在另開項目：task item add --parent ${item.parentId ?? "<大項 id>"} --title <名稱> --criterion <完成條件> --next <下一步>`);
    });
  } catch { return []; }
}
// Written text is never parsed to decide anything; an id with no row in the name table only earns a reminder.
function codeReminder(root, data) {
  try {
    const parts = [data, data?.changes, data?.newItem].filter((part) => part && typeof part === "object");
    const texts = parts.flatMap((part) => [part.title, part.nextAction, part.next, part.waitingOn, part.group, part.label]);
    const missing = unknownCodes(texts, nameTableFor(root));
    if (missing.length) console.error(`提醒（照樣寫入）：${missing.join("、")} 不在名稱對照表；在筆記資料夾的 names.md 補一列「代號 | 名稱」，面板就會顯示成「名稱（代號）」。`);
  } catch {}
}
export async function taskMain(args, options = {}) {
  let parsed = options.parsed;
  try { parsed ??= parseTaskArgs(args); } catch { return coreTaskMain("task", args, options); }
  const operation = parsed.positionals.join(" ");
  if (parsed.values["source-ref"] !== undefined && (parsed.values.file !== undefined || !SOURCE_REF_COMMANDS.includes(operation))) {
    console.log(JSON.stringify({ ok: false, code: "INVALID_COMMAND", message: `--source-ref 只用在 ${SOURCE_REF_COMMANDS.join("、")} 的旗標寫法（不搭配 --file；批次請寫在每一筆裡）` }));
    return 1;
  }
  let echo;
  const flagEnvelope = (operation, values, state) => {
    const resolved = withSourceRef(operation, values);
    echo = resolved.echo;
    return forkFlagEnvelope(operation, resolved.values, state);
  };
  return coreTaskMain("task", args, { ...options, parsed, flagEnvelope, flagOptions: FORK_FLAG_OPTIONS, extraCommands: { ...DIGEST_COMMANDS, ...BATCH_COMMAND, ...PREVIEW_COMMANDS, ...RECONCILE_COMMANDS, ...OUTWARD_COMMANDS, ...ARCHIVE_COMMANDS, ...STATUS_COMMANDS }, execute: async (root, command, envelope = {}) => {
    const quota = (command === "run launch" || (command === "run start" && envelope.data?.launch)) && !args.includes("--over-quota") ? tightQuota() : null;
    if (quota) fail("QUOTA_TIGHT", quotaRefusal(quota, "--over-quota"));
    const reminders = mergeReminders(root, [{ command, data: envelope.data }]);
    const result = command === "run launch"
      ? { result: await launchTaskRun(root, envelope.data.id, taskRunHost(root)), revision: readTask(root, validateTaskState).revision, viewErrors: [] }
      : executeTaskCommand(root, command, envelope);
    for (const line of reminders) console.error(line);
    const left = (result.result?.superseded ?? result.result)?.criteriaLeft;
    if (left) console.error(`提醒（已併入）：${left.length} 項的完成條件沒有搬過去，因為新大項沒有唯一一個還沒交件的小項可以接。逐項指定：${left.map((id) => `task item cancel --id ${id} --into <接手的小項 id>`).join("；")}`);
    if (["item add", "item update", "run start"].includes(command)) codeReminder(root, envelope.data);
    if (echo !== undefined) result.source = echo;
    if (command === "run start" && envelope.data?.launch) {
      result.launch = await launchTaskRun(root, result.result.id, taskRunHost(root));
      result.revision = readTask(root, validateTaskState).revision;
    }
    return result;
  } });
}

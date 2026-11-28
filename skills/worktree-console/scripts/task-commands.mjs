import fs from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { coreTaskMain } from "./task-core-cli.mjs";
import { DIGEST_COMMANDS } from "./task-digest.mjs";
import { OUTWARD_COMMANDS } from "./task-outward.mjs";
import { RECONCILE_COMMANDS } from "./task-reconcile.mjs";
import { ARCHIVE_COMMANDS, refuseArchivedAnswer } from "./task-archive.mjs";
import { atomicWrite, writeIfChanged, taskPath, commitTask, withTaskLock, readTask, checked, fail } from "./task-store.mjs";
import { evaluateCompletion, propagateCompletion, currentReport, settleReports, superseded, isMechanicalVerifier } from "./task-completion.mjs";
import { generateTaskViews } from "./task-generated.mjs";
import { checkQueueOwner, sameIdentity, prepareHandoff, acceptHandoff, reconcileClaim, lapsedWorkerClaim } from "./task-claims.mjs";
import { activeRun, launchTaskRun, RUN_START_NEXT } from "./task-runs.mjs";
import { taskRunHost } from "./task-run-host.mjs";
import { applyTaskOperation, checkSubmissionEvidence } from "./task-core-commands.mjs";
import { quotaRefusal, tightQuota } from "./quota.mjs";
import { STATUS_COMMANDS } from "./task-status.mjs";
import { validateTaskState, DISPLAY_LIMITS } from "./task-schema.mjs";
import { nameTableFor, unknownCodes } from "./task-names.mjs";
import { acceptableUnder, commanderVerified } from "./task-accept.mjs";
import { ownerName } from "./owner-name.mjs";
import { effectiveLineId } from "./task-fork-lines.mjs";
import { FORK_FLAG_OPTIONS, FORK_COMMANDS, answerGroup, groupRequired, regroupPlan, supersedePlan, validateSupersedeSources, lineBlockers, forkOperation, bindItemLine, forkFlagEnvelope, recordedAt, checkOutcome, reviewerRole, reviewOf, checkDuplicateTitle, fitDisplay, putDisplay, pruneFullText } from "./task-fork-commands.mjs";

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
function typedOperation(root, state, command, data, now, actor, fault, submission, recovering = false) {
  const input = fitInput(command, data);
  const result = applyTyped(root, state, command, input.data, now, actor, fault, submission, recovering);
  input.place(state, result);
  return result;
}
function applySupersede(root, state, plan, now) {
  const destination = find(state, "items", plan.destination.id);
  const sourceInfo = plan.sources.map((id) => find(state, "items", id));
  const moved = [], merged = [];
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
  return { merged, moved, cancelledGroups };
}
function applyTyped(root, state, command, data, now, actor, fault, submission, recovering) {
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
      const { at, ...decision } = data;
      keys(decision, ["id", "text", "sourceRef", "supersedes", "affectedItemIds"]);
      return add(state, "decisions", { ...decision, id: data.id ?? randomUUID(), decidedAt: recordedAt(at, now), supersedes: data.supersedes ?? [], affectedItemIds: data.affectedItemIds ?? [] });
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
        const result = applySupersede(root, state, supersedePlan(state, { from: continues, into: groupId }), now);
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
      atomicWrite(taskPath(root, `runs/${run.id}/request.json`, true), JSON.stringify(run, null, 2) + "\n", fault);
      const supersededResult = continues.length ? applySupersede(root, state, supersedePlan(state, { from: continues, into: item.parentId }), now) : undefined;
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
      add(state, "reports", report);
      run.endedAt = submittedAt; run.status = "completed";
      delete run.nextAction;
      delete run.pendingNotice;
      run.resultRef = `runs/${run.id}/result.json`;
      evaluateCompletion(root, item, report, submittedAt, review);
      checked(state, validateTaskState);
      if (!durable) atomicWrite(taskPath(root, run.resultRef, true), JSON.stringify({ run, report, submittedAt, submission, requestHash: requestHash(command, submission) }, null, 2) + "\n", fault);
      return { id: report.id, history: report.history, status: item.status };
    }
    case "report submit": {
      const { summary, ...core } = data;
      checkOutcome(core.outcome);
      if (core.review !== undefined) core.review = reviewOf(core.review);
      const result = applyTaskOperation(root, state, command, core, now);
      if (summary !== undefined) state.reports.find((report) => report.id === result.id).summary = summary;
      return result;
    }
    case "claim reconcile": return reconcileClaim(state, data, now, actor);
    case "report accept":
    case "report reject": {
      const { via, round, expect, ...rest } = data ?? {};
      if (via !== undefined && via !== "panel") fail("INVALID_COMMAND", `--via 只接受 panel（${ownerName()} 在面板上按的）`);
      // A whole round in one transaction: every report under the group the reviewer can accept now, all or nothing.
      if (round !== undefined) {
        keys(data, ["round", "by", "via", "expect"]);
        const by = reviewerRole(rest.by) ?? text(rest.by, "by");
        const group = find(state, "items", text(round, "round"));
        const reports = acceptableUnder(state, group.id, by);
        if (!reports.length) fail("NOTHING_TO_ACCEPT", `「${group.titleFull ?? group.title}」底下沒有等 ${by} 驗收的報告`);
        // What was on screen when she pressed: a report that arrived since is never accepted in her name.
        if (data.expect !== undefined && [...reports.map((entry) => entry.reportId)].sort().join() !== [...data.expect].sort().join()) fail("ROUND_CHANGED", "這一輪的待驗收報告已經變了，沒有寫入；看過新的再按");
        const accepted = reports.map(({ reportId }) => applyTyped(root, state, command, { id: reportId, by, ...(via !== undefined ? { via } : {}) }, now, actor, fault, submission, recovering).id);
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
    const result = typedOperation(root, state, command, envelope.data, now, envelope.actor, options.fault, envelope, options.recovering);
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
    console.log([`預覽（沒有寫入）：${plan.rows.length} 個未完成小項移至「${plan.destination.titleFull ?? plan.destination.title}」；確認後加 --yes。`,
      ...plan.rows.map((row) => `  ${row.id}  ${row.verdict === "merge" ? "併入" : "搬過去"} · ${row.why} · ${row.title}`)].join("\n"));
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
// Written text is never parsed to decide anything; an id with no row in the name table only earns a reminder.
function codeReminder(root, data) {
  try {
    const parts = [data, data?.changes, data?.newItem].filter((part) => part && typeof part === "object");
    const texts = parts.flatMap((part) => [part.title, part.nextAction, part.next, part.waitingOn, part.group, part.label]);
    const missing = unknownCodes(texts, nameTableFor(root));
    if (missing.length) console.error(`提醒（照樣寫入）：${missing.join("、")} 不在名稱對照表；在筆記 README 的「## 名稱對照」補一列「代號 | 名稱」，面板就會顯示成「名稱（代號）」。`);
  } catch {}
}
export async function taskMain(args, options = {}) {
  return coreTaskMain("task", args, { ...options, flagEnvelope: forkFlagEnvelope, flagOptions: FORK_FLAG_OPTIONS, extraCommands: { ...DIGEST_COMMANDS, ...PREVIEW_COMMANDS, ...RECONCILE_COMMANDS, ...OUTWARD_COMMANDS, ...ARCHIVE_COMMANDS, ...STATUS_COMMANDS }, execute: async (root, command, envelope = {}) => {
    const quota = (command === "run launch" || (command === "run start" && envelope.data?.launch)) && !args.includes("--over-quota") ? tightQuota() : null;
    if (quota) fail("QUOTA_TIGHT", quotaRefusal(quota, "--over-quota"));
    const result = command === "run launch"
      ? { result: await launchTaskRun(root, envelope.data.id, taskRunHost(root)), revision: readTask(root, validateTaskState).revision, viewErrors: [] }
      : executeTaskCommand(root, command, envelope);
    if (["item add", "item update", "run start"].includes(command)) codeReminder(root, envelope.data);
    if (command === "run start" && envelope.data?.launch) {
      result.launch = await launchTaskRun(root, result.result.id, taskRunHost(root));
      result.revision = readTask(root, validateTaskState).revision;
    }
    return result;
  } });
}

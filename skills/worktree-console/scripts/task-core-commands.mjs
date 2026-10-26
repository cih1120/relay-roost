import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { commitTask, withTaskLock, fail } from "./task-store.mjs";
import { evaluateCompletion, propagateCompletion, acceptReport, currentReport, isRemoteEvidence } from "./task-completion.mjs";
import { generateCoreViews, resolvedPath } from "./task-core-generated.mjs";

const text = (value, name) => { if (typeof value !== "string" || !value.trim()) fail("INVALID_COMMAND", `${name} 必須是非空字串`); return value; };
function keys(value, allowed) { if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_COMMAND", "指令資料必須是物件"); for (const key of Object.keys(value)) if (!allowed.includes(key)) fail("INVALID_COMMAND", `不支援欄位：${key}`); }
function find(state, collection, id) { const row = state[collection].find((entry) => entry.id === id); if (!row) fail("NOT_FOUND", `找不到 ${collection}：${id}`); return row; }
function add(state, collection, row) { text(row.id, "id"); if (state[collection].some((entry) => entry.id === row.id)) fail("DUPLICATE_ID", "ID 已存在"); state[collection].push(row); return { id: row.id }; }
const editable = ["title", "nextAction", "waitingOn", "sourceRef", "lineId", "scheduledFor", "dueAt", "revisitAt", "blockedBy"];
export function checkSubmissionEvidence(root, evidence) {
  if (!Array.isArray(evidence) || !evidence.length) return;
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(root, ".console/config.json"), "utf8")); } catch {}
  const taskRoot = fs.realpathSync(root);
  const defaults = ["board.md", "pending-owner.md", "decisions.md"];
  const views = ["boardPath", "pendingPath", "decisionsPath"].flatMap((key, index) => {
    const names = config?.[key] === undefined && key === "pendingPath" ? ["pending-owner.md", "pending-hannah.md"] : [config?.[key] ?? defaults[index]];
    return names.flatMap((name) => {
      if (typeof name !== "string") return [];
      try { return [resolvedPath(path.resolve(taskRoot, name)).toLowerCase()]; }
      catch { return []; }
    });
  });
  for (const ref of evidence) {
    if (typeof ref === "string" && !isRemoteEvidence(ref) && views.includes(resolvedPath(path.resolve(taskRoot, ref)).toLowerCase())) {
      fail("GENERATED_EVIDENCE", `「${ref}」是生成文件，不可作為證據；請提供報告檔，例如 lines/ 下的報告。`);
    }
  }
}
export function applyTaskOperation(root, state, command, data, now) {
  switch (command) {
    case "item add": {
      keys(data, ["id", "kind", "parentId", "lineId", "title", "order", "nextAction", "waitingOn", "sourceRef", "attemptId", "specRevision", "blockedBy", "completionPolicy", "scheduledFor", "dueAt", "revisitAt"]);
      const row = { ...data, id: data.id ?? randomUUID(), status: "queued", attemptId: data.attemptId ?? randomUUID(), specRevision: data.specRevision ?? 1, blockedBy: data.blockedBy ?? [] };
      return add(state, "items", row);
    }
    case "item update": {
      keys(data, ["id", "changes"]); keys(data.changes, editable);
      const item = find(state, "items", data.id);
      if (["done", "cancelled"].includes(item.status)) fail("REOPEN_REQUIRED", "已完成或取消項目須先重開");
      Object.assign(item, data.changes);
      if (data.changes.waitingOn === null) delete item.waitingOn;
      return { id: item.id };
    }
    case "item move": {
      keys(data, ["id", "parentId", "order"]);
      const item = find(state, "items", data.id);
      if (data.parentId === null) delete item.parentId;
      else if (data.parentId !== undefined) item.parentId = data.parentId;
      item.order = data.order;
      return { id: item.id };
    }
    case "item reopen": {
      keys(data, ["id", "reason", "attemptId", "specRevision", "completionPolicy"]);
      const item = find(state, "items", data.id);
      const reason = text(data.reason, "reason");
      const previousAttemptId = item.attemptId;
      item.attemptId = data.attemptId ?? randomUUID();
      if (item.attemptId === previousAttemptId || state.reports.some((report) => report.itemId === item.id && report.attemptId === item.attemptId)) fail("REUSED_ATTEMPT", "重開不可重用 attempt");
      if (data.specRevision !== undefined) {
        if (data.specRevision <= item.specRevision) fail("SPEC_REVISION", "新規格 revision 必須增加");
        item.specRevision = data.specRevision;
      }
      if (data.completionPolicy !== undefined) {
        if (data.specRevision === undefined) fail("SPEC_REVISION", "更改條件須增加 specRevision");
        item.completionPolicy = data.completionPolicy;
      }
      item.reopened = { reason, previousAttemptId };
      item.status = "queued"; item.nextAction = "依重開理由重新執行";
      delete item.review;
      for (const report of state.reports) if (report.itemId === item.id && !currentReport(item, report)) report.history = true;
      return { id: item.id, attemptId: item.attemptId };
    }
    case "item start": {
      keys(data, ["id", "next", "undo"]);
      const item = find(state, "items", data.id);
      if (item.kind !== "leaf") fail("ITEM_START", "只有小項可開始；group 的狀態由子項推算");
      if ((state.runs ?? []).some((run) => run.itemId === item.id && ["running", "unknown", "interrupted"].includes(run.status))) fail("RUN_ACTIVE", "此項目已有未收回 run，由 run 接手；不可自行開始或撤銷");
      if (data.undo) {
        const from = item.selfStarted;
        if (!from || from.attemptId !== item.attemptId || from.previousStatus !== "queued") fail("NOT_SELF_STARTED", "此項目沒有有效的自行開始紀錄，無法撤銷");
        if (item.status !== "doing") fail("STATUS_CHANGED", `項目狀態已變為 ${item.status}，不可撤銷`);
        item.status = from.previousStatus; item.nextAction = from.previousNextAction;
        delete item.selfStarted;
        return { id: item.id, status: item.status };
      }
      if (item.status !== "queued") fail("ITEM_START", `只有 queued 的小項可開始；目前是 ${item.status}`);
      item.selfStarted = { previousStatus: item.status, previousNextAction: item.nextAction, attemptId: item.attemptId };
      item.status = "doing";
      if (data.next !== undefined) item.nextAction = text(data.next, "next");
      return { id: item.id, status: item.status };
    }
    case "item cancel": {
      keys(data, ["id", "reason"]);
      const item = find(state, "items", data.id);
      if (item.kind === "group" && state.items.some((child) => child.parentId === item.id && !["done", "cancelled"].includes(child.status))) fail("ACTIVE_CHILDREN", "請先明確取消有效子項");
      item.cancellationReason = text(data.reason, "reason");
      item.status = "cancelled"; delete item.nextAction; delete item.review;
      return { id: item.id };
    }
    case "report accept": {
      keys(data, ["id", "by"]);
      const report = find(state, "reports", data.id);
      acceptReport(root, state, report, text(data.by, "by"), now);
      return { id: report.id };
    }
    case "report reject": {
      keys(data, ["id", "by", "reason"]);
      const report = find(state, "reports", data.id);
      const item = find(state, "items", report.itemId);
      if (report.history || !currentReport(item, report) || item.review?.reportId !== report.id || item.status !== "review") fail("NOT_REVIEW", "報告不是目前待驗收交付");
      if (text(data.by, "by") !== item.review.reviewer) fail("REVIEWER_MISMATCH", "必須由指定驗收者拒絕");
      report.acceptance = { status: "rejected", by: data.by, at: now, reason: text(data.reason, "reason") };
      item.status = "blocked"; item.nextAction = "依拒絕理由修正交付"; delete item.review;
      return { id: report.id };
    }
    case "report ack": {
      keys(data, ["id"]);
      const report = find(state, "reports", data.id); report.ack = true;
      return { id: report.id };
    }
    case "report submit": {
      keys(data, ["id", "itemId", "attemptId", "specRevision", "outcome", "evidence", "review"]);
      const item = find(state, "items", data.itemId);
      if (item.kind !== "leaf") fail("REPORT_ITEM", "報告必須指向小項");
      checkSubmissionEvidence(root, data.evidence);
      const report = { id: data.id ?? randomUUID(), itemId: item.id, attemptId: data.attemptId ?? item.attemptId, specRevision: data.specRevision ?? item.specRevision, outcome: data.outcome, evidence: data.evidence ?? [], ack: false, acceptance: { status: "pending" } };
      add(state, "reports", report);
      evaluateCompletion(root, item, report, now, data.review);
      return { id: report.id, history: report.history ?? false, status: item.status };
    }
    default: fail("UNKNOWN_COMMAND", "不支援的 task 指令");
  }
}
export function canonical(value) { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])); return value; }
export function executeCoreCommand(root, command, envelope = {}, options = {}) {
  const generate = (state) => generateCoreViews(root, state, options.viewFault);
  if (["read", "validate"].includes(command)) return withTaskLock(root, (state) => { const viewErrors = generate(state); return command === "read" ? { state, revision: state.revision, viewErrors } : { ok: true, revision: state.revision, viewErrors }; });
  keys(envelope, ["commandId", "expectedRevision", "actor", "data"]);
  keys(envelope.actor, ["host", "id"]); text(envelope.actor.host, "actor.host"); text(envelope.actor.id, "actor.id");
  const requestHash = createHash("sha256").update(JSON.stringify(canonical({ command, actor: envelope.actor, data: envelope.data }))).digest("hex");
  return commitTask(root, { ...envelope, command, requestHash, fault: options.fault, generate, apply(state, now) { const result = applyTaskOperation(root, state, command, envelope.data, now); propagateCompletion(state); return result; } });
}

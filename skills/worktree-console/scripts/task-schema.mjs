import { validateTaskState as validateCore, ITEM_STATUSES } from "./task-core-schema.mjs";
export { SCHEMA_VERSION, ITEM_STATUSES, ITEM_KINDS, computeProgress } from "./task-core-schema.mjs";
export const QUESTION_STATUSES = Object.freeze(["open", "answered", "withdrawn"]);
export const RUN_MODES = Object.freeze(["independent", "session-bound"]);
// running/unknown/interrupted can still deliver (see activeRun); completed and aborted are final.
export const RUN_STATUSES = Object.freeze(["running", "unknown", "interrupted", "completed", "aborted"]);
export const TERMINAL_RUN_STATUSES = Object.freeze(["completed", "aborted"]);
export const AUTHORIZATION_STATUSES = Object.freeze(["active", "used", "revoked"]);
/**
 * Panel cell limits; the ask-panel hook and the CLI clip against the same numbers. A question's text has none: it is read as a
 * whole card (question-card.mjs), and the panel row cuts it where the row ends.
 */
export const DISPLAY_LIMITS = Object.freeze({ title: 30, label: 12, nextAction: 26, waitingOn: 26, outcome: 22, summary: 22, reason: 28, launchLabel: 12, option: 24, decisionText: 60 });
const FIELD_LIMITS = DISPLAY_LIMITS;

export function validateTaskState(state) {
  return validateCore(state, {
    extraCollections: ["questions", "decisions", "authorizations", "lines", "runs", "claims"],
    displayLimit: (path) => /^\$\.decisions\[\d+\]\.text$/.test(path) ? DISPLAY_LIMITS.decisionText : FIELD_LIMITS[path.split(".").at(-1)] ?? (/\.options\[\d+\]$/.test(path) ? DISPLAY_LIMITS.option : Infinity),
    validateFields(context) {
      const { rows, indexes, each, reference, references, string, displayText, time, number, identity, enumValue, record, array, strings, error, datetime, integer, text, requireValue } = context;
      const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  each("questions", (question, path) => {
    for (const key of ["recommendation", "sourceRef"]) if (question[key] !== undefined) string(question[key], `${path}.${key}`);
    displayText(question.text, `${path}.text`);
    array(question.options, `${path}.options`).forEach((option, i) => displayText(option, `${path}.options[${i}]`));
    for (const key of ["subject", "situation", "ifUnanswered"]) if (question[key] !== undefined) displayText(question[key], `${path}.${key}`);
    if (question.via !== undefined) enumValue(question.via, `${path}.via`, ["menu"]);
    if (question.consequences !== undefined) {
      array(question.consequences, `${path}.consequences`).forEach((entry, i) => displayText(entry, `${path}.consequences[${i}]`));
      if (Array.isArray(question.consequences) && Array.isArray(question.options) && question.consequences.length !== question.options.length) error(`${path}.consequences`, "length_mismatch", "後果數必須與選項數相同");
    }
    if (question.textFull !== undefined) string(question.textFull, `${path}.textFull`);
    if (question.optionsFull !== undefined) {
      strings(question.optionsFull, `${path}.optionsFull`);
      if (Array.isArray(question.optionsFull) && Array.isArray(question.options) && question.optionsFull.length !== question.options.length) error(`${path}.optionsFull`, "length_mismatch", "完整選項數必須與選項數相同");
    }
    enumValue(question.status, `${path}.status`, QUESTION_STATUSES);
    references(question.affectedItemIds, `${path}.affectedItemIds`, "items");
    if (question.status === "answered" || question.answer !== undefined) string(question.answer, `${path}.answer`);
    if (question.status === "withdrawn" && question.withdrawnReason !== undefined) string(question.withdrawnReason, `${path}.withdrawnReason`);
    if (question.withdrawnAt !== undefined) time(question.withdrawnAt, `${path}.withdrawnAt`);
  });
  for (const name of ["decisions", "authorizations"]) each(name, (entry, path) => {
    for (const key of ["text", "sourceRef"]) string(entry[key], `${path}.${key}`);
    if (name === "decisions") displayText(entry.text, `${path}.text`, 60);
    if (entry.noWork !== undefined) string(entry.noWork, `${path}.noWork`);
    time(entry.decidedAt, `${path}.decidedAt`);
    references(entry.supersedes, `${path}.supersedes`, name);
    if (Array.isArray(entry.supersedes) && entry.supersedes.includes(entry.id)) error(`${path}.supersedes`, "self_reference", "不可取代自己");
    references(entry.affectedItemIds, `${path}.affectedItemIds`, "items");
    if (name === "decisions" && entry.sequence !== undefined) {
      const steps = entry.sequence;
      if (!Array.isArray(steps) || !steps.length || steps.length !== entry.affectedItemIds?.length ||
          steps.some((step, i) => !step || step.id !== entry.affectedItemIds[i] || !step.attemptId || !Number.isInteger(step.specRevision)) ||
          new Set(steps.map(step => step.id)).size !== steps.length)
        error(`${path}.sequence`, "invalid_sequence", "排程須對應不重複的工作及版本");
    }
    if (name === "authorizations") {
      string(entry.scope, `${path}.scope`);
      if (entry.status !== undefined) enumValue(entry.status, `${path}.status`, AUTHORIZATION_STATUSES);
      for (const key of ["expiresAt", "closedAt"]) if (entry[key] !== undefined) time(entry[key], `${path}.${key}`);
      if (entry.closedReason !== undefined) string(entry.closedReason, `${path}.closedReason`);
      if (["used", "revoked"].includes(entry.status)) time(entry.closedAt, `${path}.closedAt`);
    }
  });
  each("lines", (line, path) => {
    displayText(line.label, `${path}.label`, 12);
    if (line.labelFull !== undefined) string(line.labelFull, `${path}.labelFull`);
    if (line.status !== undefined) enumValue(line.status, `${path}.status`, ["closed"]);
    if (line.status === "closed" || line.closedAt !== undefined) time(line.closedAt, `${path}.closedAt`);
    for (const key of ["worktree", "ownerRole"]) if (line[key] !== undefined) string(line[key], `${path}.${key}`);
  });
  each("runs", (run, path) => {
    reference(run.itemId, `${path}.itemId`, "items");
    string(run.attemptId, `${path}.attemptId`);
    enumValue(run.status, `${path}.status`, RUN_STATUSES);
    if (run.label !== undefined) displayText(run.label, `${path}.label`, 12);
    if (run.resultFile !== undefined) requireValue(run.resultFile, `${path}.resultFile`, (v) => typeof v === "string" && v.startsWith("/"), "必須是絕對路徑");
    if (run.labelFull !== undefined) string(run.labelFull, `${path}.labelFull`);
    if (run.previousStatus !== undefined) enumValue(run.previousStatus, `${path}.previousStatus`, ITEM_STATUSES);
    if (run.previousNextAction !== undefined) string(run.previousNextAction, `${path}.previousNextAction`);
    if (run.status === "aborted" || run.abortReason !== undefined) string(run.abortReason, `${path}.abortReason`);
    number(run.specRevision, `${path}.specRevision`);
    identity(run.executor, `${path}.executor`);
    enumValue(run.mode, `${path}.mode`, RUN_MODES);
    if (run.owner !== undefined) identity(run.owner, `${path}.owner`);
    if (run.hostIds !== undefined && record(run.hostIds, `${path}.hostIds`)) {
      for (const key of ["pane", "ownerPane", "session", "socket", "processStart"]) if (run.hostIds[key] !== undefined) string(run.hostIds[key], `${path}.hostIds.${key}`);
      if (run.hostIds.scope !== undefined) requireValue(run.hostIds.scope, `${path}.hostIds.scope`, (v) => typeof v === "string", "必須是字串");
      if (run.hostIds.pid !== undefined) number(run.hostIds.pid, `${path}.hostIds.pid`);
    }
    if (run.launch !== undefined && record(run.launch, `${path}.launch`)) {
      const argv = array(run.launch.argv, `${path}.launch.argv`);
      if (!argv.length) error(`${path}.launch.argv`, "empty_command", "runner argv 不可為空");
      argv.forEach((arg, i) => requireValue(arg, `${path}.launch.argv[${i}]`, (v) => typeof v === "string" && !v.includes("\0"), "必須是無 NUL 的字串"));
      string(argv[0], `${path}.launch.argv[0]`);
      requireValue(run.launch.cwd, `${path}.launch.cwd`, (v) => text(v) && v.startsWith("/"), "runner cwd 必須是絕對路徑");
      displayText(run.launchLabel, `${path}.launchLabel`, 12);
      if (record(run.launch.report, `${path}.launch.report`)) {
        if (run.launch.report.evidence !== undefined) strings(run.launch.report.evidence, `${path}.launch.report.evidence`);
        const review = run.launch.report.review;
        if (review !== undefined && record(review, `${path}.launch.report.review`)) {
          string(review.reviewer, `${path}.launch.report.review.reviewer`);
          time(review.revisitAt, `${path}.launch.report.review.revisitAt`);
          displayText(review.nextAction, `${path}.launch.report.review.nextAction`, 26);
        }
      }
    }
    if (run.launchPhase !== undefined) enumValue(run.launchPhase, `${path}.launchPhase`, ["launching", "launched", "unknown"]);
    if (run.nextAction !== undefined || ["interrupted", "unknown"].includes(run.status)) displayText(run.nextAction, `${path}.nextAction`, 26);
    if (run.observedAt !== undefined) time(run.observedAt, `${path}.observedAt`);
    time(run.startedAt, `${path}.startedAt`);
    if (run.endedAt !== null) time(run.endedAt, `${path}.endedAt`);
    if (run.resultRef !== null) string(run.resultRef, `${path}.resultRef`);
    if (datetime(run.startedAt) && datetime(run.endedAt) && Date.parse(run.endedAt) < Date.parse(run.startedAt)) error(`${path}.endedAt`, "time_order", "結束時間不可早於開始時間");
    if (indexes.items.get(run.itemId)?.kind === "group") error(`${path}.itemId`, "invalid_run_item", "run 必須指向小項");
  });
  each("claims", (claim, path) => {
    for (const key of ["role", "phase"]) string(claim[key], `${path}.${key}`);
    if (claim.nextAction !== undefined || claim.phase === "unknown") displayText(claim.nextAction, `${path}.nextAction`, 26);
    if (claim.confirmedAt !== undefined) time(claim.confirmedAt, `${path}.confirmedAt`);
    identity(claim.owner, `${path}.owner`);
    number(claim.generation, `${path}.generation`);
    if (claim.successor !== null) identity(claim.successor, `${path}.successor`);
    if (claim.adoptedFrom !== undefined) identity(claim.adoptedFrom, `${path}.adoptedFrom`);
    if (claim.supersedes !== undefined) string(claim.supersedes, `${path}.supersedes`);
    if (claim.phase === "void") {
      time(claim.voidedAt, `${path}.voidedAt`); identity(claim.voidedBy, `${path}.voidedBy`);
      displayText(claim.reason, `${path}.reason`);
      // A lapsed worker handoff is voided without an authorisation and says why instead.
      if (claim.lapsed !== undefined) displayText(claim.lapsed, `${path}.lapsed`);
      else reference(claim.authorizationId, `${path}.authorizationId`, "authorizations");
    }
    if (claim.reconciled !== undefined && record(claim.reconciled, `${path}.reconciled`)) {
      time(claim.reconciled.at, `${path}.reconciled.at`); identity(claim.reconciled.by, `${path}.reconciled.by`);
      string(claim.reconciled.evidence, `${path}.reconciled.evidence`); time(claim.reconciled.promptAt, `${path}.reconciled.promptAt`);
    }
    if (claim.handoffRequest !== null && record(claim.handoffRequest, `${path}.handoffRequest`)) {
      string(claim.handoffRequest.id, `${path}.handoffRequest.id`);
      if (claim.handoffRequest.reason !== undefined) displayText(claim.handoffRequest.reason, `${path}.handoffRequest.reason`, 28);
      time(claim.handoffRequest.requestedAt, `${path}.handoffRequest.requestedAt`);
      number(claim.handoffRequest.sourceGeneration, `${path}.handoffRequest.sourceGeneration`);
      if (integer(claim.handoffRequest.sourceGeneration) && claim.handoffRequest.sourceGeneration !== claim.generation) error(`${path}.handoffRequest.sourceGeneration`, "generation_mismatch", "交接請求必須屬於此 generation");
    }
  });
      each("reports", (report, path) => {
        if (report.summary !== undefined) displayText(report.summary, `${path}.summary`);
        if (report.summaryFull !== undefined) string(report.summaryFull, `${path}.summaryFull`);
        if (report.runId !== undefined) {
          reference(report.runId, `${path}.runId`, "runs");
          const run = indexes.runs.get(report.runId);
          if (run && (run.itemId !== report.itemId || run.attemptId !== report.attemptId || run.specRevision !== report.specRevision)) error(`${path}.runId`, "run_mismatch", "報告必須符合來源 run 的項目、attempt 與規格");
        }
      });
      each("items", (item, path) => {
        if (item.lineId !== undefined && item.lineId !== null) reference(item.lineId, `${path}.lineId`, "lines");
        for (const key of ["titleFull", "nextActionFull", "waitingOnFull", "parkedReason"]) if (item[key] !== undefined) string(item[key], `${path}.${key}`);
        if (item.merged !== undefined && record(item.merged, `${path}.merged`)) {
          reference(item.merged.into, `${path}.merged.into`, "items");
          reference(item.merged.from, `${path}.merged.from`, "items");
          string(item.merged.fromTitle, `${path}.merged.fromTitle`);
          time(item.merged.at, `${path}.merged.at`);
        }
        // A missing blockedBy is reported as a missing required field; a present one is checked by the core schema.
        if (item.blockedBy === undefined) references(item.blockedBy, `${path}.blockedBy`, "items");
        // The mechanical git policy names a repo path and branch in one string; the shape is checked, git itself only runs at completion.
        if (item.kind === "leaf" && Array.isArray(item.completionPolicy)) item.completionPolicy.forEach((criterion, i) => {
          if (!object(criterion) || criterion.verifier !== "git-merged") return;
          const p = `${path}.completionPolicy[${i}]`;
          const target = typeof criterion.target === "string" ? criterion.target : "";
          const at = target.lastIndexOf("#");
          if (at <= 0 || !target.slice(0, at).startsWith("/") || !target.slice(at + 1).trim()) error(`${p}.target`, "invalid_git_target", "git-merged 條件須指定 /絕對路徑#分支");
          if (typeof criterion.expectedCommit !== "string" || !/^[0-9a-f]{7,40}$/.test(criterion.expectedCommit)) error(`${p}.expectedCommit`, "invalid_git_commit", "expectedCommit 必須是 7–40 位小寫十六進位 commit");
          if (criterion.strategy !== undefined && !["ancestor", "squash"].includes(criterion.strategy)) error(`${p}.strategy`, "invalid_git_strategy", "strategy 只接受 ancestor 或 squash");
        });
      });
    },
  });
}

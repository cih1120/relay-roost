import { validateTaskState as validateCore } from "./task-core-schema.mjs";
export { SCHEMA_VERSION, ITEM_STATUSES, ITEM_KINDS, computeProgress } from "./task-core-schema.mjs";
export const QUESTION_STATUSES = Object.freeze(["open", "answered", "withdrawn"]);
export const RUN_MODES = Object.freeze(["independent", "session-bound"]);

export function validateTaskState(state) {
  return validateCore(state, {
    extraCollections: ["questions", "decisions", "authorizations", "lines", "runs", "claims"],
    displayLimit: (path) => ({ title: 30, label: 12, nextAction: 26, waitingOn: 26, outcome: 22, text: 28, reason: 28, launchLabel: 12 })[path.split(".").at(-1)] ?? (/\.options\[\d+\]$/.test(path) ? 24 : Infinity),
    validateFields(context) {
      const { rows, indexes, each, reference, references, string, displayText, time, number, identity, enumValue, record, array, strings, error, datetime, integer, text, requireValue } = context;
      const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  each("questions", (question, path) => {
    for (const key of ["recommendation", "sourceRef"]) string(question[key], `${path}.${key}`);
    displayText(question.text, `${path}.text`, 28);
    array(question.options, `${path}.options`).forEach((option, i) => displayText(option, `${path}.options[${i}]`, 24));
    enumValue(question.status, `${path}.status`, QUESTION_STATUSES);
    references(question.affectedItemIds, `${path}.affectedItemIds`, "items");
    if (question.status === "answered" || question.answer !== undefined) string(question.answer, `${path}.answer`);
  });
  for (const name of ["decisions", "authorizations"]) each(name, (entry, path) => {
    for (const key of ["text", "sourceRef"]) string(entry[key], `${path}.${key}`);
    if (name === "decisions") displayText(entry.text, `${path}.text`, 28);
    time(entry.decidedAt, `${path}.decidedAt`);
    references(entry.supersedes, `${path}.supersedes`, name);
    if (Array.isArray(entry.supersedes) && entry.supersedes.includes(entry.id)) error(`${path}.supersedes`, "self_reference", "不可取代自己");
    references(entry.affectedItemIds, `${path}.affectedItemIds`, "items");
    if (name === "authorizations") string(entry.scope, `${path}.scope`);
  });
  each("lines", (line, path) => {
    displayText(line.label, `${path}.label`, 12);
    for (const key of ["worktree", "ownerRole"]) string(line[key], `${path}.${key}`);
  });
  each("runs", (run, path) => {
    reference(run.itemId, `${path}.itemId`, "items");
    for (const key of ["attemptId", "status"]) string(run[key], `${path}.${key}`);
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
    if (claim.handoffRequest !== null && record(claim.handoffRequest, `${path}.handoffRequest`)) {
      string(claim.handoffRequest.id, `${path}.handoffRequest.id`);
      if (claim.handoffRequest.reason !== undefined) displayText(claim.handoffRequest.reason, `${path}.handoffRequest.reason`, 28);
      time(claim.handoffRequest.requestedAt, `${path}.handoffRequest.requestedAt`);
      number(claim.handoffRequest.sourceGeneration, `${path}.handoffRequest.sourceGeneration`);
      if (integer(claim.handoffRequest.sourceGeneration) && claim.handoffRequest.sourceGeneration !== claim.generation) error(`${path}.handoffRequest.sourceGeneration`, "generation_mismatch", "交接請求必須屬於此 generation");
    }
  });
      each("reports", (report, path) => {
        if (report.runId !== undefined) {
          reference(report.runId, `${path}.runId`, "runs");
          const run = indexes.runs.get(report.runId);
          if (run && (run.itemId !== report.itemId || run.attemptId !== report.attemptId || run.specRevision !== report.specRevision)) error(`${path}.runId`, "run_mismatch", "報告必須符合來源 run 的項目、attempt 與規格");
        }
      });
      each("items", (item, path) => {
        if (item.lineId !== undefined) reference(item.lineId, `${path}.lineId`, "lines");
        if (item.blockedBy === undefined) references(item.blockedBy, `${path}.blockedBy`, "items");
      });
    },
  });
}

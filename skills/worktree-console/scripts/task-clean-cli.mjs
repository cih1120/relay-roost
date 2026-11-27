import { readCommanderScope } from "./commander-scope.mjs";
import { approveCleanup, readCleanupState } from "./task-clean-schedule.mjs";
import { applyClean, applyTrashPrune, mib, planOwnClean, planTaskClean, planTrashPrune, PRUNE_DAYS, renderPlan, restoreClean } from "./task-clean.mjs";

export function taskCleanCommand(values, { out = (line) => console.log(line), env = process.env } = {}) {
  if (values.restore) {
    const result = restoreClean(values.restore, { env });
    result.lines.forEach(out);
    return result.ok ? 0 : 1;
  }
  if (values.approve) {
    const preview = readCleanupState(env).lastPreview;
    try { approveCleanup({ env, tries: Number(env.TASK_CLEAN_APPROVE_TRIES) || 40, prune: !!values.prune }); }
    catch (error) {
      if (error.code !== "LOCKED") throw error;
      out("清理正在進行，稍後再按一次");
      return 1;
    }
    out(preview
      ? `最近一次預覽（${preview.at}）：${preview.files} 個檔、${mib(preview.bytes)}；同意後每次實際清的以當時重新規劃為準。`
      : "還沒有預覽紀錄：先跑 console.mjs task-clean 看內容，再決定是否同意。");
    out("已同意自動清理：watcher 之後每 7 天把符合規則的檔案搬到垃圾桶，並回報清單編號。");
    out(values.prune ? "也同意永久刪除：垃圾桶裡本工具搬進去超過 14 天的批次會在同一輪刪掉，刪了無法還原。" : "垃圾桶裡超過 14 天的批次不會自動永久刪除；要的話另跑 console.mjs task-clean --approve --prune。");
    return 0;
  }
  if (values.own) {
    const plan = { ...planOwnClean({ env }), trashPrune: planTrashPrune({ env }) };
    if (values.yes) return execute(plan, out, env);
    if (values.json) out(JSON.stringify(plan, null, 2));
    else renderPlan(plan, { hint: "確認後執行：console.mjs task-clean --own --yes" }).forEach(out);
    return 0;
  }
  const dir = values.dir ?? readCommanderScope().task;
  if (!dir) { out("拒絕清理：沒有給 --dir，也無法解析目前綁定的任務。"); return 1; }
  const plan = { ...planTaskClean({ dir, env }), trashPrune: planTrashPrune({ env }) };
  if (values.yes && !plan.unsupported) return execute(plan, out, env);
  if (values.json) out(JSON.stringify(plan, null, 2));
  else renderPlan(plan).forEach(out);
  return plan.unsupported ? 1 : 0;
}

export function execute(plan, out, env) {
  const pruning = (plan.trashPrune?.batches.length ?? 0) > 0;
  if (!plan.candidates.length && !plan.audit && !pruning) { out("沒有需要清理的檔案。"); return 0; }
  let failures = 0;
  if (plan.candidates.length || plan.audit) {
    const result = applyClean(plan, { env });
    out(`已搬到垃圾桶：${result.files} 個檔、${mib(result.bytes)}（${result.trashRoot}）`);
    out(`清單編號 ${result.id}；還原：console.mjs task-clean --restore ${result.id}`);
    result.failed.forEach((f) => out(`沒搬成功：${f.from}（${f.why}）`));
    failures += result.failed.length;
  }
  if (pruning) {
    const pruned = applyTrashPrune({ env });
    if (pruned.deleted.length) out(`已永久刪除 ${pruned.deleted.length} 批超過 ${PRUNE_DAYS} 天的垃圾桶清理：${pruned.files} 個檔、${mib(pruned.bytes)}（${pruned.deleted.map((b) => b.id).join("、")}）`);
    pruned.failed.forEach((f) => out(`沒刪成功：${f.root}（${f.why}）`));
    failures += pruned.failed.length;
  }
  return failures ? 1 : 0;
}

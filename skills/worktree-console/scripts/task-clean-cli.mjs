import { readCommanderScope } from "./commander-scope.mjs";
import { planTaskClean, renderPlan } from "./task-clean.mjs";

export function taskCleanCommand(values, { out = (line) => console.log(line) } = {}) {
  const dir = values.dir ?? readCommanderScope().task;
  if (!dir) { out("拒絕清理：沒有給 --dir，也無法解析目前綁定的任務。"); return 1; }
  const plan = planTaskClean({ dir });
  if (values.json) out(JSON.stringify(plan, null, 2));
  else renderPlan(plan).forEach(out);
  return plan.unsupported ? 1 : 0;
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCoreTask } from "../../skills/worktree-console/scripts/task-core-home.mjs";
import { executeCoreCommand } from "../../skills/worktree-console/scripts/task-core-commands.mjs";
import { upgradeTask } from "../../skills/worktree-console/scripts/task-upgrade.mjs";
import { readTask } from "../../skills/worktree-console/scripts/task-store.mjs";
import { validateTaskState } from "../../skills/worktree-console/scripts/task-schema.mjs";

export const consoleScript = fileURLToPath(new URL("../../skills/worktree-console/scripts/console.mjs", import.meta.url));
const policy = [{ criterion: "內容符合規格", target: "result.txt", evidenceType: "semantic", verifier: "Morgan" }];

/** A task folder in a temp dir; `upgraded` false leaves the reduced (core) shape. Children never see HERDR_* variables. */
export function makeTask(t, { upgraded = true, leaves = ["leaf-a", "leaf-b"] } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-cmd-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries({ ...process.env, WORKTREE_CONSOLE_HOME: path.join(home, "home"), WORKTREE_CONSOLE_TASKS_DIR: path.join(home, "tasks") }).filter(([key]) => !/^HERDR_|^ORCA_/.test(key)));
  const root = createCoreTask("指令測試任務", { env, bind: (r) => r });
  leaves.forEach((id, order) => executeCoreCommand(root, "item add", { commandId: `add-${id}`, expectedRevision: readTask(root).revision, actor: { host: "t", id: "t" }, data: { id, kind: "leaf", title: `工作 ${id}`, order, nextAction: "執行工作", sourceRef: "README.md", completionPolicy: policy } }));
  if (upgraded) upgradeTask(root);
  return { root, env, home, state: () => readTask(root, upgraded ? validateTaskState : undefined) };
}
/** One CLI call; always bounded and killed on timeout. */
export function cli(task, args) {
  const run = spawnSync(process.execPath, [consoleScript, "task", ...args, "--dir", task.root], { encoding: "utf8", env: task.env, timeout: 30000, killSignal: "SIGKILL" });
  let json = null;
  try { json = JSON.parse(run.stdout.trim().split("\n").at(-1)); } catch {}
  return { status: run.status, json, stdout: run.stdout, stderr: run.stderr };
}
export const read = (file) => fs.readFileSync(file, "utf8");

/** The card flags `task question ask` requires, for a question with `optionCount` options (consequences match the option order). */
export function cardFlags(optionCount = 0, { subject = "測試事項", situation = "目前的情形", ifUnanswered = "照建議做" } = {}) {
  return ["--subject", subject, "--situation", situation, ...Array.from({ length: optionCount }, (_, i) => ["--consequence", `選第 ${i + 1} 個的後果`]).flat(), "--if-unanswered", ifUnanswered];
}

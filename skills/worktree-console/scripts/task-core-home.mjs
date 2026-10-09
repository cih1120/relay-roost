import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite, taskPath, readTask, checked, fail } from "./task-store.mjs";
import { generateCoreViews } from "./task-core-generated.mjs";
export const modeHome = (env = process.env) => path.resolve(env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config/worktree-console"));
export function readTaskMode(env = process.env) {
  const file = path.join(modeHome(env), "fork-task-mode.json");
  let bytes;
  try { bytes = fs.readFileSync(file, "utf8"); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const shared = path.join(modeHome(env), "task-mode.json");
    let legacy;
    try { legacy = JSON.parse(fs.readFileSync(shared, "utf8")); }
    catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    if (typeof legacy?.enabled !== "boolean") return { enabled: false, todoGraph: false };
    try { fs.copyFileSync(shared, file, fs.constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    bytes = fs.readFileSync(file, "utf8");
  }
  const config = JSON.parse(bytes);
  if (typeof config.enabled !== "boolean") fail("INVALID_CONFIG", "任務設定缺少 enabled");
  return config;
}
export const tasksDirectory = (env = process.env) => path.resolve(env.WORKTREE_CONSOLE_TASKS_DIR || readTaskMode(env).tasksDir || path.join(modeHome(env), "fork-tasks"));
export function writeTaskMode(changes, env = process.env) { const config = { ...readTaskMode(env), ...changes }; fs.mkdirSync(modeHome(env), { recursive: true }); atomicWrite(path.join(modeHome(env), "fork-task-mode.json"), JSON.stringify(config, null, 2) + "\n"); return config; }
export function selectedTask(env = process.env) { const mode = readTaskMode(env); if (!mode.enabled) return null; if (!mode.task) fail("TASK_REQUIRED", "請先 task-new <名稱> 或 task-bind <資料夾>"); try { const root = fs.realpathSync(mode.task); readTask(root); return root; } catch (error) { fail("INVALID_BINDING", `任務綁定失效，請重新 task-bind：${error.message}`); } }
export function bindCoreTask(folder, env = process.env) { const root = fs.realpathSync(folder); readTask(root); writeTaskMode({ enabled: true, task: root }, env); return root; }
export function createCoreTask(title, { env = process.env, now = new Date(), bind = (root) => bindCoreTask(root, env) } = {}) {
  const time = now.toISOString();
  const taskId = randomUUID();
  const state = checked({ schemaVersion: 1, taskId, revision: 0, title, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, createdAt: time, updatedAt: time, items: [], reports: [], events: [{ id: randomUUID(), revision: 0, entity: { type: "task", id: taskId }, actor: { host: "local", id: "task-new" }, occurredAt: time, recordedAt: time, commandId: randomUUID(), command: "建立任務" }] });
  fs.mkdirSync(tasksDirectory(env), { recursive: true });
  const root = path.join(tasksDirectory(env), taskId); fs.mkdirSync(root);
  atomicWrite(taskPath(root, ".console/config.json", true), JSON.stringify({ todoGraph: readTaskMode(env).todoGraph ?? false, boardPath: "board.md" }) + "\n");
  atomicWrite(taskPath(root, "task-state.json"), JSON.stringify(state, null, 2) + "\n");
  fs.writeFileSync(taskPath(root, "README.md"), `# ${title}\n\n## 目的\n\n${title}\n\n## 範圍\n\n依已確認需求拆成可驗收待辦；進度只由 CLI 維護。\n\n## 規格入口\n\n有規格時在此連結。board.md 為生成的離線快照，不回寫。\n`);
  const errors = generateCoreViews(root, state); if (errors.length) fail("GENERATED_VIEW", errors.join("\n"));
  return bind(fs.realpathSync(root));
}

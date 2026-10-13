import fs from "node:fs";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { withTaskLock, readTask, fail } from "./task-store.mjs";
import { validateTaskState as validateFork } from "./task-schema.mjs";
import { validateTaskState as validateCore } from "./task-core-schema.mjs";
import { generateTaskViews } from "./task-generated.mjs";
import { readTaskMode } from "./task-core-home.mjs";
import { readCommanderScope } from "./commander-scope.mjs";

const FORK_COLLECTIONS = ["questions", "decisions", "authorizations", "lines", "runs", "claims"];
const isFull = (state) => FORK_COLLECTIONS.every((name) => state?.[name] !== undefined);
// A task is read as core while it is reduced and as fork once every fork collection exists, so one transaction can cross the boundary.
const validateEither = (state) => (isFull(state) ? validateFork(state) : validateCore(state));
const filled = (state) => {
  const next = structuredClone(state);
  for (const name of FORK_COLLECTIONS) next[name] ??= [];
  return next;
};

function describe(state, error) {
  const match = /^\$\.(\w+)\[(\d+)\]/.exec(error.path);
  const owner = match ? state[match[1]]?.[Number(match[2])]?.id ?? `${match[1]}[${match[2]}]` : "task";
  const width = /^(\d+) 格，最多 (\d+) 格/.exec(error.message);
  return { id: owner, field: error.path.replace(/^\$\./, ""), code: error.code, length: width ? Number(width[1]) : null, limit: width ? Number(width[2]) : null, message: error.message };
}

export function checkTask(root) {
  const state = readTask(root, validateEither);
  const next = filled(state);
  const verdict = validateFork(next);
  if (!verdict.ok) return { ok: false, violations: verdict.errors.map((error) => describe(next, error)) };
  return { ok: true, upgraded: false, needed: !isFull(state), revision: state.revision };
}

export function upgradeTask(root) {
  return withTaskLock(root, (state, commit) => {
    const next = filled(state);
    const verdict = validateFork(next);
    if (!verdict.ok) return { ok: false, violations: verdict.errors.map((error) => describe(next, error)) };
    // A stored receipt is only a replay once the state is already full; a state that lost a collection is upgraded for real.
    if (isFull(state)) {
      const replay = state.events.some((event) => event.commandId.startsWith(`task-upgrade:${state.taskId}`) && event.result !== undefined);
      return { ok: true, upgraded: false, needed: false, ...(replay ? { replay: true } : {}), revision: state.revision };
    }
    const commandId = `task-upgrade:${state.taskId}:${state.revision}`;
    const committed = commit({
      commandId, command: "task upgrade", expectedRevision: state.revision, actor: { host: "local", id: "task-upgrade" },
      requestHash: createHash("sha256").update(commandId).digest("hex"),
      apply: (draft) => { for (const name of FORK_COLLECTIONS) draft[name] ??= []; return { upgraded: true }; },
      generate: (draft) => generateTaskViews(root, draft),
    });
    return { ok: true, upgraded: !committed.replay, replay: committed.replay, revision: committed.revision, viewErrors: committed.viewErrors };
  }, validateEither);
}

export function taskUpgradeMain(args, env = process.env) {
  try {
    const { values } = parseArgs({ args, options: { dir: { type: "string" }, check: { type: "boolean" } } });
    let dir = values.dir;
    if (!dir && env.HERDR_PANE_ID) {
      const scope = readCommanderScope({ env });
      if (scope.reason || !scope.task) fail("TASK_REQUIRED", `${scope.reason ? `任務綁定失效：${scope.reason}` : "本 pane 尚未綁定任務"}；請 task-bind <資料夾> 或 --dir <資料夾>。`);
      dir = scope.task;
    }
    dir ??= readTaskMode(env).task;
    if (!dir) fail("TASK_REQUIRED", "用法：task-upgrade [--dir <資料夾>] [--check]；Herdr pane 內必須明確給 --dir");
    const root = fs.realpathSync(dir);
    const result = values.check ? checkTask(root) : upgradeTask(root);
    if (!result.ok) {
      for (const v of result.violations) console.log([v.id, v.field, v.length === null ? `${v.code}：${v.message}` : `${v.length} 格`, v.limit === null ? "" : `上限 ${v.limit} 格`].filter(Boolean).join("\t"));
      console.error(`${result.violations.length} 項不合 fork 限制；未寫入任何東西。`);
      return 1;
    }
    console.log(JSON.stringify({ ok: true, task: root, ...result, viewErrors: undefined }));
    if (result.viewErrors?.length) console.error(`state upgraded; only the view failed: ${result.viewErrors.join("; ")}`);
    return result.viewErrors?.length ? 2 : 0;
  } catch (error) {
    console.log(JSON.stringify({ ok: false, code: error.code ?? "ERROR", message: error.message, errors: error.errors }));
    return 1;
  }
}

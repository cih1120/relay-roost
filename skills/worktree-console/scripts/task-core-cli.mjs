import fs from "node:fs";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { readTask, taskPath, fail } from "./task-store.mjs";
import { readTaskMode, writeTaskMode, createCoreTask, bindCoreTask, selectedTask } from "./task-core-home.mjs";
import { executeCoreCommand } from "./task-core-commands.mjs";
import { renderTaskGraph, taskStateView } from "./task-core-generated.mjs";
export function parseCoreTaskArgs(args, extraOptions = {}) {
  const strings = ["dir", "file", "id", "item", "parent", "title", "next", "source", "criterion", "target", "verifier", "evidence-type", "evidence", "reviewer", "revisit", "by", "reason", "attempt", "spec-revision", "order", "outcome", "tasks-dir", "columns", "section"];
  const options = Object.fromEntries(strings.map((key) => [key, { type: "string" }]));
  for (const key of ["todo-graph", "json", "expand", "timeline", "undo"]) options[key] = { type: "boolean" };
  return parseArgs({ args, allowPositionals: true, options: { ...options, ...extraOptions } });
}
export async function coreTaskMain(command, args, { env = process.env, execute = executeCoreCommand, parsed, render = renderTaskGraph, view = taskStateView, bindCreated, flagEnvelope, flagOptions } = {}) {
  try {
    const { values: v, positionals: p } = parsed ?? parseCoreTaskArgs(args, flagOptions);
    let result;
    if (command === "task-mode") {
      if (!["enable", "disable", "read"].includes(p[0])) fail("INVALID_COMMAND", "用法：task-mode enable [--todo-graph]、disable 或 read");
      result = p[0] === "read" ? readTaskMode(env) : writeTaskMode({ enabled: p[0] === "enable", ...(v["todo-graph"] !== undefined ? { todoGraph: v["todo-graph"] } : {}), ...(v["tasks-dir"] ? { tasksDir: v["tasks-dir"] } : {}) }, env);
    } else if (command === "task-new") result = { task: createCoreTask(p.join(" "), { env, bind: bindCreated }), next: "console.mjs task item add --title <名稱> --criterion <完成條件>" };
    else if (command === "task-bind") { if (p.length !== 1) fail("INVALID_COMMAND", "用法：task-bind <資料夾>"); result = { task: bindCoreTask(p[0], env) }; }
    else {
      const root = v.dir ?? selectedTask(env); if (!root) fail("TASK_REQUIRED", "請先 task-new 或 task-bind 明確啟用任務模式");
      if (command === "task-todos") {
        const result = await execute(root, "read");
        const { state } = result;
        const file = taskPath(root, ".console/config.json");
        const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
        console.log(v.json ? JSON.stringify(view(state)) : render(state, { graph: config.todoGraph ?? false, timeline: v.timeline || config.todoGraph }));
        for (const error of [...(result.viewErrors ?? []), ...(result.collectionErrors ?? [])]) console.error(error);
        return result.viewErrors?.length || result.collectionErrors?.length ? 2 : 0;
      }
      let operation = p.join(" ");
      if (operation === "digest") {
        const result = await execute(root, "read");
        const errors = [...(result.viewErrors ?? []), ...(result.collectionErrors ?? [])];
        if (errors.length) {
          console.log(JSON.stringify({ ok: false, viewErrors: result.viewErrors, collectionErrors: result.collectionErrors }));
          return 2;
        }
        console.log((await import("./task-digest.mjs")).renderDigest(result.state, { dir: root, section: v.section }));
        return 0;
      }
      const state = readTask(root);
      let envelope = v.file ? JSON.parse(fs.readFileSync(v.file, "utf8")) : null;
      const custom = !envelope && !["read", "validate"].includes(operation) ? flagEnvelope?.(operation, v, state) : null;
      if (custom) {
        operation = custom.operation ?? operation;
        envelope = { commandId: randomUUID(), expectedRevision: state.revision, actor: custom.actor ?? { host: "local", id: "task-cli" }, data: custom.data };
      } else if (!envelope && !["read", "validate"].includes(operation)) {
        const data = {};
        if (v.id) data.id = v.id;
        if (operation === "item add") {
          Object.assign(data, { kind: v.criterion ? "leaf" : "group", title: v.title, nextAction: v.next ?? "依完成條件執行", sourceRef: v.source ?? "README.md", order: v.order === undefined ? Math.max(-1, ...state.items.filter((item) => item.parentId === v.parent).map((item) => item.order)) + 1 : Number(v.order) });
          if (v.parent) data.parentId = v.parent;
          if (v.criterion) data.completionPolicy = [{ criterion: v.criterion, target: v.target ?? v.criterion, evidenceType: v["evidence-type"] ?? "report", verifier: v.verifier ?? "human" }];
        } else if (operation === "report submit") {
          Object.assign(data, { itemId: v.item, outcome: v.outcome ?? "success", evidence: v.evidence ? [v.evidence] : [] });
          if (v.attempt) data.attemptId = v.attempt;
          if (v["spec-revision"]) data.specRevision = Number(v["spec-revision"]);
          if (v.reviewer) data.review = { reviewer: v.reviewer, revisitAt: v.revisit ?? new Date(Date.now() + 86400000).toISOString(), nextAction: v.next ?? "核對完成證據" };
        } else if (operation === "item start") { if (v.next) data.next = v.next; if (v.undo) data.undo = true; }
        else if (operation === "item update") data.changes = { ...(v.title ? { title: v.title } : {}), ...(v.next ? { nextAction: v.next } : {}) };
        else if (operation === "item move") { data.order = Number(v.order); data.parentId = v.parent ?? null; }
        else if (["item reopen", "item cancel", "report reject"].includes(operation)) data.reason = v.reason;
        if (v.by) data.by = v.by;
        envelope = { commandId: randomUUID(), expectedRevision: state.revision, actor: { host: "local", id: "task-cli" }, data };
      }
      result = await execute(root, operation, envelope ?? {});
    }
    console.log(JSON.stringify(result)); return result.viewErrors?.length || result.collectionErrors?.length ? 2 : 0;
  } catch (error) { console.log(JSON.stringify({ ok: false, code: error.code ?? "ERROR", message: error.message, errors: error.errors })); return 1; }
}

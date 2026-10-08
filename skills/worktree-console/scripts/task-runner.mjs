#!/usr/bin/env node
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { atomicWrite, taskPath, readTask, fail } from "./task-store.mjs";
import { executeTaskCommand } from "./task-commands.mjs";

const [root, id] = process.argv.slice(2);
try {
  const request = JSON.parse(fs.readFileSync(taskPath(root, `runs/${id}/request.json`), "utf8"));
  const run = readTask(root).runs.find((entry) => entry.id === id);
  if (!run || request.id !== id || request.attemptId !== run.attemptId || request.specRevision !== run.specRevision || !request.launch) fail("REQUEST_MISMATCH", "runner 請求身分不符");
  const start = spawnSync("ps", ["-p", String(process.pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } });
  if (start.status !== 0 || !start.stdout.trim()) fail("RUN_IDENTITY", "無法核對 runner 身分");
  const hostIds = { ...request.hostIds, ownerPane: request.hostIds.pane, pane: process.env.HERDR_PANE_ID,
    pid: process.pid, processStart: start.stdout.trim() };
  atomicWrite(taskPath(root, `runs/${id}/launch-receipt.json`, true), JSON.stringify({ runId: id, attemptId: run.attemptId, hostIds }) + "\n");
  const output = fs.openSync(taskPath(root, `runs/${id}/output.log`, true), "a");
  let result;
  try { result = spawnSync(request.launch.argv[0], request.launch.argv.slice(1), { cwd: request.launch.cwd, stdio: ["ignore", output, output], detached: false }); }
  finally { fs.closeSync(output); }
  const data = { ...request.launch.report, id, reportId: `${id}-report`, outcome: result.status === 0 ? "success" : "failure" };
  data.evidence = [...(data.evidence ?? []), `runs/${id}/output.log`];
  const submission = { commandId: `run:${id}:result`, actor: request.executor, data };
  atomicWrite(taskPath(root, `runs/${id}/submission.json`, true), JSON.stringify({ run: { id, itemId: run.itemId, attemptId: run.attemptId, specRevision: run.specRevision }, submission, endedAt: new Date().toISOString() }) + "\n");
  const committed = executeTaskCommand(root, "run submit", { ...submission, expectedRevision: readTask(root).revision });
  console.log(JSON.stringify(committed));
} catch (error) {
  console.error(`執行者：${error.message}；請讀取任務補收結果。`);
  process.exitCode = 1;
}

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { taskPath, fail } from "./task-store.mjs";
import { runHerdr, herdrTerminals } from "./herdr.mjs";
import { checkMutation } from "./commander-scope.mjs";
import { inspectLocalRun } from "./task-runs.mjs";

const runner = fileURLToPath(new URL("./task-runner.mjs", import.meta.url));
const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function guard(run, target) {
  const result = checkMutation(herdrTerminals, target, target.continuationOf ? { sourceSessionId: run.owner.id } : { sessionId: run.owner.id });
  if (!result.ok) fail("HOST_SCOPE", result.reason);
}
function receipt(root, run, pane) {
  const file = taskPath(root, `runs/${run.id}/launch-receipt.json`);
  if (!fs.existsSync(file)) return null;
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (value.runId !== run.id || value.attemptId !== run.attemptId || value.hostIds?.pane !== pane) fail("RECEIPT_MISMATCH", "runner 啟動回條身分不符");
  return { verified: true, externalRunner: run.mode === "independent" && pane !== (run.hostIds.ownerPane ?? run.hostIds.pane), hostIds: value.hostIds };
}

// Independent execution lives in its own host pane, not a detached child of the commander.
export function taskRunHost(root) {
  return {
    async launch(run) {
      if (!run.launch) fail("LAUNCH_REQUIRED", "須提供 runner argv");
      const source = run.hostIds.pane;
      if (!source || process.env.HERDR_ENV !== "1") fail("HOST_REQUIRED", "runner 啟動須有 herdr 來源 pane");
      guard(run, { handle: source });
      let pane = source;
      if (run.mode === "independent") {
        const created = runHerdr(["tab", "create", "--cwd", run.launch.cwd, "--label", run.launchLabel, "--no-focus"]);
        pane = created.ok ? created.result?.root_pane?.pane_id : null;
        if (!pane) return null;
        guard(run, { handle: pane, continuationOf: source });
        const command = ["env", `HERDR_PANE_ID=${pane}`, process.execPath, runner, root, run.id].map(quote).join(" ");
        const sent = runHerdr(["pane", "send-text", pane, command]);
        if (!sent.ok) return { hostIds: { pane } };
        guard(run, { handle: pane, continuationOf: source });
        if (!runHerdr(["pane", "send-keys", pane, "Enter"]).ok) return { hostIds: { pane } };
      } else {
        const log = fs.openSync(taskPath(root, `runs/${run.id}/runner.log`, true), "a");
        try {
          const child = spawn(process.execPath, [runner, root, run.id], { cwd: run.launch.cwd, stdio: ["ignore", log, log], detached: false });
          child.on("error", () => {}); // Missing receipt leaves the durable request unknown.
          child.unref();
        } finally { fs.closeSync(log); }
      }
      for (let i = 0; i < 100; i++) {
        const observed = receipt(root, run, pane);
        if (observed) return observed;
        await sleep(20);
      }
      return { hostIds: { pane } };
    },
    async inspect(run) {
      const snapshot = runHerdr(["api", "snapshot"]);
      let pane = run.hostIds.pane;
      if (run.mode === "independent") {
        if (!snapshot.ok) return null;
        const matches = snapshot.result?.snapshot?.panes?.filter((entry) => entry.label === run.launchLabel && (entry.foreground_cwd || entry.cwd) === run.launch.cwd) ?? [];
        if (matches.length !== 1) return null;
        pane = matches[0].pane_id;
      }
      const observed = receipt(root, run, pane);
      if (!observed) return null;
      return { ...observed, status: inspectLocalRun({ ...run, hostIds: observed.hostIds }, snapshot.ok ? snapshot.result?.snapshot : null) };
    },
  };
}

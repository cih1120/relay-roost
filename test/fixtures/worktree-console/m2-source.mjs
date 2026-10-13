import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { closeTaskSource } from "../../../skills/worktree-console/scripts/task-handoff.mjs";
import { fileURLToPath } from "node:url";
import { readTask } from "../../../skills/worktree-console/scripts/task-store.mjs";
import { runHerdr } from "../../../skills/worktree-console/scripts/herdr.mjs";

const root = process.argv[2];
const parent = Number(process.argv[3]);
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
// Detached, so the test cannot count on a signal if it dies early: leave when the test process is gone or after a hard deadline.
const bye = () => { child.kill("SIGKILL"); process.exit(0); };
setTimeout(bye, 120_000).unref();
setInterval(() => { try { process.kill(parent, 0); } catch { bye(); } }, 200);
// The test waits for this file to exist and then parses it, so it must appear complete: write aside, then rename.
fs.writeFileSync(path.join(root, "source-ready.tmp"), JSON.stringify({ sourcePid: process.pid, childPid: child.pid }));
fs.renameSync(path.join(root, "source-ready.tmp"), path.join(root, "source-ready.json"));
const timer = setInterval(async () => {
  if (!fs.existsSync(path.join(root, "close-source"))) return;
  clearInterval(timer);
  if (process.env.M2_SOURCE_STOP_INPUT) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../../../hooks/auto-handoff.mjs", import.meta.url)), "stop"],
      { env: process.env, encoding: "utf8", input: process.env.M2_SOURCE_STOP_INPUT });
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    return;
  }
  const claim = readTask(root).claims[0];
  await closeTaskSource({ root, owner: claim.owner, claim }, {
    external: true,
    inspectRun: async () => "dead",
    notify: async () => {},
    close() {
      const result = runHerdr(["pane", "close", claim.hostIds.pane]);
      if (!result.ok) throw new Error(JSON.stringify(result.error));
    },
  });
}, 20);

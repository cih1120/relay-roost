import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { closeTaskSource } from "../../../skills/worktree-console/scripts/task-handoff.mjs";
import { fileURLToPath } from "node:url";
import { readTask } from "../../../skills/worktree-console/scripts/task-store.mjs";
import { runHerdr } from "../../../skills/worktree-console/scripts/herdr.mjs";

const root = process.argv[2];
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(path.join(root, "source-ready.json"), JSON.stringify({ sourcePid: process.pid, childPid: child.pid }));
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

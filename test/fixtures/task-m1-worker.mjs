import "./isolate-env.mjs";
import fs from "node:fs";
import path from "node:path";
import { executeTaskCommand } from "../../skills/worktree-console/scripts/task-commands.mjs";
const [root, stage, envelopePath, command = "item add"] = process.argv.slice(2);
const envelope = JSON.parse(fs.readFileSync(envelopePath, "utf8"));
try {
  const result = executeTaskCommand(root, command, envelope, { fault(point, file) {
    if (point === stage && (path.basename(file) === "task-state.json" || stage === "afterReclaimGate")) process.kill(process.pid, "SIGKILL");
  } });
  console.log(JSON.stringify(result));
} catch (error) { console.log(JSON.stringify({ code: error.code, message: error.message })); process.exitCode = 1; }

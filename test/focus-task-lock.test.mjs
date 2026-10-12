import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { scenario } from "./fixtures/task-m3b-scenarios.mjs";

const storeUrl = new URL("../skills/worktree-console/scripts/task-store.mjs", import.meta.url).href;
const holder = `import { withTaskLock } from ${JSON.stringify(storeUrl)};
withTaskLock(process.argv[1], () => { console.log("locked"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); });`;

test("焦點輪詢遇到寫入者短暫持有交易鎖時等它放開，不當成輪詢失敗", async () => {
  const s = scenario(1);
  const child = spawn(process.execPath, ["--input-type=module", "-e", holder, s.root], { env: s.env });
  try {
    await new Promise((resolve, reject) => { child.stdout.once("data", resolve); child.once("exit", () => reject(new Error("鎖持有者提早結束"))); });
    const poll = s.poll();
    assert.equal(poll.active, true);
    assert.ok(poll.taskBoard.sections.length > 0);
  } finally {
    child.kill();
    s.cleanup();
  }
});

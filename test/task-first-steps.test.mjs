import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const consolePath = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));

test("新任務：task-new 印的下一步照著做就能用，升級前每個完整任務才有的指令都說要先升級", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "first-steps-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [consolePath, ...args], { encoding: "utf8", env: { ...process.env, HOME: home, RELAY_ROOST_HOME: path.join(home, "rr") } });
  const made = JSON.parse(run("task-new", "登入改善").stdout);
  assert.match(made.next, new RegExp(`^console\\.mjs task-upgrade --dir ${made.task}；`));
  for (const operation of ["status", "brief", "handoff-doc", "archive", "batch", "snapshot", "reconcile", "notes-sync", "outward list", "outward settle", "run launch"]) {
    const res = run("task", ...operation.split(" "), "--dir", made.task);
    assert.equal(res.status, 1, operation);
    assert.equal(JSON.parse(res.stdout).code, "UPGRADE_REQUIRED", operation);
  }
  assert.equal(run("task-upgrade", "--dir", made.task).status, 0);
  const added = run("task", "item", "add", "--dir", made.task, "--group-title", "登入頁", "--title", "整理錯誤訊息", "--criterion", "每種錯誤都有文字", "--next", "列出現有錯誤");
  assert.equal(added.status, 0, added.stdout);
  assert.match(run("task", "status", "--dir", made.task).stdout, /^# 📍 狀況｜登入改善｜/);
});

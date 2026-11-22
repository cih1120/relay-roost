import "./fixtures/isolate-env.mjs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { presenceMain, readPresence } from "../skills/worktree-console/scripts/presence.mjs";

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "presence-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { WORKTREE_CONSOLE_HOME: home };
  const output = [];
  return { home, env, output, run: (...args) => presenceMain(args, { env, print: (text) => output.push(text) }) };
}

test("離線／在線／狀態完整往返", (t) => {
  const f = fixture(t);
  assert.equal(f.run("offline", "--no-handoff", "--reason", "去睡了"), 0);
  const offline = readPresence(f.env);
  assert.deepEqual(offline, { offline: true, noHandoff: true, since: offline.since, reason: "去睡了" });
  assert.ok(Number.isFinite(Date.parse(offline.since)));
  assert.equal(f.run("status"), 0);
  assert.match(f.output.at(-2), /離線.*去睡了.*不交接：開/);
  assert.equal(f.run("no-handoff", "off"), 0);
  assert.equal(readPresence(f.env).offline, true);
  assert.equal(readPresence(f.env).noHandoff, false);
  assert.equal(f.run("online"), 0);
  assert.deepEqual(readPresence(f.env), { offline: false, noHandoff: false, since: null, reason: null });
  assert.equal(f.run("offline", "--錯誤"), 1);
  assert.equal(readPresence(f.env).offline, false);
});

test("損壞的 presence 檔案視為在線", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.home, "presence.json"), "{壞掉");
  assert.deepEqual(readPresence(f.env), { offline: false, noHandoff: false, since: null, reason: null });
});

test("狀態明示離線不是授權", (t) => {
  const f = fixture(t);
  f.run("status");
  assert.equal(f.output[1], "離線不是授權：推送、部署、合併、改設定仍等本人明確點頭。");
});

test("console.mjs owner (and its old name owner) passes --no-handoff and --reason through", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-presence-cli-"));
  try {
    const script = new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url).pathname;
    const env = { ...process.env, WORKTREE_CONSOLE_HOME: home };
    const run = (name, ...args) => spawnSync(process.execPath, [script, name, ...args], { env, encoding: "utf8" });
    const offline = run("owner", "offline", "--no-handoff", "--reason", "去睡了");
    assert.equal(offline.status, 0, offline.stdout + offline.stderr);
    assert.match(offline.stdout, /^使用者：離線（自 .*，原因：去睡了）；不交接：開/);
    assert.deepEqual([readPresence({ WORKTREE_CONSOLE_HOME: home }).noHandoff, readPresence({ WORKTREE_CONSOLE_HOME: home }).reason], [true, "去睡了"]);
    assert.equal(run("owner", "online").status, 0);
    assert.equal(readPresence({ WORKTREE_CONSOLE_HOME: home }).offline, false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

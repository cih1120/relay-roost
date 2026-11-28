import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { QUOTA_TIGHT_PCT, quotaFile, quotaLine, tightQuota } from "../skills/worktree-console/scripts/quota.mjs";
import { consoleScript, makeTask, cli } from "./fixtures/task-cli.mjs";

function snapshot(t, five, ageSeconds = 60) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-quota-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "claude-rate-limits.json");
  fs.writeFileSync(file, JSON.stringify({ at: Math.floor(Date.now() / 1000) - ageSeconds, five_hour: five, seven_day: 10 }));
  return file;
}

test("5 小時用量 ≥85% 且讀數 15 分鐘內才算緊；缺檔、過舊或沒數字都不擋", (t) => {
  const env = (file) => ({ WORKTREE_CONSOLE_RATE_LIMITS: file });
  assert.deepEqual(tightQuota(env(snapshot(t, 91.4))).fiveHour, 91);
  assert.equal(tightQuota(env(snapshot(t, QUOTA_TIGHT_PCT))).fiveHour, 85);
  assert.equal(tightQuota(env(snapshot(t, 84.9))), null);
  assert.equal(tightQuota(env(snapshot(t, 99, 16 * 60))), null, "過舊的讀數不擋");
  assert.equal(tightQuota(env(snapshot(t, null))), null);
  assert.equal(tightQuota(env("/nonexistent/limits.json")), null);
  assert.equal(quotaLine({ fiveHour: 91 }), "5 小時額度已用 91%：暫停開新 worker");
});

test("沒設環境變數時讀設定檔的 rateLimitsFile（可用 ~/），兩者都沒有就不檢查", (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-quota-home-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { RELAY_ROOST_HOME: path.join(home, "state") };
  assert.equal(quotaFile(env, home), null, "沒有預設路徑");
  assert.equal(tightQuota(env), null);
  fs.mkdirSync(env.RELAY_ROOST_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.RELAY_ROOST_HOME, "config.json"), JSON.stringify({ rateLimitsFile: "~/limits.json" }));
  assert.equal(quotaFile(env, home), path.join(home, "limits.json"));
  const file = snapshot(t, 93);
  fs.writeFileSync(path.join(env.RELAY_ROOST_HOME, "config.json"), JSON.stringify({ rateLimitsFile: file }));
  assert.equal(tightQuota(env).fiveHour, 93);
  assert.equal(quotaFile({ ...env, RELAY_ROOST_RATE_LIMITS: "/env/wins.json" }, home), "/env/wins.json", "環境變數優先");
  assert.equal(quotaFile({ ...env, WORKTREE_CONSOLE_RATE_LIMITS: "~/old.json" }, home), path.join(home, "old.json"), "舊變數名也認，~/ 展開");
  assert.equal(quotaFile({ ...env, DISPATCH_RATE_LIMITS_FILE: "/x.json" }, home), file, "不讀外部工具的變數");
});

test("額度緊時 open、start 與外派啟動都拒絕並說怎麼放行；加 --over-quota 才往下走", (t) => {
  const file = snapshot(t, 92);
  const host = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-quota-host-"));
  t.after(() => fs.rmSync(host, { recursive: true, force: true }));
  fs.writeFileSync(path.join(host, "state.json"), JSON.stringify({ panes: [{ pane_id: "w1:p1", tab_id: "w1:t1", cwd: host }], agents: [] }));
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^HERDR_|^ORCA_/.test(key))), WORKTREE_CONSOLE_RATE_LIMITS: file,
    HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: path.join(host, "herdr.sock"), HERDR_SESSION: "q", HERDR_BIN: fileURLToPath(new URL("./fixtures/worktree-console/fake-herdr.mjs", import.meta.url)), FAKE_HERDR_DIR: host,
    WORKTREE_CONSOLE_HOME: path.join(host, "console"), COMMANDER_REGISTRY_DIR: path.join(host, "registry"), COMMANDER_RECEIPTS_DIR: path.join(host, "receipts") };
  const run = (...args) => spawnSync(process.execPath, [consoleScript, ...args], { env, encoding: "utf8", timeout: 30000 });
  const open = run("open", "--path", os.tmpdir());
  assert.equal(open.status, 1);
  assert.match(open.stdout + open.stderr, /5 小時額度已用 92%：暫停開新 worker（狀態列 \d\d:\d\d 的讀數）。先問 使用者；本人說照開才加 --over-quota/);
  const start = run("start", "--repo", os.tmpdir(), "--branch", "b", "--dir", "d", "--", "開工");
  assert.match(start.stdout + start.stderr, /暫停開新 worker/);
  const forced = run("open", "--path", os.tmpdir(), "--over-quota");
  assert.doesNotMatch(forced.stdout + forced.stderr, /暫停開新 worker/);

  const task = makeTask(t);
  task.env.WORKTREE_CONSOLE_RATE_LIMITS = file;
  const launch = cli(task, ["run", "launch", "--id", "missing"]);
  assert.notEqual(launch.status, 0);
  assert.match(launch.stdout + launch.stderr, /QUOTA_TIGHT|暫停開新 worker/);
  const over = cli(task, ["run", "launch", "--id", "missing", "--over-quota"]);
  assert.doesNotMatch(over.stdout + over.stderr, /暫停開新 worker/);
  assert.match(over.stdout + over.stderr, /找不到 run|NOT_FOUND/);
  const plain = cli(task, ["item", "list"]);
  assert.doesNotMatch(plain.stdout + plain.stderr, /暫停開新 worker/, "其他指令不受影響");
});

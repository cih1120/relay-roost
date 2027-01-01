import "./fixtures/isolate-env.mjs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { awayRules, presenceMain, presenceTrigger, readPresence } from "../skills/worktree-console/scripts/presence.mjs";

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "presence-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { WORKTREE_CONSOLE_HOME: home };
  const output = [];
  return { home, env, output, run: (...args) => presenceMain(args, { env, print: (text) => output.push(text) }) };
}

test("離座／回座／狀態完整往返", (t) => {
  const f = fixture(t);
  assert.equal(f.run("away", "--no-handoff", "--reason", "去睡了"), 0);
  const away = readPresence(f.env);
  assert.deepEqual(away, { away: true, noHandoff: true, since: away.since, reason: "去睡了" });
  assert.ok(Number.isFinite(Date.parse(away.since)));
  assert.equal(f.run("status"), 0);
  assert.match(f.output.at(-2), /離座.*去睡了.*不交接：開/);
  assert.equal(f.run("no-handoff", "off"), 0);
  assert.equal(readPresence(f.env).away, true);
  assert.equal(readPresence(f.env).noHandoff, false);
  assert.equal(f.run("back"), 0);
  assert.deepEqual(readPresence(f.env), { away: false, noHandoff: false, since: null, reason: null });
  assert.equal(f.run("away", "--錯誤"), 1);
  assert.equal(readPresence(f.env).away, false);
});

test("offline／online 是 away／back 的舊名；舊檔的 offline 讀成離座，再寫一次就換成 away", (t) => {
  const f = fixture(t);
  assert.equal(f.run("offline", "--no-handoff"), 0);
  assert.deepEqual([readPresence(f.env).away, readPresence(f.env).noHandoff], [true, true]);
  assert.equal(f.run("online"), 0);
  assert.equal(readPresence(f.env).away, false);
  fs.writeFileSync(path.join(f.home, "presence.json"), JSON.stringify({ offline: true, since: "2026-11-03T23:10:00Z" }));
  assert.equal(readPresence(f.env).away, true);
  assert.equal(f.run("away"), 0);
  const file = JSON.parse(fs.readFileSync(path.join(f.home, "presence.json"), "utf8"));
  assert.deepEqual([file.away, file.offline, file.since], [true, undefined, "2026-11-03T23:10:00Z"], "away again keeps the first since");
});

test("--json 給面板按鈕讀", (t) => {
  const f = fixture(t);
  assert.equal(f.run("away", "--json"), 0);
  const out = JSON.parse(f.output.at(-1));
  assert.deepEqual([out.ok, out.away, out.noHandoff], [true, true, false]);
  assert.equal(f.run("back", "--json"), 0);
  assert.deepEqual(JSON.parse(f.output.at(-1)), { ok: true, away: false, since: null, noHandoff: false });
  assert.equal(f.run("back", "extra", "--json"), 1);
  assert.equal(JSON.parse(f.output.at(-1)).ok, false);
});

test("presenceTrigger 只認整則就是開關字（去頭尾空白、可帶句號）", () => {
  for (const text of ["離座", " 離座 ", "離座。", "away", "AWAY", "Away!"]) assert.equal(presenceTrigger(text), "away", text);
  for (const text of ["回座", "回座！", "back", "Back."]) assert.equal(presenceTrigger(text), "back", text);
  for (const text of ["", "我要離座", "離座了嗎？", "go away", "back to work", "<x>back</x>", "離座 回座"]) assert.equal(presenceTrigger(text), null, text);
});

test("離座規則一行講清楚：不報狀況、題目卡寫建議、工作照跑、不是授權", () => {
  const line = awayRules({ away: true, since: "2026-11-29T01:00:00Z", noHandoff: false });
  assert.doesNotMatch(line, /\n/);
  assert.match(line, /不主動貼狀況或回報給本人.*題目卡並寫建議.*工作照跑。.*攢 10 分鐘合併.*notify --urgent.*立刻送.*。離座不是授權：推送、部署、合併、改設定仍等本人明確點頭。本人打「回座」才恢復。/);
  assert.match(awayRules({ away: true, since: null, noHandoff: true }), /自 不明.*不開接班對話/);
});

test("損壞的 presence 檔案視為在座", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.home, "presence.json"), "{壞掉");
  assert.deepEqual(readPresence(f.env), { away: false, noHandoff: false, since: null, reason: null });
});

test("狀態明示離座不是授權", (t) => {
  const f = fixture(t);
  f.run("status");
  assert.equal(f.output[1], "離座不是授權：推送、部署、合併、改設定仍等本人明確點頭。");
});

test("console.mjs owner passes --no-handoff and --reason through, old and new names alike", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-presence-cli-"));
  try {
    const script = new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url).pathname;
    const env = { ...process.env, WORKTREE_CONSOLE_HOME: home };
    const run = (...args) => spawnSync(process.execPath, [script, "owner", ...args], { env, encoding: "utf8" });
    for (const [off, on] of [["offline", "online"], ["away", "back"]]) {
      const away = run(off, "--no-handoff", "--reason", "去睡了");
      assert.equal(away.status, 0, away.stdout + away.stderr);
      assert.match(away.stdout, /離座（自 .*，原因：去睡了）；不交接：開/);
      assert.deepEqual([readPresence({ WORKTREE_CONSOLE_HOME: home }).noHandoff, readPresence({ WORKTREE_CONSOLE_HOME: home }).reason], [true, "去睡了"]);
      assert.equal(run(on).status, 0);
      assert.equal(readPresence({ WORKTREE_CONSOLE_HOME: home }).away, false);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

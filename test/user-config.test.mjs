import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { configText, userConfig } from "../skills/worktree-console/scripts/user-config.mjs";

const scripts = fileURLToPath(new URL("../skills/worktree-console/scripts/", import.meta.url));

// Each setting is read once per process, so every case runs in its own.
function inHome(t, config, code) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "user-config-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (config !== undefined) fs.writeFileSync(path.join(home, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, RELAY_ROOST_HOME: home } });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
}

test("config.json 缺少、壞掉或不是物件時等於沒設定；空白字串不算有值", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "user-config-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { RELAY_ROOST_HOME: home };
  assert.deepEqual(userConfig(env), {});
  for (const text of ["{", "[]", "null", "3"]) {
    fs.writeFileSync(path.join(home, "config.json"), text);
    assert.deepEqual(userConfig(env), {}, text);
  }
  assert.deepEqual([configText("  "), configText(3), configText(" a\nb ")], [null, null, "a b"]);
});

test("commanderSkill：有設才要接手者先載入，沒設的接手指令不提任何 skill", (t) => {
  const code = `const { takeoverText } = await import(${JSON.stringify(`${scripts}commander-open.mjs`)}); console.log(takeoverText("/tasks/demo", "示範｜總指揮 v1"));`;
  assert.match(inHome(t, { commanderSkill: "my-commander" }, code), /你是這個任務的總指揮：載入 my-commander skill，照接手卡接手/);
  assert.match(inHome(t, undefined, code), /你是這個任務的總指揮：照接手卡接手/);
});

test("reportLinks：預設一般檔案連結，obsidian 才用 Obsidian 連結", (t) => {
  const code = `const { reportLink } = await import(${JSON.stringify(`${scripts}task-status.mjs`)}); console.log(reportLink("lines/a/report 1.md", "/notes"));`;
  assert.equal(inHome(t, undefined, code), "[a/report 1.md](file:///notes/lines/a/report%201.md)");
  assert.equal(inHome(t, { reportLinks: "obsidian" }, code), "[a/report 1.md](obsidian://open?path=%2Fnotes%2Flines%2Fa%2Freport%201.md)");
});

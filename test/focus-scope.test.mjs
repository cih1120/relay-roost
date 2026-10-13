import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadFocus, modsActive, saveFocus, saveTitles, syncFocus, waitLine } from "../skills/worktree-console/scripts/focus.mjs";
import { scopeStatePath } from "../skills/worktree-console/scripts/commander-scope.mjs";

function home(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-focus-scope-")));
  const before = process.env.WORKTREE_CONSOLE_HOME;
  process.env.WORKTREE_CONSOLE_HOME = dir;
  t.after(() => { process.env.WORKTREE_CONSOLE_HOME = before; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const A = { key: "/tasks/任務 A" };
const B = { key: "/tasks/任務 B" };
const GLOBAL = { key: "global" };
const session = (paneKey, kind = "waiting") => ({ paneKey, handle: paneKey, status: { kind, text: "要繼續嗎？" }, agent: { stateStartedAt: 1000, sessionId: paneKey }, since: 1000 });

test("兩個任務範圍的 focus 狀態互不覆蓋：A 的延後與已回覆在 B 輪詢後仍在", (t) => {
  home(t);
  saveFocus({ ...loadFocus(A), bumped: { "p1@1000": 5 }, answered: ["p1@1000"], reported: ["p1@1000"], replied: [{ paneKey: "p1", handle: "p1", at: 7 }], seen: { "p1@1000": 1 } }, A);
  syncFocus([], { now: 2000, scope: B });
  syncFocus([], { now: 3000, scope: B, heartbeat: true });
  const a = loadFocus(A);
  assert.deepEqual([a.bumped, a.answered, a.reported, a.replied.length], [{ "p1@1000": 5 }, ["p1@1000"], ["p1@1000"], 1]);
  assert.deepEqual(loadFocus(B).bumped, {});
});

test("B 的橫條不會出現『等〈A 的代號〉回應中…』", (t) => {
  home(t);
  const now = 10_000;
  saveFocus({ ...loadFocus(A), wait: { paneKey: "p1", handle: "p1", tag: "ALPHA", until: now + 60_000 }, current: null }, A);
  const view = syncFocus([], { now: now + 1000, scope: B });
  assert.equal(view.wait, null);
  assert.doesNotMatch(waitLine(view), /ALPHA|等/);
  assert.equal(loadFocus(A).wait?.tag, "ALPHA", "A 自己的等待還在");
});

test("A 的面板在輪詢不會讓 B 的 watcher 以為有 mods", (t) => {
  home(t);
  const now = Date.now();
  syncFocus([], { now, scope: A, heartbeat: true });
  assert.equal(modsActive(loadFocus(A), now), true);
  assert.equal(modsActive(loadFocus(B), now), false);
  assert.equal(modsActive(loadFocus(GLOBAL), now), false);
  assert.equal(modsActive(loadFocus(), now), false);
});

test("global 範圍仍讀寫 <home>/focus.json", (t) => {
  const dir = home(t);
  syncFocus([], { now: 1, scope: GLOBAL, heartbeat: true });
  assert.ok(fs.existsSync(path.join(dir, "focus.json")));
  assert.equal(scopeStatePath(dir, "focus.json", GLOBAL), path.join(dir, "focus.json"));
  assert.equal(loadFocus(GLOBAL).modsAt, 1);
  saveTitles({ "/w": "標題" }, { p: "x" }, GLOBAL);
  assert.deepEqual(loadFocus().titles, { "/w": "標題" });
  syncFocus([], { now: 2, heartbeat: true });
  assert.equal(loadFocus(GLOBAL).modsAt, 2, "沒給範圍等於 global");
  assert.deepEqual(fs.readdirSync(dir), ["focus.json"], "沒有任何任務目錄被建立");
});

test("任務範圍的 focus 與標題快取寫在該範圍的資料夾，不碰 global 檔", (t) => {
  const dir = home(t);
  syncFocus([], { now: 1, scope: A, heartbeat: true });
  saveTitles({ "/w": "標題" }, { p: "x" }, A);
  assert.equal(fs.existsSync(path.join(dir, "focus.json")), false);
  const file = scopeStatePath(dir, "focus.json", A);
  assert.ok(file.startsWith(path.join(dir, "scopes")));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).titles, { "/w": "標題" });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).modsAt, 1);
});

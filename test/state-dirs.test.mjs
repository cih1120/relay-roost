import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { dataHome, logHome, legacyHint } from "../skills/worktree-console/scripts/state-dirs.mjs";

test("dataHome：RELAY_ROOST_HOME ＞ WORKTREE_CONSOLE_HOME ＞ ~/.config/relay-roost", () => {
  assert.equal(dataHome({}, "/h"), "/h/.config/relay-roost");
  assert.equal(dataHome({ WORKTREE_CONSOLE_HOME: "/w" }, "/h"), "/w");
  assert.equal(dataHome({ RELAY_ROOST_HOME: "/r", WORKTREE_CONSOLE_HOME: "/w" }, "/h"), "/r");
});

test("logHome：RELAY_ROOST_LOG_DIR ＞ WORKTREE_CONSOLE_LOG_DIR ＞ RELAY_ROOST_HOME/log ＞ ~/.relay-roost", () => {
  assert.equal(logHome({}, "/h"), "/h/.relay-roost");
  assert.equal(logHome({ RELAY_ROOST_HOME: "/sandbox" }, "/h"), "/sandbox/log", "one variable moves the log too");
  assert.equal(logHome({ RELAY_ROOST_HOME: "/sandbox", RELAY_ROOST_LOG_DIR: "/r" }, "/h"), "/r");
  assert.equal(logHome({ RELAY_ROOST_HOME: "/sandbox", WORKTREE_CONSOLE_LOG_DIR: "/w" }, "/h"), "/w");
  assert.equal(logHome({ WORKTREE_CONSOLE_HOME: "/w" }, "/h"), "/h/.relay-roost", "upstream's variable keeps upstream's meaning");
  assert.equal(logHome({ WORKTREE_CONSOLE_LOG_DIR: "/w" }, "/h"), "/w");
  assert.equal(logHome({ RELAY_ROOST_LOG_DIR: "/r", WORKTREE_CONSOLE_LOG_DIR: "/w" }, "/h"), "/r");
});

test("legacyHint：只有新位置不在、舊位置在、也沒設變數時提示一行，不自動改讀舊位置", () => {
  const has = (...dirs) => (p) => dirs.includes(p);
  const hint = legacyHint({}, "/h", has("/h/.config/worktree-console"));
  assert.match(hint, /^提示：設定在舊位置 \/h\/\.config\/worktree-console，relay-roost 改讀 \/h\/\.config\/relay-roost。/);
  assert.match(hint, /RELAY_ROOST_HOME='\/h\/\.config\/worktree-console'/);
  assert.match(hint, /ln -s '\/h\/\.config\/worktree-console' '\/h\/\.config\/relay-roost'。$/);
  const withLog = legacyHint({}, "/h", has("/h/.config/worktree-console", "/h/.worktree-console"));
  assert.match(withLog, /ln -s '\/h\/\.config\/worktree-console' '\/h\/\.config\/relay-roost' && ln -s '\/h\/\.worktree-console' '\/h\/\.relay-roost'。$/);
  assert.match(withLog, /RELAY_ROOST_HOME='\/h\/\.config\/worktree-console' RELAY_ROOST_LOG_DIR='\/h\/\.worktree-console'，/, "the variable route keeps the old log as well");
  assert.doesNotMatch(hint, /RELAY_ROOST_LOG_DIR/);
  const logAlreadyNew = legacyHint({}, "/h", has("/h/.config/worktree-console", "/h/.worktree-console", "/h/.relay-roost"));
  assert.match(logAlreadyNew, /RELAY_ROOST_LOG_DIR='\/h\/\.worktree-console'/, "a new log folder made by a hook does not hide the old one");
  assert.match(legacyHint({}, "/My Home", has("/My Home/.config/worktree-console")), /ln -s '\/My Home\/\.config\/worktree-console' '\/My Home\/\.config\/relay-roost'/, "paths with spaces stay one argument");
  assert.equal(dataHome({}, "/h"), "/h/.config/relay-roost", "the old directory is never read silently");
  assert.equal(legacyHint({}, "/h", has("/h/.config/worktree-console", "/h/.config/relay-roost")), null);
  assert.equal(legacyHint({}, "/h", has()), null);
  assert.equal(legacyHint({ WORKTREE_CONSOLE_HOME: "/w" }, "/h", has("/h/.config/worktree-console")), null);
  assert.equal(legacyHint({ RELAY_ROOST_HOME: "/r" }, "/h", has("/h/.config/worktree-console")), null);
});

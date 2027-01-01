import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main, sandbox, sandboxEnv } from "./live-check.mjs";

const fakeHerdr = path.resolve("test/fixtures/worktree-console/fake-herdr.mjs");

test("每個測試檔第一行就載入 isolate-env，新測試忘了就在這裡失敗", () => {
  const files = fs.readdirSync("test").filter((name) => name.endsWith(".test.mjs"));
  const missing = files.filter((name) => !/^import "\.\/fixtures\/isolate-env\.mjs";\n/.test(fs.readFileSync(path.join("test", name), "utf8")));
  assert.deepEqual(missing, []);
});

function box(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-live-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const herdrDir = path.join(dir, "fake-herdr");
  fs.mkdirSync(herdrDir);
  fs.writeFileSync(path.join(herdrDir, "state.json"), JSON.stringify({ panes: [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: "/real" }], agents: [], workspaces: [{ workspace_id: "w1" }] }));
  const env = { ...process.env, RELAY_ROOST_HOME: dir, HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: herdrDir };
  const out = [];
  const run = (...argv) => ({ code: main(argv, env, (line) => out.push(line)), out: out.splice(0) });
  const sends = () => { const file = path.join(herdrDir, "sends.jsonl"); return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse) : []; };
  return { dir, herdrDir, run, sends };
}

test("實機檢查沒有沙盒就不跑：未設、不在暫存目錄、碰到真的狀態目錄都拒絕", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rr-home-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.match(sandbox({}, home).reason, /沒有設定 RELAY_ROOST_HOME/);
  assert.match(sandbox({ RELAY_ROOST_HOME: "relative" }, home).reason, /絕對路徑/);
  assert.match(sandbox({ RELAY_ROOST_HOME: "/" }, home).reason, /暫存目錄/);
  const realState = path.join(home, ".config", "relay-roost");
  fs.mkdirSync(realState, { recursive: true });
  assert.match(sandbox({ RELAY_ROOST_HOME: realState }, home).reason, /真的狀態目錄/);
  assert.match(sandbox({ RELAY_ROOST_HOME: home }, home).reason, /真的狀態目錄/, "a sandbox that holds the real state is refused too");
  const out = [];
  assert.equal(main(["run", "--", "true"], { ...process.env, RELAY_ROOST_HOME: "" }, (line) => out.push(line)), 2);
  assert.match(out[0], /^拒絕：沒有設定 RELAY_ROOST_HOME/);
});

test("沙盒環境：一個變數帶出資料、活動紀錄、交棒、登記與暫存目錄，舊變數不會漏回真的位置，也碰不到真的 herdr", (t) => {
  const { dir } = box(t);
  const env = sandboxEnv(dir, { PATH: "/bin", WORKTREE_CONSOLE_HOME: "/real", WORKTREE_CONSOLE_LOG_DIR: "/real-log", RELAY_ROOST_LOG_DIR: "/real-log2", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/s", ORCA_TERMINAL_HANDLE: "t", REX_BLOCK: "block:0a1b", CLAUDE_CODE_SESSION_ID: "real" });
  assert.equal(env.RELAY_ROOST_HOME, dir);
  for (const key of ["WORKTREE_CONSOLE_HOME", "WORKTREE_CONSOLE_LOG_DIR", "RELAY_ROOST_LOG_DIR"]) assert.equal(env[key], undefined, key);
  for (const key of ["AUTO_HANDOFF_HOME", "COMMANDER_REGISTRY_DIR", "COMMANDER_RECEIPTS_DIR", "WORKTREE_CONSOLE_TRASH_DIR", "TMPDIR"]) assert.ok(env[key].startsWith(dir + path.sep), key);
  for (const key of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_SOCKET_PATH", "ORCA_TERMINAL_HANDLE", "REX_BLOCK", "CLAUDE_CODE_SESSION_ID"]) assert.equal(env[key], undefined, key);
});

test("只對本沙盒開的分頁送鍵；別的分頁拒絕且不呼叫 herdr；teardown 只關自己開的", (t) => {
  const f = box(t);
  assert.deepEqual(f.run("send-keys", "w1:p1", "Escape"), { code: 2, out: ["拒絕：w1:p1 不是這個沙盒用 tab-create 開的分頁，不送"] });
  const created = f.run("tab-create", "--cwd", f.dir, "--label", "live-check");
  assert.equal(created.code, 0, created.out.join("\n"));
  const pane = created.out[0];
  assert.notEqual(pane, "w1:p1");
  assert.equal(f.run("send-keys", pane, "Down", "Enter").code, 0);
  assert.equal(f.run("send-text", pane, "board").code, 0);
  assert.deepEqual(f.sends().map((s) => [s.via, s.pane]), [["send-keys", pane], ["send-text", pane]]);
  assert.equal(f.run("teardown").code, 0);
  const left = JSON.parse(fs.readFileSync(path.join(f.herdrDir, "state.json"), "utf8")).panes.map((p) => p.pane_id);
  assert.deepEqual(left, ["w1:p1"], "the pane the sandbox did not open stays");
  assert.deepEqual(f.run("send-keys", pane, "Enter").code, 2, "a closed pane is no longer the sandbox's");
});

test("run 在沙盒環境裡執行指令並回傳它的結束碼", (t) => {
  const f = box(t);
  const probe = path.join(f.dir, "probe.json");
  const script = `require("fs").writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ home: process.env.RELAY_ROOST_HOME, log: process.env.WORKTREE_CONSOLE_LOG_DIR ?? null, herdr: process.env.HERDR_BIN ?? null }))`;
  assert.equal(f.run("run", "--", process.execPath, "-e", script).code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(probe, "utf8")), { home: fs.realpathSync(f.dir), log: null, herdr: null }, "run never reaches herdr");
  assert.equal(f.run("run", "--", process.execPath, "-e", "process.exit(3)").code, 3);
});

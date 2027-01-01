#!/usr/bin/env node
// The only way to run a check against a real herdr: it refuses without a sandbox, keeps every state directory inside
// it, and reaches herdr only through its own subcommands, which touch only the tabs this sandbox opened. `run` gets
// no herdr, Orca, Rex or session identity, so a console command inside it cannot reach a real pane. The unit tests never
// need it (isolate-env.mjs).
//
//   export RELAY_ROOST_HOME="$(mktemp -d)"
//   node test/live-check.mjs run -- node skills/worktree-console/scripts/console.mjs board
//   node test/live-check.mjs tab-create --cwd <dir> [--label <name>]   # prints the new pane id
//   node test/live-check.mjs send-keys <pane> <key>...   |   send-text <pane> <text>
//   node test/live-check.mjs teardown                    # closes every pane this sandbox opened
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REAL_STATE = [".config/relay-roost", ".config/worktree-console", ".relay-roost", ".worktree-console", ".config/claude-handoff", ".claude"];
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

/** The sandbox directory, or the reason no check may run. */
export function sandbox(env = process.env, home = os.homedir()) {
  const dir = env.RELAY_ROOST_HOME;
  if (!dir) return { reason: "沒有設定 RELAY_ROOST_HOME：先 export RELAY_ROOST_HOME=\"$(mktemp -d)\" 再跑檢查" };
  if (!path.isAbsolute(dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { reason: `RELAY_ROOST_HOME 不是已存在的絕對路徑資料夾：${dir}` };
  const at = real(dir);
  const temps = [os.tmpdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"].map(real);
  if (!temps.some((t) => inside(at, t))) return { reason: `RELAY_ROOST_HOME 要在暫存目錄底下（mktemp -d）：${at}` };
  const hit = REAL_STATE.map((p) => real(path.join(home, p))).find((p) => inside(at, p) || inside(p, at));
  if (hit) return { reason: `RELAY_ROOST_HOME 碰到真的狀態目錄 ${hit}` };
  return { dir: at };
}

/** The environment `run` gives a check: every state directory inside the sandbox, no way to a real herdr, Orca, Rex or session. */
export function sandboxEnv(dir, env = process.env) {
  const out = { ...env, RELAY_ROOST_HOME: dir, AUTO_HANDOFF_HOME: path.join(dir, "handoff"),
    COMMANDER_REGISTRY_DIR: path.join(dir, "registry"), COMMANDER_RECEIPTS_DIR: path.join(dir, "receipts"),
    WORKTREE_CONSOLE_TRASH_DIR: path.join(dir, "trash"), TMPDIR: path.join(dir, "tmp") };
  for (const key of ["WORKTREE_CONSOLE_HOME", "RELAY_ROOST_LOG_DIR", "WORKTREE_CONSOLE_LOG_DIR", "WORKTREE_CONSOLE_TASKS_DIR", "CLAUDE_CODE_SESSION_ID"]) delete out[key];
  for (const key of Object.keys(out)) if (/^(HERDR_|ORCA_|REX_)/.test(key)) delete out[key];
  for (const sub of ["handoff", "registry", "receipts", "trash", "tmp"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return out;
}

const panesFile = (dir) => path.join(dir, "live-panes.json");
const readPanes = (dir) => { try { return JSON.parse(fs.readFileSync(panesFile(dir), "utf8")); } catch { return []; } };
const writePanes = (dir, panes) => fs.writeFileSync(panesFile(dir), JSON.stringify(panes, null, 2) + "\n");
const herdr = (args, env) => spawnSync(env.HERDR_BIN || "herdr", args, { encoding: "utf8", env, timeout: 15_000 });

export function main(argv, env = process.env, print = (line) => process.stdout.write(line + "\n")) {
  const [command, ...rest] = argv;
  const box = sandbox(env);
  if (box.reason) { print(`拒絕：${box.reason}`); return 2; }
  const runEnv = sandboxEnv(box.dir, env);
  // The wrapper's own herdr calls use the caller's herdr; only `run` is cut off from it.
  const herdrEnv = { ...runEnv, ...Object.fromEntries(Object.entries(env).filter(([key]) => /^HERDR_/.test(key))) };
  if (command === "run") {
    const cmd = rest[0] === "--" ? rest.slice(1) : rest;
    if (!cmd.length) { print("用法：live-check.mjs run -- <指令> [參數…]"); return 1; }
    return spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit", env: runEnv }).status ?? 1;
  }
  if (command === "tab-create") {
    const opt = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
    const res = herdr(["tab", "create", "--cwd", opt("--cwd") ?? box.dir, ...(opt("--label") ? ["--label", opt("--label")] : []), "--no-focus"], herdrEnv);
    let pane = null;
    try { pane = JSON.parse(res.stdout).result?.root_pane?.pane_id ?? null; } catch { /* reported below */ }
    if (res.status !== 0 || !pane) { print(`開分頁失敗：${(res.stderr || res.stdout || "").trim() || "沒有 pane id"}`); return 1; }
    writePanes(box.dir, [...readPanes(box.dir), pane]);
    print(pane);
    return 0;
  }
  if (command === "send-keys" || command === "send-text") {
    const [pane, ...payload] = rest;
    if (!pane || !payload.length) { print(`用法：live-check.mjs ${command} <pane> <${command === "send-keys" ? "按鍵…" : "文字"}>`); return 1; }
    if (!readPanes(box.dir).includes(pane)) { print(`拒絕：${pane} 不是這個沙盒用 tab-create 開的分頁，不送`); return 2; }
    const res = herdr(["pane", command, pane, ...(command === "send-text" ? [payload.join(" ")] : payload)], herdrEnv);
    if (res.status !== 0) { print(`送出失敗：${(res.stderr || res.stdout).trim()}`); return 1; }
    return 0;
  }
  if (command === "teardown") {
    const left = readPanes(box.dir).filter((pane) => {
      const res = herdr(["pane", "close", pane], herdrEnv);
      if (res.status === 0) return false;
      print(`關不掉 ${pane}：${(res.stderr || res.stdout).trim()}`);
      return true;
    });
    writePanes(box.dir, left);
    return left.length ? 1 : 0;
  }
  print("用法：live-check.mjs run -- <指令>｜tab-create [--cwd <資料夾>] [--label <名稱>]｜send-keys <pane> <按鍵…>｜send-text <pane> <文字>｜teardown");
  return 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)));

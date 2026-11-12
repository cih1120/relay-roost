import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { planTaskClean } from "../skills/worktree-console/scripts/task-clean.mjs";

const consolePath = path.resolve("skills/worktree-console/scripts/console.mjs");
const NOW = Date.parse("2026-11-12T00:00:00Z");
const ago = (days) => new Date(NOW - days * 86400000).toISOString();

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-clean-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const task = path.join(root, "task");
  const put = (rel, content = "x") => { const file = path.join(task, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); return file; };
  const state = {
    lines: [
      { id: "old", label: "舊線", status: "closed", closedAt: ago(20) },
      { id: "fresh", label: "新線", status: "closed", closedAt: ago(5) },
      { id: "open", label: "進行中" },
      { id: "nodate", label: "無時間", status: "closed" },
    ],
    reports: [{ id: "r1", evidence: ["lines/old/evidence.png"] }],
  };
  fs.mkdirSync(task, { recursive: true });
  fs.writeFileSync(path.join(task, "task-state.json"), JSON.stringify(state));
  return { root, task, put, env: { ...process.env, WORKTREE_CONSOLE_HOME: path.join(root, "home"), WORKTREE_CONSOLE_TRASH_DIR: path.join(root, "trash"), WORKTREE_CONSOLE_LOG_DIR: path.join(root, "logs") } };
}
const rels = (plan) => plan.candidates.map((c) => c.rel).sort();

test("只有結案滿 14 天的工作線，其截圖、日誌與瀏覽器 profile 是候選", (t) => {
  const f = fixture(t);
  f.put("lines/old/a.png"); f.put("lines/old/sub/b.JPG"); f.put("lines/old/run.log"); f.put("lines/old/note.txt");
  f.put("lines/old/.r9-chrome-x/Default/Cache/data", "0123456789"); f.put("lines/old/my-chrome-profile/f");
  f.put("lines/fresh/a.png"); f.put("lines/open/a.png"); f.put("lines/nodate/a.png"); f.put("lines/ghost/a.png");
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/old/.r9-chrome-x", "lines/old/a.png", "lines/old/my-chrome-profile", "lines/old/run.log", "lines/old/sub/b.JPG"]);
  assert.equal(plan.candidates.find((c) => c.kind === "profile" && c.rel.includes("r9")).bytes, 10);
  const why = Object.fromEntries(plan.skippedLines.map((s) => [s.rel, s.why]));
  assert.match(why["lines/fresh"], /結案才 5 天/);
  assert.match(why["lines/open"], /尚未結案/);
  assert.match(why["lines/nodate"], /沒有可用的結案時間/);
  assert.match(why["lines/ghost"], /任務狀態沒有這條線/);
});

test("保護名單、引用中的證據、keep 標記與符號連結不成為候選", (t) => {
  const f = fixture(t);
  f.put("lines/old/README.png"); f.put("lines/old/handoff-v1.log");
  f.put("lines/old/evidence.png"); f.put("lines/old/history/a.png"); f.put("lines/old/keep-this/a.png"); f.put("lines/old/.keep.png");
  f.put("lines/old/.r1-chrome-k/.keep"); f.put("lines/old/plain.png");
  fs.symlinkSync(f.put("outside.png"), path.join(f.task, "lines/old/link.png"));
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/old/plain.png"]);
  const skipped = Object.fromEntries(plan.protectedSkipped.map((s) => [s.rel, s.why]));
  assert.equal(skipped["lines/old/evidence.png"], "任務狀態引用");
  assert.equal(skipped["lines/old/history/a.png"], "保護目錄");
  assert.equal(skipped["lines/old/link.png"], "符號連結");
  assert.equal(skipped["lines/old/.r1-chrome-k"], "內含 keep 標記");
});

test("指到任務資料夾外的 lines 子資料夾與沒有 task-state 的任務整個略過", (t) => {
  const f = fixture(t);
  const outside = path.join(f.root, "elsewhere"); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, "a.png"), "x");
  fs.mkdirSync(path.join(f.task, "lines"), { recursive: true });
  fs.symlinkSync(outside, path.join(f.task, "lines/old"));
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.equal(plan.candidates.length, 0);
  assert.equal(plan.skippedLines[0].why, "符號連結");
  fs.rmSync(path.join(f.task, "task-state.json"));
  assert.match(planTaskClean({ dir: f.task, now: NOW }).unsupported, /沒有 task-state\.json/);
});

test("task-clean 預設只預覽：列出內容、不動檔案，--json 可讀", (t) => {
  const f = fixture(t);
  const file = f.put("lines/old/a.png", "x".repeat(2048));
  const run = (...args) => spawnSync(process.execPath, [consolePath, "task-clean", "--dir", f.task, ...args], { encoding: "utf8", env: f.env });
  const text = run();
  assert.equal(text.status, 0);
  assert.match(text.stdout, /清理預覽/);
  assert.match(text.stdout, /lines\/old\/a\.png/);
  assert.match(text.stdout, /尚未動任何檔案/);
  assert.ok(fs.existsSync(file));
  const json = JSON.parse(run("--json").stdout);
  assert.equal(json.files, 1);
  assert.equal(json.candidates[0].rel, "lines/old/a.png");
});

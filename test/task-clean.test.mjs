import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { applyClean, applyTrashPrune, planTaskClean, planTrashPrune, renderPlan } from "../skills/worktree-console/scripts/task-clean.mjs";

const consolePath = path.resolve("skills/worktree-console/scripts/console.mjs");
// The CLI cases run on the real clock, so every age is measured from now, not from a fixed date.
const NOW = Date.now();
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
const touch = (file, days) => { const at = new Date(NOW - days * 86400000); fs.utimesSync(file, at, at); };
const rels = (plan) => plan.candidates.map((c) => c.rel).sort();
// Superseded rounds wait ROUND_IDLE_DAYS; files a test just wrote into a numbered round are aged past that.
function ageRounds(f, days = 5) {
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) walk(full);
    else if (/-\d+(\/|$)/.test(path.relative(f.task, full)) && fs.lstatSync(full).mtimeMs > NOW - 3 * 86400000) {
      const at = new Date(NOW - days * 86400000);
      if (entry.isSymbolicLink()) fs.lutimesSync(full, at, at); else touch(full, days);
    }
  } };
  walk(path.join(f.task, "lines"));
}

test("只有結案滿 14 天的工作線，其截圖、日誌與瀏覽器 profile 是候選", (t) => {
  const f = fixture(t);
  f.put("lines/old/a.png"); f.put("lines/old/sub/b.JPG"); f.put("lines/old/run.log"); f.put("lines/old/note.txt");
  f.put("lines/old/.r9-chrome-x/Default/Cache/data", "0123456789"); f.put("lines/old/my-chrome-profile/f");
  f.put("lines/fresh/a.png"); f.put("lines/open/a.png"); f.put("lines/nodate/a.png"); touch(f.put("lines/ghost/a.png"), 1);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/old/.r9-chrome-x", "lines/old/a.png", "lines/old/my-chrome-profile", "lines/old/run.log", "lines/old/sub/b.JPG"]);
  assert.equal(plan.candidates.find((c) => c.kind === "profile" && c.rel.includes("r9")).bytes, 10);
  const why = Object.fromEntries(plan.skippedLines.map((s) => [s.rel, s.why]));
  assert.match(why["lines/fresh"], /結案才 5 天/);
  assert.match(why["lines/open"], /尚未結案/);
  assert.match(why["lines/nodate"], /沒有可用的結案時間/);
  assert.match(why["lines/ghost"], /未登記工作線，最近 1 天內有檔案更動/);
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
  assert.match(planTaskClean({ dir: f.task, now: NOW }).unsupported, /沒有任務狀態檔，最近 \d+ 天內有更動/);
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

const tree = (root) => {
  const out = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, e.name); if (e.isDirectory()) walk(full); else out.push(path.relative(root, full)); } };
  walk(root);
  return out.sort();
};

test("--yes 把候選搬進垃圾桶並保留相對路徑，寫清單，保護檔不動", (t) => {
  const f = fixture(t);
  f.put("lines/old/a.png", "AAA"); f.put("lines/old/.r9-chrome-x/Default/d", "DDDD"); f.put("lines/old/README.md", "r"); f.put("lines/fresh/a.png", "F");
  const run = (...args) => spawnSync(process.execPath, [consolePath, "task-clean", "--dir", f.task, ...args], { encoding: "utf8", env: f.env });
  const done = run("--yes");
  assert.equal(done.status, 0, done.stdout);
  const id = done.stdout.match(/清單編號 (\S+?)；/)[1];
  assert.deepEqual(tree(f.task).filter((p) => p.startsWith("lines")), ["lines/fresh/a.png", "lines/old/README.md"]);
  const trashed = path.join(f.root, "trash", `worktree-console-clean-${id}`, "task");
  assert.deepEqual(tree(trashed), ["lines/old/.r9-chrome-x/Default/d", "lines/old/a.png"]);
  const manifest = JSON.parse(fs.readFileSync(path.join(f.root, "home", "cleanups", `${id}.json`), "utf8"));
  assert.equal(manifest.entries.length, 2);
  assert.ok(manifest.entries.every((e) => e.state === "moved" && e.from.startsWith(fs.realpathSync(f.task)) && e.to.startsWith(trashed.replace(/task$/, ""))));
});

test("--restore 放回原路徑；原路徑已有檔案就不覆蓋並回報衝突", (t) => {
  const f = fixture(t);
  f.put("lines/old/a.png", "AAA"); f.put("lines/old/b.png", "BBB");
  const run = (...args) => spawnSync(process.execPath, [consolePath, "task-clean", ...args], { encoding: "utf8", env: f.env });
  const id = run("--dir", f.task, "--yes").stdout.match(/清單編號 (\S+?)；/)[1];
  f.put("lines/old/b.png", "NEW");
  const back = run("--restore", id);
  assert.equal(back.status, 1);
  assert.match(back.stdout, /已還原 1 項，1 項沒還原/);
  assert.match(back.stdout, /衝突，不覆蓋.*b\.png/);
  assert.equal(fs.readFileSync(path.join(f.task, "lines/old/a.png"), "utf8"), "AAA");
  assert.equal(fs.readFileSync(path.join(f.task, "lines/old/b.png"), "utf8"), "NEW");
  fs.rmSync(path.join(f.task, "lines/old/b.png"));
  const again = run("--restore", id);
  assert.equal(again.status, 0, again.stdout);
  assert.equal(fs.readFileSync(path.join(f.task, "lines/old/b.png"), "utf8"), "BBB");
  assert.equal(run("--restore", "../x").status, 1);
});

test("跨磁碟（EXDEV）先複製核對，核對通過才移除原檔；核對失敗原檔保留", async (t) => {
  const { applyClean } = await import("../skills/worktree-console/scripts/task-clean.mjs");
  const f = fixture(t);
  f.put("lines/old/a.png", "AAA"); f.put("lines/old/.r9-chrome-x/d", "DD");
  const plan = planTaskClean({ dir: f.task, now: NOW });
  const exdev = () => { throw Object.assign(new Error("cross"), { code: "EXDEV" }); };
  const result = applyClean(plan, { env: f.env, now: NOW, io: { rename: exdev } });
  assert.equal(result.failed.length, 0);
  assert.deepEqual(tree(f.task).filter((p) => p.startsWith("lines")), []);
  assert.deepEqual(tree(result.trashRoot), ["task/lines/old/.r9-chrome-x/d", "task/lines/old/a.png"]);

  const g = fixture(t);
  g.put("lines/old/a.png", "AAA");
  const plan2 = planTaskClean({ dir: g.task, now: NOW });
  const fsMod = await import("node:fs");
  const original = fsMod.default.cpSync;
  fsMod.default.cpSync = (from, to, opts) => { original(from, to, opts); fsMod.default.writeFileSync(to, "CORRUPT-LONGER"); };
  try {
    const failedRun = applyClean(plan2, { env: g.env, now: NOW + 1, io: { rename: exdev } });
    assert.equal(failedRun.failed.length, 1);
  } finally { fsMod.default.cpSync = original; }
  assert.equal(fs.readFileSync(path.join(g.task, "lines/old/a.png"), "utf8"), "AAA");
});

test("跨磁碟複製後內容被換成同樣大小的別的內容，核對失敗、原檔保留", async (t) => {
  const { applyClean } = await import("../skills/worktree-console/scripts/task-clean.mjs");
  const g = fixture(t);
  g.put("lines/old/a.png", "AAA");
  const plan = planTaskClean({ dir: g.task, now: NOW });
  const exdev = () => { throw Object.assign(new Error("cross"), { code: "EXDEV" }); };
  const fsMod = await import("node:fs");
  const original = fsMod.default.cpSync;
  fsMod.default.cpSync = (from, to, opts) => { original(from, to, opts); fsMod.default.writeFileSync(to, "BBB"); };
  try {
    assert.equal(applyClean(plan, { env: g.env, now: NOW, io: { rename: exdev } }).failed.length, 1);
  } finally { fsMod.default.cpSync = original; }
  assert.equal(fs.readFileSync(path.join(g.task, "lines/old/a.png"), "utf8"), "AAA");
});

function ownFixture(t) {
  const f = fixture(t);
  const transcripts = path.join(f.root, "logs", "transcripts");
  fs.mkdirSync(transcripts, { recursive: true });
  const old = path.join(transcripts, "old.jsonl"), recent = path.join(transcripts, "recent.jsonl");
  fs.writeFileSync(old, "o"); fs.writeFileSync(recent, "r");
  const days = (n) => new Date(Date.now() - n * 86400000);
  fs.utimesSync(old, days(40), days(40)); fs.utimesSync(recent, days(5), days(5));
  const audit = path.join(f.root, "home", "herdr-audit.jsonl");
  fs.mkdirSync(path.dirname(audit), { recursive: true });
  const line = (n, d) => JSON.stringify({ ts: days(d).toISOString(), n, pad: "p".repeat(1000) });
  const lines = [...Array.from({ length: 6000 }, (_, i) => line(i, 60)), ...Array.from({ length: 6000 }, (_, i) => line(6000 + i, 3))];
  fs.writeFileSync(audit, `${lines.join("\n")}\n`);
  return { ...f, old, recent, audit, lines };
}

test("--own 預覽：超過 30 天的 transcripts 與超過 10 MiB 的 audit 前段，不動檔案", (t) => {
  const f = ownFixture(t);
  const before = fs.statSync(f.audit).size;
  const run = (...args) => spawnSync(process.execPath, [consolePath, "task-clean", "--own", ...args], { encoding: "utf8", env: f.env });
  const text = run();
  assert.equal(text.status, 0);
  assert.match(text.stdout, /transcripts\/old\.jsonl/);
  assert.doesNotMatch(text.stdout, /recent\.jsonl/);
  assert.match(text.stdout, /herdr-audit\.jsonl.*前 6000 行/);
  assert.equal(fs.statSync(f.audit).size, before);
  assert.ok(fs.existsSync(f.old));
});

test("--own --yes：old transcript 進垃圾桶、audit 只留近 30 天，被移除的行存成垃圾桶檔，--restore 還原", (t) => {
  const f = ownFixture(t);
  const original = fs.readFileSync(f.audit, "utf8");
  const run = (...args) => spawnSync(process.execPath, [consolePath, "task-clean", "--own", ...args], { encoding: "utf8", env: f.env });
  const done = run("--yes");
  assert.equal(done.status, 0, done.stdout);
  const id = done.stdout.match(/清單編號 (\S+?)；/)[1];
  assert.ok(!fs.existsSync(f.old) && fs.existsSync(f.recent));
  const kept = fs.readFileSync(f.audit, "utf8").trimEnd().split("\n");
  assert.equal(kept.length, 6000);
  assert.equal(JSON.parse(kept[0]).n, 6000);
  const trash = path.join(f.root, "trash", `worktree-console-clean-${id}`, "own");
  assert.equal(fs.readFileSync(path.join(trash, "herdr-audit.jsonl"), "utf8").trimEnd().split("\n").length, 6000);
  assert.ok(fs.existsSync(path.join(trash, "transcripts", "old.jsonl")));
  assert.deepEqual(fs.readdirSync(path.dirname(f.audit)).filter((n) => n.includes("tmp")), []);
  assert.equal(run("--yes").stdout.trim(), "沒有需要清理的檔案。");
  const restored = spawnSync(process.execPath, [consolePath, "task-clean", "--restore", id], { encoding: "utf8", env: f.env });
  assert.equal(restored.status, 0, restored.stdout);
  assert.equal(fs.readFileSync(f.audit, "utf8"), original);
  assert.equal(fs.readFileSync(f.old, "utf8"), "o");
});

test("audit 沒有時間戳就退回只留最後 10 MiB 的整行；不到 10 MiB 不輪替", async () => {
  const { auditSplit } = await import("../skills/worktree-console/scripts/task-clean.mjs");
  const now = Date.now();
  const small = Buffer.from("a\nb\n");
  assert.equal(auditSplit(small, { now }), 0);
  const plain = Buffer.from(Array.from({ length: 10 }, (_, i) => `line-${i}`).join("\n") + "\n");
  const offset = auditSplit(plain, { now, max: 30 });
  assert.ok(plain.length - offset <= 30 && plain.subarray(offset).toString().startsWith("line-"));
  const recent = Buffer.from(JSON.stringify({ ts: new Date(now).toISOString() }) + "\n");
  assert.equal(auditSplit(recent, { now, max: 5 }), 0);
});

test("watcher 排程：未同意時每天只預覽並提示一行，不動檔案；同意前永遠不清", async (t) => {
  const { cleanupTick, readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  const file = f.put("lines/old/a.png", "x".repeat(4096));
  const first = cleanupTick({ task: f.task, env: f.env, now: NOW });
  assert.equal(first.length, 1);
  assert.match(first[0], /^清理預覽：1 個檔、0\.0 MiB，說好才會開始自動清理/);
  assert.deepEqual(cleanupTick({ task: f.task, env: f.env, now: NOW + 3600_000 }), []);
  const next = cleanupTick({ task: f.task, env: f.env, now: NOW + 8 * 86400000 });
  assert.match(next[0], /^清理預覽/);
  assert.ok(fs.existsSync(file));
  const state = readCleanupState(f.env);
  assert.equal(state.approved, undefined);
  assert.equal(state.lastPreview.files, 1);
});

test("--approve 後每 7 天實際清一次，下一則訊息寫明數量、大小與清單編號；沒東西不出聲", async (t) => {
  const { cleanupTick, readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  const file = f.put("lines/old/a.png", "x");
  const approve = spawnSync(process.execPath, [consolePath, "task-clean", "--approve", "--prune"], { encoding: "utf8", env: f.env });
  assert.equal(approve.status, 0);
  assert.match(approve.stdout, /也同意永久刪除/);
  assert.equal(readCleanupState(f.env).approved, true);
  assert.equal(readCleanupState(f.env).pruneApproved, true);
  const lines = cleanupTick({ task: f.task, env: f.env, now: NOW });
  assert.equal(lines.length, 1);
  const id = lines[0].match(/清單 (\S+?)（/)[1];
  assert.match(lines[0], /^\[清理\] 已清 1 個檔、0\.0 MiB/);
  assert.ok(!fs.existsSync(file));
  assert.ok(fs.existsSync(path.join(f.root, "home", "cleanups", `${id}.json`)));
  f.put("lines/old/b.png", "y");
  assert.deepEqual(cleanupTick({ task: f.task, env: f.env, now: NOW + 2 * 86400000 }), []);
  assert.ok(fs.existsSync(path.join(f.task, "lines/old/b.png")));
  assert.equal(cleanupTick({ task: f.task, env: f.env, now: NOW + 8 * 86400000 }).length, 1);
  const later = cleanupTick({ task: f.task, env: f.env, now: NOW + 16 * 86400000 });
  assert.equal(later.length, 1);
  assert.match(later[0], /^\[清理\] 已永久刪除 1 批超過 14 天/);
});

test("排程失敗不外洩例外：任務資料夾壞掉或狀態檔損壞照常回傳", async (t) => {
  const { cleanupTick } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, "home"), { recursive: true });
  fs.writeFileSync(path.join(f.root, "home", "cleanup-state.json"), "{broken");
  assert.deepEqual(cleanupTick({ task: path.join(f.root, "nope"), env: f.env, now: NOW }), []);
  assert.doesNotThrow(() => cleanupTick({ task: f.task, env: { ...f.env, WORKTREE_CONSOLE_HOME: "/dev/null/x" }, now: NOW }));
});

test("README、board.md 或該線報告文字提到的檔名與相對路徑算引用中，不成為候選", (t) => {
  const f = fixture(t);
  f.put("lines/old/report.md", "截圖 shots/a.png 見上");
  f.put("lines/old/shots/a.png"); f.put("lines/old/shots/b.png"); f.put("lines/old/c.png"); f.put("lines/old/d.log"); f.put("lines/old/plain.png");
  f.put("README.md", "詳見 c.png");
  f.put("board.md", "| 線 | lines/old/d.log |");
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/old/plain.png", "lines/old/shots/b.png"]);
  const skipped = Object.fromEntries(plan.protectedSkipped.map((s) => [s.rel, s.why]));
  assert.equal(skipped["lines/old/shots/a.png"], "任務狀態引用");
});

test("排程：規劃期間寫進去的 approved 不被寫回蓋掉", async (t) => {
  const { cleanupTick, readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  f.put("lines/old/a.png");
  const stateFile = path.join(f.root, "home", "cleanup-state.json");
  cleanupTick({ task: f.task, env: f.env, now: NOW, fault: (where) => {
    if (where === "afterClaim") fs.writeFileSync(stateFile, JSON.stringify({ ...readCleanupState(f.env), approved: true, approvedAt: "x" }));
  } });
  const state = readCleanupState(f.env);
  assert.equal(state.approved, true);
  assert.equal(state.approvedAt, "x");
  assert.equal(state.lastCheckAt, NOW);
  assert.equal(state.lastPreview.files, 1);
});

test("排程：先認領再規劃，兩個 watcher 不會都清；規劃丟錯也不會每輪重來", async (t) => {
  const { cleanupTick, readCleanupState, approveCleanup } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  const file = f.put("lines/old/a.png");
  approveCleanup({ env: f.env, now: NOW - 1000 });
  let other;
  const mine = cleanupTick({ task: f.task, env: f.env, now: NOW, fault: (where) => { if (where === "afterClaim") other = cleanupTick({ task: f.task, env: f.env, now: NOW }); } });
  assert.equal(mine.length, 1);
  assert.deepEqual(other, []);
  assert.ok(!fs.existsSync(file));
  assert.equal(readCleanupState(f.env).approved, true);

  const g = fixture(t);
  g.put("lines/old/a.png");
  let planned = 0;
  const boom = (where) => { if (where === "afterClaim") { planned++; throw new Error("boom"); } };
  assert.deepEqual(cleanupTick({ task: g.task, env: g.env, now: NOW, fault: boom }), []);
  assert.deepEqual(cleanupTick({ task: g.task, env: g.env, now: NOW + 3600_000, fault: boom }), []);
  assert.equal(planned, 1);
  assert.equal(readCleanupState(g.env).lastCheckAt, NOW);
  assert.ok(!fs.existsSync(path.join(g.root, "home", "cleanup-state.json.lock")));
});

test("--approve 印出最近一次預覽的檔數與大小，狀態記下 approvedAt", async (t) => {
  const { cleanupTick, readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  const empty = spawnSync(process.execPath, [consolePath, "task-clean", "--approve"], { encoding: "utf8", env: f.env });
  assert.match(empty.stdout, /還沒有預覽紀錄/);
  fs.rmSync(path.join(f.root, "home"), { recursive: true });
  f.put("lines/old/a.png", "x".repeat(2 * 1048576));
  cleanupTick({ task: f.task, env: f.env, now: NOW });
  const run = spawnSync(process.execPath, [consolePath, "task-clean", "--approve"], { encoding: "utf8", env: f.env });
  assert.equal(run.status, 0);
  assert.ok(run.stdout.includes(`最近一次預覽（${new Date(NOW).toISOString()}）：1 個檔、2.0 MiB`), run.stdout);
  assert.match(run.stdout, /已同意自動清理/);
  assert.ok(Number.isFinite(Date.parse(readCleanupState(f.env).approvedAt)));
});

test("引用比對容忍百分比編碼與 NFC／NFD 寫法，並看全部工作線的 md", (t) => {
  const f = fixture(t);
  const nfd = "截圖é.png".normalize("NFD");
  f.put("lines/old/shots/my shot.png"); f.put(`lines/old/${nfd}`); f.put("lines/old/other.png"); f.put("lines/old/cross.png");
  f.put("lines/fresh/report.md", "![x](shots/my%20shot.png) 與 " + "截圖é.png".normalize("NFC") + " 與 cross.png 與 %E0%A4%A bad");
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/old/other.png"]);
});

test("過大的 md 讀不完時保守處理：該任務所有候選都保護並說明原因", (t) => {
  const f = fixture(t);
  f.put("lines/old/a.png");
  f.put("lines/fresh/huge.md", "x".repeat(4 * 1048576 + 1));
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), []);
  assert.match(plan.protectedSkipped.find((p) => p.rel === "lines/old/a.png").why, /過大/);
});

test("--approve 等不到狀態鎖時印中文訊息、不丟例外，也沒有寫入同意", async (t) => {
  const { taskCleanCommand } = await import("../skills/worktree-console/scripts/task-clean-cli.mjs");
  const { holdFile } = await import("../skills/worktree-console/scripts/task-store.mjs");
  const { readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, "home"), { recursive: true });
  const release = holdFile(path.join(f.root, "home", "cleanup-state.json.lock"));
  const out = [];
  try {
    assert.equal(taskCleanCommand({ approve: true }, { out: (l) => out.push(l), env: { ...f.env, TASK_CLEAN_APPROVE_TRIES: "1" } }), 1);
  } finally { release(); }
  assert.ok(out.includes("清理正在進行，稍後再按一次"));
  assert.equal(readCleanupState(f.env).approved, undefined);
});

// A state folder (task-state.json, no lines/) plus notes folders whose README names it.
function stateAndNotes(t, names = ["notes-a"]) {
  const f = fixture(t);
  const notes = names.map((name) => {
    const dir = path.join(f.root, name);
    fs.mkdirSync(path.join(dir, "lines", "old"), { recursive: true });
    fs.writeFileSync(path.join(dir, "README.md"), `# ${name}\nstate: ${f.task}\n`);
    fs.writeFileSync(path.join(dir, "lines", "old", "a.png"), "x");
    return dir;
  });
  return { ...f, notes, env: { ...f.env, TASK_CLEAN_NOTES_CANDIDATES: notes.join(path.delimiter) } };
}

test("給狀態資料夾（沒有 lines/）時，反查唯一指向它的筆記資料夾並掃描、預覽說明用了哪個", (t) => {
  const f = stateAndNotes(t);
  const plan = planTaskClean({ dir: f.task, now: NOW, env: f.env });
  assert.equal(plan.unsupported, null);
  assert.equal(plan.notes, fs.realpathSync(f.notes[0]));
  assert.deepEqual(rels(plan), ["lines/old/a.png"]);
  const text = renderPlan(plan).join("\n");
  assert.match(text, /筆記資料夾.*notes-a/);
});

test("給狀態資料夾卻找不到或有多個筆記資料夾時：明確拒絕，不說沒有需要清理", (t) => {
  const none = stateAndNotes(t);
  const planNone = planTaskClean({ dir: none.task, now: NOW, env: { ...none.env, TASK_CLEAN_NOTES_CANDIDATES: "" } });
  assert.match(planNone.unsupported, /找不到對應的筆記資料夾，請改給筆記資料夾/);
  const many = stateAndNotes(t, ["notes-a", "notes-b"]);
  const planMany = planTaskClean({ dir: many.task, now: NOW, env: many.env });
  assert.match(planMany.unsupported, /notes-a/);
  assert.match(planMany.unsupported, /notes-b/);
  assert.equal(planMany.candidates.length, 0);
  assert.ok(renderPlan(planMany).some((l) => /notes-b/.test(l)));
});

test("task-clean --dir 給狀態資料夾也走反查；watcher 的 cleanupTick 同樣", async (t) => {
  const { cleanupTick, readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = stateAndNotes(t);
  const run = spawnSync(process.execPath, [consolePath, "task-clean", "--dir", f.task], { encoding: "utf8", env: f.env });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /lines\/old\/a\.png/);
  const lines = cleanupTick({ task: f.task, env: f.env, now: NOW });
  assert.match(lines[0], /清理預覽：1 個檔/);
  assert.equal(readCleanupState(f.env).lastPreview.files, 1);
});

test("未登記的 lines 資料夾：整個資料夾最新檔 14 天以上才當閒置，截圖與日誌成為候選", (t) => {
  const f = fixture(t);
  for (const rel of ["lines/ghost/a.png", "lines/ghost/sub/run.log", "lines/ghost/sub/n.txt", "lines/busy/old.png", "lines/busy/new.txt", "lines/edge/a.png"]) f.put(rel);
  touch(f.task + "/lines/ghost/a.png", 20); touch(f.task + "/lines/ghost/sub/run.log", 30); touch(f.task + "/lines/ghost/sub/n.txt", 14);
  touch(f.task + "/lines/busy/old.png", 40); touch(f.task + "/lines/busy/new.txt", 3);
  touch(f.task + "/lines/edge/a.png", 13);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/ghost/a.png", "lines/ghost/sub/run.log"]);
  assert.match(plan.candidates[0].why, /未登記工作線，資料夾閒置 14 天/);
  const why = Object.fromEntries(plan.skippedLines.map((s) => [s.rel, s.why]));
  assert.match(why["lines/busy"], /未登記工作線，最近 3 天內有檔案更動/);
  assert.match(why["lines/edge"], /最近 13 天內/);
  assert.equal(why["lines/ghost"], undefined);
});

test("對得上登記線（id、label、worktree 資料夾名）的資料夾仍走結案規則，不看 mtime", (t) => {
  const f = fixture(t);
  const state = JSON.parse(fs.readFileSync(f.task + "/task-state.json", "utf8"));
  state.lines.push({ id: "u1", label: "x", worktree: "/some/where/wt-name" });
  fs.writeFileSync(f.task + "/task-state.json", JSON.stringify(state));
  touch(f.put("lines/wt-name/a.png"), 90); touch(f.put("lines/open/a.png"), 90);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), []);
  const why = Object.fromEntries(plan.skippedLines.map((s) => [s.rel, s.why]));
  assert.equal(why["lines/wt-name"], "尚未結案");
  assert.equal(why["lines/open"], "尚未結案");
});

test("路徑任一段含 keep（v9-keep、foo_keep.png、工作線資料夾本身）都不成為候選", (t) => {
  const f = fixture(t);
  const files = ["lines/ghost/v9-keep/a.png", "lines/ghost/shots/foo_keep.png", "lines/ghost/shots/plain.png", "lines/v9-keep-top/a.png", "lines/ghost/.r1-chrome-k/Default/a.png", "lines/ghost/x_keep_y/.r2-chrome-z/a.png"];
  for (const rel of files) touch(f.put(rel), 40);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/ghost/.r1-chrome-k", "lines/ghost/shots/plain.png"]);
  const skipped = Object.fromEntries(plan.protectedSkipped.map((s) => [s.rel, s.why]));
  assert.equal(skipped["lines/ghost/v9-keep/a.png"], "保護目錄");
  assert.equal(skipped["lines/ghost/shots/foo_keep.png"], "保護檔名");
  assert.equal(skipped["lines/ghost/x_keep_y/.r2-chrome-z"], "保護目錄");
  assert.equal(plan.skippedLines.find((s) => s.rel === "lines/v9-keep-top")?.why, "路徑含 keep，整個資料夾保護");
});

test("多條登記線共用同一資料夾名時，只要有一條沒結案就不清；全部結案才取最晚的結案時間", (t) => {
  const f = fixture(t);
  const state = JSON.parse(fs.readFileSync(f.task + "/task-state.json", "utf8"));
  state.lines.push(
    { id: "a", label: "a", worktree: "/x/shared", status: "closed", closedAt: ago(40) },
    { id: "b", label: "b", worktree: "/y/shared" },
    { id: "c", label: "c", worktree: "/x/both", status: "closed", closedAt: ago(40) },
    { id: "d", label: "d", worktree: "/y/both", status: "closed", closedAt: ago(5) },
    { id: "e", label: "e", worktree: "/x/byid", status: "closed", closedAt: ago(40) },
    { id: "byid", label: "byid" },
  );
  fs.writeFileSync(f.task + "/task-state.json", JSON.stringify(state));
  for (const name of ["shared", "both", "byid"]) touch(f.put(`lines/${name}/a.png`), 90);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), []);
  const why = Object.fromEntries(plan.skippedLines.map((s) => [s.rel, s.why]));
  assert.equal(why["lines/shared"], "尚未結案");
  assert.match(why["lines/both"], /結案才 5 天/);
  assert.equal(why["lines/byid"], "尚未結案");
});

test("閒置的未登記資料夾仍保留全部保護：README／keep／引用／符號連結／過大 md", (t) => {
  const f = fixture(t);
  const files = ["lines/ghost/README.png", "lines/ghost/handoff-v1.log", "lines/ghost/history/a.png", "lines/ghost/keep-x/a.png", "lines/ghost/by-path.png", "lines/ghost/mentioned.png", "lines/ghost/state-ref.png", "lines/ghost/plain.png", "lines/ghost/.r1-chrome-k/.keep", "lines/ghost/.r1-chrome-k/d"];
  for (const rel of files) touch(f.put(rel), 30);
  const state = JSON.parse(fs.readFileSync(f.task + "/task-state.json", "utf8"));
  state.reports = [{ id: "r", evidence: ["lines/ghost/state-ref.png"] }];
  fs.writeFileSync(f.task + "/task-state.json", JSON.stringify(state));
  touch(f.put("lines/ghost/report.md", "![](by-path.png) 另見 mentioned.png"), 30);
  fs.symlinkSync(f.put("outside.png"), path.join(f.task, "lines/ghost/link.png"));
  const old = new Date(NOW - 30 * 86400000);
  fs.lutimesSync(path.join(f.task, "lines/ghost/link.png"), old, old);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/ghost/plain.png"]);
  const skipped = Object.fromEntries(plan.protectedSkipped.map((s) => [s.rel, s.why]));
  assert.equal(skipped["lines/ghost/link.png"], "符號連結");
  assert.equal(skipped["lines/ghost/.r1-chrome-k"], "內含 keep 標記");
  assert.equal(skipped["lines/ghost/state-ref.png"], "任務狀態引用");

  const g = fixture(t);
  touch(g.put("lines/ghost/a.png"), 30);
  touch(g.put("lines/other/huge.md", "x".repeat(4 * 1048576 + 1)), 30);
  assert.deepEqual(rels(planTaskClean({ dir: g.task, now: NOW })), []);
});

test("未登記資料夾裡的瀏覽器 profile 看自己的最新檔：閒置 14 天以上就是候選，即使資料夾其餘部分還在動", (t) => {
  const f = fixture(t);
  touch(f.put("lines/busy/new.txt"), 2); touch(f.put("lines/busy/shot.png"), 60); touch(f.put("lines/busy/run.log"), 60);
  touch(f.put("lines/busy/.r9-chrome-a/Default/a"), 20); touch(f.put("lines/busy/.r9-chrome-a/Default/b"), 40);
  touch(f.put("lines/busy/.r9-chrome-b/Default/a"), 40); touch(f.put("lines/busy/.r9-chrome-b/Default/b"), 5);
  touch(f.put("lines/busy/.r9-chrome-c/.keep"), 40); touch(f.put("lines/busy/.r9-chrome-c/d"), 40);
  touch(f.put("lines/busy/.r9-chrome-d/d"), 40);
  touch(f.put("lines/busy/history/.r9-chrome-h/d"), 40);
  const state = JSON.parse(fs.readFileSync(f.task + "/task-state.json", "utf8"));
  state.reports = [{ id: "r", evidence: ["lines/busy/.r9-chrome-d"] }];
  fs.writeFileSync(f.task + "/task-state.json", JSON.stringify(state));
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/busy/.r9-chrome-a"]);
  assert.match(plan.candidates[0].why, /瀏覽器 profile 閒置 20 天/);
  const skipped = Object.fromEntries(plan.protectedSkipped.map((s) => [s.rel, s.why]));
  assert.equal(skipped["lines/busy/.r9-chrome-c"], "內含 keep 標記");
  assert.equal(skipped["lines/busy/.r9-chrome-d"], "任務狀態引用");
  assert.equal(skipped["lines/busy/history/.r9-chrome-h"], "保護目錄");
  assert.ok(plan.skippedLines.some((s) => s.rel === "lines/busy" && /最近 2 天內/.test(s.why)));
});

test("已登記且未結案的工作線，其 profile 不因自己閒置而成為候選", (t) => {
  const f = fixture(t);
  touch(f.put("lines/open/.r9-chrome-a/d"), 90);
  assert.deepEqual(rels(planTaskClean({ dir: f.task, now: NOW })), []);
});

test("預覽把略過的工作線依原因彙總：每種原因的個數、最多 10 行例子與「還有 N 個」，--json 保留全部", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 25; i++) touch(f.put(`lines/busy-${String(i).padStart(2, "0")}/a.png`), 1 + (i % 3));
  f.put("lines/open/a.png");
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.equal(plan.skippedLines.length, 26);
  const text = renderPlan(plan);
  assert.ok(text.length < 25, text.join("\n"));
  const joined = text.join("\n");
  assert.match(joined, /略過 26 個工作線/);
  assert.match(joined, /25 個：未登記工作線，最近 N 天內有檔案更動/);
  assert.match(joined, /1 個：尚未結案/);
  assert.match(joined, /還有 16 個/);
  assert.match(joined, /掃描的筆記資料夾：/);
  const run = spawnSync(process.execPath, [consolePath, "task-clean", "--dir", f.task, "--json"], { encoding: "utf8", env: f.env });
  assert.equal(JSON.parse(run.stdout).skippedLines.length, 26);
});

const runClean = (f, ...args) => spawnSync(process.execPath, [consolePath, "task-clean", ...args], { encoding: "utf8", env: f.env });

test("D1：未結案或仍活躍的資料夾裡 <名稱>-<N> 輪次只留最新 3 輪，舊輪整個成為候選", (t) => {
  const f = fixture(t);
  for (const n of [2, 9, 10, 11, 100]) f.put(`lines/open/shots-${n}/a.png`);
  for (const n of [1, 2, 3, 4]) f.put(`lines/open/build-${n}/out.bin`);
  f.put("lines/open/solo-1/a.png"); f.put("lines/open/top.png");
  for (const n of [1, 2, 3, 4]) touch(f.put(`lines/busy/shots-${n}/a.png`), 90);
  touch(f.put("lines/busy/new.txt"), 1);
  for (const n of [1, 2, 3, 4]) touch(f.put(`lines/fresh/shots-${n}/a.png`), 90);
  ageRounds(f);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/busy/shots-1", "lines/open/build-1", "lines/open/shots-2", "lines/open/shots-9"]);
  assert.ok(plan.candidates.every((c) => c.kind === "round-dir" && c.why === "被取代的輪次（保留最新 3 輪）"));
  assert.equal(plan.candidates.find((c) => c.rel === "lines/open/shots-9").files, 1);
  assert.ok(plan.skippedLines.some((s) => s.rel === "lines/open" && s.why === "尚未結案"));
  assert.ok(renderPlan(plan).some((line) => /lines\/open\/shots-9\/\s.*被取代的輪次/.test(line)));
  const done = runClean(f, "--dir", f.task, "--yes");
  assert.equal(done.status, 0, done.stdout);
  assert.deepEqual(tree(f.task).filter((p) => p.startsWith("lines/open/shots") || p.startsWith("lines/open/build")), ["lines/open/build-2/out.bin", "lines/open/build-3/out.bin", "lines/open/build-4/out.bin", "lines/open/shots-10/a.png", "lines/open/shots-100/a.png", "lines/open/shots-11/a.png"]);
});

test("D1 保護：舊輪次裡的 keep、被引用、README、md、符號連結與 keep 輪次都留下，其餘才是候選", (t) => {
  const f = fixture(t);
  for (const n of [5, 6, 7]) f.put(`lines/open/shots-${n}/a.png`);
  f.put("lines/open/shots-1/plain.png"); f.put("lines/open/shots-1/foo_keep.png"); f.put("lines/open/shots-1/by-note.png"); f.put("lines/open/shots-1/README.txt");
  f.put("lines/open/shots-1/notes.md"); f.put("lines/open/shots-1/sub/state-ref.png"); f.put("lines/open/shots-1/history/h.png");
  fs.symlinkSync(f.put("outside.png"), path.join(f.task, "lines/open/shots-1/link.png"));
  f.put("lines/open/shots-2/keep/a.png");
  f.put("lines/open/shots-3/x.png");
  f.put("lines/open/report.md", "見 by-note.png");
  const state = JSON.parse(fs.readFileSync(f.task + "/task-state.json", "utf8"));
  state.reports = [{ id: "r", evidence: ["lines/open/shots-1/sub/state-ref.png"] }];
  fs.writeFileSync(f.task + "/task-state.json", JSON.stringify(state));
  ageRounds(f);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/open/shots-1/plain.png", "lines/open/shots-3"]);
  const skipped = Object.fromEntries(plan.protectedSkipped.map((p) => [p.rel, p.why]));
  assert.equal(skipped["lines/open/shots-1/foo_keep.png"], "保護檔名");
  assert.equal(skipped["lines/open/shots-1/by-note.png"], "任務狀態引用");
  assert.equal(skipped["lines/open/shots-1/README.txt"], "保護檔名");
  assert.equal(skipped["lines/open/shots-1/notes.md"], "Markdown 文件");
  assert.equal(skipped["lines/open/shots-1/sub/state-ref.png"], "任務狀態引用");
  assert.equal(skipped["lines/open/shots-1/history/h.png"], "保護目錄");
  assert.equal(skipped["lines/open/shots-1/link.png"], "符號連結");
  assert.equal(skipped["lines/open/shots-2/keep/a.png"], "保護目錄");
  assert.equal(plan.candidates.find((c) => c.rel === "lines/open/shots-1/plain.png").kind, "round-file");
  assert.equal(plan.candidates.find((c) => c.rel === "lines/open/shots-3").kind, "round-dir");
});

test("D1 保護：路徑含 keep 的舊輪次整輪保留，且仍佔最新 3 輪的名額", (t) => {
  const f = fixture(t);
  for (const n of [1, 2, 3, 4, 5]) f.put(`lines/open/shots-${n}/a.png`);
  f.put("lines/open/shots-9-keep/a.png");
  f.put("lines/open/keep-7/a.png"); f.put("lines/open/keep-8/a.png"); f.put("lines/open/keep-9/a.png"); f.put("lines/open/keep-10/a.png");
  ageRounds(f);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), ["lines/open/shots-1", "lines/open/shots-2"]);
  assert.equal(plan.protectedSkipped.find((p) => p.rel === "lines/open/keep-7").why, "保護目錄");
});

test("D1 保護：引用文件過大讀不完時，舊輪次整輪保護", (t) => {
  const f = fixture(t);
  for (const n of [1, 2, 3, 4]) f.put(`lines/open/shots-${n}/a.png`);
  f.put("lines/other/huge.md", "x".repeat(4 * 1048576 + 1));
  ageRounds(f);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(plan), []);
  assert.match(plan.protectedSkipped.find((p) => p.rel === "lines/open/shots-1").why, /整批保護/);
});

test("D2：沒有任務狀態檔、整個資料夾 30 天沒更動時，各線照未登記規則掃描；.console 的更動不算", (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.task, "task-state.json"));
  for (const rel of ["lines/ghost/a.png", "lines/ghost/run.log", "lines/ghost/n.txt", "lines/busy/old.png", "lines/busy/.r9-chrome-a/d", "README.md"]) touch(f.put(rel), 30);
  touch(f.put("lines/busy/new.txt"), 30);
  f.put(".console/live-state.json");
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.equal(plan.unsupported, null);
  assert.match(plan.notice, /沒有任務狀態檔，整個任務資料夾已 30 天沒更動/);
  assert.deepEqual(rels(plan), ["lines/busy/.r9-chrome-a", "lines/busy/old.png", "lines/ghost/a.png", "lines/ghost/run.log"]);
  assert.ok(renderPlan(plan).some((line) => line === plan.notice));
});

test("D2：沒有任務狀態檔、最近 30 天內有更動就整個略過並寫出幾天前更動", (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.task, "task-state.json"));
  for (const rel of ["lines/ghost/a.png", "README.md"]) touch(f.put(rel), 60);
  touch(f.put("notes/today.txt"), 29);
  const plan = planTaskClean({ dir: f.task, now: NOW });
  assert.match(plan.unsupported, /沒有任務狀態檔，最近 29 天內有更動/);
  assert.deepEqual(rels(plan), []);
  assert.deepEqual(renderPlan(plan).slice(1), [plan.unsupported]);
  touch(path.join(f.task, "notes/today.txt"), 30);
  assert.equal(planTaskClean({ dir: f.task, now: NOW }).unsupported, null);
});

function trashFixture(t) {
  const f = fixture(t);
  const real = Date.now();
  const batch = (rel, ageDays) => {
    f.put(rel, "AAA");
    return applyClean(planTaskClean({ dir: f.task, now: NOW }), { env: f.env, now: real - ageDays * 86400000 });
  };
  const old = batch("lines/old/a.png", 20);
  const fresh = batch("lines/old/b.png", 5);
  const trash = path.join(f.root, "trash");
  fs.mkdirSync(path.join(trash, "worktree-console-clean-20200101T000000000Z"), { recursive: true });
  fs.writeFileSync(path.join(trash, "worktree-console-clean-20200101T000000000Z", "x"), "stranger");
  fs.writeFileSync(path.join(trash, "other.txt"), "mine");
  return { f, old, fresh, trash };
}

test("D5：垃圾桶裡超過 14 天、有清單的批次預覽列出、--yes 永久刪除；沒有清單的東西與較新批次不動", (t) => {
  const { f, old, fresh, trash } = trashFixture(t);
  const plan = planTrashPrune({ env: f.env });
  assert.deepEqual(plan.batches.map((b) => b.id), [old.id]);
  const preview = runClean(f, "--dir", f.task);
  assert.equal(preview.status, 0);
  assert.match(preview.stdout, /永久刪除：1 批.*尚未刪除/);
  assert.ok(preview.stdout.includes(old.id) && !preview.stdout.includes(fresh.id));
  assert.ok(fs.existsSync(old.trashRoot));
  assert.equal(JSON.parse(runClean(f, "--dir", f.task, "--json").stdout).trashPrune.batches.length, 1);
  const done = runClean(f, "--dir", f.task, "--yes");
  assert.equal(done.status, 0, done.stdout);
  assert.match(done.stdout, new RegExp(`已永久刪除 1 批超過 14 天.*${old.id}`));
  assert.ok(!fs.existsSync(old.trashRoot));
  assert.ok(fs.existsSync(fresh.trashRoot));
  assert.equal(fs.readFileSync(path.join(trash, "worktree-console-clean-20200101T000000000Z", "x"), "utf8"), "stranger");
  assert.equal(fs.readFileSync(path.join(trash, "other.txt"), "utf8"), "mine");
  const manifest = JSON.parse(fs.readFileSync(path.join(f.root, "home", "cleanups", `${old.id}.json`), "utf8"));
  assert.ok(manifest.prunedAt && manifest.entries.every((e) => e.pruned));
  assert.deepEqual(applyTrashPrune({ env: f.env }).deleted, []);
});

test("D5：批次被永久刪除後 --restore 明說已於哪天永久刪除、無法還原；較新批次照常還原", (t) => {
  const { f, old, fresh } = trashFixture(t);
  assert.equal(runClean(f, "--dir", f.task, "--yes").status, 0);
  const lost = runClean(f, "--restore", old.id);
  assert.equal(lost.status, 1);
  assert.match(lost.stdout, new RegExp(`清單 ${old.id} 的垃圾桶內容已在 ${new Date().toISOString().slice(0, 10)} 永久刪除.*1 項無法還原`));
  assert.ok(!fs.existsSync(path.join(f.task, "lines/old/a.png")));
  assert.equal(runClean(f, "--restore", fresh.id).status, 0);
  assert.equal(fs.readFileSync(path.join(f.task, "lines/old/b.png"), "utf8"), "AAA");
});

test("D5：清單的 trashRoot 與預期批次路徑不符、或沒有搬進任何東西的批次不會被刪", (t) => {
  const { f, old } = trashFixture(t);
  const file = path.join(f.root, "home", "cleanups", `${old.id}.json`);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...manifest, trashRoot: path.join(f.root, "trash", "other.txt") }));
  assert.deepEqual(planTrashPrune({ env: f.env }).batches, []);
  fs.writeFileSync(file, JSON.stringify({ ...manifest, entries: manifest.entries.map((e) => ({ ...e, state: "failed" })) }));
  assert.deepEqual(planTrashPrune({ env: f.env }).batches, []);
});

test("D5：watcher 每週的已同意清理也永久刪除過期批次；未同意只預覽一行", async (t) => {
  const { cleanupTick, readCleanupState } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  f.put("lines/old/a.png");
  const old = applyClean(planTaskClean({ dir: f.task, now: NOW }), { env: f.env, now: NOW - 20 * 86400000 });
  const first = cleanupTick({ task: f.task, env: f.env, now: NOW });
  assert.match(first[0], /^清理預覽：0 個檔、0\.0 MiB，說好才會開始自動清理.*；另有 1 批超過 14 天的垃圾桶清理，要自動永久刪除須另外同意/);
  assert.ok(fs.existsSync(old.trashRoot));
  assert.equal(spawnSync(process.execPath, [consolePath, "task-clean", "--approve", "--prune"], { encoding: "utf8", env: f.env }).status, 0);
  const lines = cleanupTick({ task: f.task, env: f.env, now: NOW + 2 * 86400000 });
  assert.match(lines[0], /^\[清理\] 已永久刪除 1 批超過 14 天的垃圾桶清理/);
  assert.ok(!fs.existsSync(old.trashRoot));
  assert.equal(readCleanupState(f.env).lastPrune.batches, 1);
});

test("輪次：最近 3 天內動過的舊輪次先留著；日期命名的資料夾不算輪次", (t) => {
  const f = fixture(t);
  for (const n of [1, 2, 3, 4]) f.put(`lines/open/shots-${n}/a.png`);
  for (const day of ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"]) f.put(`lines/open/${day}/a.png`);
  const fresh = planTaskClean({ dir: f.task, now: NOW });
  assert.deepEqual(rels(fresh), []);
  assert.match(fresh.protectedSkipped.find((p) => p.rel === "lines/open/shots-1")?.why ?? "", /最近 0 天內有更動/);
  ageRounds(f);
  assert.deepEqual(rels(planTaskClean({ dir: f.task, now: NOW })), ["lines/open/shots-1"]);
});

test("只用 --approve 同意搬垃圾桶時，watcher 不會永久刪除過期批次，只提醒要另外同意", async (t) => {
  const { cleanupTick, approveCleanup } = await import("../skills/worktree-console/scripts/task-clean-schedule.mjs");
  const f = fixture(t);
  f.put("lines/old/a.png", "x");
  approveCleanup({ env: f.env, now: NOW - 1000 });
  const first = cleanupTick({ task: f.task, env: f.env, now: NOW });
  const id = first[0].match(/清單 (\S+?)（/)[1];
  const batch = path.join(f.env.WORKTREE_CONSOLE_TRASH_DIR, `worktree-console-clean-${id}`);
  assert.ok(fs.existsSync(batch));
  const later = cleanupTick({ task: f.task, env: f.env, now: NOW + 16 * 86400000 });
  assert.ok(fs.existsSync(batch), "沒另外同意就不刪");
  assert.ok(later.some((line) => /要自動永久刪除須另外同意（console\.mjs task-clean --approve --prune）/.test(line)), later.join("\n"));
});

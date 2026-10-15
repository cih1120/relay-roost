import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { git, stageFacts } from "../skills/worktree-console/scripts/lib.mjs";
import { runHerdr } from "../skills/worktree-console/scripts/herdr.mjs";
import { dropBranch } from "../skills/worktree-console/scripts/disposable.mjs";

function fixture(t, { remote = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "focus-perf-")));
  const old = { PATH: process.env.PATH, WORKTREE_CONSOLE_HOME: process.env.WORKTREE_CONSOLE_HOME };
  const realGit = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const sh = (...args) => {
    const r = spawnSync(realGit, ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "t@example.com" } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  sh("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "tracked"), "初始\n");
  sh("add", "."); sh("commit", "-qm", "init");
  if (remote) {
    sh("remote", "add", "origin", path.join(root, "remote"));
    sh("update-ref", "refs/remotes/origin/main", "HEAD");
    sh("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    sh("config", "branch.main.remote", "origin");
    sh("config", "branch.main.merge", "refs/heads/main");
  }
  const bin = path.join(root, "bin"); fs.mkdirSync(bin);
  const calls = path.join(root, "calls");
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf 'git\\n' >> '${calls}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${old.PATH}`;
  process.env.WORKTREE_CONSOLE_HOME = path.join(root, "home");
  t.after(() => { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } fs.rmSync(root, { recursive: true, force: true }); });
  const count = () => fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").length : 0;
  return { root, repo, sh, bin, count };
}

test("階段快取命中不啟動 git", (t) => {
  const f = fixture(t);
  assert.equal(stageFacts(f.repo, "main", "main").dirty, false);
  const calls = f.count();
  assert.equal(stageFacts(f.repo, "main", "main").dirty, false);
  assert.equal(f.count(), calls, "命中不得啟動 git");
});

test("HEAD 改變立即重新計算階段", (t) => {
  const f = fixture(t);
  assert.equal(stageFacts(f.repo, "main", "main").ahead, 0);
  fs.writeFileSync(path.join(f.repo, "code"), "程式\n");
  f.sh("add", "."); f.sh("commit", "-qm", "code");
  assert.equal(stageFacts(f.repo, "HEAD~1", "main").ahead, 1);
  f.sh("commit", "--allow-empty", "-qm", "head");
  const calls = f.count();
  stageFacts(f.repo, "HEAD~1", "main");
  assert.ok(f.count() > calls, "HEAD 改變必須失效");
});

test("index 改變立即更新 dirty", (t) => {
  const f = fixture(t);
  assert.equal(stageFacts(f.repo, "main", "main").dirty, false);
  fs.writeFileSync(path.join(f.repo, "tracked"), "已暫存\n"); f.sh("add", ".");
  assert.equal(stageFacts(f.repo, "main", "main").dirty, true);
});

test("未追蹤檔案最晚三十秒後更新，命中不延長期限", (t) => {
  const f = fixture(t);
  const now = Date.now;
  let time = now(); Date.now = () => time;
  t.after(() => { Date.now = now; });
  const facts = () => stageFacts(f.repo, "main", "main");
  assert.equal(facts().dirty, false);
  const calls = f.count();
  fs.writeFileSync(path.join(f.repo, "untracked"), "尚未追蹤\n");
  time += 29_999; assert.equal(facts().dirty, false); assert.equal(f.count(), calls);
  time += 1; assert.equal(facts().dirty, true); assert.ok(f.count() > calls);
});

test("已追蹤檔案的未暫存編輯保留舊值直到期限到期", (t) => {
  const f = fixture(t);
  const now = Date.now;
  let time = now(); Date.now = () => time;
  t.after(() => { Date.now = now; });
  const facts = () => stageFacts(f.repo, "main", "main");
  assert.equal(facts().dirty, false);
  const calls = f.count();
  fs.writeFileSync(path.join(f.repo, "tracked"), "尚未暫存\n");
  time += 29_999; assert.equal(facts().dirty, false); assert.equal(f.count(), calls);
  time += 1; assert.equal(facts().dirty, true);
});

test("連結工作樹使用自己的 index 而非主工作樹", (t) => {
  const f = fixture(t);
  const linked = path.join(f.root, "linked"); f.sh("worktree", "add", "-qb", "topic", linked);
  f.sh("config", "branch.topic.remote", "origin");
  f.sh("config", "branch.topic.merge", "refs/heads/main");
  const facts = () => stageFacts(linked, "main", "topic");
  assert.equal(facts().dirty, false); const calls = f.count();
  facts(); assert.equal(f.count(), calls);
  const mainIndex = path.join(f.repo, ".git", "index");
  const mainStat = fs.statSync(mainIndex);
  fs.utimesSync(mainIndex, mainStat.atime, new Date(mainStat.mtimeMs + 2000));
  facts(); assert.equal(f.count(), calls, "主工作樹 index 不影響連結工作樹");
  const gitDir = fs.readFileSync(path.join(linked, ".git"), "utf8").trim().slice(8);
  const index = path.join(gitDir, "index"); const stat = fs.statSync(index);
  fs.utimesSync(index, stat.atime, new Date(stat.mtimeMs + 2000));
  facts(); assert.ok(f.count() > calls);
});

test("新建且未設定 upstream 的工作樹第二次輪詢命中快取", (t) => {
  const f = fixture(t);
  const linked = path.join(f.root, "unpublished");
  f.sh("worktree", "add", "-qb", "unpublished", linked);
  assert.equal(git(linked, ["rev-parse", "--abbrev-ref", "@{u}"]).ok, false);
  const facts = stageFacts(linked, "main", "unpublished");
  assert.equal(facts.upstream, false);
  const calls = f.count();
  assert.deepEqual(stageFacts(linked, "main", "unpublished"), facts);
  assert.equal(f.count(), calls, "未推送分支仍應命中快取");
});

test("沒有 remote 的儲存庫第二次輪詢命中快取", (t) => {
  const f = fixture(t, { remote: false });
  assert.equal(git(f.repo, ["remote"]).out, "");
  const facts = stageFacts(f.repo, "main", "main");
  assert.equal(facts.unpushed, 1);
  assert.equal(facts.upstream, false);
  const calls = f.count();
  assert.deepEqual(stageFacts(f.repo, "main", "main"), facts);
  assert.equal(f.count(), calls, "沒有遠端仍應命中快取");
});

test("base 僅存在遠端追蹤 ref 時第二次輪詢命中快取", (t) => {
  const f = fixture(t);
  f.sh("update-ref", "refs/remotes/origin/develop", "HEAD");
  f.sh("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  assert.equal(stageFacts(f.repo, "develop", "main").hasBase, true);
  const calls = f.count();
  stageFacts(f.repo, "develop", "main");
  assert.equal(f.count(), calls);
});

test("刪除暫存分支使用一百二十秒期限，十秒後仍可完成", (t) => {
  const original = childProcess.spawnSync;
  t.after(() => { childProcess.spawnSync = original; syncBuiltinESMExports(); });
  childProcess.spawnSync = (_command, _args, options) => options.timeout > 10_000
    ? { status: 0, stdout: "完成" }
    : { status: null, error: { code: "ETIMEDOUT" } };
  syncBuiltinESMExports();
  assert.equal(dropBranch({ main: "/暫存", branch: "暫存分支" }, 0), true);
});

test("git 計算失敗或探測逾時不寫入階段快取，恢復後重新計算", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.repo, "tracked"), "本機改動\n");
  f.sh("add", "."); f.sh("commit", "-qm", "local");
  const original = childProcess.spawnSync;
  t.after(() => { childProcess.spawnSync = original; syncBuiltinESMExports(); });
  for (const [command, option, status = null] of [["rev-list"], ["rev-parse", "--verify"], ["rev-parse", "--abbrev-ref"], ["symbolic-ref"], ["status"], ["rev-list", undefined, 1], ["status", undefined, 1]]) {
    childProcess.spawnSync = (bin, args, options) => args[2] === command && (!option || args[3] === option)
      ? { status, stdout: "", error: status === null ? { code: "ETIMEDOUT" } : undefined }
      : original(bin, args, options);
    syncBuiltinESMExports();
    stageFacts(f.repo, "main", "main");
    assert.equal(fs.existsSync(path.join(process.env.WORKTREE_CONSOLE_HOME, "stage-facts.json")), false, `${command} 結束狀態 ${status} 不可寫入`);
  }
  childProcess.spawnSync = original; syncBuiltinESMExports();
  assert.equal(stageFacts(f.repo, "main", "main").unpushed, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.WORKTREE_CONSOLE_HOME, "stage-facts.json"), "utf8")).length, 1, "恢復成功後可保存");
});

test("git 超過十秒回傳失敗而不拋錯", { timeout: 18_000 }, (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.bin, "git"), `#!${process.execPath}\nsetTimeout(() => {}, 15000);\n`, { mode: 0o755 });
  const start = Date.now();
  const result = git(f.repo, ["status"]);
  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.ok(Date.now() - start >= 9000);
  assert.ok(Date.now() - start < 14_000);
});

test("herdr 超過十秒沿用不可連線的失敗結果", { timeout: 18_000 }, (t) => {
  const f = fixture(t);
  const old = process.env.HERDR_BIN;
  process.env.HERDR_BIN = path.join(f.bin, "herdr");
  fs.writeFileSync(process.env.HERDR_BIN, `#!${process.execPath}\nsetTimeout(() => {}, 15000);\n`, { mode: 0o755 });
  t.after(() => { if (old === undefined) delete process.env.HERDR_BIN; else process.env.HERDR_BIN = old; });
  const start = Date.now();
  const result = runHerdr(["api", "snapshot"]);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "unreachable");
  assert.ok(Date.now() - start >= 9000);
  assert.ok(Date.now() - start < 14_000);
});

import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AUDIT, AUDIT_KEEP_BYTES, AUDIT_MAX_BYTES, capAudit, readAudit } from "../skills/worktree-console/scripts/herdr.mjs";
import { spawnSync } from "node:child_process";

function withHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-audit-"));
  const previous = process.env.WORKTREE_CONSOLE_HOME;
  process.env.WORKTREE_CONSOLE_HOME = home;
  t.after(() => { process.env.WORKTREE_CONSOLE_HOME = previous; fs.rmSync(home, { recursive: true, force: true }); });
  return path.join(home, AUDIT);
}
const entry = (n) => JSON.stringify({ ts: new Date(Date.UTC(2026, 9, 1, 0, n)).toISOString(), event: "read", n });

test("an over-limit audit file keeps only whole lines and the newest of them", (t) => {
  const file = withHome(t);
  const lines = Array.from({ length: 200 }, (_, n) => entry(n));
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  const size = fs.statSync(file).size;
  assert.equal(capAudit({ max: size - 1, keep: 2000 }), true);
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.length <= 2000);
  assert.ok(text.endsWith("\n"));
  const kept = text.trimEnd().split("\n");
  assert.deepEqual(kept.map((line) => JSON.parse(line).n), Array.from({ length: kept.length }, (_, i) => 200 - kept.length + i));
  assert.ok(kept.length > 10);
  assert.equal(readAudit().length, kept.length);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [AUDIT]);
});

test("a window that starts exactly on a line boundary keeps that whole line", (t) => {
  const file = withHome(t);
  const lines = [entry(1), entry(2), entry(3)];
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  const keep = Buffer.byteLength(`${lines[1]}\n${lines[2]}\n`);
  assert.equal(capAudit({ max: keep, keep }), true);
  assert.equal(fs.readFileSync(file, "utf8"), `${lines[1]}\n${lines[2]}\n`);
});

test("an audit file at or under the limit is left untouched", (t) => {
  const file = withHome(t);
  fs.writeFileSync(file, `${entry(1)}\n${entry(2)}\n`);
  const before = fs.statSync(file);
  assert.equal(capAudit({ max: before.size, keep: 10 }), false);
  assert.equal(fs.statSync(file).ino, before.ino);
  assert.equal(fs.readFileSync(file, "utf8"), `${entry(1)}\n${entry(2)}\n`);
});

test("a missing audit file is not an error and the default limits keep a 7-day report's data", (t) => {
  withHome(t);
  assert.equal(capAudit(), false);
  assert.ok(AUDIT_KEEP_BYTES > 27 * 1024 * 1024 && AUDIT_KEEP_BYTES < AUDIT_MAX_BYTES);
});

for (const suffix of ["", "\n"]) test(`audit 保留視窗沒有完整行時不改寫（${suffix ? "完整長行" : "沒有換行"}）`, (t) => {
  const file = withHome(t);
  const text = `${entry(1)}\n${"x".repeat(200)}${suffix}`;
  fs.writeFileSync(file, text);
  const before = fs.statSync(file);
  assert.equal(capAudit({ max: 100, keep: 50 }), false);
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.equal(fs.statSync(file).ino, before.ino);
});

test("audit 裁切不保留末尾未完成的行", (t) => {
  const file = withHome(t);
  const lines = [entry(1), entry(2), entry(3)];
  fs.writeFileSync(file, `${lines.join("\n")}\n未完成`);
  assert.equal(capAudit({ max: 100, keep: 150 }), true);
  assert.equal(fs.readFileSync(file, "utf8"), `${lines[1]}\n${lines[2]}\n`);
  assert.ok(fs.statSync(file).size <= 150);
});

for (const operation of ["writeFileSync", "renameSync"]) test(`audit ${operation} 失敗清掉本次暫存檔且保留正本`, (t) => {
  const file = withHome(t);
  const text = `${entry(1)}\n${entry(2)}\n${entry(3)}\n`;
  fs.writeFileSync(file, text);
  const original = fs[operation];
  t.mock.method(fs, operation, (...args) => {
    if (String(args[0]) === `${file}.tmp-${process.pid}`) {
      if (operation === "writeFileSync") original(...args);
      throw Object.assign(new Error("模擬磁碟失敗"), { code: "EIO" });
    }
    return original(...args);
  });
  assert.equal(capAudit({ max: 100, keep: 100 }), false);
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [AUDIT]);
});

test("audit 每次呼叫回收已死亡程序的遺留檔，保留存活程序與無關檔", (t) => {
  const file = withHome(t);
  const child = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8", timeout: 5000 });
  assert.equal(child.status, 0, child.stderr);
  const dead = `${file}.tmp-${child.stdout}`;
  const live = `${file}.tmp-${process.pid}`;
  const unrelated = `${file}.tmp-not-a-pid`;
  for (const name of [dead, live, unrelated]) fs.writeFileSync(name, "遺留資料");
  assert.equal(capAudit(), false);
  assert.equal(fs.existsSync(dead), false);
  assert.equal(fs.readFileSync(live, "utf8"), "遺留資料");
  assert.equal(fs.readFileSync(unrelated, "utf8"), "遺留資料");
});

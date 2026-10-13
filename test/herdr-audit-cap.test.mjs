import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AUDIT, AUDIT_KEEP_BYTES, AUDIT_MAX_BYTES, capAudit, readAudit } from "../skills/worktree-console/scripts/herdr.mjs";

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

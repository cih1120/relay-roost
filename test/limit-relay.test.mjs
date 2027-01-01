import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lastLimitStop, limitRelayDue, relayAllowed, RELAY_GRACE_MS, RELAY_RETRY_MS } from "../skills/worktree-console/scripts/limit-relay.mjs";

// The texts carry a local clock time; Node reads TZ on each Date call.
process.env.TZ = "Asia/Taipei";

const here = path.dirname(fileURLToPath(import.meta.url));
const replay = (name) => fs.readFileSync(path.join(here, "fixtures/limit-relay", name), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const reset = Date.parse("2026-11-27T17:10:00Z");
const system = (timestamp, content) => ({ type: "system", subtype: "informational", timestamp, content });
const answer = (timestamp) => ({ type: "assistant", timestamp, message: { model: "claude-opus-5-5", usage: { output_tokens: 3 }, content: [{ type: "text", text: "好" }] } });

test("重播一任總指揮 11-27：「set to continue automatically at 1:10am」，自動續跑被擋、沒有再回話 → 重置後 3 分鐘開下一任", () => {
  const entries = replay("commander-limit-blocked.jsonl");
  assert.equal(lastLimitStop(entries).resetAt, reset);
  assert.equal(limitRelayDue(entries, reset + RELAY_GRACE_MS - 1), null, "寬限期內先等舊的自己接上");
  assert.equal(limitRelayDue(entries, Date.parse("2026-11-28T03:30:00Z")), null, "隔太久（本人早上手開下一任時）不再補開");
  assert.equal(limitRelayDue(entries, reset + RELAY_GRACE_MS).resetAt, reset);
});

test("同一次停下：開啟中或已開就不再開；失敗隔 5 分鐘再試，最多 3 次；手動開成功也算", () => {
  const stop = { at: reset - 5 * 3600_000, resetAt: reset };
  const now = reset + 10 * 60_000;
  const outcome = (next) => ({ state: next.log });
  assert.equal(relayAllowed(stop, {}, now, outcome), true);
  assert.equal(relayAllowed(stop, { attempt: { resetAt: reset, tries: 1, at: now - 60_000, log: "opened" } }, now, outcome), false);
  assert.equal(relayAllowed(stop, { attempt: { resetAt: reset, tries: 1, at: now - 60_000, log: "opening" } }, now, outcome), false);
  assert.equal(relayAllowed(stop, { attempt: { resetAt: reset, tries: 1, at: now - 60_000, log: "failed" } }, now, outcome), false, "失敗後先等");
  assert.equal(relayAllowed(stop, { attempt: { resetAt: reset, tries: 1, at: now - RELAY_RETRY_MS, log: "failed" } }, now, outcome), true);
  assert.equal(relayAllowed(stop, { attempt: { resetAt: reset, tries: 3, at: now - RELAY_RETRY_MS, log: null } }, now, outcome), false, "三次後交給本人");
  assert.equal(relayAllowed(stop, { attempt: { resetAt: reset - 86400_000, tries: 3, at: 0, log: "opened" } }, now, outcome), true, "前一天的停下不算");
  assert.equal(relayAllowed(stop, { manual: { at: stop.at + 1, log: "opened" } }, now, outcome), false);
  assert.equal(relayAllowed(stop, { manual: { at: stop.at + 1, log: "failed" } }, now, outcome), true, "手動開失敗不算已處理");
  assert.equal(relayAllowed(stop, { manual: { at: stop.at - 1, log: "opened" } }, now, outcome), true, "停下前開的不算");
});

test("重播另一個 session 11-27：錯誤列「You've hit your 5-hour limit · resets 1:10am」也認得", () => {
  const entries = replay("worker-limit-resumed.jsonl");
  const hit = entries.filter((entry) => entry.error === "rate_limit");
  assert.equal(lastLimitStop(hit).resetAt, reset);
  assert.equal(lastLimitStop(entries).resetAt, reset);
});

test("停下後有真的回話、或本人取消自動續跑，就不開下一任", () => {
  const stop = system("2026-11-27T13:36:43.807Z", "Usage limit reached · set to continue automatically at 1:10am");
  assert.equal(lastLimitStop([stop, answer("2026-11-27T17:11:20Z")]), null);
  assert.equal(lastLimitStop([stop, system("2026-11-27T14:00:00Z", "Automatic continue cancelled · /rate-limit-options to re-arm")]), null);
  assert.equal(lastLimitStop([answer("2026-11-27T13:00:00Z")]), null, "沒撞過額度");
});

test("各種寫法：continuing／again／只有整點／跨中午", () => {
  const cases = [
    ["2026-10-27T08:56:28Z", "Usage limit reached · continuing automatically at 7:50pm · esc to cancel", "2026-10-27T11:50:00Z"],
    ["2026-11-24T04:26:37Z", "Usage limit reached again · set to continue automatically at 12:40pm", "2026-11-24T04:40:00Z"],
    ["2026-11-23T16:50:36Z", "Usage limit reached · set to continue automatically at 3am", "2026-11-23T19:00:00Z"],
  ];
  for (const [at, content, expected] of cases) assert.equal(lastLimitStop([system(at, content)]).resetAt, Date.parse(expected), content);
  const session = { type: "assistant", timestamp: "2026-11-03T05:51:16Z", isApiErrorMessage: true, error: "rate_limit", message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your session limit · resets 3:50pm (Asia/Taipei)" }] } };
  assert.equal(lastLimitStop([session]).resetAt, Date.parse("2026-11-03T07:50:00Z"));
});

test("停下後背景通知叫醒、用寬限額度回了一輪，重置時自動續跑被擋 → 仍算停下，重置後 3 分鐘開下一任", () => {
  for (const [name, resetAt] of [["grace-after-stop.jsonl", "2026-10-05T21:00:00Z"], ["woken-before-reset.jsonl", "2026-10-06T11:00:00Z"]]) {
    const entries = replay(name);
    const reset = Date.parse(resetAt);
    const stoppedAt = Date.parse(entries.find((entry) => entry.type === "system").timestamp);
    assert.ok(entries.some((entry) => entry.type === "assistant" && entry.message.model !== "<synthetic>" && Date.parse(entry.timestamp) > stoppedAt && Date.parse(entry.timestamp) < reset), `${name} 有停下後、重置前的回話`);
    assert.equal(lastLimitStop(entries)?.resetAt, reset, name);
    assert.equal(limitRelayDue(entries, reset + RELAY_GRACE_MS)?.resetAt, reset, name);
  }
});

test("重置時自動續跑被擋就開下一任；重置後被背景通知叫醒、真的回話了就不再開", () => {
  const blocked = replay("blocked-at-reset.jsonl");
  assert.equal(limitRelayDue(blocked, Date.parse("2026-10-05T21:03:00Z"))?.resetAt, Date.parse("2026-10-05T21:00:00Z"));
  const answered = replay("answered-after-reset.jsonl");
  const before = answered.filter((entry) => Date.parse(entry.timestamp) < Date.parse("2026-10-06T11:25:00Z"));
  assert.equal(limitRelayDue(before, Date.parse("2026-10-06T11:03:00Z"))?.resetAt, Date.parse("2026-10-06T11:00:00Z"));
  assert.equal(lastLimitStop(answered), null, "重置後真的回話了");
});

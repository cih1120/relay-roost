import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { staleItems, staleSummary } from "../skills/worktree-console/scripts/task-staleness.mjs";
import { renderDigest, renderSweep } from "../skills/worktree-console/scripts/task-digest.mjs";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();
const leaf = (id, status, extra = {}) => ({ id, kind: "leaf", title: `工作 ${id}`, status, order: 0, nextAction: "依完成條件執行", attemptId: `a-${id}`, blockedBy: [], completionPolicy: [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "human" }], ...extra });
const touch = (id, days) => ({ id: `e-${id}-${days}`, revision: 1, entity: { type: "item", id }, occurredAt: daysAgo(days), command: "item update", result: { id } });
function state(items, { events = [], reports = [], questions = [], runs = [], created = 60 } = {}) {
  return { title: "過時", revision: 9, createdAt: daysAgo(created), items, events, reports, questions, runs, lines: [], claims: [] };
}
const classes = (s) => Object.fromEntries(staleItems(s, NOW).map((entry) => [entry.id, entry.cls]));

test("each class is found once, in priority order, with commands naming the item", () => {
  const s = state([
    { id: "g-empty", kind: "group", title: "空大項", status: "queued", order: 0, nextAction: "x" },
    leaf("rev-c", "review", { review: { reviewer: "總指揮", revisitAt: daysAgo(3), nextAction: "核對", reportId: "r1" } }),
    leaf("rev-h", "review", { review: { reviewer: "Morgan", revisitAt: daysAgo(3), nextAction: "核對", reportId: "r2" } }),
    leaf("says", "queued", { nextAction: "等 Morgan reload 後驗" }),
    leaf("self", "doing"),
    leaf("dated", "queued", { nextAction: "11-10 再談第二批" }),
    leaf("old", "queued"),
  ], { reports: [{ id: "r1", itemId: "rev-c", attemptId: "a-rev-c", outcome: "success", acceptance: { status: "pending" } }] });
  assert.deepEqual(classes(s), { "g-empty": "empty-group", "rev-c": "review-overdue", "rev-h": "review-overdue", says: "says-waiting", self: "self-started-idle", dated: "next-date-passed", old: "queued-long" });
  const byId = Object.fromEntries(staleItems(s, NOW).map((entry) => [entry.id, entry]));
  assert.match(byId["rev-c"].commands[0], /^report accept --id r1 --by 總指揮$/);
  assert.match(byId["rev-h"].commands[0], /^question ask --item rev-h /);
  assert.match(byId.says.commands[0], /^item wait --id says --on /);
  assert.equal(byId.old.ageDays, 60);
  assert.deepEqual(staleItems(s, NOW).map((entry) => entry.cls).slice(0, 3), ["empty-group", "review-overdue", "review-overdue"]);
});

test("paused, recently touched, asked-about and running items are not stale", () => {
  const s = state([
    { id: "g", kind: "group", title: "有子項", status: "queued", order: 0, nextAction: "x" },
    leaf("child", "queued", { parentId: "g" }),
    { id: "g-new", kind: "group", title: "剛建", status: "queued", order: 1, nextAction: "x" },
    leaf("wait", "waiting", { nextAction: "等 Morgan" }),
    leaf("park", "parked"),
    leaf("fresh", "queued"),
    leaf("asked", "review", { review: { reviewer: "Morgan", revisitAt: daysAgo(3), nextAction: "核對" } }),
    leaf("run", "doing"),
    leaf("future", "review", { review: { reviewer: "總指揮", revisitAt: daysAgo(-1), nextAction: "核對" } }),
    leaf("noisy", "queued", { nextAction: "step10/11 併入，2/3 項，v1.2/3" }),
    leaf("done", "done"), leaf("gone", "cancelled"),
  ], {
    events: [touch("child", 1), touch("g-new", 0.01), touch("fresh", 2), touch("noisy", 1)],
    questions: [{ id: "q", status: "open", text: "驗收？", affectedItemIds: ["asked"] }],
    runs: [{ id: "run-1", itemId: "run", status: "running", startedAt: daysAgo(9) }],
  });
  assert.deepEqual(classes(s), {});
});

test("fractions, reference dates and 等 inside a phrase are not stale; a running item's dated step is not either", () => {
  const s = state([
    leaf("frac", "queued", { nextAction: "進度 2/3 完成，補 3/4 頁的圖" }),
    leaf("ref", "queued", { nextAction: "參考 2026-11-01 的設計" }),
    leaf("table", "queued", { nextAction: "整理 Table 等元件的後端 mapping" }),
    leaf("retry", "queued", { nextAction: "處理 timeout 等 error handling 再 retry" }),
    leaf("run", "doing", { nextAction: "11/20 前交付" }),
    leaf("due", "queued", { nextAction: "11/20 前交付" }),
    leaf("after", "queued", { nextAction: "先寫草稿，等夜間批次跑滿之後再驗" }),
  ], { events: ["frac", "ref", "table", "retry", "run", "due", "after"].map((id) => touch(id, 1)), runs: [{ id: "r1", itemId: "run", status: "running", startedAt: daysAgo(1) }] });
  assert.deepEqual(classes(s), { due: "next-date-passed", after: "says-waiting" });
});

test("a group counts its children's events; a report ack does not count as moving an item", () => {
  const s = state([
    { id: "g", kind: "group", title: "大項", status: "queued", order: 0, nextAction: "x" },
    leaf("c", "queued", { parentId: "g" }),
    leaf("acked", "queued"),
  ], { events: [touch("c", 1), { id: "ack", revision: 2, entity: { type: "report", id: "r" }, occurredAt: daysAgo(1), command: "report ack", result: { id: "r" } }],
    reports: [{ id: "r", itemId: "acked", attemptId: "a-acked", outcome: "success", acceptance: { status: "pending" } }] });
  assert.deepEqual(classes(s), { acked: "queued-long" });
});

test("digest folds stale items into one alerts row; only an overdue review loses its own 到期 row", () => {
  const s = state([
    leaf("rev", "review", { review: { reviewer: "總指揮", revisitAt: daysAgo(40), nextAction: "核對" }, revisitAt: daysAgo(40) }),
    leaf("old", "queued"), leaf("old2", "queued", { dueAt: daysAgo(2) }),
    leaf("due", "queued", { dueAt: daysAgo(1) }),
  ], { events: [touch("due", 1)] });
  const alerts = renderDigest(s, { dir: "/t", now: NOW }).split("\n").filter((line) => /\[過時\]|\[到期/.test(line));
  assert.deepEqual(alerts.map((line) => line.trim()), [
    "stale [過時] 待驗收已過期 1（最久 60 天） · 排隊太久 2（最久 60 天） → task sweep",
    "old2 [到期] 工作 old2 · dueAt 2026-11-20",
    "due [到期] 工作 due · dueAt 2026-11-21",
  ]);
  assert.equal(staleSummary([]), "");
});

test("sweep lists each stale item with its commands, filters by class and refuses an unknown one", () => {
  const s = state([leaf("old", "queued"), leaf("says", "queued", { nextAction: "等夜間批次跑滿 3 天" })]);
  const out = renderSweep(s, { dir: "/t", now: NOW });
  assert.match(out, /^過時項目 2 項：寫著在等 1（最久 60 天） · 排隊太久 1（最久 60 天）\n/);
  assert.match(out, /- \[排隊太久\] 工作 old（old）· 60 天沒動\n    item park --id old --until <ISO 時間>\n    item cancel --id old --reason/);
  assert.doesNotMatch(renderSweep(s, { dir: "/t", now: NOW, cls: "排隊太久" }), /says/);
  assert.equal(renderSweep(s, { dir: "/t", now: NOW, cls: "empty-group" }), "沒有「空大項」的項目。");
  assert.throws(() => renderSweep(s, { dir: "/t", now: NOW, cls: "nope" }), /--class 必須是/);
  assert.equal(renderSweep(state([]), { dir: "/t", now: NOW }), "沒有過時項目。");
});

import "./fixtures/isolate-env.mjs";
import { statusView, lineView } from "../skills/worktree-console/scripts/task-status.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { pendingForOwner, statusCounts } from "../skills/worktree-console/scripts/question-card.mjs";

test("中斷或未確認的外派不能被算成總指揮在做", () => {
  const items = ["doing", "doing", "doing"].map((status, id) => ({ kind: "leaf", id, status }));
  const runs = [{ itemId: 0, status: "unknown" }, { itemId: 1, status: "interrupted" }];
  assert.equal(statusCounts({ items, runs }).running, 1);
});

test("待決沿用大項的工作線，明確取消綁定才改列大項名稱", () => {
  const group = { id: "group", kind: "group", lineId: "billing", title: "原型" };
  const leaf = { id: "leaf", kind: "leaf", parentId: "group", title: "小計", status: "waiting", waitingOn: "等 使用者 確認" };
  const pending = () => pendingForOwner({ items: [group, leaf], lines: [{ id: "billing", label: "帳務" }] }).glance[0].row;
  assert.match(pending(), /帳務：小計/);
  leaf.lineId = null;
  assert.match(pending(), /原型：小計/);
});

test("新版規格到達後不可再拿舊報告要求驗收，待核對的項目仍可見", () => {
  const item = { id: "a", kind: "leaf", title: "手機版", status: "review", attemptId: "try", specRevision: 2,
    review: { reportId: "r", reviewer: "使用者" } };
  const report = { id: "r", itemId: "a", attemptId: "try", specRevision: 1, evidence: ["舊版.md"], acceptance: { status: "pending" } };
  const state = { items: [{ ...item, lineId: "mobile" }], lines: [{ id: "mobile", label: "手機" }], reports: [report] };
  assert.equal(statusCounts(state).accept, 0);
  assert.match(statusView(state, { notes: "/n" }), /總指揮待核對（1）/);
  assert.doesNotMatch(lineView(state, "手機", { notes: "/n" }), /舊版.md/);
  report.specRevision = 2;
  assert.equal(statusCounts(state).accept, 1);
  report.acceptance.status = "accepted";
  assert.equal(statusCounts(state).accept, 0);
});

test("同大項的兩條線各自只列本線驗收與證據", () => {
  const lines = [{ id: "a", label: "甲線" }, { id: "b", label: "乙線" }];
  const items = lines.map(({ id, label }, index) => ({
    id, kind: "leaf", title: label + "成果", parentId: "group", lineId: index ? id : undefined,
    status: "review", attemptId: "try", specRevision: 1,
    review: { reviewer: "使用者", reportId: id, requestedAt: `2026-12-17T0${index}:00:00Z` },
  }));
  const reports = items.map(({ id, title }) => ({ id, itemId: id, attemptId: "try", specRevision: 1, evidence: [title + ".md"] }));
  const state = { lines, reports, items: [{ id: "group", kind: "group", title: "原型", lineId: "a" }, ...items] };
  for (const { label } of lines) {
    const view = lineView(state, label, { notes: "/n" });
    assert.match(view, /要你驗收（1）/);
    assert.ok(view.includes(label + "成果.md"));
    assert.doesNotMatch(view, /一起驗|總指揮待核對（1）/);
  }
});

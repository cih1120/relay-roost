import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateTaskState, computeProgress } from "../skills/worktree-console/scripts/task-schema.mjs";

const fixture = () => JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/valid.json", import.meta.url), "utf8"));

test("完整有效的合成任務通過驗證且不改寫輸入", () => {
  const state = fixture();
  const before = structuredClone(state);
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  assert.deepEqual(state, before);
});

function rejects(change, code, path) {
  const state = fixture();
  change(state);
  const result = validateTaskState(state);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.code === code && error.path === path), JSON.stringify(result));
}

test("重複 ID 拒絕寫入且指出第二筆", () => {
  rejects((s) => s.items.push(structuredClone(s.items[1])), "duplicate_id", "$.items[2].id");
});

test("階層循環拒絕寫入", () => {
  rejects((s) => { s.items[0].parentId = "leaf"; }, "hierarchy_cycle", "$.items[1].parentId");
});

test("blockedBy 循環拒絕寫入", () => {
  rejects((s) => { s.items[0].blockedBy = ["leaf"]; s.items[1].blockedBy = ["group"]; }, "blocked_by_cycle", "$.items[1].blockedBy");
});

test("已答問題缺少答案拒絕寫入", () => {
  rejects((s) => { delete s.questions[0].answer; }, "required", "$.questions[0].answer");
  rejects((s) => { s.questions[0].answer = " "; }, "invalid_value", "$.questions[0].answer");
});

test("報告 attemptId 不符拒絕寫入", () => {
  rejects((s) => { s.reports[0].attemptId = "leaf-a1"; }, "attempt_mismatch", "$.reports[0].attemptId");
});

test("歷史報告保留舊 attempt 與規格及所有未核對報告", () => {
  const state = fixture();
  const old = structuredClone(state.reports[0]);
  Object.assign(old, { id: "old-report", attemptId: "leaf-a1", specRevision: 1, history: true });
  delete old.runId;
  state.reports.push(old);
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  assert.equal(state.reports[0].ack, false);
  assert.equal(state.reports[1].ack, false);
});

test("空 group 的進度不是百分之百", () => {
  const state = fixture();
  state.items = [state.items[0]];
  for (const key of ["questions", "decisions", "authorizations", "runs", "reports", "events"]) state[key] = [];
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  assert.deepEqual(computeProgress(state, "group"), { done: 0, total: 0, review: 0, cancelled: [], percent: 0 });
});

test("全取消 group 的進度不是百分之百並另列取消項", () => {
  const state = fixture();
  state.items[1].status = "cancelled";
  state.items[1].cancellationReason = "不再需要";
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  assert.deepEqual(computeProgress(state, "group"), { done: 0, total: 0, review: 0, cancelled: ["leaf"], percent: 0 });
});

test("有效 leaf 計算完成與待驗收比例並排除取消項及其他 group", () => {
  const state = fixture();
  state.items.push(
    { ...state.items[1], id: "review", order: 1, status: "review", review: { reviewer: "Morgan", requestedAt: "2026-10-02T10:00:00+08:00", revisitAt: "2026-10-03T10:00:00+08:00", nextAction: "核對交付" } },
    { ...state.items[1], id: "cancelled", order: 2, status: "cancelled", cancellationReason: "不再需要" },
    { ...state.items[0], id: "other-group", order: 1 },
    { ...state.items[1], id: "other-leaf", parentId: "other-group" },
  );
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  const before = structuredClone(state);
  assert.deepEqual(computeProgress(state, "group"), { done: 1, total: 2, review: 1, cancelled: ["cancelled"], percent: 50 });
  assert.deepEqual(state, before);
  assert.throws(() => computeProgress(state, "leaf"), RangeError);
});

test("未知 schemaVersion 拒絕寫入", () => {
  const state = JSON.parse(fs.readFileSync(new URL("./fixtures/task-state/unknown-version.json", import.meta.url), "utf8"));
  assert.deepEqual(validateTaskState(state), {
    ok: false,
    errors: [{ path: "$.schemaVersion", code: "unknown_schema_version", message: "未知 schemaVersion，拒絕寫入" }],
  });
});

test("所有 root 與各類實體必要欄位不可缺少", () => {
  const fields = {
    root: ["schemaVersion", "taskId", "revision", "title", "timezone", "createdAt", "updatedAt", "items", "questions", "decisions", "authorizations", "lines", "runs", "reports", "claims", "events"],
    items: ["id", "kind", "title", "order", "status", "nextAction", "sourceRef", "attemptId", "specRevision", "blockedBy"],
    questions: ["id", "text", "options", "status", "affectedItemIds"],
    decisions: ["id", "text", "decidedAt", "sourceRef", "supersedes", "affectedItemIds"],
    authorizations: ["id", "text", "decidedAt", "sourceRef", "supersedes", "affectedItemIds", "scope"],
    lines: ["id", "label"],
    runs: ["id", "itemId", "attemptId", "specRevision", "executor", "mode", "startedAt", "endedAt", "resultRef", "status"],
    reports: ["id", "itemId", "attemptId", "specRevision", "outcome", "evidence", "acceptance", "ack"],
    claims: ["id", "role", "owner", "generation", "handoffRequest", "successor", "phase"],
    events: ["id", "revision", "entity", "actor", "occurredAt", "recordedAt", "commandId"],
  };
  for (const [collection, keys] of Object.entries(fields)) for (const key of keys) {
    const state = fixture();
    const row = collection === "root" ? state : state[collection][0];
    delete row[key];
    const result = validateTaskState(state);
    const path = collection === "root" ? `$.${key}` : `$.${collection}[0].${key}`;
    assert.equal(result.ok, false, path);
    assert.ok(result.errors.some((e) => e.path === path), path);
  }
});

test("父項、工作線、依賴與受影響項目引用必須存在", () => {
  for (const [collection, key, value] of [
    ["items", "parentId", "missing"], ["items", "lineId", "missing"], ["items", "blockedBy", ["missing"]],
    ["questions", "affectedItemIds", ["missing"]], ["decisions", "supersedes", ["missing"]],
    ["authorizations", "supersedes", ["missing"]], ["runs", "itemId", "missing"],
    ["reports", "runId", "missing"],
  ]) {
    const index = collection === "items" ? 1 : 0;
    rejects((s) => { s[collection][index][key] = value; }, "missing_reference", `$.${collection}[${index}].${key}${Array.isArray(value) ? "[0]" : ""}`);
  }
});

test("階層僅兩層且同層順序明示，不把排序當依賴", () => {
  rejects((s) => { s.items.push({ ...s.items[1], id: "deep", parentId: "leaf" }); }, "invalid_hierarchy", "$.items[2].parentId");
  rejects((s) => { s.items.push({ ...s.items[1], id: "same-order" }); }, "duplicate_order", "$.items[2].order");
  rejects((s) => { s.items[1].order = 1.5; }, "invalid_value", "$.items[1].order");
  const state = fixture();
  state.items[1].order = 17;
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
});

test("日期必須有效且日期時間明示位移", () => {
  for (const value of ["2026-02-29", "2026-04-31", "2026-10-02T00:00:00Z"]) {
    rejects((s) => { s.items[1].scheduledFor = value; }, "invalid_value", "$.items[1].scheduledFor");
  }
  for (const value of ["2026-10-02T09:00:00", "2026-02-30T09:00:00Z", "2026-10-02T24:00:00Z", "2026-10-02T09:00:00+14:01"]) {
    rejects((s) => { s.items[1].dueAt = value; }, "invalid_value", "$.items[1].dueAt");
  }
  rejects((s) => { s.timezone = "not/a-zone"; }, "invalid_timezone", "$.timezone");
  const state = fixture();
  state.items[1].scheduledFor = "2028-02-29";
  state.items[1].dueAt = "2028-02-29T00:00:00Z";
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
});

test("取消與重開需要理由且重開不能重用 attempt", () => {
  rejects((s) => { s.items[1].status = "cancelled"; }, "required", "$.items[1].cancellationReason");
  rejects((s) => { delete s.items[1].reopened.reason; }, "required", "$.items[1].reopened.reason");
  rejects((s) => { s.items[1].reopened.previousAttemptId = s.items[1].attemptId; }, "reused_attempt", "$.items[1].attemptId");
});

test("leaf 完成條件不可空且每個條件具目標、證據類型與驗證者", () => {
  rejects((s) => { s.items[1].completionPolicy = []; }, "empty_policy", "$.items[1].completionPolicy");
  for (const key of ["criterion", "target", "evidenceType", "verifier"]) {
    rejects((s) => { delete s.items[1].completionPolicy[0][key]; }, "required", `$.items[1].completionPolicy[0].${key}`);
  }
});

test("狀態與執行模式拒絕未知值", () => {
  for (const [collection, key] of [["items", "status"], ["items", "kind"], ["questions", "status"], ["runs", "mode"]]) {
    rejects((s) => { s[collection][0][key] = "invalid"; }, "invalid_value", `$.${collection}[0].${key}`);
  }
});

test("舊規格報告必須標歷史，歷史仍須符合來源 run", () => {
  rejects((s) => { s.reports[0].specRevision = 1; }, "spec_mismatch", "$.reports[0].specRevision");
  rejects((s) => { s.reports[0].history = true; s.reports[0].attemptId = "old"; }, "run_mismatch", "$.reports[0].runId");
});

test("授權必須明示範圍與來源，已答問題不產生授權", () => {
  rejects((s) => { delete s.authorizations[0].scope; }, "required", "$.authorizations[0].scope");
  const state = fixture();
  state.authorizations = [];
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  assert.deepEqual(state.authorizations, []);
});

test("run 保留舊 attempt 且允許執行中的空結果，不允許倒置時間", () => {
  const state = fixture();
  Object.assign(state.runs[0], { attemptId: "old", status: "running", endedAt: null, resultRef: null });
  delete state.reports[0].runId;
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  rejects((s) => { s.runs[0].endedAt = "2026-10-01T00:00:00Z"; }, "time_order", "$.runs[0].endedAt");
});

test("核對不能代替驗收且拒絕驗收需要理由", () => {
  const state = fixture();
  state.reports[0].ack = true;
  state.reports[0].acceptance = { status: "pending" };
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  assert.equal(state.reports[0].acceptance.status, "pending");
  rejects((s) => { s.reports[0].acceptance.status = "rejected"; }, "required", "$.reports[0].acceptance.reason");
});

test("claim 交接請求需 generation 吻合且 successor 有執行身分", () => {
  const state = fixture();
  state.claims[0].handoffRequest = { id: "handoff", requestedAt: "2026-10-02T10:00:00+08:00", sourceGeneration: 1 };
  state.claims[0].successor = { host: "synthetic", id: "next" };
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  state.claims[0].handoffRequest.sourceGeneration = 2;
  assert.ok(validateTaskState(state).errors.some((e) => e.code === "generation_mismatch"));
  rejects((s) => { s.claims[0].successor = {}; }, "required", "$.claims[0].successor.id");
});

test("old state without the new field stays valid", () => {
  const state = fixture();
  assert.equal(state.claims[0].adoptedFrom, undefined);
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  state.claims[0].adoptedFrom = { host: "synthetic", id: "recorded-successor" };
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  rejects((s) => { s.claims[0].adoptedFrom = "recorded-successor"; }, "invalid_value", "$.claims[0].adoptedFrom");
});

test("event 引用存在且 revision 不超過正本", () => {
  rejects((s) => { s.events[0].revision = 4; }, "future_revision", "$.events[0].revision");
  rejects((s) => { s.events[0].entity.id = "missing"; }, "missing_reference", "$.events[0].entity.id");
  rejects((s) => { s.events[0].recordedAt = "2026-10-01T00:00:00Z"; }, "time_order", "$.events[0].recordedAt");
});

test("錯誤 JSON 形狀回傳結構化錯誤而不丟例外", () => {
  for (const state of [null, [], "bad", {}, { ...fixture(), items: [null, 3, []], questions: null, reports: [{}] }]) {
    const result = validateTaskState(state);
    assert.equal(result.ok, false);
    assert.ok(result.errors.every((e) => typeof e.path === "string" && typeof e.code === "string" && typeof e.message === "string"));
  }
});

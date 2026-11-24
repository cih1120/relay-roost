import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

const addGroup = (task, id, title) => {
  const result = cli(task, ["item", "add", "--id", id, "--title", title, "--group"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
};
const addLeaf = (task, id, group, title, next = "開始工作") => {
  const result = cli(task, ["item", "add", "--id", id, "--parent", group, "--title", title, "--criterion", "成果可驗收", "--next", next]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
};

test("supersede 只看欄位：待驗收報告未決的併入，其他（含文字寫著等驗收的）搬過去；預覽不寫入", (t) => {
  const task = makeTask(t);
  addGroup(task, "old", "第三十五版"); addGroup(task, "next", "第三十六版");
  addLeaf(task, "accept", "old", "等驗收", "已在第三十五版，等 Morgan 驗收");
  addLeaf(task, "queued-accept", "old", "已排第三十六版", "已在第三十六版，等 Morgan 驗收");
  addLeaf(task, "version-wait", "old", "等待定稿驗收", "等 v36 定稿後驗收");
  addLeaf(task, "review", "old", "待驗收報告");
  addLeaf(task, "misc", "old", "其他排隊項目", "整理元件樣式");
  addLeaf(task, "running", "old", "執行中項目", "更新原型");
  assert.equal(cli(task, ["item", "wait", "--id", "accept", "--on", "Morgan 驗收", "--until", "2026-12-01T00:00:00Z", "--next", "等 Morgan 驗收第三十五版"]).status, 0);
  assert.equal(cli(task, ["report", "submit", "--item", "review", "--evidence", "lines/x/report-16.md", "--reviewer", "Morgan"]).status, 0);
  const report = task.state().reports[0];
  assert.equal(cli(task, ["run", "start", "--item", "running", "--id", "run-live"]).status, 0);
  const before = task.state();
  const preview = cli(task, ["item", "supersede", "--from", "old", "--into", "next"]);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.match(preview.stdout, /預覽（沒有寫入）/);
  assert.match(preview.stdout, /review  併入/);
  assert.match(preview.stdout, /accept  搬過去/);
  assert.match(preview.stdout, /running  搬過去/);
  assert.deepEqual(task.state(), before);

  const applied = cli(task, ["item", "supersede", "--from", "old", "--into", "next", "--yes"]);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.deepEqual(applied.json.result.merged, ["review"]);
  assert.deepEqual(applied.json.result.moved, ["accept", "queued-accept", "version-wait", "misc", "running"]);
  const state = task.state();
  const merged = state.items.filter((item) => item.id === "review");
  for (const item of merged) {
    assert.equal(item.status, "cancelled");
    assert.deepEqual(item.merged, { into: "next", from: "old", fromTitle: "第三十五版", at: state.updatedAt });
    assert.equal(item.parentId, "next");
  }
  assert.equal(state.reports.find((entry) => entry.id === report.id).acceptance.status, "pending");
  assert.equal(state.reports.find((entry) => entry.id === report.id).history, true);
  const old = state.items.find((item) => item.id === "old");
  assert.equal(old.status, "cancelled");
  assert.equal(old.merged.into, "next");
  assert.equal(state.items.find((item) => item.id === "misc").status, "queued");
  assert.equal(state.items.find((item) => item.id === "accept").status, "waiting");
  assert.equal(state.items.find((item) => item.id === "accept").parentId, "next");
  assert.equal(state.items.find((item) => item.id === "running").status, "doing");
  assert.equal(cli(task, ["item", "reopen", "--id", "review", "--reason", "驗收判斷要修正"]).status, 0);
  assert.equal(task.state().items.find((item) => item.id === "review").merged, undefined);
});

test("--merge 與 --move 覆寫 verdict，來源與目的必須是不同的開放根大項", (t) => {
  const task = makeTask(t);
  addGroup(task, "old", "舊版"); addGroup(task, "next", "新版");
  addLeaf(task, "queued", "old", "一般排隊項");
  addLeaf(task, "review", "old", "驗收項");
  assert.equal(cli(task, ["report", "submit", "--item", "review", "--evidence", "report-1.md", "--reviewer", "Morgan"]).status, 0);
  assert.equal(cli(task, ["item", "supersede", "--from", "old", "--into", "next", "--merge", "queued", "--move", "review", "--yes"]).status, 0);
  const state = task.state();
  assert.equal(state.items.find((item) => item.id === "queued").status, "cancelled");
  assert.equal(state.items.find((item) => item.id === "review").status, "review");
  for (const args of [["--from", "next", "--into", "next"], ["--from", "missing", "--into", "next"], ["--from", "old", "--into", "missing"]]) {
    const result = cli(task, ["item", "supersede", ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stdout + result.stderr, /--from|--into/);
  }
});

test("建立新一輪小項時 --continues 同交易自動合併，缺少 --group-title 會拒絕", (t) => {
  const task = makeTask(t);
  addGroup(task, "old", "第三十五版");
  addLeaf(task, "old-review", "old", "舊報告驗收", "等 Morgan 驗收");
  assert.equal(cli(task, ["report", "submit", "--item", "old-review", "--evidence", "report-16.md", "--reviewer", "Morgan"]).status, 0);
  const created = cli(task, ["item", "add", "--id", "new-leaf", "--title", "新一輪實作", "--criterion", "可驗收", "--next", "開始", "--group-title", "第三十六版", "--continues", "old"]);
  assert.equal(created.status, 0, created.stdout + created.stderr);
  assert.deepEqual(created.json.result.superseded.merged, ["old-review"]);
  assert.equal(task.state().items.find((item) => item.id === "old-review").status, "cancelled");
  const invalid = cli(task, ["item", "add", "--title", "另一項", "--criterion", "ok", "--next", "開始", "--parent", created.json.result.groupId, "--continues", "old"]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout + invalid.stderr, /--continues 必須搭配 --group-title/);
});

test("run start --new-item --continues 也在同一交易建立並接續舊大項", (t) => {
  const task = makeTask(t);
  addGroup(task, "old", "舊版"); addLeaf(task, "old-queued", "old", "等驗收", "等驗收新版報告"); addLeaf(task, "old-review", "old", "舊版驗收");
  assert.equal(cli(task, ["report", "submit", "--item", "old-review", "--evidence", "report-1.md", "--reviewer", "Morgan"]).status, 0);
  const result = cli(task, ["run", "start", "--new-item", "--title", "新項目", "--criterion", "可驗收", "--next", "開始", "--group-title", "新版本", "--continues", "old", "--id", "run-new"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.json.result.superseded.merged, ["old-review"]);
  assert.deepEqual(result.json.result.superseded.moved, ["old-queued"]);
  assert.equal(task.state().runs.find((run) => run.id === "run-new").itemId, result.json.result.itemId);
});

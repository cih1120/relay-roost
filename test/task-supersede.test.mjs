import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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
  addLeaf(task, "accept", "old", "等驗收", "已在第三十五版，等使用者驗收");
  addLeaf(task, "queued-accept", "old", "已排第三十六版", "已在第三十六版，等使用者驗收");
  addLeaf(task, "version-wait", "old", "等待定稿驗收", "等 v36 定稿後驗收");
  addLeaf(task, "review", "old", "待驗收報告");
  addLeaf(task, "misc", "old", "其他排隊項目", "整理元件樣式");
  addLeaf(task, "running", "old", "執行中項目", "更新原型");
  assert.equal(cli(task, ["item", "wait", "--id", "accept", "--on", "使用者驗收", "--until", new Date(Date.now() + 86_400_000).toISOString(), "--next", "等 使用者驗收第三十五版"]).status, 0);
  assert.equal(cli(task, ["report", "submit", "--item", "review", "--evidence", "lines/x/report-16.md", "--reviewer", "owner"]).status, 0);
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
  assert.equal(cli(task, ["report", "submit", "--item", "review", "--evidence", "report-1.md", "--reviewer", "owner"]).status, 0);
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
  addLeaf(task, "old-review", "old", "舊報告驗收", "等使用者驗收");
  assert.equal(cli(task, ["report", "submit", "--item", "old-review", "--evidence", "report-16.md", "--reviewer", "owner"]).status, 0);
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
  assert.equal(cli(task, ["report", "submit", "--item", "old-review", "--evidence", "report-1.md", "--reviewer", "owner"]).status, 0);
  const result = cli(task, ["run", "start", "--new-item", "--title", "新項目", "--criterion", "可驗收", "--next", "開始", "--group-title", "新版本", "--continues", "old", "--id", "run-new"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.json.result.superseded.merged, ["old-review"]);
  assert.deepEqual(result.json.result.superseded.moved, ["old-queued"]);
  assert.equal(task.state().runs.find((run) => run.id === "run-new").itemId, result.json.result.itemId);
});

test("supersede 保留承襲的工作線、拒絕併入有外派的小項、舊大項有完成小項也記併入，新一輪卡片寫併入幾項", async (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["line", "add", "--label", "原型", "--id", "proto"]).status, 0);
  addGroup(task, "old", "舊版"); addGroup(task, "next", "新版");
  assert.equal(cli(task, ["item", "update", "--id", "old", "--line", "proto"]).status, 0);
  addLeaf(task, "done-leaf", "old", "做完的"); addLeaf(task, "rev", "old", "待驗收"); addLeaf(task, "busy", "old", "外派中");
  assert.equal(cli(task, ["report", "submit", "--item", "done-leaf", "--evidence", "r0.md", "--reviewer", "commander"]).status, 0);
  assert.equal(cli(task, ["report", "accept", "--id", task.state().reports[0].id, "--by", "commander"]).status, 0);
  assert.equal(cli(task, ["report", "submit", "--item", "rev", "--evidence", "r1.md", "--reviewer", "owner"]).status, 0);
  assert.equal(cli(task, ["run", "start", "--item", "busy", "--id", "run-busy"]).status, 0);
  const refused = cli(task, ["item", "supersede", "--from", "old", "--into", "next", "--merge", "busy", "--yes"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout + refused.stderr, /RUN_ACTIVE/);
  assert.equal(cli(task, ["item", "supersede", "--from", "old", "--into", "next", "--yes"]).status, 0);
  const state = task.state();
  const at = (id) => state.items.find((item) => item.id === id);
  assert.equal(at("rev").lineId, "proto");
  assert.equal(at("busy").lineId, "proto");
  assert.equal(at("old").status, "cancelled");
  assert.equal(at("old").merged.into, "next");
  const { taskBoardModel } = await import("../skills/worktree-console/scripts/task-view.mjs");
  const { readTaskFolder } = await import("../skills/worktree-console/scripts/task-board.mjs");
  const model = taskBoardModel({ folder: readTaskFolder(task.root) });
  const card = model.sections.flatMap((section) => section.cards).find((entry) => entry.key.endsWith(":item:next"));
  assert.match(card.detail, /^併入前一輪 1 項（未驗收）/);
});

test("退回或重開後，從驗收複製來的回頭日不再算小項自己的", async (t) => {
  const { staleItems } = await import("../skills/worktree-console/scripts/task-staleness.mjs");
  const task = makeTask(t);
  addGroup(task, "g", "大項"); addLeaf(task, "a", "g", "退回的"); addLeaf(task, "b", "g", "重開的");
  for (const id of ["a", "b"]) assert.equal(cli(task, ["report", "submit", "--item", id, "--evidence", `${id}.md`, "--reviewer", "owner", "--revisit", new Date(Date.now() + 1000).toISOString()]).status, 0);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const reportOf = (id) => task.state().reports.find((report) => report.itemId === id).id;
  assert.equal(cli(task, ["report", "reject", "--id", reportOf("a"), "--by", "owner", "--reason", "不對"]).status, 0);
  assert.equal(cli(task, ["item", "reopen", "--id", "b", "--reason", "重做"]).status, 0);
  const state = task.state();
  assert.equal(state.items.find((item) => item.id === "a").revisitAt, undefined);
  assert.equal(state.items.find((item) => item.id === "b").revisitAt, undefined);
  assert.deepEqual(staleItems(state).filter((entry) => ["a", "b"].includes(entry.id)), []);
});

const criteria = (task, id) => task.state().items.find((item) => item.id === id).completionPolicy;
const submit = (task, id, extra = []) => assert.equal(cli(task, ["report", "submit", "--item", id, "--evidence", `${id}.md`, "--reviewer", "使用者", ...extra]).status, 0);

test("item cancel --into 把完成條件寫進接手小項的正式完成條件，附來源，不改它的 specRevision，重送不重複", (t) => {
  const task = makeTask(t);
  addGroup(task, "g", "設定頁");
  for (const [id, title, criterion] of [["proto", "設定頁原型", "原型可點"], ["real", "設定頁正式版", "正式版上線"]]) {
    assert.equal(cli(task, ["item", "add", "--id", id, "--parent", "g", "--title", title, "--criterion", criterion, "--next", "開始"]).status, 0);
  }
  const spec = task.state().items.find((item) => item.id === "real").specRevision;
  const merged = cli(task, ["item", "cancel", "--id", "proto", "--into", "real", "--reason", "同一頁一起做"]);
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.deepEqual(merged.json.result, { id: "proto", into: "real", criteria: 1 });
  assert.equal(merged.stderr, "");
  assert.deepEqual(criteria(task, "real").map((entry) => [entry.criterion, entry.mergedFrom]), [["正式版上線", undefined], ["原型可點", { id: "proto", title: "設定頁原型" }]]);
  const state = task.state();
  assert.equal(state.items.find((item) => item.id === "real").specRevision, spec);
  assert.equal(state.items.find((item) => item.id === "proto").status, "cancelled");
  assert.equal(state.items.find((item) => item.id === "proto").cancellationReason, "併入「設定頁正式版」：同一頁一起做");
  assert.equal(cli(task, ["item", "cancel", "--id", "proto", "--into", "real"]).json.result.criteria, 0);
  assert.equal(criteria(task, "real").length, 2);
});

test("--into 拒絕接不住的目標：大項、自己、已結案、待驗收；來源有在跑的外派或已完成也拒絕，全部不寫入", (t) => {
  const task = makeTask(t);
  addGroup(task, "g", "設定頁");
  for (const id of ["src", "busy", "closed", "pending", "finished"]) addLeaf(task, id, "g", `項目 ${id}`);
  assert.equal(cli(task, ["item", "cancel", "--id", "closed", "--reason", "不做了"]).status, 0);
  submit(task, "pending"); submit(task, "finished");
  assert.equal(cli(task, ["report", "accept", "--id", task.state().reports.at(-1).id, "--by", "使用者"]).status, 0);
  assert.equal(cli(task, ["run", "start", "--item", "busy", "--id", "run-busy"]).status, 0);
  const before = task.state();
  for (const [id, into, code, says] of [["src", "g", "MERGE_TARGET", /大項沒有完成條件/], ["src", "src", "MERGE_TARGET", /自己/], ["src", "closed", "MERGE_TARGET", /item reopen --id closed/],
    ["src", "pending", "MERGE_TARGET", /已交件等驗收/], ["g", "src", "MERGE_TARGET", /supersede/], ["busy", "src", "RUN_ACTIVE", /外派/], ["finished", "src", "MERGE_TARGET", /已完成/]]) {
    const refused = cli(task, ["item", "cancel", "--id", id, "--into", into]);
    assert.deepEqual([refused.status, refused.json.code], [1, code], `${id} → ${into}`);
    assert.match(refused.json.message, says);
  }
  assert.deepEqual(task.state(), before);
});

test("supersede 併入時條件跟著走：只有一個沒交件的小項就給它，否則列出沒搬的；預覽先說會怎樣", (t) => {
  const task = makeTask(t);
  addGroup(task, "old", "舊版"); addGroup(task, "one", "新版"); addGroup(task, "old2", "舊版二"); addGroup(task, "many", "新版二");
  addLeaf(task, "rev", "old", "待驗收"); addLeaf(task, "rev2", "old2", "待驗收二");
  addLeaf(task, "taker", "one", "接手的"); addLeaf(task, "m1", "many", "甲"); addLeaf(task, "m2", "many", "乙");
  submit(task, "rev"); submit(task, "rev2");
  assert.equal(cli(task, ["item", "add", "--id", "own", "--parent", "old", "--title", "另一個條件", "--criterion", "匯出也要能用", "--next", "做"]).status, 0);
  submit(task, "own");
  assert.match(cli(task, ["item", "supersede", "--from", "old", "--into", "one"]).stdout, /完成條件會寫進「接手的」（taker）/);
  const applied = cli(task, ["item", "supersede", "--from", "old", "--into", "one", "--yes"]);
  assert.equal(applied.json.result.criteriaInto, "taker");
  assert.equal(applied.stderr, "");
  assert.ok(criteria(task, "taker").some((entry) => entry.criterion === "匯出也要能用" && entry.mergedFrom.id === "own"));

  assert.match(cli(task, ["item", "supersede", "--from", "old2", "--into", "many"]).stdout, /完成條件不會搬/);
  const left = cli(task, ["item", "supersede", "--from", "old2", "--into", "many", "--yes"]);
  assert.deepEqual(left.json.result.criteriaLeft, ["rev2"]);
  assert.match(left.stderr, /task item cancel --id rev2 --into/);
  assert.equal(cli(task, ["item", "cancel", "--id", "rev2", "--into", "m1"]).status, 0);
  assert.equal(task.state().items.find((item) => item.id === "rev2").merged.into, "many");
});

test("--continues 的新小項接下併入項目的完成條件", (t) => {
  const task = makeTask(t);
  addGroup(task, "old", "舊版");
  assert.equal(cli(task, ["item", "add", "--id", "rev", "--parent", "old", "--title", "舊條件", "--criterion", "手機也能看", "--next", "做"]).status, 0);
  submit(task, "rev");
  const created = cli(task, ["item", "add", "--id", "fresh", "--title", "新一輪", "--criterion", "桌機能看", "--next", "開始", "--group-title", "新版", "--continues", "old"]);
  assert.equal(created.status, 0, created.stdout + created.stderr);
  assert.deepEqual(criteria(task, "fresh").map((entry) => entry.criterion), ["桌機能看", "手機也能看"]);
});

test("驗收時下一步還寫著併入，照樣驗收但提醒；手寫併入理由卻沒帶 --into 也提醒，批次一樣", (t) => {
  const task = makeTask(t);
  addGroup(task, "g", "設定頁");
  addLeaf(task, "proto", "g", "原型"); addLeaf(task, "dup", "g", "重複的"); addLeaf(task, "dup2", "g", "重複的二"); addLeaf(task, "plain", "g", "普通的");
  submit(task, "proto", ["--next", "舊設定頁併入正式版做"]); submit(task, "plain");
  const [first, second] = task.state().reports;
  const accepted = cli(task, ["report", "accept", "--id", first.id, "--by", "使用者"]);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.stderr, /「原型」的下一步還寫著併入[\s\S]*task item add --parent g/);
  assert.equal(cli(task, ["report", "accept", "--id", second.id, "--by", "使用者"]).stderr, "");
  const cancelled = cli(task, ["item", "cancel", "--id", "dup", "--reason", "併入正式版"]);
  assert.equal(cancelled.status, 0);
  assert.match(cancelled.stderr, /task item cancel --id dup --into/);
  const file = path.join(task.home, "ops.json");
  fs.writeFileSync(file, JSON.stringify([{ op: "item cancel", id: "dup2", reason: "併進正式版" }]));
  const batched = cli(task, ["batch", "--file", file]);
  assert.equal(batched.status, 0, batched.stdout + batched.stderr);
  assert.match(batched.stderr, /task item cancel --id dup2 --into/);
});

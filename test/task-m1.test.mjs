import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { readTask, withTaskLock } from "../skills/worktree-console/scripts/task-store.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";
import { writeTaskMode } from "../skills/worktree-console/scripts/task-core-home.mjs";
import { renderDigest } from "../skills/worktree-console/scripts/task-digest.mjs";
import { taskStateView } from "../skills/worktree-console/scripts/task-core-generated.mjs";

const worker = fileURLToPath(new URL("./fixtures/task-m1-worker.mjs", import.meta.url));
const consoleScript = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));
const actor = { host: "synthetic", id: "測試執行者" };
const policy = [{ criterion: "內容符合規格", target: "result.txt", evidenceType: "semantic", verifier: "Morgan" }];
const review = () => ({ reviewer: "使用者", revisitAt: new Date(Date.now() + 86400000).toISOString(), nextAction: "請核對結果" });
const leaf = (id = "leaf", extra = {}) => ({ id, kind: "leaf", parentId: "group", title: "合成小項", order: 0, nextAction: "執行驗收", sourceRef: "spec.md", completionPolicy: policy, ...extra });
// Every leaf lives under a group, so each task starts with the group the default leaf belongs to (items[0]).
const seedGroup = () => ({ id: "group", kind: "group", title: "合成大項", order: 0, nextAction: "完成子項", sourceRef: "spec.md", status: "queued", attemptId: "group-attempt", specRevision: 1, blockedBy: [] });
function setup(t, questions = [], { group = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-m1-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = new Date().toISOString();
  const state = { schemaVersion: 1, taskId: "synthetic-m1", revision: 0, title: "交易驗收任務", timezone: "Asia/Taipei", createdAt: now, updatedAt: now, items: group ? [seedGroup()] : [], questions, decisions: [], authorizations: [], lines: [], runs: [], reports: [], claims: [], events: [] };
  assert.deepEqual(validateTaskState(state), { ok: true, errors: [] });
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(state));
  let serial = 0;
  const envelope = (data, extra = {}) => ({ commandId: `command-${++serial}`, expectedRevision: readTask(root).revision, actor, data, ...extra });
  const cmd = (command, data, options) => executeTaskCommand(root, command, envelope(data), options);
  return { root, cmd, envelope };
}
function start(cmd, id = "run", itemId = "leaf") { return cmd("run start", { id, itemId, executor: actor, mode: "session-bound" }); }
function submit(cmd, extra = {}) { return cmd("run submit", { id: "run", reportId: "report", outcome: "success", evidence: [], review: review(), ...extra }); }

test("M1 新增→啟動→提交→待驗收→接受，同交易完成父項", (t) => {
  const { root, cmd } = setup(t, [], { group: false });
  cmd("item add", { id: "group", kind: "group", title: "合成大項", order: 0, nextAction: "完成子項", sourceRef: "spec.md" });
  cmd("item add", leaf("leaf", { parentId: "group" }));
  start(cmd);
  assert.equal(fs.existsSync(path.join(root, "runs/run/request.json")), true);
  submit(cmd);
  let state = readTask(root);
  assert.equal(state.items[1].status, "review");
  assert.equal(state.items[0].status, "queued");
  assert.equal(state.items[1].review.reviewer, "使用者");
  assert.ok(state.items[1].review.requestedAt);
  assert.equal(state.items[1].nextAction, "請核對結果");
  const durable = JSON.parse(fs.readFileSync(path.join(root, state.runs[0].resultRef), "utf8"));
  assert.equal(durable.report.id, "report");
  cmd("report ack", { id: "report" });
  assert.equal(readTask(root).items[1].status, "review");
  const accepted = cmd("report accept", { id: "report", by: "owner" });
  state = readTask(root);
  assert.deepEqual(state.items.map((item) => item.status), ["done", "done"]);
  assert.equal(state.revision, accepted.revision);
  assert.equal(state.reports[0].acceptance.status, "accepted");
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), new RegExp(`revision=${state.revision}`));
  const backup = JSON.parse(fs.readFileSync(path.join(root, `.console/previous-${state.revision - 1}.json`), "utf8"));
  assert.equal(backup.items[1].status, "review");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, ".console/events.json"), "utf8")), state.events);
});

test("M1 回答與 typed operations 原子提交，pending 立即移除但工作未完成", (t) => {
  const question = { id: "question", text: "選哪個方案？", options: ["甲", "乙"], recommendation: "甲", status: "open", sourceRef: "spec.md", affectedItemIds: [] };
  const { root, cmd } = setup(t, [question]);
  executeTaskCommand(root, "read");
  assert.match(fs.readFileSync(path.join(root, "pending-owner.md"), "utf8"), /選哪個方案/);
  cmd("question answer", { id: "question", answer: "甲", operations: [{ command: "item add", data: leaf() }, { command: "decision record", data: { id: "decision", text: "採用甲", sourceRef: "question", affectedItemIds: ["leaf"] } }] });
  const state = readTask(root);
  assert.equal(state.revision, 1);
  assert.equal(state.questions[0].status, "answered");
  assert.equal(state.items[1].status, "queued");
  assert.deepEqual(state.authorizations, []);
  assert.doesNotMatch(fs.readFileSync(path.join(root, "pending-owner.md"), "utf8"), /選哪個方案/);
  assert.match(fs.readFileSync(path.join(root, "decisions.md"), "utf8"), /採用甲/);
});

test("M1 回答附帶無效操作時答案與工作均不提交", (t) => {
  const { root, cmd } = setup(t, [{ id: "question", text: "選哪個方案？", options: [], recommendation: "甲", status: "open", sourceRef: "spec.md", affectedItemIds: [] }]);
  assert.throws(() => cmd("question answer", { id: "question", answer: "甲", operations: [{ command: "item add", data: leaf("bad", { parentId: "missing" }) }] }), { code: "INVALID_STATE" });
  assert.equal(readTask(root).questions[0].status, "open");
  assert.deepEqual(readTask(root).items.map((item) => item.id), ["group"]);
});

test("M1 commandId 重播回傳相同結果，不重做且忽略過期 revision", (t) => {
  const { root, envelope, cmd } = setup(t);
  const request = envelope(leaf());
  const first = executeTaskCommand(root, "item add", request);
  cmd("decision record", { text: "保留結果", sourceRef: "spec.md" });
  const before = readTask(root);
  const replay = executeTaskCommand(root, "item add", request);
  assert.deepEqual(replay.result, first.result);
  assert.equal(replay.revision, first.revision);
  assert.equal(replay.replay, true);
  assert.deepEqual(readTask(root), before);
});

test("M1 並行讀取的 revision 只允許一個提交，另一個明確衝突", async (t) => {
  const { root, envelope } = setup(t);
  const requests = [envelope(leaf("first")), envelope(leaf("second"))];
  const paths = requests.map((request, i) => { const file = path.join(root, `input-${i}.json`); fs.writeFileSync(file, JSON.stringify(request)); return file; });
  const launch = (file) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, root, "none", file]);
    let output = ""; child.stdout.on("data", (data) => { output += data; }); child.on("error", reject);
    child.on("close", () => resolve(JSON.parse(output)));
  });
  const outputs = await Promise.all(paths.map(launch));
  assert.equal(outputs.filter((output) => output.revision === 1).length, 1);
  const failed = outputs.find((output) => output.code);
  assert.ok(["LOCKED", "REVISION_CONFLICT"].includes(failed.code));
  const losing = readTask(root).items[1].id === "first" ? 1 : 0;
  assert.throws(() => executeTaskCommand(root, "item add", requests[losing]), { code: "REVISION_CONFLICT" });
  assert.equal(readTask(root).items.length, 2);
});

test("M1 舊 attempt／spec 遲到報告只進歷史，不完成新工作", (t) => {
  const { root, cmd } = setup(t);
  cmd("item add", leaf()); start(cmd);
  cmd("item reopen", { id: "leaf", reason: "新規格", specRevision: 2 });
  submit(cmd, { review: undefined });
  const state = readTask(root);
  assert.equal(state.items[1].status, "queued");
  assert.equal(state.reports[0].history, true);
  assert.equal(state.reports[0].specRevision, 1);
  assert.throws(() => cmd("report accept", { id: "report", by: "owner" }), { code: "STALE_REPORT" });
  cmd("report ack", { id: "report" });
  assert.equal(readTask(root).items[1].status, "queued");
});

for (const code of ["ENOSPC", "EIO"]) test(`M1 ${code} 寫入失敗保留完整舊正本與前版備份`, (t) => {
  const { root, envelope } = setup(t);
  const before = readTask(root);
  assert.throws(() => executeTaskCommand(root, "item add", envelope(leaf()), { fault(point, file) {
    if (point === "write" && path.basename(file) === "task-state.json") throw Object.assign(new Error("合成寫入錯誤"), { code });
  } }), { code });
  assert.deepEqual(readTask(root), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, ".console/previous-0.json"), "utf8")), before);
});

for (const stage of ["beforeRename", "afterRename"]) test(`M1 ${stage} 程序死亡只留下完整舊版或新版，可依啟動身分回收鎖`, (t) => {
  const { root, envelope } = setup(t);
  const request = envelope(leaf());
  const input = path.join(root, "crash-input.json"); fs.writeFileSync(input, JSON.stringify(request));
  const child = spawnSync(process.execPath, [worker, root, stage, input], { encoding: "utf8" });
  assert.equal(child.signal, "SIGKILL");
  const state = readTask(root);
  assert.equal(state.revision, stage === "beforeRename" ? 0 : 1);
  assert.equal(state.items.length, stage === "beforeRename" ? 1 : 2);
  assert.equal(state.events.length, stage === "beforeRename" ? 0 : 1);
  const recovered = executeTaskCommand(root, "item add", request);
  assert.equal(recovered.replay, stage === "afterRename");
  assert.equal(readTask(root).revision, 1);
  assert.equal(readTask(root).items[1].id, "leaf");
});

test("M1 生成失敗不撤回完成，read 重試補建同 revision 視圖", (t) => {
  const { root, cmd, envelope } = setup(t);
  cmd("item add", leaf()); start(cmd); submit(cmd);
  const result = executeTaskCommand(root, "report accept", envelope({ id: "report", by: "owner" }), { viewFault() { throw new Error("合成生成失敗"); } });
  assert.equal(result.viewErrors.length, 3);
  assert.equal(readTask(root).items[1].status, "done");
  const read = executeTaskCommand(root, "read");
  assert.deepEqual(read.viewErrors, []);
  assert.equal(read.revision, result.revision);
  for (const file of ["board.md", "pending-owner.md", "decisions.md"]) {
    assert.match(fs.readFileSync(path.join(root, file), "utf8"), new RegExp(`GENERATED / taskId=synthetic-m1 / revision=${result.revision} / generatedAt=.* / 離線快照`));
  }
});

test("M1 sha256 機械條件讀取實體證據自動完成，exit success 不足以完成", (t) => {
  const { root, cmd } = setup(t);
  fs.writeFileSync(path.join(root, "result.txt"), "符合規格");
  const hash = createHash("sha256").update("符合規格").digest("hex");
  cmd("item add", leaf("leaf", { completionPolicy: [{ criterion: "輸出摘要吻合", target: "result.txt", evidenceType: "file", verifier: "sha256", expectedSha256: hash }] }));
  start(cmd); submit(cmd, { evidence: ["result.txt"], review: undefined });
  assert.equal(readTask(root).items[1].status, "done");
  assert.equal(readTask(root).reports[0].acceptance.by, "sha256");
  cmd("item reopen", { id: "leaf", reason: "重新驗證" });
  fs.writeFileSync(path.join(root, "result.txt"), "錯誤結果");
  start(cmd, "run-2");
  cmd("run submit", { id: "run-2", reportId: "report-2", outcome: "success", evidence: ["result.txt"] });
  assert.equal(readTask(root).items[1].status, "blocked");
  assert.deepEqual(readTask(root).reports[1].unmetCriteria, ["輸出摘要吻合"]);
});

test("M1 無待驗收欄位不得交付，拒絕與錯誤驗收者不能完成", (t) => {
  const { root, cmd } = setup(t);
  cmd("item add", leaf()); start(cmd);
  assert.throws(() => submit(cmd, { review: undefined }), { code: "REVIEW_REQUIRED" });
  assert.equal(readTask(root).runs[0].status, "running");
  submit(cmd);
  assert.throws(() => cmd("report accept", { id: "report", by: "其他人" }), { code: "REVIEWER_MISMATCH" });
  cmd("report reject", { id: "report", by: "owner", reason: "缺少邊界結果" });
  assert.equal(readTask(root).items[1].status, "blocked");
  assert.equal(readTask(root).reports[0].acceptance.reason, "缺少邊界結果");
});

test("M1 typed update／move／reopen／cancel 不提供裸 done 或 JSON patch", (t) => {
  const { root, cmd } = setup(t);
  cmd("item add", { id: "other", kind: "group", title: "另一大項", order: 1, nextAction: "驗收", sourceRef: "spec.md" });
  cmd("item add", leaf("leaf", { parentId: "other" }));
  cmd("item update", { id: "leaf", changes: { title: "新名稱" } });
  cmd("item move", { id: "leaf", parentId: "group", order: 0 });
  assert.equal(readTask(root).items[2].parentId, "group");
  assert.throws(() => cmd("item move", { id: "leaf", parentId: null, order: 2 }), { code: "GROUP_REQUIRED" });
  assert.throws(() => cmd("item update", { id: "leaf", changes: { status: "done" } }), { code: "INVALID_COMMAND" });
  assert.throws(() => cmd("set done", { id: "leaf" }), { code: "UNKNOWN_COMMAND" });
  assert.throws(() => cmd("item cancel", { id: "leaf" }), { code: "INVALID_COMMAND" });
  cmd("item cancel", { id: "leaf", reason: "不再需要" });
  assert.notEqual(readTask(root).items[0].status, "done");
  const oldAttempt = readTask(root).items[2].attemptId;
  cmd("item reopen", { id: "leaf", reason: "重新需要" });
  assert.notEqual(readTask(root).items[2].attemptId, oldAttempt);
  assert.equal(readTask(root).items[2].title, "新名稱");
});

test("M1 活程序鎖不因逾時被搶，身分不明鎖拒絕", (t) => {
  const { root, cmd } = setup(t);
  withTaskLock(root, () => assert.throws(() => cmd("item add", leaf()), { code: "LOCKED" }));
  const lockFile = path.join(root, ".console/transaction.lock");
  fs.writeFileSync(lockFile, "{}");
  assert.throws(() => cmd("item add", leaf()), { code: "LOCKED" });
  assert.equal(readTask(root).revision, 0);
});

test("M1 自訂 boardPath 與路徑防護不覆寫正本或越界", (t) => {
  const { root, cmd } = setup(t);
  fs.mkdirSync(path.join(root, ".console"));
  const config = path.join(root, ".console/config.json");
  fs.writeFileSync(config, JSON.stringify({ boardPath: "views/board.md" }));
  cmd("item add", leaf());
  assert.match(fs.readFileSync(path.join(root, "views/board.md"), "utf8"), /合成小項/);
  for (const boardPath of ["../escape.md", "task-state.json", "TASK-STATE.JSON", "README.md", ".console/config.json", 7]) {
    fs.writeFileSync(config, JSON.stringify({ boardPath }));
    assert.ok(executeTaskCommand(root, "read").viewErrors.length > 0);
    assert.equal(readTask(root).items[1].id, "leaf");
  }
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-m1-outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(root, "linked"));
  fs.writeFileSync(config, JSON.stringify({ boardPath: "linked/board.md" }));
  assert.ok(executeTaskCommand(root, "read").viewErrors.length > 0);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("M1 自訂看板拒絕已登錄證據及其路徑別名，原文不變", (t) => {
  const { root, cmd } = setup(t);
  const evidence = path.join(root, "report.md");
  const before = Buffer.from("驗收證據\n不可覆寫\n");
  fs.writeFileSync(evidence, before);
  cmd("item add", leaf());
  start(cmd);
  submit(cmd, { evidence: ["report.md"] });
  fs.symlinkSync("report.md", path.join(root, "alias.md"));
  fs.mkdirSync(path.join(root, "views"));
  const config = path.join(root, ".console/config.json");
  for (const boardPath of ["report.md", "REPORT.MD", "alias.md", "views/../report.md"]) {
    fs.writeFileSync(config, JSON.stringify({ boardPath }));
    const result = executeTaskCommand(root, "read");
    assert.deepEqual(fs.readFileSync(evidence), before, boardPath);
    assert.ok(result.viewErrors.length > 0, boardPath);
  }
  fs.writeFileSync(evidence, before);
  cmd("item reopen", { id: "leaf", reason: "重新驗收" });
  fs.writeFileSync(config, JSON.stringify({ boardPath: "report.md" }));
  assert.ok(executeTaskCommand(root, "read").viewErrors.length > 0);
  assert.deepEqual(fs.readFileSync(evidence), before);
});

test("M1 含冒號的本機證據不可被自訂看板覆寫", (t) => {
  const { root, cmd } = setup(t);
  const evidence = path.join(root, "report:final.md");
  const before = Buffer.from("驗收證據\n不可覆寫\n");
  fs.writeFileSync(evidence, before);
  cmd("item add", leaf());
  start(cmd);
  submit(cmd, { evidence: ["report:final.md"] });
  fs.writeFileSync(path.join(root, ".console/config.json"), '{"boardPath":"report:final.md"}');
  const result = executeTaskCommand(root, "read");
  assert.deepEqual(fs.readFileSync(evidence), before);
  assert.match(result.viewErrors.join("\n"), /看板路徑不可覆寫/);
});

test("M1 遠端歷史證據含父層路徑不阻擋正常看板再生成", (t) => {
  const { root, cmd } = setup(t);
  cmd("item add", leaf());
  start(cmd);
  submit(cmd, { evidence: ["https://example.com/../../board.md"] });
  cmd("item reopen", { id: "leaf", reason: "重新驗收" });
  fs.writeFileSync(path.join(root, ".console/config.json"), '{"boardPath":"board.md"}');
  fs.writeFileSync(path.join(root, "board.md"), "<!-- GENERATED / 過期 -->\n過期看板");
  const result = spawnSync(process.execPath, [consoleScript, "task", "--dir", root, "read"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /合成小項/);
  assert.equal(JSON.parse(result.stdout).state.reports[0].history, true);
});

test("M1 遠端證據不能以同名本機檔案通過 sha256，冒號檔名仍可驗證", (t) => {
  for (const target of ["HTTPS://example.com/../../result.txt", "report:final.md"]) {
    const { root, cmd } = setup(t);
    const bytes = "本機驗收內容";
    fs.writeFileSync(path.resolve(root, target), bytes);
    cmd("item add", leaf("leaf", { completionPolicy: [{ criterion: "檔案摘要符合", target, evidenceType: "file", verifier: "sha256", expectedSha256: createHash("sha256").update(bytes).digest("hex") }] }));
    start(cmd);
    submit(cmd, { evidence: [target] });
    const state = readTask(root);
    assert.equal(state.items[1].status, target === "report:final.md" ? "done" : "blocked");
    assert.deepEqual(state.reports[0].unmetCriteria, target === "report:final.md" ? [] : ["檔案摘要符合"]);
  }
});

test("M1 歷史證據父層變成檔案不阻擋正常看板與待辦指令", (t) => {
  const { root, cmd } = setup(t);
  const artifacts = path.join(root, "artifacts");
  fs.mkdirSync(artifacts);
  fs.writeFileSync(path.join(artifacts, "report.md"), "歷史驗收證據");
  cmd("item add", leaf());
  start(cmd);
  submit(cmd, { evidence: ["artifacts/report.md"] });
  cmd("item reopen", { id: "leaf", reason: "重新驗收" });
  fs.renameSync(artifacts, path.join(root, "saved-artifacts"));
  fs.writeFileSync(artifacts, "不再是目錄");
  fs.writeFileSync(path.join(root, ".console/config.json"), '{"boardPath":"board.md"}');
  fs.writeFileSync(path.join(root, "board.md"), "<!-- GENERATED / 過期 -->\n過期看板");
  const env = { ...process.env, WORKTREE_CONSOLE_HOME: path.join(root, ".test-home") };
  writeTaskMode({ enabled: true, task: root }, env);
  const result = spawnSync(process.execPath, [consoleScript, "task-todos"], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /合成小項/);
  assert.match(fs.readFileSync(path.join(root, "board.md"), "utf8"), /合成小項/);
  assert.equal(fs.readFileSync(path.join(root, "saved-artifacts/report.md"), "utf8"), "歷史驗收證據");
});

test("M1 證據登錄含連結或父層路徑時仍保護實體檔案", (t) => {
  const { root, cmd } = setup(t);
  fs.mkdirSync(path.join(root, "views"));
  fs.writeFileSync(path.join(root, "report.md"), "使用者驗收原文");
  fs.symlinkSync("report.md", path.join(root, "alias.md"));
  cmd("item add", leaf());
  start(cmd);
  submit(cmd, { evidence: ["alias.md", "views/../report.md", "https://example.com/證據"] });
  fs.writeFileSync(path.join(root, ".console/config.json"), '{"boardPath":"report.md"}');
  assert.ok(executeTaskCommand(root, "read").viewErrors.length > 0);
  assert.equal(fs.readFileSync(path.join(root, "report.md"), "utf8"), "使用者驗收原文");
});

test("M1 console task 實際入口讀取、寫入與驗證隔離任務", (t) => {
  const { root, envelope } = setup(t);
  const input = path.join(root, "cli-input.json"); fs.writeFileSync(input, JSON.stringify(envelope(leaf())));
  const invoke = (...args) => spawnSync(process.execPath, [consoleScript, "task", "--dir", root, ...args], { encoding: "utf8" });
  const added = invoke("item", "add", "--file", input);
  assert.equal(added.status, 0, added.stderr + added.stdout);
  assert.equal(JSON.parse(added.stdout).result.id, "leaf");
  const read = invoke("read");
  assert.equal(read.status, 0, read.stderr + read.stdout);
  assert.equal(JSON.parse(read.stdout).state.items[1].title, "合成小項");
  const valid = invoke("validate");
  assert.equal(valid.status, 0);
  assert.equal(JSON.parse(valid.stdout).ok, true);
});

test("M1 同 commandId 不同內容或 actor 明確拒絕，不假裝重播成功", (t) => {
  const { root, envelope } = setup(t);
  const request = envelope(leaf());
  executeTaskCommand(root, "item add", request);
  for (const changed of [
    { ...request, data: leaf("different") },
    { ...request, actor: { ...actor, id: "其他執行者" } },
  ]) assert.throws(() => executeTaskCommand(root, "item add", changed), { code: "COMMAND_ID_CONFLICT" });
  assert.equal(readTask(root).revision, 1);
  assert.equal(readTask(root).items[1].id, "leaf");
});

test("M1 延遲舊鎖回收者不得移除已換代的新鎖", (t) => {
  const { root, envelope } = setup(t);
  const lockFile = path.join(root, ".console/transaction.lock");
  let live;
  withTaskLock(root, () => { live = fs.readFileSync(lockFile, "utf8"); });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, start: "舊程序啟動身分", token: "old" }));
  assert.throws(() => executeTaskCommand(root, "item add", envelope(leaf()), { fault(point) {
    if (point === "beforeReclaim") { fs.unlinkSync(lockFile); fs.writeFileSync(lockFile, live); }
  } }), { code: "LOCKED" });
  assert.equal(fs.readFileSync(lockFile, "utf8"), live);
  assert.equal(readTask(root).revision, 0);
});

test("M1 結果已落盤但正本 rename 前死亡，read 補收且只完成一次", (t) => {
  const { root, cmd, envelope } = setup(t);
  cmd("item add", leaf()); start(cmd);
  const request = envelope({ id: "run", outcome: "success", evidence: [], review: review() });
  const input = path.join(root, "submit-input.json"); fs.writeFileSync(input, JSON.stringify(request));
  const child = spawnSync(process.execPath, [worker, root, "beforeRename", input, "run submit"], { encoding: "utf8" });
  assert.equal(child.signal, "SIGKILL");
  assert.equal(readTask(root).runs[0].status, "running");
  assert.deepEqual(readTask(root).reports, []);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "runs/run/result.json"), "utf8"));
  const collected = executeTaskCommand(root, "read");
  assert.deepEqual(collected.collectionErrors, []);
  assert.equal(collected.state.items[1].status, "review");
  assert.equal(collected.state.reports[0].id, manifest.report.id);
  assert.equal(collected.state.items[1].review.requestedAt, manifest.submittedAt);
  const replay = executeTaskCommand(root, "run submit", request);
  assert.equal(replay.replay, true);
  assert.equal(executeTaskCommand(root, "read").revision, collected.revision);
  cmd("report accept", { id: manifest.report.id, by: "owner" });
  assert.equal(readTask(root).items[1].status, "done");
});

test("M1 durable 舊 attempt 結果補收只進歷史，壞結果明示異常", (t) => {
  const { root, cmd, envelope } = setup(t);
  cmd("item add", leaf()); start(cmd);
  const request = envelope({ id: "run", outcome: "success", evidence: [], review: review() });
  assert.throws(() => executeTaskCommand(root, "run submit", request, { fault(point, file) {
    if (point === "beforeRename" && path.basename(file) === "task-state.json") throw Object.assign(new Error("合成寫入失敗"), { code: "EIO" });
  } }), { code: "EIO" });
  cmd("item reopen", { id: "leaf", reason: "新範圍", specRevision: 2 });
  const collected = executeTaskCommand(root, "read");
  assert.equal(collected.state.reports[0].history, true);
  assert.equal(collected.state.items[1].status, "queued");
  start(cmd, "run-2");
  fs.writeFileSync(path.join(root, "runs/run-2/result.json"), "{}");
  const bad = executeTaskCommand(root, "validate");
  assert.equal(bad.ok, false);
  assert.match(bad.collectionErrors[0], /run run-2/);
  assert.equal(readTask(root).runs[1].status, "running");
});

test("M1 多群組生成依父子順序，不把子項畫到另一個大項", (t) => {
  const { root, cmd } = setup(t, [], { group: false });
  cmd("item add", { id: "g1", kind: "group", title: "第一大項", order: 0, nextAction: "完成", sourceRef: "spec.md" });
  cmd("item add", { id: "g2", kind: "group", title: "第二大項", order: 1, nextAction: "完成", sourceRef: "spec.md" });
  cmd("item add", leaf("l2", { parentId: "g2", title: "第二子項" }));
  cmd("item add", leaf("l1", { parentId: "g1", title: "第一子項", order: 4 }));
  const board = fs.readFileSync(path.join(root, "board.md"), "utf8");
  assert.ok(board.indexOf("第一大項") < board.indexOf("第一子項"));
  assert.ok(board.indexOf("第一子項") < board.indexOf("第二大項"));
  assert.ok(board.indexOf("第二大項") < board.indexOf("第二子項"));
});

test("M1 混合驗收接受前重驗機械證據，變更檔案不可完成", (t) => {
  const { root, cmd } = setup(t);
  fs.writeFileSync(path.join(root, "result.txt"), "符合規格");
  const expectedSha256 = createHash("sha256").update("符合規格").digest("hex");
  cmd("item add", leaf("leaf", { completionPolicy: [...policy, { criterion: "摘要吻合", target: "result.txt", evidenceType: "file", verifier: "sha256", expectedSha256 }] }));
  start(cmd); submit(cmd, { evidence: ["result.txt"] });
  fs.writeFileSync(path.join(root, "result.txt"), "已被改動");
  assert.throws(() => cmd("report accept", { id: "report", by: "owner" }), { code: "UNMET_CRITERIA" });
  assert.equal(readTask(root).items[1].status, "review");
  fs.writeFileSync(path.join(root, "result.txt"), "符合規格");
  cmd("report accept", { id: "report", by: "owner" });
  assert.equal(readTask(root).items[1].status, "done");
});

test("M1 不同時區的程序仍辨識存活鎖，不誤判為 PID 重用", (t) => {
  const { root, envelope } = setup(t);
  const input = path.join(root, "timezone-input.json"); fs.writeFileSync(input, JSON.stringify(envelope(leaf())));
  withTaskLock(root, () => {
    const child = spawnSync(process.execPath, [worker, root, "none", input], { encoding: "utf8", env: { ...process.env, TZ: "Pacific/Honolulu", LC_ALL: "C" } });
    assert.equal(child.status, 1, child.stdout + child.stderr);
    assert.equal(JSON.parse(child.stdout).code, "LOCKED");
    assert.equal(readTask(root).revision, 0);
  });
});

test("M1 反斜線設定拒絕且不覆寫結果、設定或使用者報告", (t) => {
  const { root } = setup(t);
  fs.mkdirSync(path.join(root, ".console"));
  const config = path.join(root, ".console/config.json");
  for (const boardPath of ["runs\\run\\result.json", ".console\\config.json", "lines\\x\\report.md"]) {
    const target = path.join(root, ...boardPath.split("\\"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "使用者原文");
    const content = JSON.stringify({ boardPath });
    fs.writeFileSync(config, content);
    assert.ok(executeTaskCommand(root, "read").viewErrors.length > 0);
    assert.equal(fs.readFileSync(target, "utf8"), target === config ? content : "使用者原文");
    assert.equal(fs.existsSync(path.join(root, boardPath)), false);
  }
});

test("M1 回收閘門 mkdir 後 SIGKILL，下一程序恢復並提交", (t) => {
  const { root, envelope } = setup(t);
  fs.mkdirSync(path.join(root, ".console"));
  fs.writeFileSync(path.join(root, ".console/transaction.lock"), JSON.stringify({ pid: process.pid, start: "舊程序", token: "old" }));
  const input = path.join(root, "input.json");
  const request = envelope(leaf());
  fs.writeFileSync(input, JSON.stringify(request));
  const killed = spawnSync(process.execPath, [worker, root, "afterReclaimGate", input]);
  assert.equal(killed.signal, "SIGKILL");
  assert.equal(readTask(root).revision, 0);
  const recovered = spawnSync(process.execPath, [worker, root, "none", input], { encoding: "utf8" });
  assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  assert.equal(readTask(root).revision, 1);
  assert.equal(readTask(root).items[1].id, "leaf");
});

test("M1 存活回收閘門不得被另一程序搶走", (t) => {
  const { root, envelope } = setup(t);
  fs.mkdirSync(path.join(root, ".console"));
  fs.writeFileSync(path.join(root, ".console/transaction.lock"), JSON.stringify({ pid: process.pid, start: "舊程序", token: "old" }));
  const input = path.join(root, "input.json");
  fs.writeFileSync(input, JSON.stringify(envelope(leaf("other"))));
  executeTaskCommand(root, "item add", envelope(leaf()), { fault(point) {
    if (point !== "afterReclaimGate") return;
    const other = spawnSync(process.execPath, [worker, root, "none", input], { encoding: "utf8" });
    assert.equal(JSON.parse(other.stdout).code, "LOCKED");
    assert.equal(readTask(root).revision, 0);
  } });
  assert.equal(readTask(root).items[1].id, "leaf");
});

test("M1 備份保留立即前版與最多二十份更舊快照", (t) => {
  const { root, cmd } = setup(t);
  for (let i = 0; i < 25; i++) cmd("decision record", { text: `決策 ${i}`, sourceRef: "spec.md" });
  const names = fs.readdirSync(path.join(root, ".console")).filter((name) => /^previous-\d+\.json$/.test(name));
  assert.deepEqual(names.map((name) => Number(name.slice(9, -5))).sort((a, b) => a - b), Array.from({ length: 21 }, (_, i) => i + 4));
  const previous = JSON.parse(fs.readFileSync(path.join(root, ".console/previous-24.json"), "utf8"));
  assert.equal(previous.revision, 24);
  assert.equal(previous.decisions.at(-1).text, "決策 23");
});

test("M1 孤兒暫存與 owner 保留，活程序及使用者文件不受影響", (t) => {
  const { root, envelope } = setup(t);
  const input = path.join(root, "input.json");
  fs.writeFileSync(input, JSON.stringify(envelope(leaf())));
  const killed = spawnSync(process.execPath, [worker, root, "beforeRename", input]);
  assert.equal(killed.signal, "SIGKILL");
  const orphan = fs.readdirSync(root).find((name) => name.endsWith(".tmp"));
  assert.ok(orphan);
  const lock = JSON.parse(fs.readFileSync(path.join(root, ".console/transaction.lock"), "utf8"));
  const ownerFile = path.join(root, `.console/transaction.lock.${lock.token}.owner`);
  fs.writeFileSync(ownerFile, JSON.stringify(lock));
  fs.writeFileSync(path.join(root, "使用者.tmp"), "保留原文");
  withTaskLock(root, () => {
    const live = JSON.parse(fs.readFileSync(path.join(root, ".console/transaction.lock"), "utf8"));
    const liveTemp = path.join(root, `board.md.wtc-${live.pid}-${Buffer.from(live.start).toString("base64url")}-${live.token}.tmp`);
    fs.writeFileSync(liveTemp, "存活程序");
    assert.equal(fs.existsSync(path.join(root, orphan)), true);
    assert.equal(fs.readFileSync(ownerFile, "utf8"), JSON.stringify(lock));
    assert.throws(() => executeTaskCommand(root, "read"), { code: "LOCKED" });
  });
  executeTaskCommand(root, "read");
  assert.equal(fs.readFileSync(path.join(root, "使用者.tmp"), "utf8"), "保留原文");
  assert.ok(fs.readdirSync(root).some((name) => name.startsWith(`board.md.wtc-${process.pid}-`)));
});

test("M1 不可讀使用者目錄不阻斷殘檔清理或交易", (t) => {
  const { root, cmd } = setup(t);
  const dir = path.join(root, "使用者私有資料");
  fs.mkdirSync(dir);
  const file = path.join(dir, "筆記.md");
  fs.writeFileSync(file, "使用者原文");
  fs.chmodSync(dir, 0o000);
  try {
    assert.throws(() => fs.readdirSync(dir), { code: "EACCES" });
    cmd("decision record", { text: "仍可提交", sourceRef: "spec.md" });
    assert.equal(readTask(root).revision, 1);
    assert.equal(readTask(root).decisions[0].text, "仍可提交");
  } finally { fs.chmodSync(dir, 0o700); }
  assert.equal(fs.readFileSync(file, "utf8"), "使用者原文");
});


test("N2 自訂看板的 180 字元 basename 可實際生成", (t) => {
  const { root, cmd } = setup(t);
  fs.mkdirSync(path.join(root, ".console"));
  const boardPath = `${"b".repeat(180)}.md`;
  fs.writeFileSync(path.join(root, ".console/config.json"), JSON.stringify({ boardPath }));
  const result = cmd("item add", leaf());
  assert.deepEqual(result.viewErrors, []);
  const board = fs.readFileSync(path.join(root, boardPath), "utf8");
  assert.match(board, /合成小項/);
  assert.match(board, /revision=1/);
});

test("R1 長條件及多項未滿足條件仍可提交並完整保存", (t) => {
  const { root, cmd } = setup(t);
  const criteria = ["輸出內容符合完整驗收規格且所有必要資料皆可核實", "第二項完整條件\n保留全部明細"];
  const completionPolicy = criteria.map((criterion) => ({ criterion, target: "result.txt", evidenceType: "file", verifier: "sha256", expectedSha256: "0".repeat(64) }));
  fs.writeFileSync(path.join(root, "result.txt"), "不符合規格");
  cmd("item add", leaf("leaf", { completionPolicy }));
  start(cmd);
  submit(cmd, { evidence: ["result.txt"] });
  const state = readTask(root);
  assert.equal(state.runs[0].status, "completed");
  assert.equal(state.items[1].status, "blocked");
  assert.equal(state.items[1].nextAction, "補足報告中的完成條件");
  assert.deepEqual(state.reports[0].unmetCriteria, criteria);
  const durable = JSON.parse(fs.readFileSync(path.join(root, "runs/run/result.json"), "utf8"));
  assert.deepEqual(durable.report.unmetCriteria, criteria);
});

test("R2 重開與拒絕保留長篇多行理由，下一步使用短摘要", (t) => {
  const { root, cmd } = setup(t);
  const reason = "完整理由包含所有未完成項目與需要修正的驗收內容，不應因摘要限制遺失。\n第二行保留具體修正步驟。";
  cmd("item add", leaf());
  cmd("item reopen", { id: "leaf", reason, attemptId: "new-attempt" });
  let state = readTask(root);
  assert.equal(state.items[1].reopened.reason, reason);
  assert.equal(state.items[1].nextAction, "依重開理由重新執行");
  start(cmd); submit(cmd);
  cmd("report reject", { id: "report", by: "owner", reason });
  state = readTask(root);
  assert.equal(state.reports[0].acceptance.reason, reason);
  assert.equal(state.reports[0].acceptance.status, "rejected");
  assert.equal(state.items[1].status, "blocked");
  assert.equal(state.items[1].nextAction, "依拒絕理由修正交付");
});

test("R3 waitingOn 保存後可明確清除，儲存 schema 仍拒絕 null", (t) => {
  const { root, cmd } = setup(t);
  cmd("item add", leaf());
  cmd("item update", { id: "leaf", changes: { waitingOn: "等外部確認" } });
  assert.equal(readTask(root).items[1].waitingOn, "等外部確認");
  cmd("item update", { id: "leaf", changes: { title: "更新標題" } });
  assert.equal(readTask(root).items[1].waitingOn, "等外部確認");
  cmd("item update", { id: "leaf", changes: { waitingOn: null } });
  const state = readTask(root);
  assert.equal(Object.hasOwn(state.items[1], "waitingOn"), false);
  state.items[1].waitingOn = null;
  const validation = validateTaskState(state);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((error) => error.path === "$.items[1].waitingOn"));
});

test("R5 驗收與拒絕即核對，--settled 一次核對所有已結案或歷史報告", (t) => {
  const { root, cmd } = setup(t);
  ["a", "b", "c"].forEach((id, order) => cmd("item add", leaf(id, { order, title: `小項 ${id}` })));
  for (const id of ["a", "b", "c"]) cmd("report submit", { id: `r-${id}`, itemId: id, outcome: "success", evidence: [], review: review() });
  cmd("report reject", { id: "r-a", by: "owner", reason: "缺少邊界結果" });
  assert.equal(readTask(root).reports[0].ack, true);
  cmd("report accept", { id: "r-b", by: "owner" });
  assert.equal(readTask(root).reports[1].ack, true);
  const file = path.join(root, "task-state.json");
  const legacy = readTask(root);
  for (const report of legacy.reports) report.ack = false;
  fs.writeFileSync(file, JSON.stringify(legacy));
  const settled = cmd("report ack", { settled: true });
  assert.deepEqual(settled.result.acked, ["r-a", "r-b"]);
  assert.deepEqual(readTask(root).reports.map((report) => report.ack), [true, true, false]);
  assert.throws(() => cmd("report ack", { id: "r-c", settled: true }), { code: "INVALID_COMMAND" });
});

test("R5 驗收者正規化：commander＝總指揮、owner＝ownerName（預設使用者），未知角色拒絕且不改狀態", (t) => {
  const { root, cmd } = setup(t);
  ["a", "b", "c"].forEach((id, order) => cmd("item add", leaf(id, { order, title: `小項 ${id}` })));
  const before = readTask(root);
  assert.throws(() => cmd("report submit", { itemId: "a", outcome: "success", evidence: [], review: { ...review(), reviewer: "其他人" } }), { code: "UNKNOWN_REVIEWER" });
  assert.deepEqual(readTask(root), before);
  cmd("report submit", { id: "r-a", itemId: "a", outcome: "success", evidence: [], review: { ...review(), reviewer: "總指揮" } });
  cmd("report submit", { id: "r-b", itemId: "b", outcome: "success", evidence: [], review: { ...review(), reviewer: "owner" } });
  let state = readTask(root);
  assert.deepEqual(state.items.slice(1, 3).map((item) => item.review.reviewer), ["總指揮", "使用者"]);
  cmd("report accept", { id: "r-a", by: "commander" });
  cmd("report reject", { id: "r-b", by: "使用者", reason: "缺少邊界結果" });
  state = readTask(root);
  assert.deepEqual(state.reports.map((report) => [report.acceptance.status, report.acceptance.by]), [["accepted", "總指揮"], ["rejected", "使用者"]]);
  cmd("report submit", { id: "r-c", itemId: "c", outcome: "success", evidence: [], review: review() });
  const legacy = readTask(root);
  legacy.items[3].review.reviewer = "commander";
  fs.writeFileSync(path.join(root, "task-state.json"), JSON.stringify(legacy));
  cmd("report accept", { id: "r-c", by: "總指揮" });
  assert.equal(readTask(root).items[3].status, "done");
});

test("R5 設定 ownerName 後，owner 與名字本身都對到同一位驗收者並存成這個名字", (t) => {
  const { root, cmd } = setup(t);
  const config = path.join(process.env.WORKTREE_CONSOLE_HOME, "config.json");
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ ownerName: "Mei" }));
  t.after(() => fs.rmSync(config, { force: true }));
  ["a", "b"].forEach((id, order) => cmd("item add", leaf(id, { order, title: `小項 ${id}` })));
  cmd("report submit", { id: "r-a", itemId: "a", outcome: "success", evidence: [], review: { ...review(), reviewer: "owner" } });
  cmd("report submit", { id: "r-b", itemId: "b", outcome: "success", evidence: [], review: { ...review(), reviewer: "mei" } });
  assert.deepEqual(readTask(root).items.filter((item) => item.kind === "leaf").map((item) => item.review.reviewer), ["Mei", "Mei"]);
  cmd("report accept", { id: "r-a", by: "owner" });
  cmd("report accept", { id: "r-b", by: "Mei" });
  assert.deepEqual(readTask(root).reports.map((report) => report.acceptance.by), ["Mei", "Mei"]);
});

test("R5 被取代的待驗收報告轉為歷史：同項目新報告、項目取消", (t) => {
  const { root, cmd } = setup(t);
  ["a", "b"].forEach((id, order) => cmd("item add", leaf(id, { order, title: `小項 ${id}` })));
  cmd("report submit", { id: "r-a1", itemId: "a", outcome: "success", evidence: [], review: review() });
  cmd("report submit", { id: "r-a2", itemId: "a", outcome: "success", evidence: [], review: review() });
  let state = readTask(root);
  assert.deepEqual(state.reports.map((report) => report.history ?? false), [true, false]);
  assert.equal(state.items[1].review.reportId, "r-a2");
  cmd("report accept", { id: "r-a2", by: "owner" });
  cmd("report submit", { id: "r-b", itemId: "b", outcome: "success", evidence: [], review: review() });
  cmd("item cancel", { id: "b", reason: "不做了" });
  state = readTask(root);
  assert.equal(state.reports[2].history, true);
  assert.equal(state.items[2].status, "cancelled");
});

test("R5 89 份未核對樣本：digest 與面板只算 5 份目前待驗收，其餘一行 +N history", (t) => {
  const { root, cmd } = setup(t);
  const file = path.join(root, "task-state.json");
  const state0 = readTask(root);
  const at = new Date().toISOString();
  // The shape the real task had: 67 accepted and 17 rejected reports never acknowledged, 5 really waiting.
  const statuses = [...Array(67).fill("accepted"), ...Array(17).fill("rejected"), ...Array(5).fill("pending")];
  statuses.forEach((status, order) => {
    const id = `leaf-${String(order).padStart(2, "0")}`;
    const item = { ...leaf(id, { order }), status: { accepted: "done", rejected: "blocked", pending: "review" }[status], attemptId: `a-${id}`, specRevision: 1, blockedBy: [] };
    if (status === "accepted") delete item.nextAction;
    if (status === "pending") Object.assign(item, { review: { ...review(), requestedAt: at, reportId: `r-${id}` }, revisitAt: review().revisitAt });
    state0.items.push(item);
    state0.reports.push({ id: `r-${id}`, itemId: id, attemptId: `a-${id}`, specRevision: 1, outcome: "success", evidence: [], ack: false,
      acceptance: status === "pending" ? { status } : { status, by: "owner", at, ...(status === "rejected" ? { reason: "缺少邊界結果" } : {}) } });
  });
  assert.deepEqual(validateTaskState(state0), { ok: true, errors: [] });
  fs.writeFileSync(file, JSON.stringify(state0));
  const reportsSection = (state) => renderDigest(state, { dir: root, section: "reports" });
  let state = readTask(root);
  assert.equal(state.reports.filter((report) => !report.ack).length, 89);
  assert.match(reportsSection(state), /^## reports pending \(5\) \+84 history → report ack --settled$/m);
  assert.equal(reportsSection(state).split("\n").filter((line) => /^  r-leaf/.test(line)).length, 5);
  assert.equal(taskStateView(state).reports.filter((report) => report.unread).length, 5);
  assert.equal(cmd("report ack", { settled: true }).result.acked.length, 84);
  state = readTask(root);
  assert.match(reportsSection(state), /^## reports pending \(5\)$/m);
  assert.equal(taskStateView(state).reports.filter((report) => report.unread).length, 5);
});

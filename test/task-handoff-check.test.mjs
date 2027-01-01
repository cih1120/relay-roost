import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STATE, NOW } from "./fixtures/task-status/state.mjs";
import * as busy from "./fixtures/task-handoff/busy.mjs";
import * as handoff from "../skills/worktree-console/scripts/task-handoff-doc.mjs";

function fixture(t) {
  const notes = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-check-"));
  t.after(() => fs.rmSync(notes, { recursive: true, force: true }));
  fs.writeFileSync(path.join(notes, "policy.md"), "## 不做\n- 不發布");
  const state = structuredClone({ ...STATE, taskId: "task-a" });
  const options = { notes, now: NOW };
  const document = handoff.handoffDoc(state, options);
  const check = (text) => handoff.checkHandoffDoc(state, { ...options, document: text }).join("\n");
  return { state, notes, document, check };
}

test("接手只認一份完整的同任務交接，明示過期、超前與無法核對", (t) => {
  const { state, document, check } = fixture(t);
  assert.match(check(`# 接手\n${document}\n附註`), /一致/);
  for (const text of [undefined, "<!-- task handoff-doc：任務 revision 42 -->", document.slice(0, -10), document + "\n" + document, document.replace("不發布", "可發布")]) {
    assert.match(check(text), /無法核對/);
  }
  state.revision++;
  assert.match(check(document), /過期.*42.*43/);
  state.revision -= 2;
  assert.match(check(document), /超前.*42.*41/);
  state.taskId = "task-b";
  assert.match(check(document), /任務不符/);
});

test("重播插單、撤回和斷線，只列目前的限制和排序，不重問或重派", (t) => {
  const { state, notes, document, check } = fixture(t);
  fs.writeFileSync(path.join(notes, "policy.md"), "## 不做\n- 暫停外派");
  state.items.find((item) => item.id === "queued-item-0").status = "cancelled";
  state.items.push({ kind: "leaf", id: "urgent", title: "先修表單", parentId: "g1", order: 0, status: "queued" });
  state.revision++;
  state.questions[0].status = "answered";
  state.runs[0].status = "interrupted";
  const before = structuredClone(state);
  const result = check(document);
  assert.match(result, /限制已變動[\s\S]*暫停外派/);
  assert.match(result, /順序已變動[\s\S]*先修表單.*排隊第 2 項/);
  assert.doesNotMatch(result, /不發布|作廢還是先查|排隊第 1 項/);
  assert.equal(check(document), result);
  assert.deepEqual(state, before);
  assert.deepEqual(fs.readdirSync(notes), ["policy.md"]);
  assert.equal(fs.readFileSync(path.join(notes, "policy.md"), "utf8"), "## 不做\n- 暫停外派");
});

test("版次相同也核對限制、授權效期與預覽外的排隊變化", (t) => {
  const { state, notes, check } = fixture(t);
  state.authorizations = [{ id: "auth", status: "active", expiresAt: new Date(NOW).toISOString() }];
  const document = handoff.handoffDoc(state, { notes, now: NOW - 1 });
  state.decisions = [{ id: "decision", text: "先不開放下載" }];
  state.items.find((item) => item.id === "queued-item-5").status = "cancelled";
  fs.unlinkSync(path.join(notes, "policy.md"));
  const result = check(document);
  assert.match(result, /限制無法核對/);
  assert.match(result, /決策已變動.*先不開放下載/);
  assert.match(result, /授權已變動/);
  assert.match(result, /順序已變動/);
});

test("標明被插單移後的工作與清單位置，陣列倒序不算變動", (t) => {
  const { state, document, check } = fixture(t);
  state.items.reverse();
  assert.doesNotMatch(check(document), /順序已變動/);
  state.items.push({ kind: "leaf", id: "urgent", title: "先修表單", parentId: "g1", order: 0, status: "queued" });
  assert.match(check(document), /排隊第 1 項.*由第 1 項移至第 2 項/);
});

test("舊格式只提示版次落後，不推定任務身分", (t) => {
  const { check } = fixture(t);
  assert.match(check("<!-- task handoff-doc：任務 revision 40；以下三段由腳本照抄 -->"), /無法核對.*40.*42.*過期/);
});

test("同版已回覆、外派中斷、待驗換報告都會告警，不因時間或輸入順序誤報", (t) => {
  const { state, notes, check } = fixture(t);
  state.questions.push({ ...state.questions[0], id: "other", text: "選哪一版？" });
  state.runs.push({ ...state.runs[0], id: "other-run", itemId: "self-doing-001" });
  const document = handoff.handoffDoc(state, { notes, now: NOW - 3600000 });
  for (const rows of [state.items, state.questions, state.runs, state.reports]) rows.reverse();
  assert.doesNotMatch(check(document), /變動|無法核對/);
  state.questions[0].status = "answered";
  state.runs[0].status = "interrupted";
  state.items.find((item) => item.review?.reviewer === "使用者").review.reportId = "new";
  state.reports.find((report) => report.id === "rep-00000001").id = "new";
  const result = check(document);
  assert.match(result, /待答已變動/);
  assert.match(result, /外派已變動.*中斷/);
  assert.match(result, /待驗已變動/);
  delete state.reports;
  assert.match(check(document), /待驗無法核對/);
});

test("已排順序只預覽三項，缺工作資料時提示無法核對", (t) => {
  const { state, notes, check } = fixture(t);
  state.decisions = [{ id: "plan", sequence: state.items.filter((item) => item.status === "queued").map(({ id }) => ({ id })) }];
  const document = handoff.handoffDoc(state, { notes, now: NOW });
  assert.match(document, /只列前 3 項/);
  assert.doesNotMatch(document, /排隊第 4 項/);
  delete state.items;
  assert.match(check(document), /無法核對/);
});

test("舊格式的交接文件，新版照樣核對得出一致與變動", (t) => {
  const { state, check } = fixture(t);
  const old = fs.readFileSync(new URL("./fixtures/task-handoff/doc-older-format.md", import.meta.url), "utf8");
  assert.doesNotMatch(old, /題目代號|有效授權/);
  assert.match(check(old), /一致/);
  assert.doesNotMatch(check(old), /變動|無法核對/);
  state.questions[0].status = "answered";
  state.authorizations = [{ id: "auth", text: "可以推測試分支", status: "active" }];
  state.revision++;
  const result = check(old);
  assert.match(result, /過期.*42.*43/);
  assert.match(result, /待答已變動/);
  assert.match(result, /授權已變動/);
});

test("題目附代號，自己在做、卡住、在等、等驗收各一列並附代號，外派中的不重列", (t) => {
  const { document } = fixture(t);
  assert.match(document, /題目代號：q-claim-000001/);
  assert.doesNotMatch(document, /q-answered-001/);
  const held = document.split("## 自己在做、在等、等驗收")[1].split("## 有效授權")[0].trim().split("\n");
  assert.deepEqual(held.map((line) => [line.slice(2).split("｜")[0], line.split("｜").at(-1)]), [
    ["自己在做", "self-doing-001"], ["卡住", "blocked-item-1"], ["在等", "waiting-own-01"], ["等驗收", "review-cmdr-01"], ["等驗收", "review-owner-1"],
  ]);
  assert.match(held[1], /｜等 後台管理權限｜/);
  assert.match(held[2], /等 ?使用者登入後台看狀態/);
  assert.match(held[4], /使用者 驗收/);
});

test("一列最多 140 字，長的從中間截、代號一定留著；排隊預覽藏起來的等 使用者 與過期項也要列", (t) => {
  const { state, notes } = fixture(t);
  state.items.find((item) => item.id === "self-doing-001").nextActionFull = "很長的下一步".repeat(60);
  Object.assign(state.items.find((item) => item.id === "queued-item-4"), { nextActionFull: "等 使用者 說繼續" });
  Object.assign(state.items.find((item) => item.id === "queued-item-5"), { dueAt: new Date(NOW - 86_400_000).toISOString() });
  const document = handoff.handoffDoc(state, { notes, now: NOW });
  const held = document.split("## 自己在做、在等、等驗收")[1].split("## 有效授權")[0].trim().split("\n");
  for (const line of held) assert.ok([...line].length <= 140, line);
  assert.match(held.find((line) => line.includes("自己在做")), /…｜self-doing-001$/);
  assert.match(held.find((line) => line.includes("queued-item-4")), /^- 等 使用者｜/);
  assert.match(held.find((line) => line.includes("queued-item-5")), /^- 過期未做｜/);
});

test("有效授權印全文、範圍、期限與代號；用掉、撤回、過期的不印", (t) => {
  const { state, notes } = fixture(t);
  const at = (hours) => new Date(NOW + hours * 3_600_000).toISOString();
  state.authorizations = [
    { id: "auth-open", text: "可以推測試分支，不含合併", scope: "push-test", status: "active", expiresAt: at(5) },
    { id: "auth-plain", text: "可以刪暫存截圖", scope: "task" },
    { id: "auth-used", text: "用掉的", status: "used" }, { id: "auth-revoked", text: "撤回的", status: "revoked" },
    { id: "auth-late", text: "過期的", status: "active", expiresAt: at(-1) },
  ];
  const document = handoff.handoffDoc(state, { notes, now: NOW });
  assert.match(document, new RegExp(`- 可以推測試分支，不含合併｜範圍 push-test｜到期 ${at(5)}｜auth-open`));
  assert.match(document, /- 可以刪暫存截圖｜沒有期限｜auth-plain/);
  assert.doesNotMatch(document, /用掉的|撤回的|過期的/);
});

test("policy.md 的「常設不做」也照抄", (t) => {
  const { state, notes } = fixture(t);
  fs.writeFileSync(path.join(notes, "policy.md"), "## 常設不做（一直有效）\n- 不推正式環境\n\n## 紀錄\n- 別的");
  const document = handoff.handoffDoc(state, { notes, now: NOW });
  assert.match(document, /- 不推正式環境/);
  assert.doesNotMatch(document, /- 別的/);
});

test("忙碌的帳本（15 題待答）：壓縮後要知道的事全在交接文件裡，且放得進一段 9,500 字的掛鉤", (t) => {
  const notes = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-busy-"));
  t.after(() => fs.rmSync(notes, { recursive: true, force: true }));
  fs.writeFileSync(path.join(notes, "policy.md"), busy.POLICY);
  const document = handoff.handoffDoc(busy.STATE, { notes, now: busy.NOW });
  assert.deepEqual(busy.FACTS.filter((fact) => !document.includes(fact)), []);
  assert.doesNotMatch(document, /昨天那次上線/);
  assert.ok([...document.replace(/<!-- handoff-check .*?-->/s, "")].length <= 9_300, `${[...document].length} characters`);
});

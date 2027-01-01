import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATE, NOW } from "./fixtures/task-status/state.mjs";
import { lineView, statusView } from "../skills/worktree-console/scripts/task-status.mjs";
import { lineRows } from "../skills/worktree-console/scripts/task-fork-lines.mjs";
import { statusCounts } from "../skills/worktree-console/scripts/question-card.mjs";
import { makeTask, cli } from "./fixtures/task-cli.mjs";

// The view prints the machine's local clock; the golden files were written in UTC+8.
process.env.TZ = "Asia/Taipei";

const golden = (name) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/task-status/${name}`, import.meta.url)), "utf8").replace(/\n$/, "");
const receipts = [{ line: "panel-1127", handle: "w1:p7", session: "sess-worker-1", gen: 2, worktree: "/wt/panel" }];

test("狀況範本：段落順序固定、第二行一句總結、題目印整張卡、不印內部編號、檔案連結（golden）", () => {
  assert.equal(statusView(STATE, { notes: "/notes/任務", now: NOW }), golden("status.golden.md"));
});

test("焦點列的四個數與狀況第二行、在跑標題同數", () => {
  const view = statusView(STATE, { notes: "/n", now: NOW });
  const counts = statusCounts(STATE, { now: NOW });
  const second = view.split("\n")[1];
  assert.match(second, new RegExp(`回答 ${counts.answer} 題`));
  assert.match(second, new RegExp(`驗收 ${counts.accept} 項（最久 ${counts.oldest}）`));
  assert.match(second, new RegExp(`看一眼 ${counts.glance} 項`));
  assert.ok(view.includes(`**在跑（${counts.running}）**`));
  assert.ok(counts.answer && counts.accept && counts.glance && counts.running, JSON.stringify(counts));
  assert.deepEqual(statusCounts({ items: [], questions: [], runs: [], reports: [] }, { now: NOW }), { answer: 0, accept: 0, oldest: "", glance: 0, running: 0 });
});

test("單線狀況：用線名、id 或外派名稱都找得到同一條線（golden）", () => {
  for (const query of ["panel-1127", "line-panel-0001", "line-pan"]) {
    assert.equal(lineView(STATE, query, { notes: "/notes/任務", now: NOW, receipts }), golden("line.golden.md"), query);
  }
});

test("沒登記在狀態裡的線，靠外派執行者名稱與報告資料夾認出來", () => {
  const state = structuredClone(STATE);
  state.lines = [];
  for (const item of state.items) delete item.lineId;
  const view = lineView(state, "panel-1127", { notes: "/notes/任務", now: NOW, receipts });
  assert.match(view, /^# 📍 panel-1127 狀況｜\d\d-\d\d \d\d:\d\d\n/);
  assert.match(view, /- worker：分頁開著/);
  assert.match(view, /- 外派：herdr:panel-1127 已跑 1 小時/);
  assert.match(view, /- 最新報告：\[panel-1127\/report\.md\]/);
  assert.equal(lineView(state, "no-such-line", { notes: "/n", now: NOW }), null);
});

test("等你永遠不截；在跑列不把開派者的分頁當成 worker 分頁", () => {
  const state = structuredClone(STATE);
  state.questions.push(...Array.from({ length: 30 }, (_, i) => ({ id: `q-many-${i}`, status: "open", text: `第 ${i} 題`, options: [] })));
  const view = statusView(state, { notes: "/n", now: NOW });
  assert.match(view, /\*\*等你（33）\*\*/);
  assert.match(view, /31\. 【要你回答】第 29 題/);
  assert.doesNotMatch(view, /w1:commander/);
});

test("task status 只讀：狀態檔一個位元組都不變，找不到線時列出有哪些線", (t) => {
  const task = makeTask(t);
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const views = fs.readdirSync(task.root).map((name) => [name, fs.statSync(path.join(task.root, name)).mtimeMs]);
  const shown = cli(task, ["status"]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /^# 📍 狀況｜指令測試任務｜\d\d-\d\d \d\d:\d\d\n現在沒有等你的事。\n版次 \d+\n/);
  assert.match(shown.stdout, /\*\*等你（0）\*\*\n沒有。/);
  const missing = cli(task, ["status", "--line", "nope"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /找不到工作線「nope」/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(task.root).map((name) => [name, fs.statSync(path.join(task.root, name)).mtimeMs]), views);
});

test("要你看一眼：用看板同一條規則，「使用者回報」「等他人 review」不算等你", () => {
  const state = structuredClone(STATE);
  const leaf = (id, nextAction) => ({ id, kind: "leaf", parentId: "g1", title: `題 ${id}`, status: "queued", order: 9, nextAction });
  state.items.push(leaf("fp-report-001", "修好使用者回報的白畫面"), leaf("fp-other-0001", "等他人 review 完再合"), leaf("ok-wait-0001", "等你看過再合"));
  const view = statusView(state, { notes: "/notes/任務", now: NOW });
  const waiting = view.slice(view.indexOf("*要你看一眼"), view.indexOf("**在跑"));
  assert.match(waiting, /題 ok-wait-0001/);
  assert.doesNotMatch(waiting, /fp-report|fp-other/);
});

test("給 使用者 看的狀況不印內部編號；--ids 才在（）附上給總指揮用", () => {
  const plain = statusView(STATE, { notes: "/n", now: NOW });
  assert.doesNotMatch(plain.replace(/\(file:[^)]*\)/g, ""), /（[0-9a-z-]{8}）/);
  const tagged = statusView(STATE, { notes: "/n", now: NOW, ids: true });
  assert.match(tagged, /【要你決定】未確認的交棒：作廢還是先查？（q-claim-）/);
  assert.match(tagged, /下一步：等 worker 交報告（run-0000）/);
});

test("寫完整的題目在狀況裡是整張題目卡：對象、現況、每個選項的後果、不回答的話", () => {
  const state = structuredClone(STATE);
  state.questions = [{ id: "q-full", status: "open", subject: "修改結帳流程", text: "新版結帳頁上線後，舊版按鈕要先保留還是直接拿掉？", situation: "新版已在測試站；還有一成的人用舊版",
    options: ["先保留按鈕", "直接拿掉"], consequences: ["可以隨時切回，要多維護一版", "少維護一版，切不回去"], recommendation: "先保留按鈕", ifUnanswered: "照建議做，兩週後再拿掉", affectedItemIds: [] }];
  const view = statusView(state, { notes: "/n", now: NOW });
  assert.match(view, /1\. 【要你決定】修改結帳流程：新版結帳頁上線後，舊版按鈕要先保留還是直接拿掉？\n   現況：新版已在測試站；還有一成的人用舊版\n   要選：\n     a\. 先保留按鈕（建議） — 可以隨時切回，要多維護一版\n     b\. 直接拿掉 — 少維護一版，切不回去\n   不回答的話：照建議做，兩週後再拿掉/);
});

test("要你驗收去重：同一大項或同一份證據只一列，新版報告取代舊版，總指揮驗收的步驟不列", () => {
  const state = structuredClone(STATE);
  const base = state.items.find((item) => item.status === "review" && item.review?.reviewer === "使用者");
  const at = (h) => new Date(NOW - h * 3600_000).toISOString();
  const leaf = (id, parentId, reportId, hours, reviewer = "使用者") => ({ ...structuredClone(base), id, parentId, lineId: undefined, title: id, titleFull: undefined, review: { ...base.review, reviewer, reportId, requestedAt: at(hours) } });
  state.items.push({ ...structuredClone(state.items.find((item) => item.kind === "group")), id: "g-page", title: "訂單明細頁", parentId: undefined, lineId: undefined },
    leaf("第一版", "g-page", "rp-1", 30), leaf("第二版", "g-page", "rp-2", 5),
    leaf("登入頁 A", base.parentId, "rp-3", 20), leaf("登入頁 B", "g-other", "rp-4", 2), leaf("偵察：票狀態", base.parentId, "rp-5", 10, "總指揮"));
  state.items.push({ ...structuredClone(state.items.find((item) => item.kind === "group")), id: "g-other", title: "另一個大項", parentId: undefined, lineId: undefined });
  const report = (id, itemId, file) => ({ ...structuredClone(state.reports[0]), id, itemId, evidence: [file], summary: undefined, summaryFull: undefined });
  state.reports.push(report("rp-1", "第一版", "/n/page-1.md"), report("rp-2", "第二版", "/n/page-2.md"), report("rp-3", "登入頁 A", "/n/login.md"), report("rp-4", "登入頁 B", "/n/login.md"), report("rp-5", "偵察：票狀態", "/n/scout.md"));
  const view = statusView(state, { notes: "/n", now: NOW });
  const accept = view.split("*要你驗收")[1].split("*要你看一眼")[0];
  assert.equal((accept.match(/^\d+\. /gm) ?? []).length, 2 + 1 - 1, accept);
  assert.match(accept, /訂單明細頁｜看：\[n\/page-2\.md\].*一起驗：第一版（\[n\/page-1\.md\]/);
  assert.match(accept, /新版取代舊版 1 份/);
  assert.doesNotMatch(accept, /偵察：票狀態/);
});

test("擁有者要驗的報告若該項有執行中的外派，就不列進要你驗收；外派結束後才列", () => {
  const acceptOf = (value) => statusView(value, { notes: "/n", now: NOW }).split("*要你驗收")[1]?.split("*要你看一眼")[0] ?? "";
  assert.match(acceptOf(STATE), /開下一任按鈕/);
  const state = structuredClone(STATE);
  state.runs = [...state.runs, { id: "run-review-001", itemId: "review-owner-1", status: "running", startedAt: new Date(NOW - 1800_000).toISOString(), executor: { host: "herdr", id: "panel-1127" }, hostIds: { pane: "w1:worker" } }];
  assert.doesNotMatch(acceptOf(state), /開下一任按鈕/);
  state.runs.at(-1).status = "completed";
  assert.match(acceptOf(state), /開下一任按鈕/);
});

test("交接照抄段：待 使用者 的題目卡、policy.md 的不做與要本人點頭、在途外派，原文不改寫", async (t) => {
  const { handoffDoc } = await import("../skills/worktree-console/scripts/task-handoff-doc.mjs");
  const notes = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "wtc-notes-"));
  t.after(() => fs.rmSync(notes, { recursive: true, force: true }));
  fs.writeFileSync(path.join(notes, "policy.md"), "# policy\n\n## 每次都要本人點頭\n- 併進 main。（2026-10-07）\n\n## 給後端\n- 不抄這段\n\n## 不做\n- 不 pkill。\n");
  const doc = handoffDoc(STATE, { notes, now: NOW });
  assert.match(doc, /## 待 使用者（照抄任務狀態的題目卡）\n\n1\. 【要你決定】未確認的交棒：作廢還是先查？\n   現況：/);
  assert.match(doc, /### 每次都要本人點頭\n- 併進 main。（2026-10-07）\n\n### 不做\n- 不 pkill。/);
  assert.doesNotMatch(doc, /不抄這段/);
  assert.match(doc, /## 在途（外派紀錄）\n\n- panel-1127：滾動交接|## 在途（外派紀錄）\n\n- 滾動交接/);
});

test("主動回報範本：第二行永遠是「要你」，做完只列這段時間內交件或驗收的項目", async () => {
  const { briefView } = await import("../skills/worktree-console/scripts/task-handoff-doc.mjs");
  const brief = briefView(STATE, { since: 0, now: NOW });
  const [head, second] = brief.split("\n");
  assert.equal(head, "# ✅ 回報｜<一句話：這輪做完什麼>");
  assert.match(second, /^要你：\d+ 件，見下$/);
  assert.match(brief, /\*\*在跑（2）\*\*/);
  assert.match(briefView(STATE, { since: NOW + 1, now: NOW }), /\*\*做完（0）\*\*\n沒有。/);
});

const grouped = {
  title: "分組任務", revision: 7,
  items: [
    { id: "g2", title: "查詢", kind: "group", order: 2 },
    { id: "g1", title: "登入", kind: "group", order: 1 },
    { id: "search", title: "搜尋", kind: "leaf", status: "queued", parentId: "g2", order: 1 },
    { id: "verify", title: "驗證", kind: "leaf", status: "queued", parentId: "g1", order: 2 },
    { id: "form", title: "表單", nextAction: "畫表單", kind: "leaf", status: "queued", parentId: "g1", order: 1 },
  ],
};
const options = { notes: "/n", now: NOW };

test("排隊先按大項分組，再照組內順序列出，反轉輸入也不變", () => {
  const view = statusView(grouped, options);
  assert.equal(view, statusView({ ...grouped, items: [...grouped.items].reverse() }, options));
  assert.match(view, /分組清單，跨組先後未確認[\s\S]*登入：表單[\s\S]*登入：驗證[\s\S]*查詢：搜尋/);
});

test("狀況與單線都繼承工作線，明寫 null 就只保留父項名，暫放過期只列一次且不當下一步", () => {
  const state = structuredClone(grouped);
  state.lines = [{ id: "login", label: "帳號" }];
  state.items.find((item) => item.id === "g1").lineId = "login";
  state.items.find((item) => item.id === "verify").lineId = null;
  state.items.unshift({ id: "paused", title: "簡訊", kind: "leaf", status: "parked", parentId: "g1", order: 0,
    parkedReason: "預算不足", nextAction: "補測", nextActionFull: "額度恢復後補測", revisitAt: "2026-12-24T16:00:00Z", dueAt: "2026-11-01T08:00:00Z" });
  const view = statusView(state, options);
  assert.match(view, /帳號：表單[\s\S]*登入：驗證/);
  assert.match(view, /暫放（1）[\s\S]*帳號：簡訊.*預算不足.*額度恢復後補測.*2026-12-25/);
  assert.equal(view.match(/簡訊/g).length, 1);
  const line = lineView(state, "帳號", options);
  assert.match(line, /- 下一步：表單/);
  assert.match(line, /排隊（1）[\s\S]*帳號：表單[\s\S]*暫放（1）/);
  assert.doesNotMatch(line, /驗證|搜尋/);
  assert.equal(lineRows(state)[0].nextAction, "畫表單");
  state.items = state.items.filter((item) => item.id !== "form");
  assert.equal(lineRows(state)[0].nextAction, undefined);
  assert.match(lineView(state, "帳號", options), /下一步：沒有可排的下一步/);
});

test("交接只預覽分組順序與暫放數，狀況與交接都排除等人、到期和已有外派的排隊項目", async () => {
  const { handoffDoc } = await import("../skills/worktree-console/scripts/task-handoff-doc.mjs");
  const state = structuredClone(grouped);
  const leaf = state.items.find((item) => item.id === "form");
  state.items.push({ ...leaf, title: "部署", id: "later", order: 3, status: "parked" },
    { ...leaf, title: "查信", id: "mail", order: 4, nextAction: "等 使用者 回信" },
    { ...leaf, title: "查款", id: "pay", order: 5, dueAt: "2026-10-10T12:00:00Z" },
    { ...leaf, title: "查帳", id: "account", order: 6 });
  state.runs = [{ id: "r", itemId: "account", status: "unknown" }];
  const doc = handoffDoc(state, options);
  assert.equal(doc, handoffDoc({ ...state, items: [...state.items].reverse() }, options));
  assert.match(doc, /版次 7.*重讀.*task status/);
  assert.match(doc, /暫放 1 項/);
  for (const view of [doc, statusView(state, options)]) {
    const queue = view.split("分組清單，跨組先後未確認").at(1)?.split("\n\n")[0];
    assert.match(queue, /登入：表單[\s\S]*登入：驗證[\s\S]*查詢：搜尋/);
    assert.doesNotMatch(queue, /查款|查信|查帳|部署/);
  }
  assert.doesNotMatch(handoffDoc(STATE, options), /排隊第 6 項/);
});

test("查不到與中斷的外派各自列出下一步，不算在跑也不算總指揮自做", async () => {
  const { briefView } = await import("../skills/worktree-console/scripts/task-handoff-doc.mjs");
  const state = structuredClone(STATE);
  const run = state.runs[0];
  run.status = "unknown";
  run.nextAction = "先查回條";
  state.runs.push({ ...run, id: "interrupted", status: "interrupted", itemId: "self-doing-001", nextAction: "核對結果檔" });
  assert.equal(statusCounts(state, options).running, 0);
  for (const view of [statusView(state, options), lineView(state, "panel-1127", options), briefView(state, { ...options, since: NOW })]) {
    assert.match(view, /\*\*在跑（0）\*\*\n沒有。/);
    assert.doesNotMatch(view, /總指揮自己做|已跑|外派：沒有在跑/);
    assert.match(view, /滾動交接.*查不到.*先查回條/);
    assert.match(view, /整理決策筆記.*中斷.*核對結果檔/);
  }
});

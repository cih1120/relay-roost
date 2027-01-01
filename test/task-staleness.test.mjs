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
// A complete, freshly asked question: it names the owner's item without being stale itself.
const freshQuestion = (id, extra = {}) => ({ id, status: "open", text: "要驗收嗎？", subject: "某項工作", situation: "已經做完", ifUnanswered: "照現況繼續", options: [], ...extra });
const askedEvent = (id, days = 0.1) => ({ id: `e-ask-${id}`, revision: 1, entity: { type: "question", id }, occurredAt: daysAgo(days), command: "question ask", result: { id } });
const classes = (s) => Object.fromEntries(staleItems(s, NOW).map((entry) => [entry.id, entry.cls]));

test("each class is found once, in priority order, with commands naming the item", () => {
  const s = state([
    { id: "g-empty", kind: "group", title: "空大項", status: "queued", order: 0, nextAction: "x" },
    leaf("rev-c", "review", { review: { reviewer: "總指揮", revisitAt: daysAgo(3), nextAction: "核對", reportId: "r1" } }),
    leaf("rev-h", "review", { review: { reviewer: "使用者", revisitAt: daysAgo(3), nextAction: "核對", reportId: "r2" } }),
    leaf("revisit", "queued", { revisitAt: daysAgo(1) }),
    leaf("self", "doing"),
    leaf("old", "queued"),
  ], { reports: [{ id: "r1", itemId: "rev-c", attemptId: "a-rev-c", outcome: "success", acceptance: { status: "pending" } }] });
  assert.deepEqual(classes(s), { "g-empty": "empty-group", "rev-c": "review-overdue", "rev-h": "review-overdue", revisit: "revisit-passed", self: "self-started-idle", old: "queued-long" });
  const byId = Object.fromEntries(staleItems(s, NOW).map((entry) => [entry.id, entry]));
  assert.match(byId["rev-c"].commands[0], /^report accept --id r1 --by 總指揮$/);
  assert.match(byId["rev-h"].commands[0], /^item update --id rev-h --next /);
  assert.ok(byId["rev-h"].commands.every((command) => !command.startsWith("question ask")), "不再叫人為驗收另開題目");
  assert.match(byId["rev-h"].commands[1], /不另開題目/);
  assert.match(byId.revisit.commands[0], /^item park --id revisit --reason /);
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
    leaf("asked", "review", { review: { reviewer: "使用者", revisitAt: daysAgo(3), nextAction: "核對" } }),
    leaf("run", "doing"),
    leaf("future", "review", { review: { reviewer: "總指揮", revisitAt: daysAgo(-1), nextAction: "核對" } }),
    leaf("noisy", "queued", { nextAction: "step10/11 併入，2/3 項，v1.2/3" }),
    leaf("done", "done"), leaf("gone", "cancelled"),
  ], {
    events: [touch("child", 1), touch("g-new", 0.01), touch("fresh", 2), touch("noisy", 1), askedEvent("q")],
    questions: [freshQuestion("q", { affectedItemIds: ["asked"] })],
    runs: [{ id: "run-1", itemId: "run", status: "running", startedAt: daysAgo(9) }],
  });
  assert.deepEqual(classes(s), {});
});

test("回頭日已過只看 revisitAt：已被提問、停泊、外派中的不列", () => {
  const s = state([
    leaf("overdue", "waiting", { revisitAt: daysAgo(2), nextAction: "等使用者驗收；11/01 前補材料" }),
    leaf("asked", "waiting", { revisitAt: daysAgo(2), nextAction: "等回覆" }),
    leaf("parked", "parked", { revisitAt: daysAgo(2) }),
    leaf("running", "doing", { revisitAt: daysAgo(2) }),
  ], { events: [askedEvent("q")], questions: [freshQuestion("q", { affectedItemIds: ["asked"] })], runs: [{ id: "r", itemId: "running", status: "running", startedAt: daysAgo(1) }] });
  assert.deepEqual(classes(s), { overdue: "revisit-passed" });
  const entry = staleItems(s, NOW)[0];
  assert.deepEqual(entry.commands, ["item resume --id overdue --next <下一步>", "item wait --id overdue --on <在等誰> --until <ISO 時間>"]);
});

test("開著的題目也會過時：交棒已作廢、寫不完整、放超過三天各一類，接在項目類別之後", () => {
  const s = state([leaf("old", "queued")], {
    events: [askedEvent("fresh"), askedEvent("incomplete"), askedEvent("aged", 5), askedEvent("claim-aaaaaaaaaaaa")],
    questions: [
      freshQuestion("fresh"),
      { id: "incomplete", status: "open", text: "缺欄位的題目", options: [] },
      freshQuestion("aged"),
      freshQuestion("claim-aaaaaaaaaaaa", { text: "這筆交棒一直沒有確認接手，要作廢還是先查接手紀錄？" }),
      freshQuestion("answered", { status: "answered" }),
    ],
  });
  s.claims = [{ id: "aaaaaaaaaaaa-0000", phase: "void" }];
  const found = staleItems(s, NOW);
  assert.deepEqual(found.map((entry) => [entry.id, entry.cls, Boolean(entry.question)]),
    [["old", "queued-long", false], ["claim-aaaaaaaaaaaa", "question-moot", true], ["incomplete", "question-incomplete", true], ["aged", "question-old", true]]);
  const byId = Object.fromEntries(found.map((entry) => [entry.id, entry]));
  assert.match(byId["claim-aaaaaaaaaaaa"].commands[0], /^question withdraw --id claim-aaaaaaaaaaaa --reason '交棒已作廢'$/);
  assert.match(byId.incomplete.commands[0], /缺 --subject、--situation、--if-unanswered/);
  assert.match(byId.aged.commands[0], /^question answer --id aged /);
  assert.equal(byId.aged.ageDays, 5);
});

test("報告之間沒有取代關係的欄位，所以不猜「已有新版」：同線或同資料夾的後來報告都不讓舊的待驗收變過時", () => {
  const s = state([
    { id: "g", kind: "group", title: "等我", status: "queued", order: 0, nextAction: "x", lineId: "L" },
    leaf("old", "review", { parentId: "g", review: { reviewer: "使用者", revisitAt: daysAgo(-3), nextAction: "等驗收", reportId: "r1" } }),
    leaf("later", "review", { parentId: "g", review: { reviewer: "使用者", revisitAt: daysAgo(-3), nextAction: "等驗收", reportId: "r2" } }),
  ], { events: ["old", "later"].map((id) => touch(id, 1)), reports: [
    { id: "r1", itemId: "old", attemptId: "a-old", outcome: "success", evidence: ["/n/lines/x/report-16.md"], acceptance: { status: "pending" } },
    { id: "r2", itemId: "later", attemptId: "a-later", outcome: "success", evidence: ["/n/lines/x/report-22.md"], acceptance: { status: "pending" } },
  ] });
  assert.deepEqual(classes(s), {});
});

test("下一步文字不判斷過時：寫著等、日期、分數都不算", () => {
  const s = state([
    leaf("frac", "queued", { nextAction: "進度 2/3 完成，補 3/4 頁的圖" }),
    leaf("due", "queued", { nextAction: "11/20 前交付" }),
    leaf("after", "queued", { nextAction: "先寫草稿，等夜間批次跑滿之後再驗" }),
    leaf("says", "queued", { nextAction: "等 Morgan reload 後驗" }),
  ], { events: ["frac", "due", "after", "says"].map((id) => touch(id, 1)) });
  assert.deepEqual(classes(s), {});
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
  const s = state([leaf("old", "queued"), leaf("says", "queued", { revisitAt: daysAgo(1) })]);
  const out = renderSweep(s, { dir: "/t", now: NOW });
  assert.match(out, /^過時項目 2 項：回頭日已過 1（最久 60 天） · 排隊太久 1（最久 60 天）\n/);
  assert.match(out, /- \[排隊太久\] 工作 old（old）· 60 天沒動\n    item park --id old --until <ISO 時間>\n    item cancel --id old --reason/);
  assert.doesNotMatch(renderSweep(s, { dir: "/t", now: NOW, cls: "排隊太久" }), /says/);
  assert.equal(renderSweep(s, { dir: "/t", now: NOW, cls: "empty-group" }), "沒有「空大項」的項目。");
  assert.throws(() => renderSweep(s, { dir: "/t", now: NOW, cls: "nope" }), /--class 必須是/);
  assert.equal(renderSweep(state([]), { dir: "/t", now: NOW }), "沒有過時項目。");
});

test("同一成果已結：只看兩邊報告證據引用的 commit、branch、報告路徑；下一步與來源的文字不算；有待決題、在跑、停泊不列", () => {
  const notes = "/Users/x/notes/lines/zoom/report.md";
  const commanderLeaf = (id, status, extra) => leaf(id, status, { completionPolicy: [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "總指揮" }], ...extra });
  const report = (id, itemId, evidence, status = "pending") => ({ id, itemId, attemptId: `a-${itemId}`, outcome: "success", evidence, acceptance: { status } });
  const s = state([
    leaf("done-a", "done"), leaf("done-b", "done"), leaf("done-c", "done"),
    commanderLeaf("same-sha", "doing"),
    leaf("same-report", "review", { review: { reviewer: "使用者", reportId: "r-open" } }),
    commanderLeaf("same-branch", "doing"),
    leaf("follow-up", "queued", { nextAction: "確認 1A2B3C4D 已上線", sourceRef: "commit 1a2b3c4d" }),
    leaf("id-hex", "doing"), leaf("asked", "doing"), leaf("running", "doing"),
  ], {
    reports: [
      report("r-a", "done-a", ["1A2B3C4D"], "accepted"), report("r-b", "done-b", [notes], "accepted"), report("r-c", "done-c", ["branch feat/rail-v2"], "accepted"),
      report("r-sha", "same-sha", ["1a2b3c4d"]), report("r-open", "same-report", ["lines/zoom/report.md"]), report("r-branch", "same-branch", ["branch feat/rail-v2"]),
      report("r-id", "id-hex", ["deadbee1"]), report("r-id2", "done-a", ["deadbee1"], "accepted"),
      report("r-asked", "asked", ["1a2b3c4d"]), report("r-run", "running", ["1a2b3c4d"]),
    ],
    questions: [{ id: "deadbee1-0000", status: "answered", text: "?", options: [] }, freshQuestion("q-asked", { affectedItemIds: ["asked"] })],
    runs: [{ id: "run-1", itemId: "running", status: "running", attemptId: "a-running" }],
    events: ["same-sha", "same-report", "same-branch", "follow-up", "id-hex", "asked", "running"].map((id) => touch(id, 0.1)).concat(askedEvent("q-asked")),
  });
  const found = Object.fromEntries(staleItems(s, NOW).filter((entry) => entry.cls === "same-output").map((entry) => [entry.id, entry]));
  assert.deepEqual(Object.keys(found).sort(), ["same-branch", "same-report", "same-sha"]);
  assert.match(found["same-sha"].detail, /「工作 done-a」（done-a）引用同一個commit：1a2b3c4d/);
  assert.deepEqual(found["same-sha"].commands, ["item close --id same-sha --evidence '1a2b3c4d'", "item cancel --id same-sha --reason '與「工作 done-a」同一成果（1a2b3c4d）'"]);
  assert.match(found["same-report"].detail, /報告：\/Users\/x\/notes\/lines\/zoom\/report\.md/);
  assert.deepEqual(found["same-report"].commands.map((command) => command.split(" ")[1]), ["cancel"], "待驗收或非總指揮驗的項目不給 item close");
  assert.match(found["same-branch"].detail, /branch：feat\/rail-v2/);
  assert.deepEqual(found["same-branch"].commands.map((command) => command.split(" ")[1]), ["cancel"], "branch 不是 item close 收的證據");
  assert.match(renderSweep(s, { now: NOW, dir: "/t", cls: "same-output" }), /^過時項目 3 項：同一成果已結 3/);
});

test("同一成果已結：三個以上已完成小項都引用的 ref 是共用習慣，不算同一成果", () => {
  const s = state([
    ...["d1", "d2", "d3"].map((id) => leaf(id, "done")),
    leaf("open", "doing"),
  ], { events: [touch("open", 0.1)], reports: ["d1", "d2", "d3", "open"].map((id) => ({ id: `r-${id}`, itemId: id, attemptId: `a-${id}`, outcome: "success", evidence: ["branch integ"], acceptance: { status: id === "open" ? "pending" : "accepted" } })) });
  assert.deepEqual(staleItems(s, NOW).filter((entry) => entry.cls === "same-output"), []);
});

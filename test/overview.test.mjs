import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { overviewModel, readEvidence, refreshEvidence, shortName } from "../skills/worktree-console/scripts/overview.mjs";

const now = 10_000_000;
const leaf = (id, status, extra = {}) => ({ id, kind: "leaf", title: id, status, ...extra });
const found = (verdict, word) => ({ verdict, word });
const basis = (item) => [item.status, item.title, item.waitingOn ?? "", item.nextAction ?? ""].join("\n");
const withBasis = (items, words) => Object.fromEntries(items.filter((item) => words[item.id]).map((item) => [item.id, { basis: basis(item), ...words[item.id] }]));
const model = (items, { attention = [], listed, words = {}, at = now } = {}) => overviewModel({ items, attention, listed, evidence: { at, items: withBasis(items, words) }, now });
const ids = (result) => Object.fromEntries(result.sections.map((section) => [section.key, section.rows.map((row) => row.id)]));

test("readEvidence：壞 JSON、at 不是數字、items 不是物件都回 null", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "overview-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(readEvidence(dir), null);
  fs.mkdirSync(path.join(dir, ".console"));
  for (const body of ["{", JSON.stringify({ at: "1", items: {} }), JSON.stringify({ at: 1, items: [] })]) {
    fs.writeFileSync(path.join(dir, ".console", "item-evidence.json"), body);
    assert.equal(readEvidence(dir), null, body);
  }
  fs.writeFileSync(path.join(dir, ".console", "item-evidence.json"), JSON.stringify({ at: 1, items: {} }));
  assert.deepEqual(readEvidence(dir), { at: 1, items: {} });
});

test("shortName：去掉前綴後在分隔符切斷，不足 4 字找下一個切點", () => {
  assert.equal(shortName(" [WEB] Draft: 結帳優惠提示：tooltip 文案 "), "結帳優惠提示");
  assert.equal(shortName("面板：待辦清單，四段"), "面板：待辦清單");
  assert.equal(shortName("修正：匯出"), "修正：匯出");
});

test("四段依序歸類，queued 加 wait 進「在等」、核對得到的排前面，doing 段進行中排前面", () => {
  const result = model(
    [leaf("ready", "queued"), leaf("queued", "queued"), leaf("doing", "doing"), leaf("parked", "parked"), leaf("gated", "queued"), leaf("closed", "done")],
    { attention: [{ key: "question:q1", kind: "question", name: "要回答｜訂單頁" }], words: { ready: found("ready", "!49 已合併"), gated: found("wait", "等 !50") } },
  );
  assert.deepEqual(ids(result), { you: ["question:q1"], ready: ["ready"], doing: ["doing", "queued"], wait: ["gated", "parked"] });
  assert.deepEqual([result.checked, result.total], [2, 5]);
});

test("核對超過 30 分鐘：全部未核對，也不再依核對結果分段", () => {
  const result = model([leaf("a", "queued")], { words: { a: found("ready", "!49 已合併") }, at: now - 30 * 60_000 - 1 });
  assert.equal(result.stale, true);
  assert.equal(result.checked, 0);
  assert.deepEqual(ids(result).doing, ["a"]);
  assert.equal(result.sections[2].rows[0].word, "");
});

test("跟目標分支衝突的 MR 排在「可以動了」最前面、不計入核對數；衝突那次查詢過期或欄位壞掉就不列", () => {
  const conflicts = [{ iid: 52, title: "Draft: [ACME-12] [FE] 商品圖片與說明上傳", target: "dev" }, { iid: "x" }, null];
  const build = (at, value) => overviewModel({ items: [], attention: [], evidence: { at: now, items: {}, conflicts: value, conflictsAt: at }, now });
  const result = build(now, conflicts);
  assert.deepEqual(result.sections[1].rows.map(({ id, name, word, detail }) => ({ id, name, word, detail })), [{ id: "conflict:52", name: "商品圖片與說明上傳", word: "!52 要 rebase", detail: "跟新的 dev 衝突" }]);
  assert.equal(result.total, 0);
  for (const other of [build(now - 30 * 60_000 - 1, conflicts), build(now, undefined), build(now, "壞掉")]) assert.deepEqual(other.sections[1].rows, []);
});

test("等同一件事的項目合成一列：名稱寫在等什麼，成員是各自的標題，不用大項名稱", () => {
  const result = model([
    { id: "g", kind: "group", title: "結帳優惠提示：第二輪" },
    leaf("a", "waiting", { parentId: "g", title: "清單排序", waitingOn: "後端補欄位（1234）" }),
    leaf("b", "parked", { title: "匯出按鈕", waitingOn: "後端補欄位（1234）" }),
    leaf("c", "waiting", { parentId: "g", title: "另一件", waitingOn: "後端部署" }),
  ]);
  assert.deepEqual(result.sections[3].rows.map(({ id, name, word, full, members }) => ({ id, name, word, full, members })), [
    { id: "a", name: "後端補欄位（1234）", word: "2 項", full: "後端補欄位（1234）", members: ["清單排序", "匯出按鈕"] },
    { id: "c", name: "另一件", word: "", full: "另一件", members: undefined },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /結帳優惠提示/);
});

test("同一大項、下一步相同的項目合成一列，用第一項的標題；別的大項不合", () => {
  const child = (id, parentId) => leaf(id, "queued", { parentId, title: `${id} 的標題`, nextAction: "開工" });
  const { rows } = model([child("a", "g"), child("b", "g"), child("c", "h")]).sections[2];
  assert.deepEqual(rows.map((row) => [row.name, row.word, row.members]), [["a 的標題 等", "2 項", ["a 的標題", "b 的標題"]], ["c 的標題", "", undefined]]);
});

test("CI 過不寫字，CI 失敗留著，而且不會被合進別列", () => {
  const items = ["過", "敗", "無"].map((id) => leaf(id, "doing", { waitingOn: "測試結果" }));
  const { rows } = model(items, { words: { 過: found("doing", "!50 CI 過"), 敗: found("doing", "!51 CI 失敗") } }).sections[2];
  assert.deepEqual(rows.map((row) => [row.id, row.word]), [["過", "2 項"], ["敗", "!51 CI 失敗"]]);
});

test("問題底下收著等它的項目：右邊寫幾項，成員照順序列出", () => {
  const [row] = model([], { attention: [{ key: "question:q", kind: "question", wholeTitle: true, name: "要選｜可以繼續開工嗎？｜建議 開工", members: ["第一件", "第二件"] }] }).sections[0].rows;
  const [topic] = model([], { attention: [{ key: "question:t", kind: "question", asks: "舊訂單，要刪哪幾筆？", name: "要選｜測試站的舊訂單：舊訂單，要刪哪幾筆？" }] }).sections[0].rows;
  assert.deepEqual([topic.name, topic.full], ["舊訂單，要刪哪幾筆？", "測試站的舊訂單：舊訂單，要刪哪幾筆？"], "標題只是主題時，列上寫題目");
  assert.deepEqual([row.name, row.word, row.detail, row.members], ["可以繼續開工嗎？", "2 項", "建議 開工｜等這題的 2 項", ["第一件", "第二件"]]);
});

test("已列在「要你出手」的項目不重複列，沒列到的待驗收項目留在「我這邊推進」", () => {
  const result = model(
    [leaf("mine", "review", { review: { reviewer: "總指揮" } }), leaf("listed", "review"), leaf("orphan", "review", { review: { reviewer: "使用者" } }), leaf("seen", "waiting")],
    { attention: [{ key: "glance:seen", kind: "glance", name: "要看一眼｜圖片管理頁：上傳｜分頁在等你" }], listed: new Set(["listed", "seen"]) },
  );
  assert.deepEqual(ids(result), { you: ["glance:seen"], ready: [], doing: ["mine", "orphan"], wait: [] });
  assert.deepEqual([result.sections[0].rows[0].name, result.sections[0].rows[0].word], ["圖片管理頁：上傳", ""]);
});

test("還沒開始的排在後面並計入 lead 之外，在等的先列核對得到的", () => {
  const result = model([leaf("later", "queued"), leaf("mr", "queued"), leaf("now", "doing"), leaf("unknown", "parked"), leaf("known", "blocked")],
    { words: { mr: found("doing", "!58 CI 過"), known: found("wait", "等 !52 未合併") } });
  assert.deepEqual(ids(result).doing, ["now", "mr", "later"]);
  assert.equal(result.sections[2].lead, 2);
  assert.deepEqual(ids(result).wait, ["known", "unknown"]);
});

test("要看一眼的同一對象合成一列並列出每一項；問題與驗收各自一列", () => {
  const ask = (kind, id, name) => ({ key: `${kind}:${id}`, kind, name });
  const { rows } = model([], { attention: [
    ask("question", "a", "要選｜結帳流程：要不要先上線？｜建議 上"), ask("question", "b", "要選｜結帳流程：舊資料要不要清掉？｜建議 不清"),
    ask("accept", "c", "要驗收｜圖片管理頁：上傳"), ask("accept", "d", "要驗收｜圖片管理頁：下載"),
    ask("glance", "e", "要看一眼｜設定頁原型｜選單"), ask("glance", "f", "要看一眼｜設定頁原型｜授權"),
  ] }).sections[0];
  assert.deepEqual(rows.map((row) => row.name), ["結帳流程：要不要先上線？", "結帳流程：舊資料要不要清掉？", "圖片管理頁：上傳", "圖片管理頁：下載", "設定頁原型"]);
  assert.equal(rows[1].full, "結帳流程：舊資料要不要清掉？");
  assert.deepEqual([rows[4].word, rows[4].members, rows[4].detail], ["2 項", ["設定頁原型", "設定頁原型"], "選單；授權"]);
});

test("核對後項目改了狀態或條件：不沿用舊結果", () => {
  const words = { a: { ...found("ready", "!49 已合併"), basis: "blocked\na\n!49\n" } };
  assert.deepEqual(ids(model([leaf("a", "blocked", { waitingOn: "!49" })], { words })).ready, ["a"]);
  const started = model([leaf("a", "doing", { waitingOn: "!49" })], { words });
  assert.deepEqual([ids(started).ready, started.sections[2].rows[0].word], [[], ""]);
  assert.deepEqual(ids(model([leaf("a", "blocked", { waitingOn: "後端部署" })], { words })).wait, ["a"]);
});

test("面板開著時的核對：舊了才在背景跑、3 分鐘內不重試，沒啟用或沒工具都不跑", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "overview-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tool = path.join(dir, "tool.mjs");
  const out = path.join(dir, "ran");
  fs.writeFileSync(tool, `#!${process.execPath}\nimport fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(out)}, process.argv.slice(2).join(" "));\n`, { mode: 0o755 });
  const env = { ...process.env, WORKTREE_CONSOLE_EVIDENCE_TOOL: tool };
  const at = Date.now();
  assert.equal(refreshEvidence(dir, { now: at, env }), false, "沒啟用的任務");
  fs.mkdirSync(path.join(dir, ".console"));
  const write = (age) => fs.writeFileSync(path.join(dir, ".console", "item-evidence.json"), JSON.stringify({ at: at - age * 60_000, items: {} }));
  write(9);
  assert.equal(refreshEvidence(dir, { now: at, env }), false, "還新");
  write(11);
  assert.equal(refreshEvidence(dir, { now: at, env: { ...env, WORKTREE_CONSOLE_EVIDENCE_TOOL: "" } }), false, "關掉");
  assert.equal(refreshEvidence(dir, { now: at, env }), true);
  assert.equal(refreshEvidence(dir, { now: at + 60_000, env }), false, "剛試過");
  for (let i = 0; i < 100 && !fs.existsSync(out); i += 1) await new Promise((done) => setTimeout(done, 50));
  assert.equal(fs.readFileSync(out, "utf8"), `evidence --task ${dir}`);
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const unset = { ...process.env, RELAY_ROOST_HOME: home };
  delete unset.WORKTREE_CONSOLE_EVIDENCE_TOOL;
  assert.equal(refreshEvidence(dir, { now: at + 10 * 60_000, env: unset }), false, "沒有設定就沒有預設工具");
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ evidenceTool: tool }));
  assert.equal(refreshEvidence(dir, { now: at + 10 * 60_000, env: unset }), true, "config.json 的 evidenceTool");
});

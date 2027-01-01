// A made-up busy commander ledger: 15 open questions and work in every state. FACTS is what the commander must still find
// in `task handoff-doc` after a compaction (a SessionStart hook may print it capped at 9,500 characters).
export const NOW = Date.parse("2026-12-20T02:00:00Z");
const at = (hours) => new Date(NOW + hours * 3_600_000).toISOString();
const leaf = (id, parentId, title, status, extra = {}) => ({ id, kind: "leaf", parentId, title, status, order: 0, nextAction: "照完成條件做", ...extra });
const TOPICS = ["首頁橫幅", "搜尋排序", "購物車提示", "結帳欄位", "訂單匯出", "會員等級", "通知時段", "圖片壓縮", "語系切換", "庫存警示", "退貨流程", "報表週期", "登入方式", "頁尾連結", "客服入口"];
export const STATE = {
  taskId: "task-busy", title: "網站改版", revision: 310,
  lines: [{ id: "line-shop", label: "商店改版", worktree: "/wt/shop" }, { id: "line-mail", label: "通知信", worktree: "/wt/mail" }],
  items: [
    { id: "g-shop", kind: "group", title: "商店頁", status: "doing", order: 0, nextAction: "依小項" },
    { id: "g-mail", kind: "group", title: "通知信", status: "doing", order: 1, nextAction: "依小項" },
    leaf("item-own-notes", "g-shop", "整理改版說明", "doing", { nextAction: "補上結帳段" }),
    leaf("item-run-cart", "g-shop", "購物車新版", "doing", { lineId: "line-shop" }),
    leaf("item-run-mail", "g-mail", "通知信模板", "doing", { lineId: "line-mail" }),
    leaf("item-blocked-api", "g-shop", "訂單匯出欄位", "blocked", { waitingOn: "後端補匯出欄位", nextAction: "接新欄位" }),
    leaf("item-wait-copy", "g-mail", "通知信文案", "waiting", { waitingOnFull: "行銷給定稿文案", nextAction: "換上文案" }),
    leaf("item-wait-owner", "g-shop", "首頁配色", "waiting", { waitingOnFull: "等 使用者 選配色" }),
    leaf("item-review-owner", "g-shop", "搜尋頁新版", "review", { review: { reviewer: "使用者", reportId: "rep-1", requestedAt: at(-5) } }),
    leaf("item-review-own", "g-mail", "寄信紀錄頁", "review", { review: { reviewer: "commander", reportId: "rep-2", requestedAt: at(-2) } }),
    leaf("item-queued-owner", "g-shop", "頁尾連結改版", "queued", { order: 5, nextActionFull: "等 使用者 說繼續再做" }),
    leaf("item-overdue", "g-mail", "退訂連結檢查", "queued", { order: 6, dueAt: at(-30) }),
    ...["商品卡片間距", "篩選記憶", "空清單說明"].map((title, i) => leaf(`item-queued-${i}`, "g-shop", title, "queued", { order: 10 + i })),
  ],
  questions: TOPICS.map((topic, i) => ({
    id: `question-${String(i + 1).padStart(2, "0")}`, status: "open", subject: `${topic}要改成哪一種？`, text: `${topic}要照新版做還是維持現在的樣子？`,
    situation: `${topic}現在是舊版，新版已經畫好`, options: [`${topic}用新版`, `${topic}維持舊版`], consequences: ["這週一起上線", "之後再排"],
    recommendation: `${topic}用新版`, ifUnanswered: "先照建議做，保留切回的開關", affectedItemIds: ["item-own-notes"],
  })),
  runs: [
    { id: "run-cart", itemId: "item-run-cart", status: "running", startedAt: at(-3), executor: { host: "herdr", id: "商店改版" }, hostIds: {} },
    { id: "run-mail", itemId: "item-run-mail", status: "running", startedAt: at(-1), executor: { host: "dispatch", id: "implement" }, resultFile: "/tmp/fictional/mail-result.md" },
  ],
  reports: [{ id: "rep-1", itemId: "item-review-owner", summary: "新版可搜尋", evidence: ["lines/shop/report-1.md"] }, { id: "rep-2", itemId: "item-review-own", summary: "紀錄可查", evidence: ["lines/mail/report-1.md"] }],
  authorizations: [
    { id: "auth-push", text: "可以推測試站分支，不含合併", scope: "push-test", status: "active", expiresAt: at(20) },
    { id: "auth-shots", text: "可以刪自己產生的截圖", scope: "task", status: "active" },
    { id: "auth-old", text: "昨天那次上線", status: "used" },
  ],
  decisions: [], claims: [], events: [],
};
export const POLICY = `# 規則
## 常設不做（一直有效）
- 不推正式站
- 不改付款設定
## 每次都要本人點頭
- 寄信給客戶
## 紀錄
- 決策寫進帳本
`;
export const FACTS = [
  ...STATE.questions.flatMap((question) => [question.subject, question.id]),
  "不推正式站", "不改付款設定", "寄信給客戶",
  "run-cart", "run-mail", "/tmp/fictional/mail-result.md",
  "item-own-notes", "補上結帳段", "item-blocked-api", "後端補匯出欄位", "item-wait-copy", "行銷給定稿文案", "item-wait-owner", "選配色",
  "item-review-owner", "使用者 驗收", "item-review-own", "item-queued-owner", "item-overdue",
  "可以推測試站分支，不含合併", "push-test", "auth-push", "可以刪自己產生的截圖",
];

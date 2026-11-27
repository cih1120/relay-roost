// A small task covering every section of the 「狀況」 view; times are relative to NOW.
export const NOW = Date.parse("2026-11-27T12:00:00Z");
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();
const leaf = (id, title, status, extra = {}) => ({ id, kind: "leaf", parentId: "g1", title, status, order: 0, nextAction: "做", ...extra });
export const STATE = {
  title: "面板測試任務", revision: 42,
  lines: [{ id: "line-panel-0001", label: "panel-1127", worktree: "/wt/panel" }],
  items: [
    { id: "g1", kind: "group", title: "面板改善", status: "doing", order: 0, nextAction: "依小項" },
    leaf("review-owner-1", "開下一任按鈕", "review", { lineId: "line-panel-0001", nextActionFull: "等 Morgan 在面板按一次看新分頁", review: { reviewer: "Morgan", reportId: "rep-00000001", requestedAt: ago(26) } }),
    leaf("waiting-her-01", "帳號權限確認", "waiting", { waitingOnFull: "等 Morgan 登入後台 看狀態" }),
    leaf("running-item-1", "滾動交接", "doing", { lineId: "line-panel-0001", nextActionFull: "等 worker 交報告" }),
    leaf("self-doing-001", "整理決策筆記", "doing", { nextAction: "寫 11-27 段" }),
    leaf("review-cmdr-01", "清理擴充", "review", { review: { reviewer: "commander", reportId: "rep-00000002", requestedAt: ago(3) } }),
    leaf("blocked-item-1", "舊票改名", "blocked", { waitingOn: "等公司 Linear 權限", revisitAt: ago(48) }),
    ...Array.from({ length: 6 }, (_, i) => leaf(`queued-item-${i}`, `排隊第 ${i + 1} 項`, "queued", { order: i + 1, nextAction: `排第 ${i + 1}` })),
    leaf("done-item-0001", "已完成的", "done"),
  ],
  questions: [
    { id: "q-claim-000001", status: "open", text: "未確認的交棒：作廢還是先查？", options: ["作廢", "先查接手紀錄"], recommendation: "作廢" },
    { id: "q-answered-001", status: "answered", text: "舊題", options: [] },
  ],
  runs: [{ id: "run-00000001", itemId: "running-item-1", status: "running", startedAt: ago(1.5), executor: { host: "herdr", id: "panel-1127" }, hostIds: { pane: "w1:commander" } }],
  reports: [
    { id: "rep-00000001", itemId: "review-owner-1", summaryFull: "按鈕在 80 欄顯示，窄版收起", evidence: ["lines/panel-1127/report.md"], ack: true },
    { id: "rep-00000002", itemId: "review-cmdr-01", summary: "D1 D2 D5", evidence: ["/abs/clean/report.md"] },
  ],
  claims: [
    { id: "c1", role: "commander", generation: 3, phase: "void" },
    { id: "c2", role: "commander", generation: 4, phase: "unknown" },
  ],
};

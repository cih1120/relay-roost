import { generateCoreViews, renderTaskGraph, taskStateView } from "./task-core-generated.mjs";
import { runAlerts } from "./task-runs.mjs";
import { TODO_GLYPHS, STAR } from "./fork-glyphs.mjs";
const line = (value) => String(value).replace(/[\r\n]/g, " ");
export function forkTaskStateView(state) {
  return { ...taskStateView(state), runAlerts: runAlerts(state) };
}
// The console draws every canonical task this way; core tasks have no runs, so they get the glyphs without an alert block.
export function renderForkTaskGraph(state, options) {
  const alerts = state.runs ? runAlerts(state) : [];
  const prefix = alerts.length ? "執行異常\n" + alerts.map((run) => `! ${line(run.id)} ${line(run.title)}：${run.status === "interrupted" ? "執行中斷" : "執行狀態未確認"}；下一步：${line(run.nextAction)}`).join("\n") + "\n\n" : "";
  return prefix + renderTaskGraph(state, { ...options, glyphs: TODO_GLYPHS, star: STAR });
}
export function generateTaskViews(root, state, fault = () => {}) {
  const alerts = runAlerts(state);
  const boardPrefix = alerts.length ? "## 執行異常\n\n" + alerts.map((run) => `- ! ${line(run.title)}：${run.status === "interrupted" ? "執行中斷" : "執行狀態未確認"}；下一步：${line(run.nextAction)}`).join("\n") + "\n\n" : "";
  const pending = "# 待 Morgan 回答\n\n" + state.questions.filter((question) => question.status === "open").map((question) => `- ${line(question.text)}（${line(question.id)}）\n  建議：${line(question.recommendation)}`).join("\n") + "\n";
  const decisions = "# 決策\n\n" + state.decisions.map((decision) => `- ${line(decision.text)} — ${decision.decidedAt}；來源 ${line(decision.sourceRef)}`).join("\n") + "\n";
  return generateCoreViews(root, state, fault, { boardPrefix, extraFiles: [["pending-hannah.md", pending], ["decisions.md", decisions]] });
}

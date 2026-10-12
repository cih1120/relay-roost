import fs from "node:fs";
import path from "node:path";
import { taskPath } from "./task-store.mjs";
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
const PROTECTED_VIEW_NAMES = new Set(["task-state.json", "readme.md", "policy.md"]);
const PROTECTED_VIEW_DIRS = [".console", "runs", "lines", "history"];
// Names come from .console/config.json; a bad one is reported and that view is skipped, never redirected onto something else.
function viewSettings(root, state, errors) {
  let config = {};
  try { const file = taskPath(root, ".console/config.json"); if (fs.existsSync(file)) config = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* the core generator already reports an unreadable config */ }
  const board = typeof config.boardPath === "string" ? config.boardPath : "board.md";
  const evidence = new Set(state.reports.flatMap((report) => report.evidence).map((ref) => path.normalize(ref).toLowerCase()));
  const taken = new Set([board.toLowerCase()]);
  const pick = (key, fallback) => {
    const name = config[key] ?? fallback;
    const lower = typeof name === "string" ? name.toLowerCase() : "";
    let problem = null;
    if (typeof name !== "string" || !name.trim()) problem = "必須是任務內相對路徑";
    else if (PROTECTED_VIEW_NAMES.has(lower) || PROTECTED_VIEW_DIRS.some((dir) => lower === dir || lower.startsWith(`${dir}/`))) problem = "不可覆寫正本或保護檔案";
    else if (taken.has(lower)) problem = "與看板或另一個生成檔同名";
    else if (evidence.has(path.normalize(name).toLowerCase())) problem = "不可覆寫證據檔";
    else { try { taskPath(root, name); } catch (error) { problem = error.message; } }
    if (problem) { errors.push(`${key}：${problem}`); return null; }
    taken.add(lower);
    return name;
  };
  const title = (key, fallback) => (typeof config[key] === "string" && config[key].trim() ? line(config[key]) : fallback);
  return { pendingPath: pick("pendingPath", "pending-hannah.md"), decisionsPath: pick("decisionsPath", "decisions.md"), pendingTitle: title("pendingTitle", "待 Morgan 回答"), decisionsTitle: title("decisionsTitle", "決策") };
}
export const decisionsInForce = (state) => {
  const superseded = new Set(state.decisions.flatMap((decision) => decision.supersedes));
  return { current: state.decisions.filter((decision) => !superseded.has(decision.id)), supersededCount: superseded.size };
};
export function generateTaskViews(root, state, fault = () => {}) {
  const errors = [];
  const alerts = runAlerts(state);
  const boardPrefix = alerts.length ? "## 執行異常\n\n" + alerts.map((run) => `- ! ${line(run.title)}：${run.status === "interrupted" ? "執行中斷" : "執行狀態未確認"}；下一步：${line(run.nextAction)}`).join("\n") + "\n\n" : "";
  const settings = viewSettings(root, state, errors);
  const pending = `# ${settings.pendingTitle}\n\n` + state.questions.filter((question) => question.status === "open").map((question) => `- ${line(question.text)}（${line(question.id)}）`
    + (question.options.length ? `\n  選項：${question.options.map(line).join(" / ")}` : "") + (question.recommendation ? `\n  建議：${line(question.recommendation)}` : "")).join("\n") + "\n";
  const { current, supersededCount } = decisionsInForce(state);
  const decisions = `# ${settings.decisionsTitle}\n\n` + current.map((decision) => `- ${line(decision.text)} — ${decision.decidedAt}；來源 ${line(decision.sourceRef)}`).join("\n") + "\n"
    + (supersededCount ? `\n另有 ${supersededCount} 項已被取代（正本保留）。\n` : "");
  const extraFiles = [[settings.pendingPath, pending], [settings.decisionsPath, decisions]].filter(([name]) => name);
  return [...errors, ...generateCoreViews(root, state, fault, { boardPrefix, extraFiles })];
}

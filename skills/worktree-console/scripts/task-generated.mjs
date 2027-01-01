import fs from "node:fs";
import path from "node:path";
import { taskPath } from "./task-store.mjs";
import { generateCoreViews, renderTaskGraph, taskStateView } from "./task-core-generated.mjs";
import { lineRows } from "./task-fork-lines.mjs";
import { runAlerts } from "./task-runs.mjs";
import { TODO_GLYPHS, STAR } from "./fork-glyphs.mjs";
import { ownerName, PENDING_FILE, LEGACY_PENDING_FILE } from "./owner-name.mjs";
import { questionCard } from "./question-card.mjs";
const line = (value) => String(value).replace(/[\r\n]/g, " ");
export function forkTaskStateView(state) {
  return { ...taskStateView(state), runAlerts: runAlerts(state) };
}
// The console draws every canonical task this way; core tasks have no runs, so they get the glyphs without an alert block.
export function renderForkTaskGraph(state, options) {
  const alerts = state.runs ? runAlerts(state) : [];
  const prefix = alerts.length ? "執行異常\n" + alerts.map((run) => `! ${line(run.id)} ${line(run.title)}：${run.status === "interrupted" ? "執行中斷" : "外派查不到"}；下一步：${line(run.nextAction)}`).join("\n") + "\n\n" : "";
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
  // A task that already has the legacy pending file keeps writing it rather than growing a second file.
  const legacyOnly = fs.existsSync(path.join(root, LEGACY_PENDING_FILE)) && !fs.existsSync(path.join(root, PENDING_FILE));
  return { pendingPath: pick("pendingPath", legacyOnly ? LEGACY_PENDING_FILE : PENDING_FILE), decisionsPath: pick("decisionsPath", "decisions.md"), pendingTitle: title("pendingTitle", `待 ${ownerName()} 回答`), decisionsTitle: title("decisionsTitle", "決策") };
}
export const decisionsInForce = (state) => {
  const superseded = new Set(state.decisions.flatMap((decision) => decision.supersedes));
  return { current: state.decisions.filter((decision) => !superseded.has(decision.id)), supersededCount: superseded.size };
};
const dayIn = (state, iso) => new Intl.DateTimeFormat("sv-SE", { timeZone: state.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
function linesSection(state) {
  const rows = lineRows(state);
  const closed = state.lines.filter((entry) => entry.status === "closed").length;
  if (!rows.length && !closed) return "";
  return "## 工作線\n\n" + rows.map((row) => `- ${line(row.label)}${row.worktree ? `｜${line(row.worktree)}` : ""}｜${row.done}/${row.total}${row.nextAction ? `｜下一步：${line(row.nextAction)}` : ""}`).join("\n")
    + (closed ? `${rows.length ? "\n" : ""}另有 ${closed} 條已關閉。` : "") + "\n\n";
}
function authorizationsSection(state) {
  if (!state.authorizations.length) return "";
  const status = (auth) => auth.status ?? "active";
  const active = state.authorizations.filter((auth) => status(auth) === "active");
  const used = state.authorizations.filter((auth) => status(auth) === "used").length;
  const revoked = state.authorizations.filter((auth) => status(auth) === "revoked").length;
  return "\n## 有效授權\n\n" + active.map((auth) => `- ${line(auth.text)} — 來源 ${line(auth.sourceRef)}；${auth.expiresAt ? `到期 ${dayIn(state, auth.expiresAt)}` : "無期限"}`).join("\n") + (active.length ? "\n" : "")
    + (used || revoked ? `\n另有 ${used} 項已使用、${revoked} 項已撤銷。\n` : "");
}
export function generateTaskViews(root, state, fault = () => {}) {
  const errors = [];
  const alerts = runAlerts(state);
  const boardPrefix = linesSection(state) + (alerts.length ? "## 執行異常\n\n" + alerts.map((run) => `- ! ${line(run.title)}：${run.status === "interrupted" ? "執行中斷" : "外派查不到"}；下一步：${line(run.nextAction)}`).join("\n") + "\n\n" : "");
  const settings = viewSettings(root, state, errors);
  // The same card 「狀況」 and the panel print; ids stay in task-state.json for the commander.
  const pending = `# ${settings.pendingTitle}\n\n` + state.questions.filter((question) => question.status === "open").map((question) => {
    const [head, ...rest] = questionCard(question).map(line);
    return [`- ${head}`, ...rest.map((row) => `  ${row}`)].join("\n");
  }).join("\n") + "\n";
  const { current, supersededCount } = decisionsInForce(state);
  const decisions = `# ${settings.decisionsTitle}\n\n` + current.map((decision) => `- ${line(decision.text)} — ${dayIn(state, decision.decidedAt)}；來源 ${line(decision.sourceRef)}`).join("\n") + "\n"
    + (supersededCount ? `\n另有 ${supersededCount} 項已被取代（正本保留）。\n` : "") + authorizationsSection(state);
  const extraFiles = [[settings.pendingPath, pending], [settings.decisionsPath, decisions]].filter(([name]) => name);
  return [...errors, ...generateCoreViews(root, state, fault, { boardPrefix, extraFiles })];
}

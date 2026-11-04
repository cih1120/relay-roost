import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readTask, fail } from "./task-store.mjs";
import { validateTaskState } from "./task-schema.mjs";
import { renderDigest } from "./task-digest.mjs";
import { isRemoteEvidence } from "./task-completion.mjs";
import { scopePaths, taskIdentity } from "./commander-scope.mjs";

const real = (file) => fs.realpathSync(file);
const optionalText = (file) => {
  try { return fs.readFileSync(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return ""; throw error; }
};
function notesRoot(value) {
  if (!value || !fs.statSync(value).isDirectory()) fail("INVALID_NOTES", "請指定可讀取的筆記資料夾 --notes");
  return real(value);
}
const header = (state) => `taskId=${state.taskId} revision=${state.revision} generatedAt=${state.updatedAt}`;

export function reconcileNotes(root, state, notes, env = process.env) {
  const findings = [];
  const notices = [];
  const add = (kind, message, ref) => findings.push({ kind, message, ref });
  for (const run of state.runs ?? []) {
    if (["running", "unknown", "interrupted"].includes(run.status) && ["result.json", "submission.json"].some((name) => fs.existsSync(path.join(root, "runs", run.id, name)))) {
      add("pending-result", `run ${run.id} 有待補收結果，下一次 task read 會收`, run.id);
    }
  }
  const filed = new Set();
  for (const report of state.reports ?? []) {
    for (const ref of report.evidence ?? []) {
      // `git:<sha>` names a commit (git-merged squash evidence), not a file.
      if (isRemoteEvidence(ref) || /^git:[0-9a-f]{7,40}$/.test(ref)) continue;
      const file = path.resolve(root, ref);
      try { filed.add(real(file)); }
      catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
        if (!report.history) add("missing-evidence", `報告 ${report.id} 的證據不存在：${ref}`, `${report.id}:${ref}`);
      }
    }
  }
  const linesDir = path.join(notes, "lines");
  if (fs.existsSync(linesDir)) {
    for (const line of fs.readdirSync(linesDir).sort()) {
      const dir = path.join(linesDir, line);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const name of fs.readdirSync(dir).sort()) {
        const file = path.join(dir, name);
        if (/^report.*\.md$/.test(name) && fs.statSync(file).isFile() && !filed.has(real(file))) add("unfiled-report", "筆記有回報、面板沒有對應報告", file);
      }
    }
  }
  const decisionFile = path.join(notes, "decision-notes.md");
  optionalText(decisionFile).split(/\r?\n/).forEach((line, index) => {
    if (!/已收|收了|已驗收|驗收通過|accept(?:ed)?/i.test(line)) return;
    const pending = [...(state.reports ?? []).filter((report) => report.acceptance?.status === "pending"), ...(state.items ?? []).filter((item) => item.status === "review")];
    for (const entry of pending) {
      if (line.includes(entry.id.slice(0, 8))) add("notes-say-accepted", "筆記寫已收，面板仍待驗收", `${decisionFile}:${index + 1}:${entry.id}`);
    }
  });
  const commander = optionalText(path.join(notes, "README.md")).split(/\r?\n/)[1]?.match(/^現任總指揮 session：[ \t]*([^\s…（(]+)/)?.[1];
  const registry = scopePaths(env).registry;
  let entries;
  try { entries = fs.readdirSync(registry).filter((name) => name.endsWith(".json")).sort(); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    notices.push("總指揮登記資料夾不存在，未核對 README session");
  }
  if (commander && entries) {
    const known = entries.some((name) => {
      let entry;
      try { entry = JSON.parse(fs.readFileSync(path.join(registry, name), "utf8")); }
      catch (error) { if (error instanceof SyntaxError) return false; throw error; }
      if (typeof entry.task !== "string" || entry.session_id !== commander) return false;
      try { return real(entry.task) === real(root) || real(taskIdentity(entry.task, env)) === real(root); }
      catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return false; throw error; }
    });
    if (!known) add("readme-commander", "README 的現任總指揮 session 不在此任務登記中", `${path.join(notes, "README.md")}:2:${commander}`);
  }
  return { findings, notes: notices };
}
const findingText = (finding) => `- ${finding.message}（${finding.ref}）`;
const ORPHAN_TMP_MS = 10 * 60_000;

export const RECONCILE_COMMANDS = Object.freeze({
  snapshot({ root, values }) {
    const state = readTask(root, validateTaskState);
    console.log(values.json ? JSON.stringify({ taskId: state.taskId, revision: state.revision, updatedAt: state.updatedAt, state }) : values.header ? header(state) : `${header(state)}\n${renderDigest(state, { dir: root })}`);
    return 0;
  },
  reconcile({ root, values }) {
    const state = readTask(root, validateTaskState);
    const result = reconcileNotes(root, state, notesRoot(values.notes));
    console.log(values.json ? JSON.stringify({ ok: true, taskId: state.taskId, revision: state.revision, ...result }) : [`對帳 rev ${state.revision}：${result.findings.length} 項差異`, ...result.findings.map(findingText), ...result.notes].join("\n"));
    return 0;
  },
  "notes-sync"({ root, values }) {
    const state = readTask(root, validateTaskState);
    const notes = notesRoot(values.notes);
    const file = path.join(notes, "panel-status.md");
    const relative = path.relative(real(root), notes);
    if (relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) fail("INVALID_NOTES", "筆記資料夾不可位於任務正本資料夾內");
    const old = optionalText(file);
    if (fs.existsSync(file) && !old.split(/\r?\n/)[0].startsWith("<!-- GENERATED")) fail("HANDWRITTEN_NOTES", "panel-status.md 不是產生的檔案，拒絕覆寫");
    const result = reconcileNotes(root, state, notes);
    const rows = [`<!-- GENERATED / ${state.taskId} / rev ${state.revision} / ${state.updatedAt} — task notes-sync 產生，勿手改 -->`, `# 面板現況（rev ${state.revision}）`, "", renderDigest(state, { dir: root, now: Date.parse(state.updatedAt) }), "", "## 待回答（全文）"];
    for (const question of (state.questions ?? []).filter((q) => q.status === "open")) {
      rows.push(`### ${question.id}`, question.textFull ?? question.text);
      for (const option of question.optionsFull ?? question.options ?? []) rows.push(`- ${option}`);
      if (question.recommendation) rows.push(`建議：${question.recommendation}`);
    }
    rows.push("", "## 對帳差異", ...(result.findings.length ? result.findings.map(findingText) : ["無"]), ...result.notes, "");
    const content = rows.join("\n");
    const changed = old !== content;
    if (changed) {
      // A run killed between write and rename leaves its temp file behind; a live run holds its own for milliseconds, so only old ones are cleared.
      for (const name of fs.readdirSync(notes)) {
        if (!/^\.panel-status-.*\.tmp$/.test(name)) continue;
        const orphan = path.join(notes, name);
        try { if (Date.now() - fs.statSync(orphan).mtimeMs > ORPHAN_TMP_MS) fs.rmSync(orphan, { force: true }); } catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      const tmp = path.join(notes, `.panel-status-${randomUUID()}.tmp`);
      try { fs.writeFileSync(tmp, content, { flag: "wx" }); fs.renameSync(tmp, file); }
      finally { fs.rmSync(tmp, { force: true }); }
    }
    console.log(JSON.stringify({ ok: true, path: file, revision: state.revision, changed }));
    return 0;
  },
});

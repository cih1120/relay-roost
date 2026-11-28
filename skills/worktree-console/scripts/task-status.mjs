import { readTask } from "./task-store.mjs";
import { readCommanderScope, taskIdentity } from "./commander-scope.mjs";
import { expandCodes, nameTableFor } from "./task-names.mjs";
import { handoffFolder } from "../../../hooks/handoff-rolling.mjs";
import { ownerName, waitsOnOwnerPattern } from "./owner-name.mjs";

// The 「狀況」 view the owner reads without scrolling back: one fixed template, printed by the tool, pasted as is, under a
// heading of the same shape every time so the owner can spot it in a long conversation.
// Sections never change order; 等你 is never cut; every row names the thing first and its id last in （）.
const QUEUE_SHOWN = 5;
// The same rule the board uses (owner-name.mjs), read per field, plus a row that says 等你.
const waitsOnOwner = (name) => { const owner = waitsOnOwnerPattern(name); return (...texts) => texts.some((text) => typeof text === "string" && (owner.test(text) || /等\s*你/.test(text))); };
const CLOSED = new Set(["done", "cancelled"]);
const short = (id) => String(id).slice(0, 8);
const pad = (n) => String(n).padStart(2, "0");

function age(stamp, now) {
  const then = Date.parse(stamp);
  if (!Number.isFinite(then)) return "";
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  return minutes < 60 ? `${minutes} 分` : minutes < 2880 ? `${Math.floor(minutes / 60)} 小時` : `${Math.floor(minutes / 1440)} 天`;
}
// The machine's own zone: the view is read on the owner's clock.
function clock(now) {
  const local = new Date(now);
  return `${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`;
}
export function obsidianLink(file, notes) {
  const full = file.startsWith("/") ? file : `${notes.replace(/\/$/, "")}/${file}`;
  return `[${full.split("/").slice(-2).join("/")}](obsidian://open?path=${encodeURIComponent(full)})`;
}

function context(state, { notes, now, names }) {
  const items = new Map(state.items.map((item) => [item.id, item]));
  const lines = new Map((state.lines ?? []).map((line) => [line.id, line]));
  const reports = new Map((state.reports ?? []).map((report) => [report.id, report]));
  const say = (text) => expandCodes(text ?? "", names);
  const next = (item) => say(item.nextActionFull ?? item.nextAction ?? "");
  const title = (item) => say(item.titleFull ?? item.title);
  const lineName = (line) => line.labelFull ?? line.label;
  const where = (item) => lines.has(item.lineId) ? lineName(lines.get(item.lineId)) : items.get(item.parentId) ? title(items.get(item.parentId)) : "";
  const named = (item) => { const group = where(item); return group && group !== title(item) ? `${group}：${title(item)}` : title(item); };
  const leaves = state.items.filter((item) => item.kind === "leaf" && !CLOSED.has(item.status));
  const link = (file) => obsidianLink(file, notes);
  return { items, lines, reports, say, next, title, named, leaves, link, now, lineName };
}

function sections(state, c, { leaves = c.leaves, questions = (state.questions ?? []).filter((q) => q.status === "open"), runs = (state.runs ?? []).filter((run) => run.status === "running") } = {}) {
  const { now, say, next, named, reports, link, items } = c;
  const out = [];
  const owner = ownerName(), waits = waitsOnOwner(owner);
  const hers = leaves.filter((item) => item.status === "review" && item.review?.reviewer === owner);
  const waiting = leaves.filter((item) => !hers.includes(item) && ["blocked", "waiting", "queued", "parked"].includes(item.status) && waits(next(item), item.waitingOnFull ?? item.waitingOn));
  out.push(`**等你（${questions.length + hers.length + waiting.length}）**`);
  let number = 0;
  if (questions.length) {
    out.push("", `*要你回答（${questions.length}）*`, "");
    for (const question of questions) {
      const options = (question.optionsFull ?? question.options ?? []).map((option, i) => `${String.fromCharCode(97 + i)} ${say(option)}${option === question.recommendation ? "（建議）" : ""}`).join("／");
      out.push(`${++number}. ${say(question.textFull ?? question.text)}${options ? `｜${options}` : ""}（${short(question.id)}）`);
    }
  }
  if (hers.length) {
    out.push("", `*要你驗收（${hers.length}）*`, "");
    for (const item of [...hers].sort((a, b) => String(a.review?.requestedAt ?? "").localeCompare(String(b.review?.requestedAt ?? "")))) {
      const report = reports.get(item.review?.reportId) ?? {};
      const evidence = report.evidence?.[0];
      const parts = [named(item)];
      if (report.summaryFull ?? report.summary) parts.push(`結果：${say(report.summaryFull ?? report.summary)}`);
      parts.push(evidence ? `看：${link(evidence)}` : "看：（沒有登記報告）");
      if (next(item) && next(item) !== "核對完成證據") parts.push(`下一步：${next(item)}`);
      parts.push(`等了 ${age(item.review?.requestedAt, now)}`);
      out.push(`${++number}. ${parts.join("｜")}（${short(item.id)}）`);
    }
  }
  if (waiting.length) {
    out.push("", `*其他寫著等你的（${waiting.length}）*`, "");
    for (const item of waiting) out.push(`${++number}. ${named(item)}｜${say(item.waitingOnFull ?? item.waitingOn) || next(item)}（${short(item.id)}）`);
  }
  if (!number) out.push("沒有。");
  out.push("");

  const doing = leaves.filter((item) => item.status === "doing" && !runs.some((run) => run.itemId === item.id));
  out.push(`**在跑（${runs.length + doing.length}）**`);
  for (const run of runs) {
    const item = items.get(run.itemId);
    const executor = run.executor ? `${run.executor.host}:${run.executor.id}` : "";
    out.push(`- ${item ? named(item) : say(run.labelFull ?? run.label ?? "?")}｜${executor}｜已跑 ${age(run.startedAt, now)}｜下一步：${item ? next(item) : ""}（${short(run.id)}）`);
  }
  for (const item of doing) out.push(`- ${named(item)}｜總指揮自己做｜下一步：${next(item)}（${short(item.id)}）`);
  if (!runs.length && !doing.length) out.push("沒有。");
  out.push("");

  const mine = leaves.filter((item) => item.status === "review" && !hers.includes(item));
  if (mine.length) {
    const oldest = mine.map((item) => item.review?.requestedAt ?? "").sort()[0];
    out.push(`**總指揮待核對（${mine.length}）**｜最久的等了 ${age(oldest, now)}`);
    for (const item of mine.slice(0, 3)) out.push(`- ${named(item)}（${short(item.id)}）`);
    if (mine.length > 3) out.push(`- 還有 ${mine.length - 3} 項`);
    out.push("");
  }

  const late = (stamp) => stamp && Date.parse(stamp) <= now;
  const stuck = leaves.filter((item) => ["blocked", "waiting"].includes(item.status) && !waiting.includes(item));
  const overdue = leaves.filter((item) => item.status !== "review" && !stuck.includes(item) && !waiting.includes(item) && late(item.dueAt));
  if (stuck.length || overdue.length) {
    out.push(`**卡住／過期（${stuck.length + overdue.length}）**`);
    for (const item of [...stuck, ...overdue]) {
      const notes = [late(item.dueAt) ? `到期日已過 ${age(item.dueAt, now)}` : "", late(item.revisitAt) ? `回看日已過 ${age(item.revisitAt, now)}` : ""].filter(Boolean);
      out.push(`- ${named(item)}｜卡在：${say(item.waitingOnFull ?? item.waitingOn) || next(item)}${notes.map((note) => `｜${note}`).join("")}（${short(item.id)}）`);
    }
    out.push("");
  }

  const queued = leaves.filter((item) => ["queued", "parked"].includes(item.status) && !waiting.includes(item) && !overdue.includes(item))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  out.push(`**排隊（${queued.length}）**${queued.length > QUEUE_SHOWN ? `｜只列前 ${QUEUE_SHOWN} 項` : ""}`);
  for (const item of queued.slice(0, QUEUE_SHOWN)) out.push(`- ${named(item)}｜${next(item)}（${short(item.id)}）`);
  if (!queued.length) out.push("沒有。");
  return out;
}

function alerts(state) {
  const latest = (claim) => claim.generation === Math.max(...state.claims.filter((entry) => entry.role === claim.role).map((entry) => entry.generation));
  const claims = (state.claims ?? []).filter((claim) => !["confirmed", "void"].includes(claim.phase) && latest(claim));
  const unacked = (state.reports ?? []).filter((report) => !report.ack && !report.history).length;
  const found = [];
  if (claims.length) found.push(`交棒未確認 ${claims.length}（${claims.map((claim) => `${claim.role === "commander" ? "總指揮" : claim.role.replace("worker:", "")} 第 ${claim.generation} 代`).join("、")}）`);
  if (unacked) found.push(`回報未讀 ${unacked} 份`);
  return `**面板要整理的**：${found.length ? found.join("；") : "沒有。"}`;
}

/** The whole task's 「狀況」. */
export function statusView(state, { notes, now = Date.now(), names = new Map() }) {
  const c = context(state, { notes, now, names });
  return [`# 📍 狀況｜${state.title}｜${clock(now)}`, `版次 ${state.revision}`, "", ...sections(state, c), "", alerts(state)].join("\n");
}

/**
 * Which items make up the line the owner named. A line is a registered state line (id, label or unique id prefix) or,
 * as most of them are, the name a worker runs under: runs whose executor id is that name, and reports filed under
 * the notes folder `lines/<name>/`.
 */
function resolveLine(state, query) {
  const all = state.lines ?? [];
  const prefixed = all.filter((entry) => String(entry.id).startsWith(query));
  const registered = all.find((entry) => entry.id === query) ?? all.find((entry) => entry.label === query || entry.labelFull === query) ?? (prefixed.length === 1 ? prefixed[0] : null);
  const name = registered?.label ?? query;
  const ids = new Set(state.items.filter((item) => registered && item.lineId === registered.id).map((item) => item.id));
  const byRun = (state.runs ?? []).filter((run) => run.executor?.id === name || run.executor?.id === query || run.label === query);
  for (const run of byRun) ids.add(run.itemId);
  const folder = `/lines/${name}/`;
  for (const report of state.reports ?? []) if ((report.evidence ?? []).some((file) => `/${file}`.includes(folder))) ids.add(report.itemId);
  if (!registered && !ids.size) return null;
  return { registered, name, ids };
}

/** One line's 「狀況」: what it is, its worker, run, newest report, what waits on the owner, next step and where to look. */
export function lineView(state, query, { notes, now = Date.now(), names = new Map(), receipts = [] }) {
  const c = context(state, { notes, now, names });
  const found = resolveLine(state, query);
  if (!found) return null;
  const { registered, name, ids } = found;
  const title = registered ? c.lineName(registered) : name;
  const mine = state.items.filter((item) => ids.has(item.id));
  const open = mine.filter((item) => item.kind === "leaf" && !CLOSED.has(item.status));
  const runs = (state.runs ?? []).filter((run) => ids.has(run.itemId));
  const running = runs.filter((run) => run.status === "running");
  const questions = (state.questions ?? []).filter((q) => q.status === "open" && (q.affectedItemIds ?? []).some((id) => ids.has(id)));
  const report = (state.reports ?? []).filter((entry) => ids.has(entry.itemId)).at(-1);
  const receipt = receipts.filter((entry) => [name, query, registered?.id].includes(entry.line)).sort((a, b) => (b.gen ?? 0) - (a.gen ?? 0))[0];
  // A run's hostIds name the pane that started it (often the commander's), so the worker's pane comes from its launch receipt.
  const pane = receipt?.handle;
  const first = [...open].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).find((item) => ["doing", "review", "blocked", "waiting"].includes(item.status)) ?? open[0];
  const head = [
    `# 📍 ${title} 狀況｜${clock(now)}`,
    `任務：${state.title}｜版次 ${state.revision}`,
    "",
    `- 這條線：${mine.map((item) => c.named(item)).filter((text, i, list) => list.indexOf(text) === i).slice(0, 3).join("；") || title}${registered?.status === "closed" ? `｜已結案 ${age(registered.closedAt, now)}` : ""}｜未完成 ${open.length} 項、共 ${mine.filter((item) => item.kind === "leaf").length} 項${registered ? `（${short(registered.id)}）` : ""}`,
    `- worker：${pane ? `分頁 ${pane}` : "找不到開分身回條"}${receipt?.session ? `｜session ${short(receipt.session)}` : ""}`,
    `- 外派：${running.length ? running.map((run) => `${run.executor?.host}:${run.executor?.id} 已跑 ${age(run.startedAt, now)}（${short(run.id)}）`).join("；") : runs.length ? `沒有在跑（共 ${runs.length} 次）` : "沒有"}`,
    `- 最新報告：${report ? `${report.evidence?.[0] ? c.link(report.evidence[0]) : "（沒有檔案）"}${report.summaryFull ?? report.summary ? `｜${c.say(report.summaryFull ?? report.summary)}` : ""}（${short(report.id)}）` : "還沒有"}`,
    `- 下一步：${first ? `${c.title(first)}｜${c.next(first)}` : "沒有未完成的項目"}`,
    `- 去哪看：${[report?.evidence?.[0] && c.link(report.evidence[0]), registered?.worktree && `worktree ${registered.worktree}`, receipt?.worktree && receipt.worktree !== registered?.worktree && `worktree ${receipt.worktree}`, `筆記 ${c.link(`lines/${name}`)}`].filter(Boolean).join("｜")}`,
    "",
  ];
  return [...head, ...sections(state, c, { leaves: open, questions, runs: running })].join("\n");
}

function notesOf(root) {
  try { return handoffFolder(root); } catch { return root; }
}

export const STATUS_COMMANDS = Object.freeze({
  // Read only: never collects run results or settles claims, so asking for the view changes nothing.
  async status({ root, values }) {
    const state = readTask(root);
    const options = { notes: notesOf(root), names: nameTableFor(root) };
    if (!values.line) { console.log(statusView(state, options)); return 0; }
    let receipts = [];
    try { receipts = readCommanderScope().receipts.filter((entry) => taskIdentity(entry.task) === taskIdentity(root)); } catch {}
    const view = lineView(state, values.line, { ...options, receipts });
    if (view) { console.log(view); return 0; }
    console.log(`找不到工作線「${values.line}」；有的線：${(state.lines ?? []).map((line) => `${line.labelFull ?? line.label}（${short(line.id)}）`).join("、") || "（沒有）"}`);
    return 1;
  },
});

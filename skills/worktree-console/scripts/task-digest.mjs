import { runAlerts } from "./task-runs.mjs";
import { displayWidth, graphemes } from "./display-width.mjs";
import { effectiveLineId } from "./task-fork-lines.mjs";
import { activeRun } from "./task-runs.mjs";
import { fail } from "./task-store.mjs";
import { currentReport, superseded } from "./task-completion.mjs";
import { readPresence } from "./presence.mjs";
import { ownerName } from "./owner-name.mjs";
import { STALE_CLASSES, staleItems, staleSummary } from "./task-staleness.mjs";

const MAX_LINES = 45;
const COLUMNS = 100;
const list = (value) => (Array.isArray(value) ? value : []);
const LEAF_GROUPS = [["doing", ["doing"]], ["review", ["review"]], ["blocked", ["blocked"]], ["waiting", ["waiting"]], ["queued", ["queued", "todo"]], ["parked", ["parked"]]];
export const DIGEST_SECTIONS = Object.freeze(["alerts", "lines", ...LEAF_GROUPS.map(([key]) => key), "runs", "reports", "questions", "authorizations"]);
// `due` was the old name of the dates part of alerts.
const SECTION_ALIASES = { due: "alerts" };

const flat = (text) => String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
function clip(text, max) {
  const value = flat(text);
  if (displayWidth(value) <= max) return value;
  let out = "";
  for (const cluster of graphemes(value)) {
    if (displayWidth(out + cluster) > max - 1) break;
    out += cluster;
  }
  return `${out}…`;
}
const row = (head, text) => `  ${clip(`${head} ${text}`, COLUMNS - 2)}`;
const short = (id) => String(id).slice(0, 8);
// Digest rows have room for more than a panel cell, so they start from the stored full wording.
const nextOf = (item) => item?.nextActionFull ?? item?.nextAction;
function age(from, now) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(from)) / 60000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 2880 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
function digestCommand(dir, key) {
  const prefix = `console.mjs task digest --section ${key} --dir`;
  const command = `${prefix} ${shellQuote(dir)}`;
  if (displayWidth(command) <= COLUMNS) return [command];
  const chunks = [];
  let chunk = "";
  for (const cluster of graphemes(String(dir))) {
    if (displayWidth(shellQuote(chunk + cluster)) > COLUMNS - 1) {
      chunks.push(`${shellQuote(chunk)}\\`);
      chunk = "";
    }
    chunk += cluster;
  }
  return [`${prefix} \\`, ...chunks, shellQuote(chunk)];
}

/**
 * What needs a look before anything else, each row labelled with what kind of attention it needs.
 * A passed date on a waiting or parked item is a reminder to check, never a reason to close it.
 */
function alertRows(state, now, presence) {
  const items = list(state.items);
  const titleOf = (id) => items.find((item) => item.id === id)?.title ?? id;
  const rows = [];
  if (presence?.away) {
    rows.push(row("presence", `[離座] ${ownerName()} 離座（自 ${presence.since ?? "不明"}${presence.reason ? `，${presence.reason}` : ""}）${presence.noHandoff ? "，不交接" : ""}；工作照跑，不問本人、不報狀況，對外動作仍等本人`));
  } else if (presence?.noHandoff) {
    rows.push(row("presence", "[不交接] 自動交棒暫停：只寫交棒說明、不開接班對話"));
  }
  const alerted = new Set(runAlerts({ ...state, runs: list(state.runs), items: list(state.items) }).map((entry) => entry.id));
  for (const run of list(state.runs).filter((entry) => alerted.has(entry.id))) {
    rows.push(row(short(run.id), `[要處理] ${titleOf(run.itemId)} · run ${run.status === "interrupted" ? "中斷" : "外派查不到"}${run.nextAction ? ` → ${run.nextAction}` : ""}`));
  }
  for (const claim of list(state.claims).filter((entry) => !["confirmed", "void"].includes(entry.phase))) {
    rows.push(row(short(claim.id), `[要核對] 交棒 ${claim.role} 第 ${claim.generation} 代未確認（${claim.phase}）→ task claim reconcile`));
  }
  const done = (id) => ["done", "cancelled"].includes(items.find((item) => item.id === id)?.status);
  for (const item of items.filter((entry) => ["waiting", "blocked", "parked"].includes(entry.status) && list(entry.blockedBy).length && entry.blockedBy.every(done))) {
    rows.push(row(short(item.id), `[可恢復] ${item.title} · 相依都已完成 → task item resume 或改下一步`));
  }
  // Stale items are one summary row (`task sweep` lists them). An overdue review is in it and not repeated below; any
  // other item keeps its own row for a date someone set on purpose.
  const stale = staleItems(state, now);
  if (stale.length) rows.push(row("stale", `[過時] ${staleSummary(stale)} → task sweep`));
  const overdueReviews = new Set(stale.filter((entry) => entry.cls === "review-overdue").map((entry) => entry.id));
  const open = items.filter((item) => !["done", "cancelled"].includes(item.status) && !overdueReviews.has(item.id));
  for (const item of open) {
    const passed = ["dueAt", "revisitAt"].filter((field) => item[field] && Date.parse(item[field]) <= now);
    if (!passed.length) continue;
    const kind = ["waiting", "parked"].includes(item.status) ? "[到期·合法等待]" : "[到期]";
    rows.push(row(short(item.id), `${kind} ${item.title} · ${passed.map((field) => `${field} ${item[field].slice(0, 10)}`).join(", ")}`));
  }
  return rows;
}

/** The current attempt's reports still waiting for acceptance. */
export function pendingReports(state) {
  const items = list(state.items);
  return list(state.reports).filter((report) => {
    const item = items.find((entry) => entry.id === report.itemId);
    return item && !report.history && !superseded(state, report) && currentReport(item, report) && report.acceptance?.status === "pending"
      && (!report.ack || item.review?.reportId === report.id);
  });
}

/** Sections of one-line rows, built from the state alone; a reduced state simply has no data for the fork collections. */
function buildSections(state, now, presence) {
  const items = list(state.items);
  const titleOf = (id) => items.find((item) => item.id === id)?.title ?? id;
  const open = items.filter((item) => item.kind === "leaf" && !["done", "cancelled"].includes(item.status));
  const sections = [];
  const put = (key, title, rows, note) => { if (rows.length || note) sections.push({ key, title, rows, ...(note ? { note } : {}) }); };
  put("alerts", "alerts", alertRows(state, now, presence));

  const closedLines = list(state.lines).filter((line) => line.status === "closed").length;
  const lines = list(state.lines).filter((line) => line.status !== "closed").map((line) => {
    const leaves = items.filter((item) => item.kind === "leaf" && item.status !== "cancelled" && effectiveLineId(state, item) === line.id);
    const current = leaves.find((item) => item.status === "doing") ?? leaves.find((item) => item.status !== "done");
    return row(`${leaves.filter((item) => item.status === "done").length}/${leaves.length}`, `${line.label}${nextOf(current) ? ` → ${nextOf(current)}` : ""}`);
  });
  put("lines", "lines (done/total)", lines, closedLines ? `+${closedLines} closed` : undefined);

  for (const [key, statuses] of LEAF_GROUPS) {
    put(key, `${key}`, open.filter((item) => statuses.includes(item.status)).map((item) => row(short(item.id), `${item.title}${nextOf(item) ? ` → ${nextOf(item)}` : ""}`)));
  }

  put("runs", "runs not finished", list(state.runs).filter(activeRun).map((run) => row(short(run.id), `${titleOf(run.itemId)} · ${run.status} ${age(run.startedAt, now)}${run.nextAction ? ` → ${run.nextAction}` : ""}`)));

  // Only the current attempt's pending reports are rows; every other unacknowledged one is a single count.
  const pending = pendingReports(state);
  const history = list(state.reports).filter((report) => !report.ack && !pending.includes(report)).length;
  put("reports", "reports pending", pending.map((report) => row(short(report.id), `${titleOf(report.itemId)} · ${report.outcome}${report.summary ? ` ${report.summaryFull ?? report.summary}` : ""}, ${report.ack ? "acked" : "not acked"}`)),
    history ? `+${history} history → report ack --settled` : undefined);

  put("questions", "open questions", list(state.questions).filter((question) => question.status === "open").map((question) => row(short(question.id), question.textFull ?? question.text)));

  const authorizations = list(state.authorizations).filter((auth) => (auth.status ?? "active") === "active");
  put("authorizations", "active authorisations", authorizations.map((auth) => row(short(auth.id), `${auth.text}${auth.expiresAt ? ` · expires ${auth.expiresAt.slice(0, 10)}${Date.parse(auth.expiresAt) <= now ? " (expired)" : ""}` : ""}`)));

  return { sections, openLeaves: open.length };
}

/** One screen: a cut section costs one short row, the runnable command is printed once in a footer, and a layout within the budget is chosen whenever one exists. */
export function renderDigest(state, { now = Date.now(), dir, section: asked, presence } = {}) {
  const section = SECTION_ALIASES[asked] ?? asked;
  const { sections, openLeaves } = buildSections(state, now, presence);
  const head = [`open leaves: ${openLeaves}`, clip(`${state.title} · rev ${state.revision}`, COLUMNS)];
  const heading = (entry) => `## ${entry.title} (${entry.rows.length})${entry.note ? ` ${entry.note}` : ""}`;
  if (section !== undefined) {
    if (!DIGEST_SECTIONS.includes(section)) fail("INVALID_COMMAND", `--section 必須是 ${DIGEST_SECTIONS.join("、")} 其中之一`);
    const picked = sections.find((entry) => entry.key === section);
    return [...head, ...(picked ? [heading(picked), ...picked.rows] : [`## ${section}: none`])].join("\n");
  }
  const hint = (entry, count) => `  … +${entry.rows.length - count} more (--section ${entry.key})`;
  const footer = (key) => {
    const label = "  full list:";
    const command = digestCommand(dir, key);
    return command.length === 1 && displayWidth(`${label} ${command[0]}`) <= COLUMNS ? [`${label} ${command[0]}`] : [label, ...command];
  };
  const render = (visible, shown, dropped) => {
    const cut = visible.find((entry) => shown.get(entry) < entry.rows.length) ?? (dropped.length ? dropped[0] : null);
    return [
      ...head,
      ...visible.flatMap((entry) => [heading(entry), ...entry.rows.slice(0, shown.get(entry)), ...(shown.get(entry) < entry.rows.length ? [hint(entry, shown.get(entry))] : [])]),
      ...(dropped.length ? [`  … ${dropped.length} more sections not shown (--section ${dropped[0].key})`] : []),
      ...(cut ? footer(cut.key) : []),
    ];
  };
  const all = new Map(sections.map((entry) => [entry, entry.rows.length]));
  if (render(sections, all, []).length <= MAX_LINES) return render(sections, all, []).join("\n");
  // A section of two rows costs the same whole as cut, so it starts whole; the rest start at one row plus the hint.
  const shown = new Map(sections.map((entry) => [entry, entry.rows.length <= 2 ? entry.rows.length : 1]));
  let visible = sections;
  while (visible.length && render(visible, shown, sections.slice(visible.length)).length > MAX_LINES) visible = visible.slice(0, -1);
  const dropped = sections.slice(visible.length);
  for (let grew = true; grew;) {
    grew = false;
    for (const entry of visible) {
      const count = shown.get(entry);
      if (count >= entry.rows.length) continue;
      shown.set(entry, count + 1);
      if (render(visible, shown, dropped).length > MAX_LINES) shown.set(entry, count);
      else grew = true;
    }
  }
  return render(visible, shown, dropped).join("\n");
}

/** `task digest` is a fork command: it reads through the caller's `execute` exactly as `task read` does, so it also reconciles pending run results. */
export const DIGEST_COMMANDS = Object.freeze({
  async digest({ root, values, execute }) {
    const result = await execute(root, "read");
    if (result.collectionErrors?.length) {
      console.log(JSON.stringify({ ok: false, viewErrors: result.viewErrors, collectionErrors: result.collectionErrors }));
      return 2;
    }
    console.log(renderDigest(result.state, { dir: root, section: values.section, presence: readPresence() }));
    if (!result.viewErrors?.length) return 0;
    console.error(JSON.stringify({ ok: false, code: "VIEW_ERROR", message: result.viewErrors.join("；"), errors: result.viewErrors }));
    return 2;
  },
  // Lists only; every disposal is the commander's own typed command, one item at a time.
  async sweep({ root, values, execute }) {
    const result = await execute(root, "read");
    if (result.collectionErrors?.length) {
      console.log(JSON.stringify({ ok: false, viewErrors: result.viewErrors, collectionErrors: result.collectionErrors }));
      return 2;
    }
    console.log(renderSweep(result.state, { dir: root, cls: values.class }));
    return 0;
  },
});

/** `task sweep [--class <類>]`: each stale item with its age and the commands that dispose of it. */
export function renderSweep(state, { now = Date.now(), dir, cls } = {}) {
  const key = cls === undefined ? undefined : Object.keys(STALE_CLASSES).find((k) => k === cls || STALE_CLASSES[k] === cls);
  if (cls !== undefined && !key) fail("INVALID_COMMAND", `--class 必須是 ${Object.entries(STALE_CLASSES).map(([k, label]) => `${k}（${label}）`).join("、")} 其中之一`);
  const stale = staleItems(state, now).filter((entry) => !key || entry.cls === key);
  if (!stale.length) return key ? `沒有「${STALE_CLASSES[key]}」的項目。` : "沒有過時項目。";
  return [
    `過時項目 ${stale.length} 項：${staleSummary(stale)}`,
    `每項選一條處置（指令前面接 console.mjs task，後面接 --dir ${shellQuote(dir)}）；改成 item wait／park 的項目不再列出。`,
    ...stale.flatMap((entry) => [`- [${entry.label}] ${flat(entry.title)}（${entry.id}）· ${entry.ageDays} 天沒動`, ...(entry.detail ? [`    ${entry.detail}`] : []), ...entry.commands.map((command) => `    ${command}`)]),
  ].join("\n");
}

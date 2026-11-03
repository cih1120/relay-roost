import { displayWidth, graphemes } from "./display-width.mjs";
import { effectiveLineId } from "./task-fork-lines.mjs";
import { activeRun } from "./task-runs.mjs";
import { fail } from "./task-store.mjs";
import { currentReport, superseded } from "./task-completion.mjs";

const MAX_LINES = 45;
const COLUMNS = 100;
const list = (value) => (Array.isArray(value) ? value : []);
const LEAF_GROUPS = [["doing", ["doing"]], ["review", ["review"]], ["blocked", ["blocked"]], ["waiting", ["waiting"]], ["queued", ["queued", "todo"]], ["parked", ["parked"]]];
export const DIGEST_SECTIONS = Object.freeze(["lines", ...LEAF_GROUPS.map(([key]) => key), "runs", "reports", "questions", "authorizations", "due"]);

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

/** Sections of one-line rows, built from the state alone; a reduced state simply has no data for the fork collections. */
function buildSections(state, now) {
  const items = list(state.items);
  const titleOf = (id) => items.find((item) => item.id === id)?.title ?? id;
  const open = items.filter((item) => item.kind === "leaf" && !["done", "cancelled"].includes(item.status));
  const sections = [];
  const put = (key, title, rows, note) => { if (rows.length || note) sections.push({ key, title, rows, ...(note ? { note } : {}) }); };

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
  const pending = list(state.reports).filter((report) => {
    const item = items.find((entry) => entry.id === report.itemId);
    return item && !report.history && !superseded(state, report) && currentReport(item, report) && report.acceptance?.status === "pending"
      && (!report.ack || item.review?.reportId === report.id);
  });
  const history = list(state.reports).filter((report) => !report.ack && !pending.includes(report)).length;
  put("reports", "reports pending", pending.map((report) => row(short(report.id), `${titleOf(report.itemId)} · ${report.outcome}${report.summary ? ` ${report.summaryFull ?? report.summary}` : ""}, ${report.ack ? "acked" : "not acked"}`)),
    history ? `+${history} history → report ack --settled` : undefined);

  put("questions", "open questions", list(state.questions).filter((question) => question.status === "open").map((question) => row(short(question.id), question.textFull ?? question.text)));

  const authorizations = list(state.authorizations).filter((auth) => (auth.status ?? "active") === "active");
  put("authorizations", "active authorisations", authorizations.map((auth) => row(short(auth.id), `${auth.text}${auth.expiresAt ? ` · expires ${auth.expiresAt.slice(0, 10)}${Date.parse(auth.expiresAt) <= now ? " (expired)" : ""}` : ""}`)));

  const due = open.concat(items.filter((item) => item.kind === "group" && !["done", "cancelled"].includes(item.status))).flatMap((item) => {
    const passed = ["dueAt", "revisitAt"].filter((field) => item[field] && Date.parse(item[field]) <= now);
    return passed.length ? [row(short(item.id), `${item.title} · ${passed.map((field) => `${field} ${item[field].slice(0, 10)}`).join(", ")}`)] : [];
  });
  put("due", "dueAt / revisitAt passed", due);
  return { sections, openLeaves: open.length };
}

/** One screen: a cut section costs one short row, the runnable command is printed once in a footer, and a layout within the budget is chosen whenever one exists. */
export function renderDigest(state, { now = Date.now(), dir, section } = {}) {
  const { sections, openLeaves } = buildSections(state, now);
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
    console.log(renderDigest(result.state, { dir: root, section: values.section }));
    if (!result.viewErrors?.length) return 0;
    console.error(JSON.stringify({ ok: false, code: "VIEW_ERROR", message: result.viewErrors.join("；"), errors: result.viewErrors }));
    return 2;
  },
});

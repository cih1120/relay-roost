import { pathToFileURL } from "node:url";
import { fail, readTask, readSmallFile } from "./task-store.mjs";
import { userConfig } from "./user-config.mjs";
import { readCommanderScope, taskIdentity } from "./commander-scope.mjs";
import { expandCodes, nameTableFor } from "./task-names.mjs";
import { handoffFolder } from "../../../hooks/handoff-rolling.mjs";
import { age, pendingForOwner, statusCounts, withoutIds } from "./question-card.mjs";
import { currentReport } from "./task-completion.mjs";
import { effectiveLineId, namedItem, ordered, queuePreview } from "./task-fork-lines.mjs";
import { activeRun } from "./task-runs.mjs";
import { briefView, checkHandoffDoc, handoffDoc, unconfirmedLines } from "./task-handoff-doc.mjs";

// The 「狀況」 view the owner reads without scrolling back: one fixed template, printed by the tool, pasted as is, under a
// heading of the same shape every time so the owner can spot it in a long conversation.
// Sections never change order; 等你 is never cut; each question is its whole card (question-card.mjs). The owner cannot look up
// an internal id, so none is printed; `--ids` adds them in （） for the commander that has to act on a row.
const QUEUE_SHOWN = 5;
const CLOSED = new Set(["done", "cancelled"]);
const short = (id) => String(id).slice(0, 8);
const pad = (n) => String(n).padStart(2, "0");
// The machine's own zone: the view is read on the owner's clock.
function clock(now) {
  const local = new Date(now);
  return `${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`;
}
// A file link every terminal can open; config.json's `"reportLinks": "obsidian"` is for notes kept in an Obsidian vault.
export function reportLink(file, notes, style = userConfig().reportLinks) {
  const full = file.startsWith("/") ? file : `${notes.replace(/\/$/, "")}/${file}`;
  return `[${full.split("/").slice(-2).join("/")}](${style === "obsidian" ? `obsidian://open?path=${encodeURIComponent(full)}` : pathToFileURL(full).href})`;
}

function context(state, { notes, now, names, ids = false, expand = false }) {
  const items = new Map(state.items.map((item) => [item.id, item]));
  const lines = new Map((state.lines ?? []).map((line) => [line.id, line]));
  const reports = new Map((state.reports ?? []).map((report) => [report.id, report]));
  // Names from the notes' table; internal ids written into free text are dropped unless the commander asked for them.
  const say = (text) => (ids ? expandCodes(text ?? "", names) : withoutIds(expandCodes(text ?? "", names)));
  const next = (item) => say(item.nextActionFull ?? item.nextAction ?? "");
  const title = (item) => say(item.titleFull ?? item.title);
  const lineName = (line) => line.labelFull ?? line.label;
  const named = (item) => namedItem(state, item, { items, lines, say });
  const leaves = state.items.filter((item) => item.kind === "leaf" && !CLOSED.has(item.status));
  const style = userConfig().reportLinks;
  const link = (file) => reportLink(file, notes, style);
  const tag = (id) => (ids && id ? `（${short(id)}）` : "");
  const pending = pendingForOwner(state, { now, say });
  return { items, lines, reports, say, next, title, named, leaves, link, now, lineName, tag, pending, expand };
}

function sections(state, c, { leaves = c.leaves, questions = (state.questions ?? []).filter((q) => q.status === "open"), runs = state.runs ?? [], queue, scope } = {}) {
  const { now, say, next, named, link, items, tag } = c;
  const out = [];
  const leafIds = new Set(leaves.map((item) => item.id));
  const asked = new Set(questions.map((question) => question.id));
  const all = leaves === c.leaves ? c.pending : pendingForOwner({
    ...state, items: state.items.filter((item) => item.kind !== "leaf" || leafIds.has(item.id)),
  }, { now, say });
  const answer = all.answer.filter((entry) => asked.has(entry.id));
  const accept = all.accept.filter((entry) => leafIds.has(entry.id));
  const glance = all.glance.filter((entry) => leafIds.has(entry.id));
  out.push(`**等你（${answer.length + accept.length + glance.length}）**`);
  let number = 0;
  if (answer.length) {
    out.push("", `*要你回答（${answer.length}）*`, "");
    for (const entry of answer) {
      const [head, ...rest] = entry.card;
      out.push(`${++number}. ${head}${tag(entry.id)}`, ...rest.map((line) => `   ${line}`));
    }
  }
  if (accept.length) {
    out.push("", `*要你驗收（${accept.length}）*`, "在對話說「驗收 <編號或名稱>」（可一次多個），總指揮替你記；面板不用按。", "");
    for (const { item, items: together, replaced, report, evidence, card, comparison } of accept) {
      const parts = [card[0].replace("【要你驗收】", "")];
      if (comparison) parts.push(comparison);
      else if (report.summaryFull ?? report.summary) parts.push(`結果：${say(report.summaryFull ?? report.summary)}`);
      parts.push(evidence ? `看：${link(evidence)}` : "看：（沒有登記報告）");
      if (next(item) && next(item) !== "核對完成證據") parts.push(`下一步：${next(item)}`);
      const own = (entry) => c.reports.get(entry.review?.reportId)?.evidence?.[0];
      if (together.length > 1) parts.push(`一起驗：${together.map((entry) => `${c.title(entry)}${own(entry) && own(entry) !== evidence ? `（${link(own(entry))}）` : ""}`).join("、")}`);
      if (replaced.length) parts.push(`新版取代舊版 ${replaced.length} 份`);
      parts.push(`等了 ${age(together[0].review?.requestedAt, now)}`);
      out.push(`${++number}. ${parts.join("｜")}${tag(item.id)}`);
    }
  }
  if (glance.length) {
    out.push("", `*要你看一眼（${glance.length}）*`, "");
    for (const { item } of glance) out.push(`${++number}. ${named(item)}｜${say(item.waitingOnFull ?? item.waitingOn) || next(item)}${tag(item.id)}`);
  }
  if (!number) out.push("沒有。");
  out.push("");
  if (c.expand) {
    const answered = (state.questions ?? []).filter(q => q.status === "answered" && (!scope || q.affectedItemIds?.some(id => scope.has(id))));
    if (answered.length) {
      out.push("**歷史答覆（不代表授權）**");
      for (const q of answered) {
        const work = (q.affectedItemIds ?? []).filter(id => items.has(id) && (!scope || scope.has(id))).map(id => named(items.get(id)));
        out.push(`- ${work.join("、") || "未綁工作"}｜${say(q.text)}｜${say(q.answer)}${tag(q.id)}`);
      }
      out.push("");
    }
  }
  out.push(...proxyAccepted(state, c, scope));
  const waiting = glance.map((entry) => entry.item);
  const owners = accept.flatMap((entry) => [...entry.items, ...entry.replaced]);

  const running = runs.filter((run) => run.status === "running");
  const doing = leaves.filter((item) => item.status === "doing" && !runs.some((run) => run.itemId === item.id && activeRun(run)));
  out.push(`**在跑（${running.length + doing.length}）**${running.length > 1 ? "｜外派並行" : ""}`);
  for (const run of running) {
    const item = items.get(run.itemId);
    const executor = run.executor ? `${run.executor.host}:${run.executor.id}` : "";
    out.push(`- ${item ? named(item) : say(run.labelFull ?? run.label ?? "?")}｜${executor}｜已跑 ${age(run.startedAt, now)}｜下一步：${item ? next(item) : ""}${tag(run.id)}`);
  }
  for (const item of doing) out.push(`- ${named(item)}｜總指揮自己做｜下一步：${next(item)}${tag(item.id)}`);
  if (!running.length && !doing.length) out.push("沒有。");
  out.push(...unconfirmedLines(runs, c), "");

  const mine = leaves.filter((item) => item.status === "review" && !owners.includes(item));
  if (mine.length) {
    const oldest = mine.map((item) => item.review?.requestedAt ?? "").sort()[0];
    out.push(`**總指揮待核對（${mine.length}）**｜最久的等了 ${age(oldest, now)}`);
    for (const item of mine.slice(0, 3)) out.push(`- ${named(item)}${tag(item.id)}`);
    if (mine.length > 3) out.push(`- 還有 ${mine.length - 3} 項`);
    out.push("");
  }

  const late = (stamp) => stamp && Date.parse(stamp) <= now;
  const stuck = leaves.filter((item) => ["blocked", "waiting"].includes(item.status) && !waiting.includes(item));
  const overdue = leaves.filter((item) => !["review", "parked"].includes(item.status) && !stuck.includes(item) && !waiting.includes(item) && late(item.dueAt));
  if (stuck.length || overdue.length) {
    out.push(`**卡住／過期（${stuck.length + overdue.length}）**`);
    for (const item of [...stuck, ...overdue]) {
      const notes = [late(item.dueAt) ? `到期日已過 ${age(item.dueAt, now)}` : "", late(item.revisitAt) ? `回看日已過 ${age(item.revisitAt, now)}` : ""].filter(Boolean);
      out.push(`- ${named(item)}｜卡在：${say(item.waitingOnFull ?? item.waitingOn) || next(item)}${notes.map((note) => `｜${note}`).join("")}${tag(item.id)}`);
    }
    out.push("");
  }

  const { queued, parked, note, label, planned } = queue ?? queuePreview(state, { leaves, now, glance });
  const limit = c.expand ? queued.length : planned ? 3 : QUEUE_SHOWN;
  out.push(`**排隊（${queued.length}）**${queued.length > limit ? `｜只列前 ${limit} 項` : ""}`);
  if (note) out.push(note);
  for (const item of queued.slice(0, limit)) out.push(`- ${label(item, named)}｜${next(item)}${tag(item.id)}`);
  if (!queued.length) out.push("沒有。");
  if (parked.length) {
    out.push("", `**暫放（${parked.length}）**`);
    for (const item of parked) {
      const reason = say(item.parkedReason);
      const condition = next(item);
      const parts = [named(item), reason, condition && condition !== `停泊：${reason}` ? `恢復條件：${condition}` : "恢復條件未填",
        item.revisitAt && `回看：${new Date(item.revisitAt).toLocaleDateString("sv-SE")}`, late(item.dueAt) && `到期日已過 ${age(item.dueAt, now)}`];
      out.push(`- ${parts.filter(Boolean).join("｜")}${tag(item.id)}`);
    }
  }
  return out;
}

// Reports the commander accepted for the owner (`report accept --via proxy`) stay listed for PROXY_SHOWN_MS, so they still
// reach the owner without them waiting under 要你驗收.
const PROXY_SHOWN_MS = 3 * 86400_000;
function proxyAccepted(state, c, scope) {
  const recent = (state.reports ?? []).filter((report) => report.acceptance?.status === "accepted" && report.acceptance.via === "proxy"
    && c.now - Date.parse(report.acceptance.at) <= PROXY_SHOWN_MS && !report.history && c.items.get(report.itemId)?.status === "done" && (!scope || scope.has(report.itemId)));
  if (!recent.length) return [];
  const out = [`**總指揮代驗（${recent.length}）**｜近 3 天、只有文字的報告；要推翻就說「重開 <名稱>」`];
  for (const report of recent) out.push(`- ${c.named(c.items.get(report.itemId))}｜${report.evidence?.[0] ? c.link(report.evidence[0]) : "（沒有檔案）"}｜${age(report.acceptance.at, c.now).replace(/^0 分$/, "剛")}前${c.tag(report.id)}`);
  return [...out, ""];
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
export function statusView(state, { notes, now = Date.now(), names = new Map(), ids = false, expand = false }) {
  const c = context(state, { notes, now, names, ids, expand });
  return [`# 📍 狀況｜${state.title}｜${clock(now)}`, needsLine(state, c), `版次 ${state.revision}`, "", ...sections(state, c), "", alerts(state)].join("\n");
}

/** 範本 A's second line: what the owner has to do, counted the way the 等你 section lists it. */
function needsLine(state, c) {
  const { answer, accept, oldest, glance } = statusCounts(state, { now: c.now });
  const parts = [answer && `回答 ${answer} 題`, accept && `驗收 ${accept} 項${oldest ? `（最久 ${oldest}）` : ""}`, glance && `看一眼 ${glance} 項`].filter(Boolean);
  return parts.length ? `現在最需要你：${parts.join("、")}` : "現在沒有等你的事。";
}

/**
 * Which items make up the line the owner named. A line is a registered state line (id, label or unique id prefix) or,
 * as most of them are, the name a worker runs under: runs whose executor id is that name, and reports filed under
 * the notes folder `lines/<name>/`.
 */
function resolveLine(state, query, items) {
  const all = state.lines ?? [];
  const prefixed = all.filter((entry) => String(entry.id).startsWith(query));
  const registered = all.find((entry) => entry.id === query) ?? all.find((entry) => entry.label === query || entry.labelFull === query) ?? (prefixed.length === 1 ? prefixed[0] : null);
  const name = registered?.label ?? query;
  const ids = new Set(state.items.filter((item) => registered && effectiveLineId(state, item, items) === registered.id).map((item) => item.id));
  const byRun = (state.runs ?? []).filter((run) => run.executor?.id === name || run.executor?.id === query || run.label === query);
  for (const run of byRun) ids.add(run.itemId);
  const folder = `/lines/${name}/`;
  for (const report of state.reports ?? []) if ((report.evidence ?? []).some((file) => `/${file}`.includes(folder))) ids.add(report.itemId);
  if (!registered && !ids.size) return null;
  return { registered, name, ids };
}

/** One line's 「狀況」: what it is, its worker, run, newest report, what waits on the owner, next step and where to look. */
export function lineView(state, query, { notes, now = Date.now(), names = new Map(), receipts = [], ids: withIds = false, expand = false }) {
  const c = context(state, { notes, now, names, ids: withIds, expand });
  const found = resolveLine(state, query, c.items);
  if (!found) return null;
  const { registered, name, ids } = found;
  const title = registered ? c.lineName(registered) : name;
  const mine = state.items.filter((item) => ids.has(item.id));
  const open = mine.filter((item) => item.kind === "leaf" && !CLOSED.has(item.status));
  const runs = (state.runs ?? []).filter((run) => ids.has(run.itemId));
  const running = runs.filter((run) => run.status === "running");
  const unconfirmed = runs.filter((run) => activeRun(run) && run.status !== "running");
  const questions = (state.questions ?? []).filter((q) => q.status === "open" && (q.affectedItemIds ?? []).some((id) => ids.has(id)));
  const report = (state.reports ?? []).findLast((entry) => {
    const item = c.items.get(entry.itemId);
    return item && ids.has(item.id) && !entry.history && currentReport(item, entry);
  });
  const receipt = receipts.filter((entry) => [name, query, registered?.id].includes(entry.line)).sort((a, b) => (b.gen ?? 0) - (a.gen ?? 0))[0];
  // A run's hostIds name the pane that started it (often the commander's), so the worker's pane comes from its launch receipt.
  const pane = receipt?.handle;
  const queue = queuePreview(state, { leaves: open, now, glance: c.pending.glance });
  const first = ordered(c.items, open)
    .find((item) => ["doing", "review", "blocked", "waiting"].includes(item.status)) ?? queue.next;
  let next = open.length ? "沒有可排的下一步" : "沒有未完成的項目";
  if (first) next = `${c.title(first)}｜${c.next(first)}`;
  if (unconfirmed.length) next = c.say(unconfirmed[0].nextAction) || "核對外派結果";
  const dispatch = running.map((run) => `${run.executor?.host}:${run.executor?.id} 已跑 ${age(run.startedAt, now)}${c.tag(run.id)}`);
  if (unconfirmed.length) dispatch.push(`未確認 ${unconfirmed.length} 筆`);
  const head = [
    `# 📍 ${title} 狀況｜${clock(now)}`,
    `任務：${state.title}｜版次 ${state.revision}`,
    "",
    `- 這條線：${mine.map((item) => c.named(item)).filter((text, i, list) => list.indexOf(text) === i).slice(0, 3).join("；") || title}${registered?.status === "closed" ? `｜已結案 ${age(registered.closedAt, now)}` : ""}｜未完成 ${open.length} 項、共 ${mine.filter((item) => item.kind === "leaf").length} 項${c.tag(registered?.id)}`,
    `- worker：${pane ? (withIds ? `分頁 ${pane}` : "分頁開著") : "找不到開分身回條"}${c.tag(receipt?.session) ? `｜session${c.tag(receipt.session)}` : ""}`,
    `- 外派：${dispatch.length ? dispatch.join("；") : runs.length ? `沒有在跑（共 ${runs.length} 次）` : "沒有"}`,
    `- 最新報告：${report ? `${report.evidence?.[0] ? c.link(report.evidence[0]) : "（沒有檔案）"}${report.summaryFull ?? report.summary ? `｜${c.say(report.summaryFull ?? report.summary)}` : ""}${c.tag(report.id)}` : "還沒有"}`,
    `- 下一步：${next}`,
    `- 去哪看：${[report?.evidence?.[0] && c.link(report.evidence[0]), registered?.worktree && `worktree ${registered.worktree}`, receipt?.worktree && receipt.worktree !== registered?.worktree && `worktree ${receipt.worktree}`, `筆記 ${c.link(`lines/${name}`)}`].filter(Boolean).join("｜")}`,
    "",
  ];
  return [...head, ...sections(state, c, { leaves: open, questions, runs, queue, scope: ids })].join("\n");
}

function notesOf(root) {
  try { return handoffFolder(root); } catch { return root; }
}

const BRIEF_DEFAULT_MS = 3600_000;
export const STATUS_COMMANDS = Object.freeze({
  // Read only, like status: the handoff's verbatim sections (open question cards, policy 「不做」, runs in flight).
  async "handoff-doc"({ root }) {
    console.log(handoffDoc(readTask(root), { notes: notesOf(root), names: nameTableFor(root) }));
    return 0;
  },
  // 範本 C, read only: what moved since --since (default an hour ago), what runs, what waits on the owner.
  async brief({ root, values }) {
    const since = values.since === undefined ? Date.now() - BRIEF_DEFAULT_MS : Date.parse(values.since);
    if (!Number.isFinite(since)) fail("INVALID_COMMAND", "--since 必須是含時區的 ISO 時間");
    console.log(briefView(readTask(root), { since, names: nameTableFor(root) }));
    return 0;
  },
  // Read only: never collects run results or settles claims, so asking for the view changes nothing.
  async status({ root, values }) {
    const state = readTask(root);
    const options = { now: Date.now(), notes: notesOf(root), names: nameTableFor(root), ids: !!values.ids, expand: !!values.expand };
    if (values.handoff) {
      const document = readSmallFile(values.handoff)?.toString("utf8");
      console.log(checkHandoffDoc(state, { ...options, document }).join("\n"));
    }
    if (!values.line) { console.log(statusView(state, options)); return 0; }
    let receipts = [];
    try { receipts = readCommanderScope().receipts.filter((entry) => taskIdentity(entry.task) === taskIdentity(root)); } catch {}
    const view = lineView(state, values.line, { ...options, receipts });
    if (view) { console.log(view); return 0; }
    console.log(`找不到工作線「${values.line}」；有的線：${(state.lines ?? []).map((line) => `${line.labelFull ?? line.label}（${short(line.id)}）`).join("、") || "（沒有）"}`);
    return 1;
  },
});

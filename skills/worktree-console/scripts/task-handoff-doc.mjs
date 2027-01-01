import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { age, pendingForOwner, questionCard } from "./question-card.mjs";
import { activeRun } from "./task-runs.mjs";
import { namedItem, ordered, queuePreview } from "./task-fork-lines.mjs";
import { expandCodes } from "./task-names.mjs";
import { ownerName } from "./owner-name.mjs";

// The parts of a handoff and of a report to the owner that the task state already knows, printed by the tool so no commander
// rewrites them: open questions as cards, the policy's 「不做」 lines, runs in flight (handoff-doc); what moved since a point,
// what runs, what waits on the owner (brief, 範本 C). The model only adds what the state does not hold.

// policy.md sections a successor must not loosen, copied word for word.
const NO_POLICY = "（找不到或無法讀取 policy.md）";
const POLICY_HEADINGS = /^##\s*(不做|不要做|常設不做|每次都要.{0,12}點頭)/;

/** The policy sections copied verbatim, or a line saying there is none. */
export function policyLines(notes) {
  let text;
  try { text = fs.readFileSync(path.join(notes, "policy.md"), "utf8"); } catch { return [NO_POLICY]; }
  const out = [];
  let keep = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,2}\s/.test(line)) keep = POLICY_HEADINGS.test(line);
    if (keep) out.push(line.replace(/^##\s*/, "### "));
  }
  while (out.at(-1) === "") out.pop();
  return out.length ? out : ["（policy.md 沒有「不做」或「每次都要本人點頭」段）"];
}

/** Each open question's whole card, numbered, the same text 「狀況」 prints; `ids` adds the id its answer is recorded under. */
export function openQuestionLines(state, { say = (text) => text, ids = false } = {}) {
  const open = (state.questions ?? []).filter((question) => question.status === "open");
  if (!open.length) return ["（沒有）"];
  return open.flatMap((question, i) => {
    const [head, ...rest] = questionCard(question, { say });
    return [`${i + 1}. ${head}`, ...rest.map((line) => `   ${line}`), ...(ids ? [`   題目代號：${question.id}`] : [])];
  });
}

const runState = (run) => run.status === "unknown" ? "查不到" : "中斷";

export function unconfirmedLines(runs, { items, named, say, tag = () => "" }) {
  const warnings = runs.filter((run) => run.status === "unknown" || run.status === "interrupted");
  if (!warnings.length) return [];
  return ["", `**外派未確認（${warnings.length}）**`, ...warnings.map((run) => {
    const item = items.get(run.itemId);
    const name = item ? named(item) : say(run.labelFull ?? run.label ?? "執行者不明");
    return `- ${name}｜${runState(run)}｜下一步：${say(run.nextAction) || "核對外派結果"}${tag(run.id)}`;
  })];
}

function runLines(state, now, say) {
  const items = new Map((state.items ?? []).map((item) => [item.id, item]));
  const runs = (state.runs ?? []).filter(activeRun);
  if (!runs.length) return ["（沒有）"];
  return runs.map((run) => {
    const item = items.get(run.itemId);
    const name = say(item?.titleFull ?? item?.title ?? run.labelFull ?? run.label ?? "");
    return `- ${name}｜${run.executor ? `${run.executor.host}:${run.executor.id}` : "執行者不明"}｜${run.status === "running" ? `已跑 ${age(run.startedAt, now)}` : runState(run)}${run.nextAction ? `｜下一步：${say(run.nextAction)}` : ""}${run.resultFile ? `｜結果檔 ${run.resultFile}` : ""}｜run ${run.id}`;
  });
}

const clip = (value, max) => { const chars = [...value]; return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join("")}…` : value; };
const oneLine = (value) => String(value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
const HELD_ROW = 140;
const HELD_STATES = Object.freeze([["doing", "自己在做"], ["blocked", "卡住"], ["waiting", "在等"], ["review", "等驗收"]]);
/**
 * What no run and no queue line shows: the commander's own work, what is stuck or waiting and on whom, what waits for an
 * acceptance, and the queued leaves the queue preview leaves out (their words name the owner, or their date has passed).
 */
function heldLines(state, now, say) {
  const lines = new Map((state.lines ?? []).map((line) => [line.id, line]));
  const items = new Map(state.items.map((item) => [item.id, item]));
  const dispatched = new Set((state.runs ?? []).filter(activeRun).map((run) => run.itemId));
  const glance = new Set(pendingForOwner(state, { now, say }).glance.map((row) => row.id));
  const leaves = ordered(items, state.items.filter((item) => item.kind === "leaf"));
  const row = (label, item) => {
    const next = oneLine(say(item.nextActionFull ?? item.nextAction));
    const waits = oneLine(say(item.waitingOnFull ?? item.waitingOn)).replace(/^等\s*/, "");
    const why = item.status === "review" ? `${item.review?.reviewer ?? "驗收者不明"} 驗收` : waits ? `等 ${waits}` : next;
    const more = waits && next !== `等 ${waits}` && item.status !== "review" ? next : "";
    const tail = `｜${item.id}`;
    const text = [label, namedItem(state, item, { items, lines, say }), why, more].filter(Boolean).join("｜");
    return `- ${clip(text, HELD_ROW - 2 - [...tail].length)}${tail}`;
  };
  const rows = [
    ...HELD_STATES.flatMap(([status, label]) => leaves.filter((item) => item.status === status && !(status === "doing" && dispatched.has(item.id))).map((item) => row(label, item))),
    ...leaves.filter((item) => item.status === "queued" && !dispatched.has(item.id) && glance.has(item.id)).map((item) => row(`等 ${ownerName()}`, item)),
    ...leaves.filter((item) => item.status === "queued" && !dispatched.has(item.id) && !glance.has(item.id) && Date.parse(item.dueAt) <= now).map((item) => row("過期未做", item)),
  ];
  return rows.length ? rows : ["（沒有）"];
}

const validAuthorizations = (state, now) => (state.authorizations ?? []).filter((entry) =>
  (entry.status ?? "active") === "active" && (!entry.expiresAt || Date.parse(entry.expiresAt) > now));
function authorizationLines(state, now, say) {
  const rows = validAuthorizations(state, now).map((entry) => `- ${oneLine(say(entry.text))}${entry.scope && entry.scope !== "task" ? `｜範圍 ${entry.scope}` : ""}｜${entry.expiresAt ? `到期 ${entry.expiresAt}` : "沒有期限"}｜${entry.id}`);
  return rows.length ? rows : ["（沒有）"];
}

function queueSnapshot(state, now, say) {
  const { glance, answer, accept } = pendingForOwner(state, { now, say });
  const { queued, parked, note, label, planned } = queuePreview(state, { now, glance });
  const items = new Map((state.items ?? []).map((item) => [item.id, item]));
  const lines = new Map((state.lines ?? []).map((line) => [line.id, line]));
  const named = (item) => namedItem(state, item, { items, lines, say });
  const labels = queued.map((item) => label(item, named));
  const preview = labels.slice(0, planned ? 3 : 5);
  const order = digest([queued.map((item, i) => [item.id, item.parentId, item.order, labels[i]]), parked.map((item) => item.id), note]);
  const linesOut = [
    `排隊 ${queued.length} 項${queued.length > preview.length ? `（只列前 ${preview.length} 項）` : ""}｜暫放 ${parked.length} 項｜版次 ${state.revision}，接手時重讀 task status`,
    ...[note, preview.join("、")].filter(Boolean),
  ];
  const reports = new Map((state.reports ?? []).map((report) => [report.id, report]));
  const missingReport = state.items.some((item) => item.status === "review" && item.review?.reviewer === ownerName()
    && reports.get(item.review.reportId)?.itemId !== item.id);
  const activity = {
    questions: Array.isArray(state.questions) ? stableDigest(answer.map(({ id, card }) => [id, card])) : null,
    runs: Array.isArray(state.runs) ? stableDigest(state.runs.filter(activeRun).map(({ id, itemId, status, executor, nextAction, resultFile }) =>
      [id, itemId, status, executor, nextAction, resultFile])) : null,
    reviews: missingReport || !Array.isArray(state.reports) || !Array.isArray(state.runs) ? null
      : stableDigest(accept.flatMap((row) => [...row.items, ...row.replaced].map((item) =>
        [item.id, item.attemptId, item.specRevision, item.review.reportId, reports.get(item.review.reportId)?.evidenceDigest]))),
  };
  return { order, lines: linesOut, queued, named, activity, shown: preview.length };
}

/** `task handoff-doc`: the sections a handoff copies from state, verbatim, in Chinese. */
export function handoffDoc(state, { notes, now = Date.now(), names = new Map() }) {
  const say = (text) => expandCodes(text ?? "", names);
  const queue = queueSnapshot(state, now, say);
  const policy = policyLines(notes);
  const body = [
    `<!-- task handoff-doc：任務 revision ${state.revision}；以下各段由腳本照抄，交接文件原樣貼，不改寫、不翻譯 -->`,
    `## 待 ${ownerName()}（照抄任務狀態的題目卡）`,
    "",
    ...openQuestionLines(state, { say, ids: true }),
    "",
    "## 不要做（照抄 policy.md）",
    "",
    ...policy,
    "",
    "## 在途（外派紀錄）",
    "",
    ...runLines(state, now, say),
    "",
    "## 自己在做、在等、等驗收",
    "",
    ...heldLines(state, now, say),
    "",
    "## 有效授權（只到這些範圍，不延伸到別件）",
    "",
    ...authorizationLines(state, now, say),
    "",
    "## 排隊（預覽）",
    "",
    ...queue.lines,
  ].join("\n");
  const snapshot = JSON.stringify({
    task: state.taskId && digest(state.taskId), revision: state.revision,
    decisions: digest(state.decisions ?? []), count: state.decisions?.length ?? 0,
    authorizations: activeAuthorizationsDigest(state, now),
    activity: queue.activity, policy: digest(policy), order: queue.order, preview: queue.queued.slice(0, queue.shown).map((item) => digest(item.id).slice(0, 16)),
  });
  return `${body}\n<!-- handoff-check ${snapshot} ${digest([body, snapshot])} -->`;
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

function stableDigest(rows) {
  return digest(rows.map((row) => JSON.stringify(row)).sort());
}

function activeAuthorizationsDigest(state, now) {
  return digest(validAuthorizations(state, now));
}

export function checkHandoffDoc(state, { notes, document, now = Date.now(), names = new Map() }) {
  const unknown = ["交接無法核對，資料缺漏或格式不符，請以目前的任務狀況為準。"];
  const text = document?.replace(/\r\n/g, "\n") ?? "";
  const starts = [...text.matchAll(/^<!-- task handoff-doc：/gm)];
  const ends = [...text.matchAll(/^<!-- handoff-check (.+) ([a-f0-9]{64}) -->$/gm)];
  if (starts.length !== 1 || !Array.isArray(state.items) || !state.taskId || !Number.isSafeInteger(state.revision)) return unknown;
  if (!ends.length) {
    const revision = Number(text.match(/^<!-- task handoff-doc：任務 revision (\d+)；/m)?.[1]);
    if (Number.isSafeInteger(revision) && revision < state.revision) {
      return [`交接無法核對任務身分，文件版次 ${revision} 低於目前 ${state.revision}，可能已過期。`];
    }
    return unknown;
  }
  if (ends.length !== 1) return unknown;
  const [{ 1: snapshot, 2: checksum, index }] = ends;
  const body = text.slice(starts[0].index, index - 1);
  if (digest([body, snapshot]) !== checksum) return unknown;
  let previous;
  try { previous = JSON.parse(snapshot); } catch { return unknown; }
  if (!previous?.task || !Number.isSafeInteger(previous.revision) || !previous.policy || !previous.order || !Array.isArray(previous.preview)) return unknown;
  if (!previous.decisions || !previous.authorizations || !Number.isSafeInteger(previous.count)) return unknown;
  if (previous.task !== digest(state.taskId)) return ["交接任務不符，請以目前的任務狀況為準。"];
  const status = previous.revision === state.revision ? "一致" : previous.revision < state.revision ? "過期" : "超前";
  const result = [`交接版次${status}（交接 ${previous.revision}，目前 ${state.revision}）`];
  const policy = policyLines(notes);
  if (policy[0] === NO_POLICY) result.push(`限制無法核對${NO_POLICY}`);
  else if (previous.policy !== digest(policy)) result.push("限制已變動，目前規則如下", ...policy);
  const decisions = state.decisions ?? [];
  if (previous.decisions !== digest(decisions)) {
    const added = digest(decisions.slice(0, previous.count)) === previous.decisions ? decisions.slice(previous.count) : [];
    const superseded = new Set(added.flatMap((decision) => decision.supersedes ?? []));
    const current = added.filter((decision) => !superseded.has(decision.id));
    result.push(current.length ? `決策已變動，新增 ${current.length} 項有效決策，最新一項為「${current.at(-1).text}」` : "決策已變動，請重新核對任務決策。");
  }
  if (previous.authorizations !== activeAuthorizationsDigest(state, now)) result.push("授權已變動，請核對目前有效範圍，勿沿用舊交接。");
  const queue = queueSnapshot(state, now, (text) => expandCodes(text ?? "", names));
  const warnings = [
    ["questions", "待答", "請以目前待答為準，勿重問舊題。"],
    ["runs", "外派", "先核對中斷或未確認的結果，勿重派。"],
    ["reviews", "待驗", "請核對目前的驗收報告，勿沿用舊版。"],
  ];
  for (const [key, name, warning] of warnings) {
    if (!previous.activity?.[key] || !queue.activity[key]) result.push(`${name}無法核對，交接或目前資料缺漏。`);
    else if (previous.activity[key] !== queue.activity[key]) result.push(`${name}已變動，${warning}`);
  }
  if (previous.order !== queue.order) {
    result.push("排隊內容或順序已變動，目前預覽如下", ...queue.lines);
    for (const [i, item] of queue.queued.entries()) {
      const old = previous.preview.indexOf(digest(item.id).slice(0, 16));
      if (old >= 0 && old !== i) result.push(`- ${queue.named(item)}｜清單位置由第 ${old + 1} 項移至第 ${i + 1} 項`);
    }
  }
  return result;
}

const DONE_COMMANDS = new Set(["report accept", "item close", "report submit"]);
/**
 * 範本 C: what moved since `since` (ms), what runs, what waits on the owner. The first line's sentence is the model's; the rest
 * is the state. 「要你」 is always the second line, so two lines tell the owner whether to read on.
 */
export function briefView(state, { since, now = Date.now(), names = new Map() }) {
  const say = (text) => expandCodes(text ?? "", names);
  const items = new Map((state.items ?? []).map((item) => [item.id, item]));
  const reports = new Map((state.reports ?? []).map((report) => [report.id, report]));
  const title = (item) => say(item.titleFull ?? item.title ?? "");
  const done = [];
  const seen = new Set();
  for (const event of state.events ?? []) {
    if (!DONE_COMMANDS.has(event.command) || Date.parse(event.occurredAt) < since) continue;
    const report = reports.get(event.result?.id);
    const item = items.get(report?.itemId ?? event.result?.id);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    const result = say(report?.summaryFull ?? report?.summary ?? "");
    const verdict = event.command === "report submit" ? "交件，等驗收" : "完成";
    done.push(`- ${title(item)}｜${verdict}${result ? `：${result}` : ""}${report?.evidence?.[0] ? `｜看 ${report.evidence[0]}` : ""}`);
  }
  const active = (state.runs ?? []).filter(activeRun);
  const running = active.filter((run) => run.status === "running").map((run) => {
    const item = items.get(run.itemId);
    return `- ${item ? title(item) : say(run.labelFull ?? run.label ?? "")}｜${run.executor?.id ?? "?"}｜已跑 ${age(run.startedAt, now)}`;
  });
  const doing = (state.items ?? []).filter((item) => item.kind === "leaf" && item.status === "doing" && !active.some((run) => run.itemId === item.id))
    .map((item) => `- ${title(item)}｜總指揮自己做`);
  const { answer, accept, glance } = pendingForOwner(state, { now, say });
  const mine = [...answer, ...accept, ...glance];
  return [
    "# ✅ 回報｜<一句話：這輪做完什麼>",
    `要你：${mine.length ? `${mine.length} 件，見下` : "沒有"}`,
    "",
    `**做完（${done.length}）**`,
    ...(done.length ? done.slice(0, 5) : ["沒有。"]),
    ...(done.length > 5 ? [`- 還有 ${done.length - 5} 項`] : []),
    "",
    `**在跑（${running.length + doing.length}）**`,
    ...(running.length + doing.length ? [...running, ...doing] : ["沒有。"]),
    ...unconfirmedLines(active, { items, named: title, say }),
    ...(mine.length ? ["", `**要你（${mine.length}）**`, ...mine.flatMap((entry) => entry.kind === "question" ? entry.card.map((line, i) => (i ? `   ${line}` : `- ${line}`)) : [`- ${entry.row}`])] : []),
  ].join("\n");
}

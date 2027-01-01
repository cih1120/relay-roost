// The one format for everything the owner reads about what waits on them: the question card (範本 B) and the 待決 row.
// The panel, 「狀況」, pending-owner.md, the menus and the handoff all print through here; `task question ask` refuses a
// question this file calls incomplete, and the tests reject a row it calls broken. Ids stay out of that view.
import { activeRun } from "./task-runs.mjs";
import { currentReport } from "./task-completion.mjs";
import { ownerName, ownerWaits } from "./owner-name.mjs";
import { groupNameOf, namedItem, waitsOnOwner } from "./task-fork-lines.mjs";

/** What a question must carry so it reads alone, after any number of commander handoffs. */
export const CARD_FIELDS = Object.freeze([
  ["subject", "--subject", "標題：問題本身，單獨看就知道要決定哪件事（例：結帳改版：舊版按鈕要保留嗎？）"],
  ["situation", "--situation", "現況：現在是什麼情形，寫出日期、數字或票名"],
  ["consequences", "--consequence", "每個選項選了會怎樣，照選項順序各一個"],
  ["ifUnanswered", "--if-unanswered", "不回答的話：總指揮會怎麼做"],
]);
// A menu header holds about 12 characters, too short for the question itself: it names the thing and the text asks.
export const MENU_HEADER_HINT = "header 寫要決定的東西，用短名稱（例：登入頁改版）；完整問題寫在 question";
// A menu is answered on the spot, so it states its own situation and has no 不回答 branch; it still names its subject and consequences.
const MENU_OPTIONAL = new Set(["situation", "ifUnanswered"]);

// Ids only an agent can look up: uuids, hash or id prefixes (7+ hex with a digit and a letter), menu and claim question ids.
// Ticket and MR numbers are names the owner can search, and the name table turns them into words.
const INTERNAL_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|(?<![0-9A-Za-z])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,}(?![0-9A-Za-z])|\bclaim-[0-9a-f]{12}\b|\bauq-toolu_[0-9A-Za-z_-]+/;
export const internalId = (text) => (typeof text === "string" ? INTERNAL_ID.exec(text)?.[0] ?? null : null);
/**
 * Free text a commander wrote (a next step, a waiting note, a report summary) with its internal ids taken out, for the
 * views the owner reads: 「補項（1a2b3c4d，報告 5e6f7a8b 待看）」 → 「補項（報告待看）」. Questions are refused with ids instead.
 */
export function withoutIds(text) {
  if (typeof text !== "string" || !internalId(text)) return text;
  return text.replace(new RegExp(` ?(?:${INTERNAL_ID.source})`, "g"), "")
    .replace(/([（(])[\s，,、；;]+/g, "$1").replace(/[\s，,、；;]+([）)])/g, "$1").replace(/[（(]\s*[）)]/g, "")
    .replace(/\s*([，,、；;])(?:\s*[，,、；;])+/g, "$1").replace(/ {2,}/g, " ").trim();
}

// A subject that ends in a count (「結案 2 項」) names no work; a question may end in one (「先做哪 3 項？」).
const COUNT_SUBJECT = /(?:\d+|(?<!第)[兩二三四五六七八九十百]+)\s*[項件個題筆張條份]\s*[）)]?$/;
/** Why a subject cannot stand alone in the panel, with a rewritten example; null when it can. */
export function subjectProblem(subject, { menu = false } = {}) {
  const title = oneLine(subject);
  return COUNT_SUBJECT.test(title) ? `標題「${title}」只寫了項數，看不出是哪件事：${menu ? "改成那件事的名稱，項數寫進 question（例：「做完的工作」）" : "改成問題本身，項數寫進現況（例：「做完的工作要結案嗎？」）"}` : null;
}
/** Whether the subject alone says what is decided; a menu header never does, however it ends (「現在更新嗎？」). */
const asksByItself = (question) => question.via !== "menu" && /[?？]$/.test(oneLine(question.subject));

const filled = (value) => typeof value === "string" && value.trim() !== "";
const oneLine = (value) => String(value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();

/** The card's parts, read from a question as stored; older questions fall back to their full text and options. */
export function cardOf(question) {
  const labels = question.optionsFull ?? question.options ?? [];
  const consequences = Array.isArray(question.consequences) ? question.consequences : [];
  return {
    subject: question.subject ?? "",
    text: question.textFull ?? question.text ?? "",
    situation: question.situation ?? "",
    ifUnanswered: question.ifUnanswered ?? "",
    via: question.via ?? null,
    options: labels.map((label, i) => ({ label, consequence: consequences[i] ?? "", recommended: label === question.recommendation || question.options?.[i] === question.recommendation })),
  };
}

/** The card fields a question still lacks, as `[field, flag, hint]`; empty when it reads alone. */
export function missingCardFields(question) {
  const card = cardOf(question);
  return CARD_FIELDS.filter(([field]) => {
    if (card.via === "menu" && MENU_OPTIONAL.has(field)) return false;
    if (field === "consequences") return card.options.some((option) => !filled(option.consequence));
    return !filled(card[field]);
  });
}

/** Every owner-facing field of a question that carries an internal id, as `[label, id]`. */
export function cardInternalIds(question) {
  const card = cardOf(question);
  const fields = [["對象", card.subject], ["題目", card.text], ["現況", card.situation], ["不回答的話", card.ifUnanswered],
    ...card.options.flatMap((option, i) => [[`選項 ${i + 1}`, option.label], [`選項 ${i + 1} 的後果`, option.consequence]])];
  return fields.flatMap(([label, value]) => { const id = internalId(value); return id ? [[label, id]] : []; });
}

/** The refusal for a question that would not read alone: what is missing and how a complete one is written. */
export function cardRefusal(question) {
  const missing = missingCardFields(question);
  const ids = cardInternalIds(question);
  const vague = subjectProblem(question.subject, { menu: question.via === "menu" });
  if (!missing.length && !ids.length && !vague) return null;
  return [
    "題目要寫完整才能登記，這次沒有寫入。",
    ...missing.map(([, flag, hint]) => `缺 ${flag}：${hint}`),
    ...(vague ? [vague] : []),
    ...ids.map(([label, id]) => `${label}有內部編號「${id}」：本人查不到，改寫成名稱`),
    "範例：task question ask --subject '結帳改版：舊版按鈕要保留嗎？' --text '新版結帳頁上線後，舊版按鈕要先保留還是直接拿掉？' --situation '新版已在測試站；還有一成的人用舊版' --option '先保留按鈕' --consequence '可以隨時切回，要多維護一版' --option '直接拿掉' --consequence '少維護一版，切不回去' --recommend '先保留按鈕' --if-unanswered '照建議做，兩週後再拿掉'",
  ].join("\n");
}

const letter = (i) => String.fromCharCode(97 + i);
const UNKNOWN = "（沒寫，待總指揮補）";

/** 範本 B: the full card, the same lines in every view. `say` names the codes from the notes' name table. */
export function questionCard(question, { say = (text) => text } = {}) {
  const card = cardOf(question);
  // A question that already opens with its own title is not printed twice.
  const titled = card.subject && !oneLine(card.text).startsWith(oneLine(card.subject));
  const head = `${card.options.length ? "【要你決定】" : "【要你回答】"}${titled ? `${say(oneLine(card.subject))}：` : ""}${say(oneLine(card.text))}`;
  const lines = [head];
  if (card.situation || card.via !== "menu") lines.push(`現況：${card.situation ? say(oneLine(card.situation)) : UNKNOWN}`);
  if (card.options.length) {
    lines.push("要選：");
    card.options.forEach((option, i) => lines.push(`  ${letter(i)}. ${say(oneLine(option.label))}${option.recommended ? "（建議）" : ""} — ${option.consequence ? say(oneLine(option.consequence)) : UNKNOWN}`));
  }
  if (card.ifUnanswered || card.via !== "menu") lines.push(`不回答的話：${card.ifUnanswered ? say(oneLine(card.ifUnanswered)) : UNKNOWN}`);
  return lines;
}

// The 待決 rows, in the order the panel and 「狀況」 list them.
export const PENDING_GROUPS = Object.freeze([["answer", "要回答"], ["accept", "要驗收"], ["glance", "要看一眼"]]);
// The first cell of a row: what the owner does. 要選 and 要回答 both sit in 要回答.
export const ROW_ACTIONS = Object.freeze({ 要選: "answer", 要回答: "answer", 要驗收: "accept", 要看一眼: "glance" });

/** 「<動作>｜<對象>[｜<補充>…]」: one line, the thing named in the second cell, no internal ids. */
export function pendingRow(action, object, ...extra) {
  return [action, oneLine(object), ...extra.map(oneLine).filter(Boolean)].join("｜");
}

/** A question's 待決 row: 要選｜<標題>｜建議 <選項>; a subject that is not itself a question, and every menu header, is followed by the question text. */
export function questionRow(question, { say = (text) => text } = {}) {
  const card = cardOf(question);
  const recommended = card.options.find((option) => option.recommended);
  const object = asksByItself(question) ? say(card.subject) : `${card.subject ? `${say(card.subject)}：` : ""}${say(card.text)}`;
  return pendingRow(card.options.length ? "要選" : "要回答", object, recommended ? `建議 ${say(recommended.label)}` : "");
}

/** Why a 待決 row breaks the rule; empty when it keeps it. */
export function rowProblems(row) {
  const problems = [];
  if (typeof row !== "string" || !row.trim()) return ["空白列"];
  if (/[\r\n\t]/.test(row)) problems.push("列裡有換行或 tab");
  const [action, object = ""] = row.split("｜");
  if (!Object.hasOwn(ROW_ACTIONS, action)) problems.push(`第一格要是 ${Object.keys(ROW_ACTIONS).join("／")}，不是「${action}」`);
  if (!object.trim()) problems.push("第二格要寫出對象（票名或事情名）");
  const id = internalId(row);
  if (id) problems.push(`有內部編號「${id}」`);
  return problems;
}

const CLOSED = new Set(["done", "cancelled"]);
// A leaf whose waiting text names the owner; parked leaves were put aside on purpose and are not pending.
export const age = (stamp, now) => {
  const then = Date.parse(stamp);
  if (!Number.isFinite(then)) return "";
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  return minutes < 60 ? `${minutes} 分` : minutes < 2880 ? `${Math.floor(minutes / 60)} 小時` : `${Math.floor(minutes / 1440)} 天`;
};

const underLine = (group) => (group ? [`大項：${group}`] : []);
const requested = (item) => String(item.review?.requestedAt ?? "");
/**
 * Leaves waiting for the owner's acceptance, one row per thing: leaves under
 * the same group, or whose reports point at the same evidence (page or file), are one row. The newest report stands for the
 * row; an older pending report on the same evidence is an earlier version it replaces. Commander-reviewed steps never get here.
 */
function acceptRows(waiting, { items, reports, title, named, groupOf, ownTitles, say, now }) {
  const parent = new Map();
  const find = (key) => { while (parent.get(key) !== key) key = parent.get(key); return key; };
  const join = (a, b) => { parent.set(find(a), find(b)); };
  const evidenceOf = (item) => reports.get(item.review?.reportId)?.evidence ?? [];
  for (const item of waiting) {
    parent.set(item.id, item.id);
    for (const key of [item.parentId && `group:${item.parentId}`, ...evidenceOf(item).map((file) => `file:${file}`)].filter(Boolean)) {
      if (!parent.has(key)) parent.set(key, key);
      join(item.id, key);
    }
  }
  const bundles = new Map();
  for (const item of waiting) {
    const root = find(item.id);
    if (!bundles.has(root)) bundles.set(root, []);
    bundles.get(root).push(item);
  }
  const previous = new Map();
  const seenCurrent = new Set();
  for (const report of reports.values()) {
    const item = items.get(report.itemId);
    if (!item?.review || seenCurrent.has(item.id)) continue;
    if (item.review.reportId === report.id) seenCurrent.add(item.id);
    else if (currentReport(item, report) && report.outcome === "success" && report.acceptance?.status !== "withdrawn")
      previous.set(item.id, report);
  }
  return [...bundles.values()].map((members) => {
    members.sort((a, b) => requested(a).localeCompare(requested(b)));
    const newest = members.at(-1);
    const report = reports.get(newest.review?.reportId) ?? {};
    const evidence = report.evidence?.[0] ?? null;
    const shared = new Set(evidenceOf(newest));
    const replaced = members.filter((item) => item !== newest && evidenceOf(item).some((file) => shared.has(file)));
    const together = members.filter((item) => !replaced.includes(item));
    const group = together.every((item) => item.parentId && item.parentId === newest.parentId) && together.length > 1 ? items.get(newest.parentId) : null;
    const name = group && !ownTitles ? title(group) : named(newest);
    const under = groupOf(newest);
    const summary = say(report.summaryFull ?? report.summary ?? "");
    const prior = previous.get(newest.id);
    const comparison = prior ? `上次：${say(prior.summaryFull ?? prior.summary ?? "未附摘要")}｜本次：${summary || "差異待核對"}` : "";
    const waited = age(members[0].review?.requestedAt, now);
    const extra = [together.length > 1 && `${together.length} 項一起驗`, replaced.length && `新版取代舊版 ${replaced.length} 份`].filter(Boolean).join("、");
    return { key: `accept:${newest.id}`, kind: "accept", id: newest.id, item: newest, items: together, replaced, report, evidence, comparison, under,
      row: pendingRow("要驗收", name, comparison || summary, extra, waited ? `等了 ${waited}` : ""),
      card: [`【要你驗收】${name}`, ...underLine(under), ...(comparison ? [comparison] : summary ? [`結果：${summary}`] : []), evidence ? `看：${evidence}` : "看：（沒有登記報告）",
        ...(together.length > 1 ? [`一起驗：${together.map((item) => `${title(item)}${evidenceOf(item)[0] && evidenceOf(item)[0] !== evidence ? `（看 ${evidenceOf(item)[0]}）` : ""}`).join("、")}`] : []), ...(replaced.length ? [`舊版（已被這份取代）：${replaced.length} 份`] : []), ...(waited ? [`等了 ${waited}`] : [])] };
  }).sort((a, b) => requested(a.items[0]).localeCompare(requested(b.items[0])));
}

/**
 * What waits on the owner in a task, in the three 待決 groups, each entry `{key, kind, row, card, ...}`: open questions (要回答),
 * leaves waiting for their acceptance (要驗收), leaves whose waiting text names them (要看一眼). 「狀況」 and the panel both list
 * these; the panel adds the sessions that show them a menu or a permission prompt to 要看一眼.
 */
// A record the board cannot read (null, not an object) is skipped here, as the board skips it.
const records = (value) => (Array.isArray(value) ? value.filter((entry) => entry && typeof entry === "object") : []);
/** `ownTitles` is the panel: a row names the item alone, and its group moves into the card and `under`. */
export function pendingForOwner(source, { now = Date.now(), say: named0 = (text) => text, ownTitles = false } = {}) {
  const say = (text) => withoutIds(named0(text));
  const state = { ...source, items: records(source.items), reports: records(source.reports), questions: records(source.questions), lines: records(source.lines) };
  const items = new Map(state.items.map((item) => [item.id, item]));
  const reports = new Map(state.reports.map((report) => [report.id, report]));
  const title = (item) => say(item.titleFull ?? item.title ?? "");
  const lines = new Map(state.lines.map((line) => [line.id, line]));
  const named = (item) => (ownTitles ? title(item) : namedItem(state, item, { items, lines, say }));
  const groupOf = (item) => (ownTitles ? groupNameOf(state, item, { items, lines, say }) : "");
  const next = (item) => say(item.nextActionFull ?? item.nextAction ?? "");
  const leaves = (state.items ?? []).filter((item) => item.kind === "leaf" && !CLOSED.has(item.status));
  const answer = (state.questions ?? []).filter((question) => question.status === "open")
    .map((question) => ({ key: `question:${question.id}`, kind: "question", id: question.id, row: questionRow(question, { say }), wholeTitle: question.via === "menu" || asksByItself(question), asks: say(cardOf(question).text), card: questionCard(question, { say }) }));
  const owner = ownerName(), waits = ownerWaits(owner);
  const active = new Set(records(source.runs).filter(activeRun).map((run) => run.itemId));
  const reviewing = leaves.filter((item) => {
    if (item.status !== "review" || item.review?.reviewer !== owner) return false;
    const report = reports.get(item.review.reportId);
    return report && report.itemId === item.id && !report.history && currentReport(item, report)
      && (!report.acceptance || report.acceptance.status === "pending")
      && !active.has(item.id);
  });
  const accept = acceptRows(reviewing, { items, reports, title, named, groupOf, ownTitles, say, now });
  const glance = leaves.filter((item) => waitsOnOwner(item, next(item), waits))
    .map((item) => {
      const under = groupOf(item);
      const why = say(item.waitingOnFull ?? item.waitingOn ?? "") || next(item);
      return { key: `glance:${item.id}`, kind: "glance", id: item.id, item, under, row: pendingRow("要看一眼", named(item), why), card: [`【要你看一眼】${named(item)}`, ...underLine(under), `卡在：${why}`] };
    });
  return { answer, accept, glance };
}

// Not started or stopped: only these wait for an answer. A running item keeps its own row, so a failing CI stays in sight.
const HELD = new Set(["queued", "todo", "waiting", "blocked", "parked"]);
/**
 * The panel's shorter 待決: an item an open question points at folds into that question, and looks that wait for the same
 * words become one row. `covered` holds the ids the questions stand for. Titles only; no item's state changes.
 */
export function foldPending(source, { answer, accept, glance }, { say: named = (text) => text } = {}) {
  const say = (text) => withoutIds(named(text));
  const title = (item) => say(item.titleFull ?? item.title ?? "");
  const items = new Map(records(source.items).map((item) => [item.id, item]));
  const covered = new Set();
  const questions = new Map(records(source.questions).map((question) => [question.id, question]));
  const asked = answer.map((row) => {
    const held = [...new Set(questions.get(row.id)?.affectedItemIds ?? [])].map((id) => items.get(id))
      .filter((item) => item?.kind === "leaf" && HELD.has(item.status) && !covered.has(item.id));
    for (const item of held) covered.add(item.id);
    if (!held.length) return row;
    const members = held.map(title);
    return { ...row, items: held, members, card: [...row.card, `等這題的 ${held.length} 項：`, ...members.map((name) => `  ${name}`)] };
  });
  const alike = new Map();
  for (const row of glance.filter((entry) => !covered.has(entry.id))) {
    const waits = say(row.item.waitingOnFull ?? row.item.waitingOn ?? "").trim();
    alike.set(waits || row.key, [...(alike.get(waits || row.key) ?? []), { ...row, waits }]);
  }
  const looks = [...alike.values()].map((group) => {
    const [{ waits, under, ...row }] = group;
    if (group.length < 2) return { ...row, under };
    const members = group.map((entry) => title(entry.item));
    const name = waits.replaceAll("｜", "，");
    return { ...row, items: group.map((entry) => entry.item), members, row: pendingRow("要看一眼", name, `${group.length} 項`), card: [`【要你看一眼】${name}`, `${group.length} 項：`, ...members.map((one) => `  ${one}`)] };
  });
  return { answer: asked, accept, glance: looks, covered };
}

/** The four numbers at the top of 「狀況」 (its second line and 在跑 heading), which the focus band shows as one line. */
export function statusCounts(source, { now = Date.now() } = {}) {
  const { answer, accept, glance } = pendingForOwner(source, { now });
  const runs = records(source.runs).filter(activeRun);
  const doing = records(source.items).filter((item) => item.kind === "leaf" && item.status === "doing" && !runs.some((run) => run.itemId === item.id));
  return { answer: answer.length, accept: accept.length, oldest: accept.length ? age(accept[0].items[0].review?.requestedAt, now) : "", glance: glance.length, running: runs.filter((run) => run.status === "running").length + doing.length };
}

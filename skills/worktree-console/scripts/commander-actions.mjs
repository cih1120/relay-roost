import { acceptable, acceptableUnder } from "./task-accept.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkMutation, isTakeover, newestTakeover, normalize, readCommanderScope, scopeStatePath, targetFromTerminal } from "./commander-scope.mjs";
import { consoleHome, isConsole, KEEPALIVE_TEXT, readKeepalive, watcherPrompt } from "./lib.mjs";
import { ownerName } from "./owner-name.mjs";
import { KEEPALIVE_AFTER_MS, sessionEntries } from "./keepalive.mjs";
import { promptText, readEntries } from "./log.mjs";
import { readTask } from "./task-store.mjs";
import { isRexHandle } from "./rex.mjs";
import { configText, userConfig } from "./user-config.mjs";
import { limitRelayDue, relayAllowed } from "./limit-relay.mjs";
import { truthy } from "../../../hooks/auto-handoff.mjs";
import { handoffFolder, latestHandoff } from "../../../hooks/handoff-rolling.mjs";

const HOUR_MS = 60 * 60 * 1000;
const HANDOFF_TIMEOUT_MS = 15 * 60 * 1000;
// The only texts the panel may send; anything else is refused before delivery. 回座 is sent by the panel's 回座 press, so the
// commander answers it as if the owner had typed it. align and tidy are the 整理文件／清舊線 presses; config.json's
// commanderTexts may word those two for a skill of the user's own.
const SAY_TEXTS = Object.freeze({
  status: "狀況",
  continue: "繼續",
  back: "回座",
  align: "比對這個任務的文件、帳本與面板，列出對不上的地方並修正",
  tidy: "關掉已結案的工作線與閒置的 worker 分頁，再用 task-clean 預覽可以清掉的舊檔",
});
const CUSTOM_TEXTS = ["align", "tidy"];
const sayText = (key) => (CUSTOM_TEXTS.includes(key) && configText(userConfig().commanderTexts?.[key])) || SAY_TEXTS[key];
const CONSOLE_SCRIPT = fileURLToPath(new URL("./console.mjs", import.meta.url));
const clock = (at) => new Date(at).toTimeString().slice(0, 5);
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code === "ENOENT") return {}; throw e; } };
function save(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(state)); fs.renameSync(temp, file); }
  finally { try { fs.unlinkSync(temp); } catch {} }
}

// Older versions created the lock empty and wrote the pid after; one that died in between left a lock nobody reclaimed,
// refusing every panel action and limit relay. Past this age an empty lock is nobody's.
const EMPTY_LOCK_STALE_MS = 60 * 1000;
function heldByNobody(lock) {
  try {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return Date.now() - fs.statSync(lock).mtimeMs >= EMPTY_LOCK_STALE_MS;
    process.kill(pid, 0);
    return false;
  } catch (err) { return err.code === "ESRCH"; }
}
export function acquireCommanderActionLock(scope) {
  const lock = scopeStatePath(consoleHome(), "commander-actions.json.lock", scope);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    // Linked into place with the pid already written, so the lock never exists empty.
    const temp = `${lock}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, String(process.pid));
      fs.linkSync(temp, lock);
      return { ok: true, release: () => fs.unlinkSync(lock) };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (!heldByNobody(lock)) return { ok: false };
      try { fs.unlinkSync(lock); } catch { return { ok: false }; }
    } finally { try { fs.unlinkSync(temp); } catch {} }
  }
  return { ok: false };
}

// Only the task's newest takeover may open the next commander on a limit stop: a relayed-away predecessor still has
// its registry entry and its own panel, and one that also hit the limit must not open a second successor.
// A task with no takeover yet relays as before; an unreadable record relays nobody.
function mayRelay(ctx) {
  let newest;
  try { newest = newestTakeover(ctx.scope.task); } catch { return false; }
  return !newest || isTakeover(newest, { sessionId: ctx.sessionId, pane: ctx.target.handle, socket: process.env.HERDR_SOCKET_PATH, scope: process.env.HERDR_SESSION ?? "" });
}

// The three ids differ in practice when one pane runs several Claude sessions in a row; naming them shows which one is stale.
const identityChanged = (registered, live) => `總指揮 session 身分已變更：登記檔 ${registered || "（空）"}、herdr ${live || "（空）"}、本 session ${process.env.CLAUDE_CODE_SESSION_ID || "（未知）"}；本 session 確實是總指揮時執行 console.mjs identity --sync`;
export function commanderContext(manager, snap = manager.snapshot()) {
  const handle = manager.selfHandle();
  const terminal = snap.terminals.find((t) => t.handle === handle);
  const agent = snap.ps.flatMap((w) => w.agents ?? []).find((a) => a.paneKey === `${terminal?.tabId}:${terminal?.leafId}`);
  const scope = readCommanderScope({ selfHandle: handle, sessionId: terminal?.sessionId || agent?.sessionId || process.env.CLAUDE_CODE_SESSION_ID });
  const identity = scope.identity;
  const sessionId = terminal?.sessionId || agent?.sessionId;
  const reason = scope.reason || (!scope.task || !identity || identity.selfHandle !== handle || !isConsole(handle)
    || identity.socketPath !== normalize(process.env.HERDR_SOCKET_PATH) || identity.socketSession !== (process.env.HERDR_SESSION ?? "")
    ? "只有綁定本任務的總指揮視窗可以操作"
    : !sessionId || identity.sessionId !== sessionId ? identityChanged(identity.sessionId, sessionId) : null);
  return { scope, terminal, agent, sessionId, reason, target: terminal ? targetFromTerminal(terminal, agent) : null };
}

function blocked(ctx, now, kept) {
  if (ctx.reason) return ctx.reason;
  if (!ctx.agent || !["done", "idle", "waiting"].includes(ctx.agent.state) || ctx.agent.toolName === "AskUserQuestion" || ctx.agent.toolName === "ask_question") return "這輪結束後可操作";
  if (kept) return "上游正在保溫或自動交棒，暫停操作";
  return null;
}
function entriesOf(ctx) {
  if (!ctx.target) return [];
  if (ctx.entries === undefined) ctx.entries = (ctx.agent?.transcript ? readEntries(ctx.agent.transcript) : sessionEntries({ path: ctx.target.cwd }, { handle: ctx.target.handle, agent: ctx.agent })) ?? [];
  return ctx.entries;
}
// On a busy machine the screen check gives up before the words show; this session's own transcript then says they arrived.
const arrivedLate = (ctx, last) => last?.kind === "say" && last.state === "uncertain" && entriesOf(ctx).some((entry) => entry.type === "user" && !entry.isSidechain
  && Date.parse(entry.timestamp) >= last.at && promptText(entry)?.trim() === sayText(last.say));
function deadline(ctx) {
  if (!ctx.target) return null;
  const entries = entriesOf(ctx);
  const entry = entries?.findLast((e) => e.type === "assistant" && !e.isSidechain && e.message?.usage && e.message.model !== "<synthetic>");
  const at = typeof entry?.timestamp === "number" ? entry.timestamp : Date.parse(entry?.timestamp);
  return Number.isFinite(at) ? at + HOUR_MS : null;
}
function confirmed(handoff, now) {
  if (!handoff) return null;
  let written = false;
  try { const stat = fs.statSync(handoff.path); written = stat.isFile() && stat.mtimeMs > handoff.sentAt; } catch {}
  return { ...handoff, state: written ? "confirmed" : handoff.state === "failed" || now - handoff.sentAt >= HANDOFF_TIMEOUT_MS ? "failed" : handoff.state === "uncertain" ? "uncertain" : now > handoff.sentAt ? "writing" : "sent" };
}
// The first open question, only when it carries a recommendation that is one of its own options; the answer is that option, never a made-up one.
function recommendOf(ctx) {
  if (ctx.reason) return null;
  let question;
  try { question = readTask(ctx.scope.task).questions?.find((entry) => entry.status === "open"); } catch { return null; }
  const answer = question?.recommendation;
  if (typeof answer !== "string" || !answer) return null;
  return [...(question.optionsFull ?? []), ...(question.options ?? [])].includes(answer) ? { id: question.id, answer } : null;
}
// What the panel's accept / return buttons may act on, re-read from the task each time: a round's reports or one report.
function acceptTargets(ctx, { round, reportId }) {
  if (ctx.reason) return null;
  let state;
  try { state = readTask(ctx.scope.task); } catch { return null; }
  if (round) {
    const reports = acceptableUnder(state, round).map((entry) => entry.reportId);
    return reports.length ? { round, reports } : null;
  }
  const report = (state.reports ?? []).find((entry) => entry.id === reportId);
  return report && acceptable(state, report) ? { reports: [report.id] } : null;
}
function taskViaCli(root, args) {
  const run = spawnSync(process.execPath, [CONSOLE_SCRIPT, "task", ...args, "--dir", root], { encoding: "utf8", timeout: 20000, killSignal: "SIGKILL" });
  if (run.status !== 0) throw new Error(`${run.stdout}${run.stderr}`.trim().split("\n").at(-1) || "寫入失敗");
}
function answerViaCli(root, id, answer) {
  const run = spawnSync(process.execPath, [CONSOLE_SCRIPT, "task", "question", "answer", "--dir", root, "--id", id, `--answer=${answer}`], { encoding: "utf8", timeout: 20000, killSignal: "SIGKILL" });
  if (run.status !== 0) throw new Error(`${run.stdout}${run.stderr}`.trim().split("\n").at(-1) || "回答失敗");
}
// A commander-open run takes longer than a panel command may (ready and delivery each wait up to a minute), so it runs
// detached and the status reads its log: `terminal:` is a success, `commander-open 失敗` a refusal, nothing yet still opening.
const NEXT_COOLDOWN_MS = 10 * 60 * 1000;
function openNextViaCli(task, { notes, handoff, log }) {
  const out = fs.openSync(log, "w");
  try {
    const child = spawn(process.execPath, [CONSOLE_SCRIPT, "commander-open", "--dir", task, ...(notes ? ["--notes", notes] : []), ...(handoff ? ["--handoff", handoff] : [])],
      { detached: true, stdio: ["ignore", out, out] });
    child.once("error", (error) => { try { fs.appendFileSync(log, `commander-open 失敗：啟動：${error.message}\n`); } catch {} });
    child.unref();
  } finally { fs.closeSync(out); }
}
// Ready and delivery each wait a minute; a run with no verdict well past that died without printing one.
const NEXT_SILENT_MS = 5 * 60 * 1000;
function nextOutcome(next, now = Date.now()) {
  if (!next) return null;
  let text = "";
  try { text = fs.readFileSync(next.log, "utf8"); } catch {}
  const pane = /^terminal: (\S+)$/m.exec(text)?.[1];
  if (pane) return { ...next, state: "opened", pane, name: /^name: (.+)$/m.exec(text)?.[1] ?? null };
  const failure = /^commander-open 失敗：(.+)$/m.exec(text)?.[1];
  if (failure) return { ...next, state: "failed", reason: failure };
  return now - next.at > NEXT_SILENT_MS ? { ...next, state: "failed", reason: `5 分鐘沒有結果，請看 ${next.log}` } : { ...next, state: "opening" };
}
function nextBlocked(state, now, reason, handoff) {
  if (reason) return reason;
  if (handoff && ["sent", "writing"].includes(handoff.state)) return "交接文件撰寫中，寫完再開";
  const next = nextOutcome(state.next, now);
  if (next?.state === "opening") return "下一任開啟中";
  if (next?.state === "opened" && now - next.at < NEXT_COOLDOWN_MS) return `${clock(next.at)} 已開下一任（${next.pane}）`;
  return null;
}
function view(ctx, state, now, kept) {
  const until = deadline(ctx);
  const reason = blocked(ctx, now, kept);
  return {
    pin: !!state.pin,
    pingUntil: until == null ? null : clock(until),
    pingBlocked: reason || (until == null ? "快取到期時間不明" : now >= until ? "快取已過期" : null),
    handoffBlocked: reason,
    sayBlocked: reason || (state.sayStopAt !== undefined && state.sayStopAt === ctx.agent?.stateStartedAt ? "這次停下已送出，不重送" : null),
    recommend: recommendOf(ctx),
    handoff: confirmed(state.handoff, now),
    nextBlocked: nextBlocked(state, now, reason, confirmed(state.handoff, now)),
    next: nextOutcome(state.next, now),
    lastAction: state.lastAction ?? null,
  };
}

export async function commanderAction(manager, kind = "status", { pin, say, questionId, answer, round, reportId, expect, runTask, openNext, now = Date.now(), deliver, snapshot } = {}) {
  const ctx = commanderContext(manager, kind === "poll" ? snapshot : undefined);
  if (ctx.reason) return { ok: false, reason: ctx.reason };
  const file = scopeStatePath(consoleHome(), "commander-actions.json", ctx.scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = acquireCommanderActionLock(ctx.scope);
  if (!lock.ok) {
    const state = read(file);
    return { ...view(ctx, state, now, readKeepalive(ctx.scope)[ctx.target.paneKey]), lastAction: { kind: state.lastAction?.kind || "upstream", at: now, ok: null, reason: null }, ok: false, reason: "送出中…" };
  }
  try {
    const stored = read(file);
    // The limit relay's attempts outlive a session id change, so a resumed or re-synced commander does not open a second one.
    const state = stored.sessionId === ctx.sessionId ? stored : { sessionId: ctx.sessionId, ...(stored.relay ? { relay: stored.relay } : {}) };
    const kept = readKeepalive(ctx.scope)[ctx.target.paneKey];
    if (state.lastAction?.ok === null) {
      state.lastAction = { ...state.lastAction, ok: false, state: "uncertain", reason: "結果不明", resolvedAt: now };
      if (state.handoff) state.handoff.state = "uncertain";
      save(file, state);
    }
    const resolved = confirmed(state.handoff, now);
    if (resolved && resolved.state !== state.handoff.state) {
      state.handoff = { ...resolved, changedAt: now };
      save(file, state);
    }
    if (arrivedLate(ctx, state.lastAction)) {
      state.lastAction = { ...state.lastAction, ok: true, state: "confirmed", reason: null };
      save(file, state);
    }
    let current = view(ctx, state, now, kept);
    if (state.pingStopAt !== undefined && state.pingStopAt === ctx.agent?.stateStartedAt) current.pingBlocked ||= "這次停下已送出 Ping，結果不明時不重送";
    let relay = null;
    if (kind === "poll") {
      const stop = limitRelayDue(entriesOf(ctx), now);
      relay = stop && !truthy(process.env.AUTO_HANDOFF_OFF) && !isRexHandle(ctx.target?.handle) && !current.nextBlocked && mayRelay(ctx) && relayAllowed(stop, { attempt: state.relay, manual: state.next }, now, nextOutcome) ? stop : null;
      if (relay) {
        const tries = state.relay?.resetAt === relay.resetAt ? state.relay.tries + 1 : 1;
        state.relay = { resetAt: relay.resetAt, tries, at: now, log: null };
        save(file, state);
        kind = "next";
      }
      else {
        if (!state.pin || current.pingBlocked || kept || watcherPrompt(ctx.agent?.prompt)
          || typeof ctx.agent?.stateStartedAt !== "number" || now - ctx.agent.stateStartedAt < KEEPALIVE_AFTER_MS
          || state.pingAttemptStopAt === ctx.agent.stateStartedAt) return { ok: true, ...current };
        kind = "ping";
      }
    }
    if (kind === "status") return { ok: true, ...current };
    const fail = (reason) => {
      state.lastAction = { kind, at: now, ok: false, reason, ...(relay ? { auto: "limit" } : {}) };
      save(file, state);
      return { ok: false, ...view(ctx, state, now, kept), reason };
    };
    if (kind === "pin") {
      if (typeof pin !== "boolean") return fail("用法：console.mjs commander-pin on|off");
      const decision = checkMutation(manager, { handle: ctx.target.handle }, { sessionId: ctx.sessionId });
      if (!decision.ok) return fail(decision.reason);
      state.pin = pin;
      state.lastAction = { kind, at: now, ok: true, reason: null };
      save(file, state);
      return { ok: true, ...view(ctx, state, now, kept) };
    }
    // The owner's accept / return pressed on the panel: written straight to the task, never typed into the commander's tab.
    if (kind === "accept" || kind === "return") {
      if (kind === "return" && (round || !reportId)) return fail("退回一次只退一份報告");
      const live = acceptTargets(ctx, { round, reportId });
      if (!live) return fail("項目已變更，沒有寫入");
      // A round accepts only what was on screen when the owner pressed (expect); a report that arrived since stops it.
      const shown = typeof expect === "string" ? expect.split(",").filter(Boolean) : null;
      if (round && (!shown || [...shown].sort().join() !== [...live.reports].sort().join())) return fail("這一輪的待驗收報告已經變了，沒有寫入；看過新的再按");
      const fresh = commanderContext(manager);
      if (fresh.reason || fresh.scope.key !== ctx.scope.key || fresh.sessionId !== ctx.sessionId) return fail(fresh.reason || "總指揮 session 身分已變更");
      const again = acceptTargets(fresh, { round, reportId });
      if (!again || again.reports.join() !== live.reports.join()) return fail("項目已變更，沒有寫入");
      const decision = checkMutation(manager, { handle: ctx.target.handle }, { sessionId: ctx.sessionId });
      if (!decision.ok) return fail(decision.reason);
      const args = kind === "accept"
        ? ["report", "accept", ...(round ? ["--round", round, "--expect", again.reports.join(",")] : ["--id", reportId]), "--by", "owner", "--via", "panel"]
        : ["report", "reject", "--id", reportId, "--by", "owner", "--reason", `${ownerName()} 在面板退回，原因待本人在對話補`, "--via", "panel"];
      try { (runTask ?? taskViaCli)(ctx.scope.task, args); }
      catch (e) { return fail(e.message); }
      state.lastAction = { kind, at: now, ok: true, reason: null, count: again.reports.length };
      save(file, state);
      return { ok: true, ...view(ctx, state, now, kept) };
    }
    if (kind === "recommend") {
      const live = recommendOf(ctx);
      if (!live || live.id !== questionId) return fail("題目已變更，沒有可照推薦回答的待決題");
      const fresh = commanderContext(manager);
      if (fresh.reason || fresh.scope.key !== ctx.scope.key || fresh.sessionId !== ctx.sessionId) return fail(fresh.reason || "總指揮 session 身分已變更");
      const again = recommendOf(fresh);
      if (!again || again.id !== live.id || again.answer !== live.answer) return fail("題目已變更，沒有可照推薦回答的待決題");
      const decision = checkMutation(manager, { handle: ctx.target.handle }, { sessionId: ctx.sessionId });
      if (!decision.ok) return fail(decision.reason);
      try { (answer ?? answerViaCli)(ctx.scope.task, again.id, again.answer); }
      catch (e) { return fail(e.message); }
      state.lastAction = { kind, at: now, ok: true, reason: null };
      save(file, state);
      return { ok: true, ...view(ctx, state, now, kept) };
    }
    // The limit relay opens the next commander beside this one, on the newer of the formal and rolling handoffs; this one is never closed.
    if (kind === "next") {
      if (current.nextBlocked) return fail(current.nextBlocked);
      const fresh = commanderContext(manager);
      if (fresh.reason || fresh.scope.key !== ctx.scope.key || fresh.sessionId !== ctx.sessionId) return fail(fresh.reason || "總指揮 session 身分已變更");
      const decision = checkMutation(manager, { handle: ctx.target.handle }, { sessionId: ctx.sessionId });
      if (!decision.ok) return fail(decision.reason);
      const task = ctx.scope.task;
      const folder = handoffFolder(task);
      const handoff = latestHandoff(folder)?.file ?? null;
      const log = scopeStatePath(consoleHome(), "commander-next.log", ctx.scope);
      try { (openNext ?? openNextViaCli)(task, { notes: folder !== task ? folder : undefined, handoff, log }); }
      catch (e) { return fail(e.message); }
      state.next = { at: now, log, handoff, ...(relay ? { auto: "limit" } : {}) };
      if (relay) state.relay.log = log;
      state.lastAction = { kind, at: now, ok: true, reason: null, ...(relay ? { auto: "limit" } : {}) };
      save(file, state);
      return { ok: true, ...view(ctx, state, now, kept) };
    }
    if (kind === "say" && !Object.hasOwn(SAY_TEXTS, say ?? "")) return fail("用法：console.mjs commander-say --text status|continue|back|align|tidy");
    if (kind !== "ping" && kind !== "handoff" && kind !== "say") return fail("未知總指揮操作");
    const blockedBy = (view) => kind === "ping" ? view.pingBlocked : kind === "say" ? view.sayBlocked : view.handoffBlocked;
    if (blockedBy(current)) return fail(blockedBy(current));
    if (kind === "handoff" && current.handoff && !["confirmed", "failed"].includes(current.handoff.state)) return fail("handoff 文件仍在寫入中");
    let doc = null;
    if (kind === "handoff") {
      const highest = fs.readdirSync(ctx.scope.task).reduce((n, name) => Math.max(n, Number(/^handoff-v(\d+)\.md$/.exec(name)?.[1] ?? 0)), state.handoffNumber ?? 0);
      doc = path.join(ctx.scope.task, `handoff-v${highest + 1}.md`);
    }
    const fresh = commanderContext(manager);
    if (fresh.reason || fresh.scope.key !== ctx.scope.key || fresh.sessionId !== ctx.sessionId) return fail(fresh.reason || "總指揮 session 身分已變更");
    const liveKept = readKeepalive(ctx.scope)[ctx.target.paneKey];
    current = view(fresh, state, now, liveKept);
    const refusal = blockedBy(current);
    if (refusal) return fail(refusal);
    const decision = checkMutation(manager, { handle: ctx.target.handle }, { sessionId: ctx.sessionId });
    if (!decision.ok) return fail(decision.reason);
    const text = kind === "ping" ? KEEPALIVE_TEXT : kind === "say" ? sayText(say)
      : `請在本 session 留下 handoff 文件，使用繁體中文寫到這個確切路徑：${doc} 。假設 ${ownerName()} 很久之後才回來，請交代目前狀態、下一步與待釐清問題。只寫文件，不開新 session、不交棒、不切換對話、不關閉任何視窗或分頁；寫完就結束這輪。`;
    state.lastAction = { kind, at: now, ok: null, reason: null, ...(kind === "say" ? { say } : {}) };
    if (kind === "say") state.sayStopAt = ctx.agent.stateStartedAt;
    if (kind === "ping") {
      state.pingStopAt = ctx.agent.stateStartedAt;
      state.pingAttemptStopAt = ctx.agent.stateStartedAt;
    }
    if (kind === "handoff") {
      state.handoffNumber = Number(/handoff-v(\d+)\.md$/.exec(doc)[1]);
      state.handoff = { path: doc, sentAt: now, state: "sent" };
    }
    save(file, state);
    let result;
    try { result = await deliver(ctx.target.handle, text); }
    catch (e) { result = { verdict: "uncertain", reason: e.message }; }
    const ok = ["delivered", "queued"].includes(result.verdict);
    const rejected = result.accepted === false;
    state.lastAction = { kind, at: now, ok, state: ok ? "confirmed" : rejected ? "failed" : "uncertain", reason: ok ? null : rejected ? result.reason || "送出失敗" : "結果不明", ...(kind === "say" ? { say } : {}) };
    if (kind === "say" && rejected) delete state.sayStopAt;
    if (kind === "ping" && rejected) delete state.pingStopAt;
    if (kind === "handoff") state.handoff.state = ok ? "sent" : rejected ? "failed" : "uncertain";
    save(file, state);
    return { ok, ...view(ctx, state, now, liveKept), reason: state.lastAction.reason };
  } finally { lock.release(); }
}

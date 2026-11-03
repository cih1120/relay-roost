import fs from "node:fs";
import path from "node:path";
import { checkMutation, normalize, readCommanderScope, scopeStatePath, targetFromTerminal } from "./commander-scope.mjs";
import { consoleHome, isConsole, KEEPALIVE_TEXT, readKeepalive, watcherPrompt } from "./lib.mjs";
import { ownerName } from "./owner-name.mjs";
import { KEEPALIVE_AFTER_MS, sessionEntries } from "./keepalive.mjs";
import { readEntries } from "./log.mjs";

const HOUR_MS = 60 * 60 * 1000;
const HANDOFF_TIMEOUT_MS = 15 * 60 * 1000;
const clock = (at) => new Date(at).toTimeString().slice(0, 5);
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code === "ENOENT") return {}; throw e; } };
function save(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(state)); fs.renameSync(temp, file); }
  finally { try { fs.unlinkSync(temp); } catch {} }
}

export function acquireCommanderActionLock(scope) {
  const lock = scopeStatePath(consoleHome(), "commander-actions.json.lock", scope);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd;
    try {
      fd = fs.openSync(lock, "wx");
      fs.writeFileSync(fd, String(process.pid));
      fs.closeSync(fd);
      return { ok: true, release: () => fs.unlinkSync(lock) };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        const pid = Number(fs.readFileSync(lock, "utf8"));
        if (!Number.isInteger(pid) || pid <= 0) return { ok: false };
        process.kill(pid, 0);
        return { ok: false };
      } catch (err) {
        if (err.code !== "ESRCH") return { ok: false };
        try { fs.unlinkSync(lock); } catch { return { ok: false }; }
      }
    }
  }
  return { ok: false };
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
  if (!ctx.agent || !["done", "idle", "waiting"].includes(ctx.agent.state) || ctx.agent.toolName === "AskUserQuestion") return "這輪結束後可操作";
  if (kept) return "上游正在保溫或自動交棒，暫停操作";
  return null;
}
function deadline(ctx) {
  if (!ctx.target) return null;
  const entries = ctx.agent?.transcript ? readEntries(ctx.agent.transcript) : sessionEntries({ path: ctx.target.cwd }, { handle: ctx.target.handle, agent: ctx.agent });
  const entry = entries.findLast((e) => e.type === "assistant" && !e.isSidechain && e.message?.usage && e.message.model !== "<synthetic>");
  const at = typeof entry?.timestamp === "number" ? entry.timestamp : Date.parse(entry?.timestamp);
  return Number.isFinite(at) ? at + HOUR_MS : null;
}
function confirmed(handoff, now) {
  if (!handoff) return null;
  let written = false;
  try { const stat = fs.statSync(handoff.path); written = stat.isFile() && stat.mtimeMs > handoff.sentAt; } catch {}
  return { ...handoff, state: written ? "confirmed" : handoff.state === "failed" || now - handoff.sentAt >= HANDOFF_TIMEOUT_MS ? "failed" : handoff.state === "uncertain" ? "uncertain" : now > handoff.sentAt ? "writing" : "sent" };
}
function view(ctx, state, now, kept) {
  const until = deadline(ctx);
  const reason = blocked(ctx, now, kept);
  return {
    pin: !!state.pin,
    pingUntil: until == null ? null : clock(until),
    pingBlocked: reason || (until == null ? "快取到期時間不明" : now >= until ? "快取已過期" : null),
    handoffBlocked: reason,
    handoff: confirmed(state.handoff, now),
    lastAction: state.lastAction ?? null,
  };
}

export async function commanderAction(manager, kind = "status", { pin, now = Date.now(), deliver, snapshot } = {}) {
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
    const state = stored.sessionId === ctx.sessionId ? stored : { sessionId: ctx.sessionId };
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
    let current = view(ctx, state, now, kept);
    if (state.pingStopAt === ctx.agent.stateStartedAt) current.pingBlocked ||= "這次停下已送出 Ping，結果不明時不重送";
    if (kind === "poll") {
      if (!state.pin || current.pingBlocked || kept || watcherPrompt(ctx.agent?.prompt)
        || typeof ctx.agent?.stateStartedAt !== "number" || now - ctx.agent.stateStartedAt < KEEPALIVE_AFTER_MS
        || state.pingAttemptStopAt === ctx.agent.stateStartedAt) return { ok: true, ...current };
      kind = "ping";
    }
    if (kind === "status") return { ok: true, ...current };
    const fail = (reason) => {
      state.lastAction = { kind, at: now, ok: false, reason };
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
    if (kind !== "ping" && kind !== "handoff") return fail("未知總指揮操作");
    if (kind === "ping" ? current.pingBlocked : current.handoffBlocked) return fail(kind === "ping" ? current.pingBlocked : current.handoffBlocked);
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
    const refusal = kind === "ping" ? current.pingBlocked : current.handoffBlocked;
    if (refusal) return fail(refusal);
    const decision = checkMutation(manager, { handle: ctx.target.handle }, { sessionId: ctx.sessionId });
    if (!decision.ok) return fail(decision.reason);
    const text = kind === "ping" ? KEEPALIVE_TEXT
      : `請在本 session 留下 handoff 文件，使用繁體中文寫到這個確切路徑：${doc} 。假設 ${ownerName()} 很久之後才回來，請交代目前狀態、下一步與待釐清問題。只寫文件，不開新 session、不交棒、不切換對話、不關閉任何視窗或分頁；寫完就結束這輪。`;
    state.lastAction = { kind, at: now, ok: null, reason: null };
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
    state.lastAction = { kind, at: now, ok, state: ok ? "confirmed" : rejected ? "failed" : "uncertain", reason: ok ? null : rejected ? result.reason || "送出失敗" : "結果不明" };
    if (kind === "ping" && rejected) delete state.pingStopAt;
    if (kind === "handoff") state.handoff.state = ok ? "sent" : rejected ? "failed" : "uncertain";
    save(file, state);
    return { ok, ...view(ctx, state, now, liveKept), reason: state.lastAction.reason };
  } finally { lock.release(); }
}

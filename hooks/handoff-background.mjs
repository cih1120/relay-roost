// Fork-only: the optional waitForBackground setting. While the session still has background work running, the
// automatic (threshold) handoff waits, so that work's result is not lost with the old pane.
import fs from "node:fs";
import path from "node:path";

const MAX_DEFERRALS = 20;
const AGENT_QUIET_MS = 15 * 60_000;
const STARTERS = new Set(["Agent", "Task", "Bash"]);
const TERMINAL = new Set(["completed", "failed", "killed", "stopped"]);
const NOTIFICATION = /<task-notification>[\s\S]*?<\/task-notification>/g;

// The console's watcher never finishes on its own, and the successor re-arms it with --takeover; it does not hold a handoff.
const isWatcher = (b) => b.name === "Bash" && /worktree-console\/scripts\/watch\.mjs\b/.test(String(b.input?.command ?? ""));
const flag = (v) => v === true || (typeof v === "string" && /^(1|true|yes|on)$/i.test(v.trim()));

// Raw pass-through for extraConfig; the env override wins in both directions.
export function backgroundConfig(c, env = process.env) {
  const fromEnv = env.AUTO_HANDOFF_WAIT_FOR_BACKGROUND;
  const max = Number(c.waitForBackgroundMax);
  return {
    waitForBackground: fromEnv !== undefined && fromEnv.trim() !== "" ? flag(fromEnv) : c.waitForBackground === true,
    waitForBackgroundMax: Number.isInteger(max) && max > 0 ? max : MAX_DEFERRALS,
  };
}

// How many background Agent/Task/Bash launches in this transcript have no terminal task-notification yet, or null when
// the file cannot be read or holds no parseable record. A launch is an assistant tool_use block with run_in_background
// set, or an Agent/Task one whose result record says it was launched asynchronously; its notification names the same tool_use id in <tool-use-id> and a final <status>. Notifications appear in
// several record types (queue-operation, user, attachment), so the raw text of every line is scanned.
export function backgroundRunning(file) {
  const items = backgroundItems(file);
  return items === null ? null : items.length;
}

/** The unfinished background launches themselves, each with what it was started to do; null as for backgroundRunning. */
export function backgroundItems(file, { now = Date.now(), monitors = false } = {}) {
  let lines;
  try {
    lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return null;
  }
  const launches = new Map();
  const finished = new Set();
  const launchOf = new Map();
  const stops = new Map();
  let parsed = 0;
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    parsed++;
    const content = entry?.type === "assistant" ? entry.message?.content : null;
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === "tool_use" && b.id && (STARTERS.has(b.name) || (monitors && b.name === "Monitor")) && !isWatcher(b)) {
          const item = { id: b.id, tool: b.name, label: String(b.input?.description ?? "").replace(/\s+/g, " ").slice(0, 120) };
          launches.set(b.id, { item, background: b.name === "Monitor" || flag(b.input?.run_in_background) });
        }
        if (b?.type === "tool_use" && b.name === "TaskStop") stops.set(b.id, b.input?.task_id);
      }
    }
    // A refused launch never ran, and work the session stopped itself sends no notification.
    for (const b of entry?.type === "user" && Array.isArray(entry.message?.content) ? entry.message.content : []) {
      if (b?.type !== "tool_result") continue;
      if (launches.has(b.tool_use_id)) {
        if (b.is_error) finished.add(b.tool_use_id);
        const task = entry.toolUseResult?.backgroundTaskId ?? entry.toolUseResult?.agentId;
        if (task) launchOf.set(task, b.tool_use_id);
      } else if (!b.is_error && launchOf.has(stops.get(b.tool_use_id))) finished.add(launchOf.get(stops.get(b.tool_use_id)));
    }
    const result = entry?.type === "user" ? entry.toolUseResult : null;
    if (result && Array.isArray(entry.message?.content)) {
      for (const b of entry.message.content) {
        const launch = b?.type === "tool_result" ? launches.get(b.tool_use_id) : null;
        if (!launch || launch.item.tool === "Bash") continue;
        if (result.isAsync === true || result.status === "async_launched") launch.background = true;
        if (typeof result.agentId === "string") launch.item.agentId = result.agentId;
      }
    }
    if (!line.includes("<task-notification>")) continue;
    const text = [entry.message?.content, entry.content, entry.attachment?.prompt].filter((v) => typeof v === "string").join("\n");
    for (const block of text.match(NOTIFICATION) ?? []) {
      const id = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(block)?.[1]?.trim();
      const status = /<status>([^<]+)<\/status>/.exec(block)?.[1]?.trim();
      if (id && TERMINAL.has(status)) finished.add(id);
    }
  }
  if (!parsed) return null;
  return [...launches.values()]
    .filter(({ item, background }) => background && !finished.has(item.id))
    .map(({ item }) => (item.agentId ? { ...item, ...subagentState(file, item.agentId, now) } : item));
}

function subagentState(file, agentId, now) {
  const transcript = path.join(path.dirname(file), path.basename(file, ".jsonl"), "subagents", `agent-${agentId}.jsonl`);
  try {
    return { transcript, alive: now - fs.statSync(transcript).mtimeMs <= AGENT_QUIET_MS };
  } catch {
    return { alive: false };
  }
}

/** Messages sent while the session was busy that it has not read yet: they exist only in this session. */
export function queuedInput(file) {
  let waiting = 0;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"queue-operation"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type !== "queue-operation") continue;
    if (entry.operation === "enqueue") waiting++;
    else if (entry.operation === "popAll") waiting = 0;
    else waiting = Math.max(0, waiting - 1);
  }
  return waiting;
}

// True when this Stop should end normally so the next one can re-check. `st` is the session state (the consecutive
// deferral count lives in st.bgDeferrals); save() persists it; record(patch) writes the handoff event. A subagent still
// writing its record holds without counting; st.bgLiveHeld remembers that hold so the event is cleared afterwards.
export function waitForBackground(cfg, transcript, st, save, record) {
  if (!cfg.waitForBackground) return false;
  const items = backgroundItems(transcript);
  const count = items?.length;
  const before = st.bgDeferrals ?? 0;
  if (!count) {
    if (before || st.bgLiveHeld) {
      delete st.bgDeferrals;
      delete st.bgLiveHeld;
      save();
      record({ deferred: undefined, deferrals: undefined, background: undefined, liveAgents: undefined });
    }
    return false;
  }
  const liveAgents = items.filter((item) => item.alive).length;
  if (liveAgents) {
    st.bgLiveHeld = true;
    save();
    record({ deferred: "background", background: count, deferrals: before, liveAgents });
    return true;
  }
  if (before >= cfg.waitForBackgroundMax) {
    delete st.bgDeferrals;
    delete st.bgLiveHeld;
    save();
    record({ deferred: undefined, deferrals: undefined, background: undefined, liveAgents: undefined, backgroundWait: { proceeded: true, deferrals: before, background: count } });
    return false;
  }
  st.bgDeferrals = before + 1;
  save();
  record({ deferred: "background", background: count, deferrals: st.bgDeferrals, liveAgents: undefined });
  return true;
}

const noteLine = (item) => `- ${item.tool}：${item.label || "（沒有說明）"}（${item.id}${item.transcript ? `；子代理紀錄 ${item.transcript}` : ""}）`;

export const backgroundSection = (items) => `\n## 交棒時仍在跑的背景工作\n\n這些工作隨舊分頁關閉而中斷，結果不會送到接手者；要結果就照紀錄裡的工作單重派。\n\n${items.map(noteLine).join("\n")}\n`;

export const describeBackground = (cfg) => (cfg.waitForBackground ? `waitForBackground：開啟（最多連續延後 ${cfg.waitForBackgroundMax} 次）` : "");

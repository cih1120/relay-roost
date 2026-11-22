// Fork-only: the optional waitForBackground setting. While the session still has background work running, the
// automatic (threshold) handoff waits, so that work's result is not lost with the old pane.
import fs from "node:fs";

const MAX_DEFERRALS = 20;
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
// set; its notification names the same tool_use id in <tool-use-id> and a final <status>. Notifications appear in
// several record types (queue-operation, user, attachment), so the raw text of every line is scanned.
export function backgroundRunning(file) {
  const items = backgroundItems(file);
  return items === null ? null : items.length;
}

/** The unfinished background launches themselves, each with what it was started to do; null as for backgroundRunning. */
export function backgroundItems(file) {
  let lines;
  try {
    lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return null;
  }
  const running = new Map();
  const finished = new Set();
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
        if (b?.type === "tool_use" && b.id && STARTERS.has(b.name) && flag(b.input?.run_in_background) && !isWatcher(b)) {
          running.set(b.id, { id: b.id, tool: b.name, label: String(b.input?.description ?? "").replace(/\s+/g, " ").slice(0, 120) });
        }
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
  return [...running.values()].filter((item) => !finished.has(item.id));
}

// True when this Stop should end normally so the next one can re-check. `st` is the session state (the consecutive
// deferral count lives in st.bgDeferrals); save() persists it; record(patch) writes the handoff event.
export function waitForBackground(cfg, transcript, st, save, record) {
  if (!cfg.waitForBackground) return false;
  const count = backgroundRunning(transcript);
  const before = st.bgDeferrals ?? 0;
  if (!count) {
    if (before) {
      delete st.bgDeferrals;
      save();
      record({ deferred: undefined, deferrals: undefined, background: undefined });
    }
    return false;
  }
  if (before >= cfg.waitForBackgroundMax) {
    delete st.bgDeferrals;
    save();
    record({ deferred: undefined, deferrals: undefined, background: undefined, backgroundWait: { proceeded: true, deferrals: before, background: count } });
    return false;
  }
  st.bgDeferrals = before + 1;
  save();
  record({ deferred: "background", background: count, deferrals: st.bgDeferrals });
  return true;
}

export const backgroundSection = (items) => `\n## 交棒時仍在跑的背景工作\n\n${items.map((item) => `- ${item.tool}：${item.label || "（沒有說明）"}（${item.id}）`).join("\n")}\n`;

export const describeBackground = (cfg) => (cfg.waitForBackground ? `waitForBackground：開啟（最多連續延後 ${cfg.waitForBackgroundMax} 次）` : "");

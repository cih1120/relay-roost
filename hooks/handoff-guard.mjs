// Fork-only: two reasons an automatic handoff must not open a successor. A session that
// already relayed by hand (an outside spawn-handoff.sh relay, or its marker) has its successor; a second one would make two commanders. A tight
// 5-hour quota leaves the successor nothing to work with. Upstream auto-handoff only calls these.
import fs from "node:fs";
import path from "node:path";
import { readCommanderScope, scopePaths, taskIdentity } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { storeNotice } from "../skills/worktree-console/scripts/task-inbox.mjs";
import { readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { tightQuota } from "../skills/worktree-console/scripts/quota.mjs";

const RELAY = /spawn-handoff\.sh["']?\s+relay\b/;
const RECEIPT = /handoff-receipt mode=relay\b/;
const resultText = (part) => (typeof part?.content === "string" ? part.content : Array.isArray(part?.content) ? part.content.map((c) => c?.text ?? "").join("") : "");

// A `<session>.handed-off` marker counts only for a relay: a `doc` handoff (「只要文件」) writes one too, and keeps working.
function relayMarker(session, env) {
  if (!session) return false;
  try { return !/\bmode=doc\b/.test(fs.readFileSync(path.join(scopePaths(env).receipts, `${session}.handed-off`), "utf8")); } catch { return false; }
}
/** True once this session handed off by hand: its relay printed a receipt, or the host marked it handed off by a relay. */
export function relayedByHand(entries, session, env = process.env) {
  if (relayMarker(session, env)) return true;
  const relays = new Set();
  for (const entry of entries) {
    const parts = Array.isArray(entry?.message?.content) ? entry.message.content : [];
    for (const part of parts) {
      if (entry.type === "assistant" && part.type === "tool_use" && part.name === "Bash" && RELAY.test(String(part.input?.command ?? ""))) relays.add(part.id);
      if (entry.type === "user" && part.type === "tool_result" && relays.has(part.tool_use_id) && !part.is_error && RECEIPT.test(resultText(part))) return true;
    }
  }
  return false;
}

export const relayedNotice = "本 session 已手動交接（spawn-handoff relay 印出收據），接手者已開，不再自動交棒。";

/** The quota reading that holds an automatic handoff to its note, or null. */
export const quotaHold = (env = process.env, now = Date.now()) => tightQuota(env, now);
export const quotaHeldNotice = (q, note) => `5 小時額度已用 ${q.fiveHour}%：交棒說明已寫好 ${note}，先不開接班對話（接手者沒有額度做事）。額度回落後下一次停下會自動開；要現在開就用 /relay-roost:handoff 手動交棒。`;

// A dispatch:<role> executor may be named like a line; only a run under these hosts belongs to the line's worker tab.
const TAB_HOSTS = ["claude", "herdr"];
/** The run a line's worker still owns, told from the line's newest receipt naming this session; null when nothing proves one. */
export function ownedRun(session, env = process.env) {
  try {
    const scope = readCommanderScope({ env });
    const own = [...scope.receipts, ...scope.relays].find((r) => r.session === session);
    if (!own) return null;
    const root = taskIdentity(own.task, env);
    const run = readTask(root).runs?.findLast((r) => r.status === "running" && TAB_HOSTS.includes(r.executor?.host) && r.executor.id === own.line);
    return run ? { root, line: own.line, id: run.id, label: run.label ?? run.launchLabel ?? own.line } : null;
  } catch { return null; }
}
/** Nobody took the run over: its worker has to hear that, and the commander too, or the run sits 外派中 with no one on it. */
export function reportHeldRun(run, { session, since, quota, note }) {
  let told = true;
  try {
    storeNotice(run.root, { id: `quota-hold-${session}-${since}`, line: run.line, text: `5 小時額度已用 ${quota.fiveHour}%，這條線的自動交棒沒有開接班對話；原分頁仍負責外派「${run.label}」（${run.id}），交棒說明在 ${note}` });
  } catch { told = false; }
  return `${quotaHeldNotice(quota, note)}\n沒有人接班：外派「${run.label}」（${run.id}）仍由你負責，不要當成已交出去。能收尾就收尾並照交辦的 task run submit 交件；做不完就用 console.mjs notify 告訴總指揮停在哪裡，再停下。${told ? "" : "總指揮的急件沒寫成，現在就用 console.mjs notify --urgent 告訴他。"}`;
}

// A Rex tab as one more herdr pane. Its handle is the Rex block (`block:<uuid>`) and its scope is the default herdr
// server's, so registrations, receipts, the inbox and every ownership check keep one scope while workers stay in herdr.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BLOCK = /^block:[0-9a-f-]+$/;
const WINDOW = /^window:/;
const PASTE_SETTLE_MS = 200;
const REPORT_WAIT_MS = 5000;
const STATES = new Set(["idle", "working", "blocked", "done"]);
// Rex's exit codes: 3 names a target that does not exist; anything else says nothing about the target.
const NOT_FOUND = 3;
// How Rex words a finished turn that left background work behind, e.g. "1 shell still running".
const ONLY_BACKGROUND = /^\d+ .+ still running$/;
const KEYS = { esc: "escape" };

export const isRexHandle = (handle) => typeof handle === "string" && BLOCK.test(handle);

const defaultSocket = (env) => path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config"), "herdr", "herdr.sock");

/** A plain Rex shell carries only REX_BLOCK; this names it as the herdr pane the rest of the console reads. A herdr or Orca tab keeps its own. */
export function adoptRex(env = process.env) {
  if (env.HERDR_ENV || env.HERDR_PANE_ID || env.ORCA_TERMINAL_HANDLE || env.TMUX || !isRexHandle(env.REX_BLOCK)) return env;
  env.HERDR_ENV = "1";
  env.HERDR_PANE_ID = env.REX_BLOCK;
  env.HERDR_SOCKET_PATH ||= defaultSocket(env);
  return env;
}
adoptRex();

/** The environment a Claude started from a Rex tab should inherit: what Rex gave the shell, without the adopted herdr names. */
export function launchEnv(env = process.env) {
  if (!isRexHandle(env.HERDR_PANE_ID)) return env;
  const { HERDR_ENV, HERDR_PANE_ID, HERDR_SOCKET_PATH, ...rest } = env;
  return rest;
}

export function rexBin(env = process.env) {
  if (env.REX_BIN) return env.REX_BIN;
  if (env.REX_BIN_DIR) return path.join(env.REX_BIN_DIR, "rex");
  return path.join(env.HOME || os.homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex");
}

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const rex = (args, input) => spawnSync(rexBin(), args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024, timeout: 10_000 });
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const success = (result) => ({ status: 0, stdout: result === undefined ? "" : JSON.stringify({ result }), stderr: "" });
const failure = (code, message = code) => ({ status: 1, stdout: "", stderr: JSON.stringify({ error: { code, message } }) });
const failed = (res) => failure(res.status === NOT_FOUND ? "pane_not_found" : "rex_unreachable", (res.stderr || res.error?.message || "").trim());

// One shell runs every read at once: a snapshot is taken often and each Rex call costs a process.
const READS = `
bin=$1; out=$2; shift 2; i=0
for block in "$@"; do
  for method in program_status program_resume_records process; do
    { "$bin" block call -b "$block" "$method" --autostart=false >"$out/$i.$method" 2>/dev/null; echo $? >"$out/$i.$method.rc"; } &
  done
  { "$bin" window ls -s "$block" --json --autostart=false >"$out/$i.windows" 2>/dev/null; echo $? >"$out/$i.windows.rc"; } &
  i=$((i + 1))
done
wait`;

function readBlocks(blocks) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-rex-"));
  try {
    spawnSync("/bin/sh", ["-c", READS, "sh", rexBin(), out, ...blocks], { timeout: 15_000 });
    const read = (i, name) => {
      let rc = null, value = null;
      try {
        rc = Number(fs.readFileSync(path.join(out, `${i}.${name}.rc`), "utf8"));
        value = rc === 0 ? parse(fs.readFileSync(path.join(out, `${i}.${name}`), "utf8")) : null;
      } catch {}
      return { rc, value };
    };
    return blocks.map((block, i) => describe(block, Object.fromEntries(["program_status", "program_resume_records", "process", "windows"].map((name) => [name, read(i, name)]))));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}

const windowHolds = (window, block) => (window.layers ?? []).some((layer) => (layer.blocks ?? []).some((b) => b.block_id === block));
const resumeId = (record) => {
  const args = record?.command ?? [];
  const at = args.indexOf("--resume");
  return at >= 0 ? args[at + 1] ?? null : null;
};

/**
 * One block in herdr's shapes, or null once Rex says it does not exist. A block Rex could not read stays listed with an
 * unknown agent: neither idle nor gone, so nothing acts on it and nobody takes its pane for closed.
 */
function describe(block, { program_status, program_resume_records, process: proc, windows }) {
  if (program_status.rc === NOT_FOUND) return null;
  const window = windows.value?.windows?.find((w) => windowHolds(w, block)) ?? null;
  const siblings = window ? window.layers.flatMap((layer) => layer.blocks ?? []).map((b) => b.block_id).filter((id) => id !== block) : [];
  // Records with an id are the session's background tasks, not the session.
  const status = program_status.value?.records?.find((r) => r.app === "claude-code" && !r.id) ?? null;
  const resume = program_resume_records.value?.records?.find((r) => r.program === "claude" && r.chosen) ?? null;
  const foreground = proc.value?.foreground ?? null;
  const readable = !!program_status.value && !!program_resume_records.value && !!proc.value;
  const cwd = foreground?.cwd ?? resume?.cwd ?? null;
  const tab = window?.window_id ?? null;
  const inFront = foreground?.name === "claude";
  const running = !!status || !!resume || inFront;
  // A killed Claude can leave its records behind with a shell in front, where typed text would run as a command.
  const known = readable && inFront;
  const session = known ? resumeId(resume) : null;
  const pane = { pane_id: block, tab_id: tab, workspace_id: null, cwd, foreground_cwd: cwd, ...(running ? { agent: "claude" } : {}) };
  const agent = running || !readable ? {
    ...pane,
    agent: "claude",
    // herdr says "done" while a commander's own watcher runs; the watcher only hands messages over when it reads that.
    agent_status: !known ? "unknown" : status?.state === "working" && ONLY_BACKGROUND.test(status.msg ?? "") ? "done" : STATES.has(status?.state) ? status.state : "unknown",
    ...(session ? { agent_session: { agent: "claude", kind: "id", source: "rex", value: session } } : {}),
  } : null;
  return { pane, agent, tab: tab && { tab_id: tab, label: window.label ?? "", workspace_id: null }, siblings };
}

// Tabs this process opened itself: nothing registers a successor before it has taken over.
const opened = new Set();

// The blocks this scope knows: registered ones, the tab this process runs in, and the ones it opened.
function knownBlocks(env) {
  const known = new Set([...(isRexHandle(env.HERDR_PANE_ID) ? [env.HERDR_PANE_ID] : []), ...opened]);
  const registry = env.COMMANDER_REGISTRY_DIR || path.join(env.CLAUDE_HOME || path.join(env.HOME || os.homedir(), ".claude"), "commander-registry");
  let names = [];
  try { names = fs.readdirSync(registry).filter((name) => name.endsWith(".json")); } catch {}
  for (const name of names) {
    let entry;
    try { entry = JSON.parse(fs.readFileSync(path.join(registry, name), "utf8")); } catch { continue; }
    if (isRexHandle(entry?.handle) && (entry.scope?.session ?? "") === (env.HERDR_SESSION ?? "") && (!env.HERDR_SOCKET_PATH || entry.scope?.socket_path === env.HERDR_SOCKET_PATH)) known.add(entry.handle);
  }
  return [...known];
}

function withBlocks(res, env) {
  if (res.status !== 0) return res;
  const blocks = knownBlocks(env);
  if (!blocks.length) return res;
  const out = parse(res.stdout);
  const snapshot = out?.result?.snapshot;
  if (!snapshot) return res;
  const tabs = new Map();
  for (const found of readBlocks(blocks).filter(Boolean)) {
    (snapshot.panes ??= []).push(found.pane);
    if (found.agent) (snapshot.agents ??= []).push(found.agent);
    if (found.tab) tabs.set(found.tab.tab_id, found.tab);
    // A split beside the commander keeps the tab shared, which is what stops it from being renamed.
    for (const id of found.siblings) if (!blocks.includes(id)) snapshot.panes.push({ pane_id: id, tab_id: found.tab.tab_id, workspace_id: null });
  }
  (snapshot.tabs ??= []).push(...tabs.values());
  return { ...res, stdout: JSON.stringify(out) };
}

const agentGet = (block) => {
  const [found] = readBlocks([block]);
  return !found ? failure("pane_not_found") : !found.agent ? failure("agent_not_found") : success({ agent: found.agent });
};
const agentIn = (block) => parse(agentGet(block).stdout)?.result?.agent ?? null;

function paste(block, text) {
  return rex(["api", "call", "-s", block, "block.event", "-"], JSON.stringify({ block_id: block, event: { type: "paste", payload: { text } } }));
}

// A menu or permission prompt would take the text as its answer, and an unread state may be one.
function closedToText(block) {
  const agent = agentIn(block);
  if (!agent) return failure("agent_not_found");
  return ["blocked", "unknown"].includes(agent.agent_status) ? failure(`agent_${agent.agent_status}`) : null;
}

function prompt(block, text) {
  const closed = closedToText(block);
  if (closed) return closed;
  const typed = paste(block, text);
  if (typed.status !== 0) return failed(typed);
  pause(PASTE_SETTLE_MS);
  // One may have opened meanwhile, and Enter would accept whatever it highlights.
  const opened = closedToText(block);
  if (opened) return opened;
  const entered = rex(["send-key", "-b", block, "enter"]);
  return entered.status === 0 ? success({}) : failed(entered);
}

function until(block, wanted, ms) {
  const end = Date.now() + ms;
  for (;;) {
    if (wanted.includes(agentIn(block)?.agent_status)) return success({});
    if (Date.now() >= end) return failure("timeout");
    pause(300);
  }
}

// Rex learns the session from Claude itself, so a report only waits for the two to agree.
function sessionReported(block, session) {
  const end = Date.now() + REPORT_WAIT_MS;
  for (;;) {
    const seen = agentIn(block)?.agent_session?.value ?? null;
    if (seen === session) return success({});
    if (Date.now() >= end) return failure("session_mismatch", `Rex 回報的 session 是 ${seen ?? "（空）"}`);
    pause(300);
  }
}

// The screen only, as herdr's `--source visible`: a capture carries the scrollback above it.
function visible(block) {
  const size = rex(["block", "call", "-b", block, "size"]);
  const got = rex(["capture", "-b", block]);
  if (got.status !== 0) return failed(got);
  const rows = parse(size.stdout)?.rows;
  const lines = got.stdout.replace(/\n$/, "").split("\n");
  return { status: 0, stdout: `${(rows ? lines.slice(-rows) : lines).join("\n")}\n`, stderr: "" };
}

/** Opens a tab in the Rex session that holds `beside`, running `command` with the user's own shell setup; the tab in front stays in front. */
export function openRexTab({ beside, cwd, label, command }) {
  const res = rex(["window", "new", label, "-s", beside, "-c", cwd, "--interactive", "--focus=false", "--json", "--", ...command]);
  const block = res.status === 0 ? parse(res.stdout)?.block_ids?.[0] : null;
  // An exit code of its own means Rex made no tab; a timeout or an unreadable answer may still have made one.
  if (!isRexHandle(block)) return { ok: false, refused: res.status > 0, error: parse(failed(res).stderr).error };
  opened.add(block);
  return { ok: true, block };
}

const bare = (line) => line.replace(/\x1b\[[0-9;:]*m/g, "").trim();
const RULE = /^[─━]{3}/;

/** What sits unsent in a tab's input box: "empty" (Claude's greyed suggestion counts as empty), "typed", or "unknown" when no box can be read. */
export function unsentText(block) {
  const got = rex(["capture", "-b", block, "--format=vt"]);
  if (got.status !== 0) return "unknown";
  const lines = got.stdout.replace(/\r/g, "").split("\n");
  const start = lines.findLastIndex((line, i) => bare(line).startsWith("❯") && RULE.test(bare(lines[i - 1] ?? "")));
  const end = lines.findIndex((line, i) => i > start && RULE.test(bare(line)));
  if (start < 0 || end < 0) return "unknown";
  let dim = false, seen = false;
  for (const [, codes, char] of lines.slice(start, end).join("\n").matchAll(/\x1b\[([0-9;:]*)m|([^\x1b])/gu)) {
    if (char !== undefined) {
      if (!seen) seen = char === "❯";
      else if (!dim && !/\s/u.test(char)) return "typed";
      continue;
    }
    const list = (codes || "0").split(";");
    for (let i = 0; i < list.length; i++) {
      // A colour's own numbers follow 38, 48 or 58 and are not styles.
      if (["38", "48", "58"].includes(list[i])) i += list[i + 1] === "5" ? 2 : 4;
      else if (list[i] === "2") dim = true;
      else if (["0", "", "22"].includes(list[i])) dim = false;
    }
  }
  return "empty";
}

const option = (args, name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const options = (args, name) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []));
const plain = (res) => (res.status === 0 ? success() : failed(res));

function answer(args) {
  const [noun, verb, target] = args;
  switch (`${noun} ${verb}`) {
    case "agent get": return agentGet(target);
    case "agent prompt": return prompt(target, args[3]);
    case "agent wait": return until(target, options(args, "--until"), Number(option(args, "--timeout") ?? 60_000));
    case "pane report-agent-session": return sessionReported(target, option(args, "--agent-session-id"));
    case "pane process-info": {
      const res = rex(["block", "call", "-b", target, "process", "--autostart=false"]);
      return res.status === 0 ? success({ process_info: { foreground_processes: [parse(res.stdout)?.foreground].filter(Boolean) } }) : failed(res);
    }
    case "pane read": return visible(target);
    case "pane send-text": return plain(paste(target, args[3]));
    case "pane send-keys": return plain(rex(["send-key", "-b", target, ...args.slice(3).map((key) => KEYS[key] ?? key.toLowerCase())]));
    case "pane close": return plain(rex(["block", "close", target]));
    case "tab get": {
      const res = rex(["window", "inspect", target, "--json"]);
      const label = parse(res.stdout)?.label ?? "";
      // Rex names a tab nobody named after its id, which says nothing.
      return res.status === 0 ? success({ tab: { tab_id: target, label: /^Window [0-9a-f]+$/.test(label) ? "" : label } }) : failed(res);
    }
    case "tab rename": {
      const res = rex(["window", "rename", target, args[3]]);
      return res.status === 0 ? success({}) : failed(res);
    }
    default: return failure("unsupported_in_rex", `Rex 分頁沒有對應 herdr ${noun} ${verb} 的做法`);
  }
}

/** Every herdr command the console runs, with spawnSync's result: a Rex handle is answered from Rex, `api snapshot` also lists the known Rex tabs, the rest is herdr's own. */
export function callHost(args, { timeout, env = process.env } = {}) {
  const at = args[2] === "--pane" ? 3 : 2;
  if (isRexHandle(args[at]) || WINDOW.test(args[at] ?? "")) return answer([...args.slice(0, 2), ...args.slice(at)]);
  const res = spawnSync(env.HERDR_BIN || "herdr", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout });
  return args[0] === "api" && args[1] === "snapshot" ? withBlocks(res, env) : res;
}

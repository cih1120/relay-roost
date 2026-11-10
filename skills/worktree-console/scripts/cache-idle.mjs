import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The recipient's cache guard (acme-tools cache-guard.py) blocks a prompt to a session idle past this limit,
// so a sender checks first. Same variable and default; missing data never blocks.
const DEFAULT_IDLE_MINUTES = 55;
const TAIL_BYTES = 2 * 1024 * 1024;

export function idleLimitMs(env = process.env) {
  const minutes = env.CLAUDE_CACHE_IDLE_MINUTES?.trim() ? Number(env.CLAUDE_CACHE_IDLE_MINUTES) : NaN;
  return (Number.isFinite(minutes) ? minutes : DEFAULT_IDLE_MINUTES) * 60_000;
}

export function transcriptOf(sessionId, env = process.env) {
  if (!sessionId) return null;
  const base = env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), ".claude", "projects");
  try {
    for (const dir of fs.readdirSync(base)) {
      const file = path.join(base, dir, `${sessionId}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
  } catch {}
  return null;
}

export function tailEntries(file) {
  let text;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return []; }
  return text.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}

/** Whole minutes a session has been idle once past the cache limit; null while warm or when its transcript tells nothing. */
export function coldMinutes(sessionId, now = Date.now(), env = process.env) {
  const file = transcriptOf(sessionId, env);
  const last = file ? tailEntries(file).findLast((e) => e?.type === "assistant" && e.timestamp) : null;
  const at = last ? Date.parse(last.timestamp) : NaN;
  if (!Number.isFinite(at) || now - at < idleLimitMs(env)) return null;
  return Math.floor((now - at) / 60_000);
}

const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const promptOf = (e) => {
  if (e?.type === "queue-operation" && e.operation === "enqueue") return e.content;
  if (e?.type !== "user" || e.isSidechain) return null;
  const content = e.message?.content;
  return typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n") : null;
};
/** The session took `text` in: it is a prompt in its transcript, or queued behind the turn it is running. */
export function received(sessionId, text, env = process.env) {
  const file = transcriptOf(sessionId, env);
  const want = squash(text);
  return !!file && !!want && tailEntries(file).some((e) => squash(promptOf(e)).includes(want));
}

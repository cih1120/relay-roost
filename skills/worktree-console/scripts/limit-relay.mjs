// When a bound commander stops on the usage limit, the panel opens the next commander once the limit resets,
// unless this one resumed by itself (Morgan 2026-11-27: open a new commander after the 5-hour limit to check the lines).
// Both texts Claude Code writes are read from the transcript, never from the screen.
const REACHED = /^Usage limit reached(?: again)? · (?:set to continue|continuing) automatically at (\d{1,2})(?::(\d{2}))?\s*([ap]m)\b/i;
const HIT = /hit your (?:\d+-hour|session) limit · resets (\d{1,2})(?::(\d{2}))?\s*([ap]m)\b/i;
const CANCELLED = /^Automatic continue cancelled\b/;
export const RELAY_GRACE_MS = 3 * 60 * 1000;
// A panel reopened long after the reset must not open a commander for a stop nobody is waiting on any more.
export const RELAY_WINDOW_MS = 2 * 60 * 60 * 1000;
// An attempt that failed is tried again after a pause, a few times, then left to Morgan.
export const RELAY_RETRY_MS = 5 * 60 * 1000;
export const RELAY_TRIES = 3;

const at = (entry) => Date.parse(entry?.timestamp);
const text = (entry) => entry.type === "system" ? String(entry.content ?? "")
  : (Array.isArray(entry.message?.content) ? entry.message.content : []).map((part) => part?.text ?? "").join("\n");

// The next local clock time h:mm after the row was written: the texts carry no date.
function resetAfter(rowAt, [, hour, minute, meridiem]) {
  const h = Number(hour) % 12 + (meridiem.toLowerCase() === "pm" ? 12 : 0);
  const reset = new Date(rowAt);
  reset.setHours(h, Number(minute ?? 0), 0, 0);
  if (reset.getTime() <= rowAt) reset.setDate(reset.getDate() + 1);
  return reset.getTime();
}

function limitRow(entry) {
  if (entry.type === "system") return REACHED.exec(text(entry));
  if (entry.type === "assistant" && entry.error === "rate_limit") return HIT.exec(text(entry));
  return null;
}
const resumed = (entry) => entry.type === "assistant" && !entry.isSidechain && !entry.isApiErrorMessage
  && entry.message?.model !== "<synthetic>" && !!entry.message?.usage;

/** The last limit stop in this transcript, or null when it never stopped on one or worked again after it. */
export function lastLimitStop(entries) {
  for (let i = (entries?.length ?? 0) - 1; i >= 0; i--) {
    const entry = entries[i];
    if (resumed(entry)) return null;
    if (entry.type === "system" && CANCELLED.test(text(entry))) return null;
    const match = limitRow(entry);
    const rowAt = at(entry);
    if (!match || !Number.isFinite(rowAt)) continue;
    return { at: rowAt, resetAt: resetAfter(rowAt, match) };
  }
  return null;
}

/** The stop to relay now: past its reset by the grace period and still inside the window. */
export function limitRelayDue(entries, now) {
  const stop = lastLimitStop(entries);
  return !stop || now < stop.resetAt + RELAY_GRACE_MS || now > stop.resetAt + RELAY_WINDOW_MS ? null : stop;
}

/**
 * Whether to try this stop now. `attempt` is the stored {resetAt, tries, at, log} of earlier tries; `outcome(next)` reads a
 * commander-open log. A next commander opening or opened since the stop (by hand or by an earlier try) covers it.
 */
export function relayAllowed(stop, { attempt, manual }, now, outcome) {
  const live = (next) => next && ["opening", "opened"].includes(outcome(next, now)?.state);
  if (manual && manual.at >= stop.at && !manual.auto && live(manual)) return false;
  if (attempt?.resetAt !== stop.resetAt) return true;
  if (attempt.log && live({ at: attempt.at, log: attempt.log })) return false;
  return attempt.tries < RELAY_TRIES && now - attempt.at >= RELAY_RETRY_MS;
}

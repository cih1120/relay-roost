import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataHome } from "./state-dirs.mjs";
import { ownerName } from "./owner-name.mjs";

// Keep hooks independent of lib.mjs, which imports auto-handoff itself.
const presenceFile = (env) => path.join(dataHome(env, os.homedir()), "presence.json");
const empty = () => ({ away: false, noHandoff: false, since: null, reason: null });

// Older files say `offline`; it reads as away.
export function readPresence(env = process.env) {
  try {
    const value = JSON.parse(fs.readFileSync(presenceFile(env), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return empty();
    return { away: value.away === true || value.offline === true, noHandoff: value.noHandoff === true, since: typeof value.since === "string" ? value.since : null, reason: typeof value.reason === "string" ? value.reason : null };
  } catch {
    return empty();
  }
}

export function writePresence(patch, env = process.env) {
  const value = { ...readPresence(env), ...patch };
  const file = presenceFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return value;
}

export const goAway = (env = process.env, extra = {}) => writePresence({ away: true, since: readPresence(env).since ?? new Date().toISOString(), ...extra }, env);
export const comeBack = (env = process.env) => writePresence(empty(), env);

/** Local MM-DD HH:MM of an ISO time, or 不明. */
export function sinceLabel(since) {
  const at = new Date(since ?? NaN);
  if (Number.isNaN(at.getTime())) return "不明";
  const two = (n) => String(n).padStart(2, "0");
  return `${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

// The whole message, trimmed, is the switch; a longer message that contains the word is an ordinary message.
const TRIGGER = /^(離座|回座|away|back)\s*[。.!！]?$/i;
/** "away" or "back" when the text is exactly one of the owner's switch words, otherwise null. */
export function presenceTrigger(text) {
  const match = TRIGGER.exec(String(text ?? "").trim());
  if (!match) return null;
  return ["離座", "away"].includes(match[1].toLowerCase()) ? "away" : "back";
}

export const NOT_AUTHORIZATION = "離座不是授權：推送、部署、合併、改設定仍等本人明確點頭。";

/** The rules a session works by while the owner is away, as one context line. */
export function awayRules(presence) {
  return `（中控台自動提醒，不是使用者的新指令）${ownerName()} 離座中（自 ${sinceLabel(presence.since)}）：不主動貼狀況或回報給本人（本人親口要的照給）；要本人決定的事登記成題目卡並寫建議（總指揮用 task question ask，選單會被擋），不必等回覆、照建議做，工作照跑${presence.noHandoff ? "（本人要求不交接：自動交棒只寫說明、不開接班對話）" : ""}。總指揮的 watcher 把 worker 一般回報攢 10 分鐘合併成一則［離座彙整］，急件（notify --urgent、run 異常）與分頁卡住立刻送；收到就一次處理完再掛回 watcher。${NOT_AUTHORIZATION}本人打「回座」才恢復。`;
}

export function presenceMain(args, options = {}) {
  const env = options.env ?? process.env;
  const print = options.print ?? console.log;
  const [command, ...rest] = args;
  const json = rest.at(-1) === "--json";
  if (json) rest.pop();
  let state;
  if (command === "away" || command === "offline") {
    const extra = {};
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--no-handoff") extra.noHandoff = true;
      else if (rest[i] === "--reason" && rest[i + 1] && !rest[i + 1].startsWith("--")) extra.reason = rest[++i];
      else return usage();
    }
    state = goAway(env, extra);
  } else if ((command === "back" || command === "online") && !rest.length) state = comeBack(env);
  else if (command === "no-handoff" && rest.length === 1 && ["on", "off"].includes(rest[0])) state = writePresence({ noHandoff: rest[0] === "on" }, env);
  else if (command === "status" && !rest.length) state = readPresence(env);
  else return usage();
  if (json) {
    print(JSON.stringify({ ok: true, away: state.away, since: state.since, noHandoff: state.noHandoff }));
    return 0;
  }
  print(`${ownerName(env)}：${state.away ? `離座（自 ${state.since ?? "不明"}${state.reason ? `，原因：${state.reason}` : ""}）` : "在座"}；不交接：${state.noHandoff ? "開" : "關"}`);
  print(NOT_AUTHORIZATION);
  return 0;

  function usage() {
    if (json) print(JSON.stringify({ ok: false, reason: "用法：owner away|back|status --json" }));
    else print("用法：owner away [--no-handoff] [--reason <原因>] | back | no-handoff on|off | status（offline／online 是 away／back 的舊名；最後加 --json 印 JSON）");
    return 1;
  }
}

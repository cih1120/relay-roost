import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataHome } from "./state-dirs.mjs";
import { ownerName } from "./owner-name.mjs";

// Keep hooks independent of lib.mjs, which imports auto-handoff itself.
const presenceFile = (env) => path.join(dataHome(env, os.homedir()), "presence.json");
const empty = () => ({ offline: false, noHandoff: false, since: null, reason: null });

export function readPresence(env = process.env) {
  try {
    const value = JSON.parse(fs.readFileSync(presenceFile(env), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return empty();
    return { offline: value.offline === true, noHandoff: value.noHandoff === true, since: typeof value.since === "string" ? value.since : null, reason: typeof value.reason === "string" ? value.reason : null };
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

export function presenceMain(args, options = {}) {
  const env = options.env ?? process.env;
  const print = options.print ?? console.log;
  const [command, ...rest] = args;
  let patch;
  if (command === "offline") {
    patch = { offline: true, since: readPresence(env).since ?? new Date().toISOString() };
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--no-handoff") patch.noHandoff = true;
      else if (rest[i] === "--reason" && rest[i + 1] && !rest[i + 1].startsWith("--")) patch.reason = rest[++i];
      else return usage();
    }
  } else if (command === "online" && !rest.length) patch = empty();
  else if (command === "no-handoff" && rest.length === 1 && ["on", "off"].includes(rest[0])) patch = { noHandoff: rest[0] === "on" };
  else if (command !== "status" || rest.length) return usage();
  const state = patch ? writePresence(patch, env) : readPresence(env);
  print(`${ownerName(env)}：${state.offline ? `離線（自 ${state.since ?? "不明"}${state.reason ? `，原因：${state.reason}` : ""}）` : "在線"}；不交接：${state.noHandoff ? "開" : "關"}`);
  print("離線不是授權：推送、部署、合併、改設定仍等本人明確點頭。");
  return 0;

  function usage() {
    print("用法：owner offline [--no-handoff] [--reason <原因>] | online | no-handoff on|off | status");
    return 1;
  }
}

import fs from "node:fs";
import os from "node:os";
import { dataHome } from "./state-dirs.mjs";

/** The user's own config.json in the data folder; {} when it is missing, unreadable or not an object. */
export function userConfig(env = process.env, home = os.homedir()) {
  try {
    const value = JSON.parse(fs.readFileSync(`${dataHome(env, home)}/config.json`, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** A non-blank string setting on one line, or null. */
export function configText(value) {
  return typeof value === "string" && value.trim() ? value.trim().replace(/[\r\n]+/g, " ") : null;
}

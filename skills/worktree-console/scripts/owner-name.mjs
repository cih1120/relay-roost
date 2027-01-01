import os from "node:os";
import { configText, userConfig } from "./user-config.mjs";

export const DEFAULT_OWNER_NAME = "使用者";
export const PENDING_FILE = "pending-owner.md";
// Tasks made before the owner name was configurable keep this file; readers fall back to it and generators keep writing it.
export const LEGACY_PENDING_FILE = "pending-hannah.md";

export function ownerName(env = process.env, home = os.homedir()) {
  return configText(userConfig(env, home).ownerName) ?? DEFAULT_OWNER_NAME;
}

export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A row that waits on the owner says so (「<name>（pending-owner.md）」「<name> 試用」「等 <name>」); one that only mentions them does not.
// For every name the action word must be set apart by a space, as the documented forms are: the default 使用者 also starts ordinary phrases such as 使用者選單.
export function waitsOnOwnerPattern(name) {
  const who = escapeRegExp(name);
  return new RegExp(`pending-(?:owner|hannah)|^\\s*${who}(?:\\s*[（(]|\\s+(?:試用|決定|確認|回覆|批准|選))|等\\s*${who}`, "i");
}

/** Whether any of a row's texts waits on the owner: the named forms above, or 等你／等本人. Build it once per pass; each build reads the config. */
export function ownerWaits(name = ownerName()) {
  const named = waitsOnOwnerPattern(name);
  return (...texts) => texts.some((text) => typeof text === "string" && (named.test(text) || /等\s*(?:你|本人)/.test(text)));
}

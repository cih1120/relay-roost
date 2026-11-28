#!/usr/bin/env node
// Fork-only: the panel's accept / return buttons are the owner's hand. The panel runs them itself (process.run), never through the
// Bash tool, so a model typing them — or stamping a write `--via panel` — is refused before it runs. When the owner accepts in the
// conversation, the commander records it as before (`report accept --by owner`, no --via).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ownerName } from "../skills/worktree-console/scripts/owner-name.mjs";

const SELF = fileURLToPath(import.meta.url);
// A guard against a model pressing them by habit, not a sandbox: it reads the command text, so quoting can slip past it.
// Only a console.mjs call or a task report accept|reject carrying --via panel counts; grep, commit messages and PR bodies
// that merely mention them pass.
const PANEL_ONLY = /(?:^|[;&|(]\s*|\s)(?:\S*console\.mjs\s+commander-(?:accept|return)(?=\s|$)|(?:\S*console\.mjs\s+)?task\s+report\s+(?:accept|reject)\b[^;&|\n]*\s--via(?:\s+|=)['"]?panel\b)/;

export const panelOnly = (command) => typeof command === "string" && PANEL_ONLY.test(command);

export function preToolUse(input) {
  if (!panelOnly(input.tool_input?.command)) return null;
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: `（中控台）面板上的驗收／退回只能由 ${ownerName()} 在面板按；模型不能代按，也不能寫 --via panel。${ownerName()} 在對話裡說驗收時照舊用 task report accept --by owner。` } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  try {
    const out = preToolUse(JSON.parse(fs.readFileSync(0, "utf8") || "{}"));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (error) { process.stderr.write(`panel-only: ${error?.message ?? error}\n`); }
}

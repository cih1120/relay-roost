// Tests must never reach the real herdr or Orca: a run inside a herdr tab would open real tabs, and the console watching them records their repos.
for (const key of Object.keys(process.env)) if (/^(HERDR_|ORCA_|REX_)/.test(key) || key === "TMUX") delete process.env[key];
// A commander's own session carries it (COMMANDER_SUCCESSOR_ARGS); inherited, no handoff under test would fire.
delete process.env.AUTO_HANDOFF_OFF;
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Every child process inherits empty ownership sources unless a test supplies fixtures.
const scopeFixtures = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-scope-env-"));
process.env.COMMANDER_REGISTRY_DIR = path.join(scopeFixtures, "registry");
process.env.COMMANDER_RECEIPTS_DIR = path.join(scopeFixtures, "receipts");
delete process.env.RELAY_ROOST_HOME;
delete process.env.RELAY_ROOST_LOG_DIR;
delete process.env.WORKTREE_CONSOLE_LOG_DIR;
delete process.env.RELAY_ROOST_RATE_LIMITS;
delete process.env.WORKTREE_CONSOLE_RATE_LIMITS;
delete process.env.RELAY_ROOST_EVIDENCE_TOOL;
delete process.env.WORKTREE_CONSOLE_EVIDENCE_TOOL;
process.env.WORKTREE_CONSOLE_HOME = path.join(scopeFixtures, "console");
// An empty home keeps the hooks from reading the real handoff config (or any other file under the real ~).
process.env.HOME = path.join(scopeFixtures, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
process.on("exit", () => fs.rmSync(scopeFixtures, { recursive: true, force: true }));

#!/usr/bin/env node
// Stand-in for the Rex CLI: blocks live in $FAKE_REX_DIR/state.json ({ blocks: { <id>: { window, label, state, kind, session, cwd, foreground, unreadable, failing: <method>, blockedAfterPaste } } }),
// everything typed in sends.jsonl. Exit codes as in Rex 1.0.1: 3 = the target does not exist, 4 = no server.
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_REX_DIR;
const args = process.argv.slice(2).filter((arg) => arg !== "--autostart=false");
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const file = path.join(dir, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const print = (value) => { process.stdout.write(JSON.stringify(value)); process.exit(0); };
const die = (code, message) => { process.stderr.write(`Error: ${message}\n`); process.exit(code); };
const sent = (row) => { fs.appendFileSync(path.join(dir, "sends.jsonl"), `${JSON.stringify(row)}\n`); process.exit(0); };

if (state.down) die(4, "no Rex server is running");
if (args[0] === "window" && args[1] === "rename") {
  for (const block of Object.values(state.blocks)) if (block.window === args[2]) block.label = args[3];
  save();
  process.exit(0);
}
if (args[0] === "window" && args[1] === "inspect") {
  const found = Object.values(state.blocks).find((b) => b.window === args[2]);
  found ? print({ window_id: args[2], label: found.label }) : die(3, "window not found");
}
if (args[0] === "window" && args[1] === "new") {
  if (!state.blocks[opt("-s")]) die(3, "session target not found");
  if (state.refuseNew) die(1, "no room");
  const command = args.slice(args.indexOf("--") + 1);
  const fresh = "block:0a1b2c3d-1111-4222-8333-444455556699";
  state.blocks[fresh] = { window: "window:new", label: args[2], state: "idle", session: "next-session", cwd: opt("-c") };
  state.opened = [...(state.opened ?? []), { beside: opt("-s"), focus: !args.includes("--focus=false"), command }];
  save();
  // Claude records the prompt it was started with.
  if (!state.silent) fs.writeFileSync(path.join(process.env.CLAUDE_PROJECTS_DIR, "p", "next-session.jsonl"), `${JSON.stringify({ type: "user", message: { role: "user", content: command.at(-1) } })}\n`);
  print({ window_id: "window:new", block_ids: [fresh] });
}
const id = args[0] === "block" && args[1] === "close" ? args[2] : opt("-b") ?? opt("-s");
const block = state.blocks[id];
if (!block) die(3, `block target "${id}" not found`);
if (block.unreadable) die(1, "timeout");
if (args[0] === "block" && args[1] === "close") { delete state.blocks[id]; save(); process.exit(0); }
if (args[0] === "window" && args[1] === "ls") {
  const windows = new Map();
  for (const [key, b] of Object.entries(state.blocks)) windows.set(b.window, { window_id: b.window, label: b.label, layers: [{ blocks: [...(windows.get(b.window)?.layers[0].blocks ?? []), { block_id: key }] }] });
  print({ windows: [...windows.values()] });
}
if (args[0] === "capture") { process.stdout.write(`${block.screen ?? "❯"}\n`); process.exit(0); }
if (args[0] === "send-key") sent({ via: "key", block: id, keys: args.slice(3) });
if (args[0] === "api") {
  const { event } = JSON.parse(fs.readFileSync(0, "utf8"));
  if (block.blockedAfterPaste) { block.state = "blocked"; save(); }
  sent({ via: event.type, block: id, text: event.payload.text });
}
const owner = { pid: 1, name: "claude" };
const method = args.find((arg) => ["program_status", "program_resume_records", "process", "size"].includes(arg));
if (block.failing === method) die(1, "timeout");
if (method === "size") print({ columns: 100, rows: block.rows ?? 50 });
if (method === "program_status") print({ records: block.state ? [{ id: "task1", state: "working", app: "claude-code", owner }, { state: block.state, kind: block.kind, msg: block.msg, app: "claude-code", owner }] : [] });
if (method === "program_resume_records") print({ records: block.session ? [{ owner, program: "claude", cwd: block.cwd, chosen: true, command: ["claude", "--resume", block.session, "--model", "x"] }] : [] });
if (method === "process") print({ foreground: { pid: 1, name: block.foreground ?? (block.session ? "claude" : "zsh"), cwd: block.cwd } });
die(2, `unsupported ${args.join(" ")}`);

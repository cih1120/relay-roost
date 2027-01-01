import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { prepareHandoff, reserveCommanderHandoff, recordHandoff, acceptHandoff } from "../skills/worktree-console/scripts/task-claims.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const REQUESTED = "2026-10-25T14:31:10.263Z";
const OWNER = { host: "herdr", id: "430e9725-owner" };
const SUCCESSOR = "4c9c7e32-successor";
const instruction = (task) => `接手交棒：先完整讀 /notes/${OWNER.id}.md ，你是任務 ${task.state().taskId} 的 worktree-console 中控台。`;

/** A confirmed generation 0 and an unconfirmed generation 1 whose destination pane is gone, as the real gen-6 claim. */
function pendingClaim(t, { goal, role = "commander", successor = null } = {}) {
  const task = makeTask(t);
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const ids = { socket: "/tmp/herdr.sock", scope: "" };
  state.claims.push(
    { id: "claim-0", role, generation: 0, owner: { host: "herdr", id: "first" }, successor: OWNER, phase: "confirmed", confirmedAt: "2026-10-20T00:00:00Z",
      hostIds: { ...ids, pane: "w1:p10", successorPane: "w1:p24" }, handoffRequest: { id: "handoff:first", reason: "接續任務", requestedAt: "2026-10-20T00:00:00Z", sourceGeneration: 0 } },
    { id: "claim-1", role, generation: 1, owner: OWNER, successor, phase: "unknown", nextAction: "核對原交棒請求",
      hostIds: { ...ids, pane: "w1:p24", session: OWNER.id, promptHash: sha(instruction(task)), goalHash: goal ? sha(goal) : null, successorPane: "w1:p25" },
      handoffRequest: { id: `handoff:${OWNER.id}`, reason: "接續任務", requestedAt: REQUESTED, sourceGeneration: 1 } });
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
  return task;
}
function transcript(task, prompts, { session = SUCCESSOR } = {}) {
  const file = path.join(task.home, `${session}.jsonl`);
  const rows = [{ type: "custom-title", customTitle: "1 v2", sessionId: session },
    ...prompts.map(([content, at = "2026-10-25T14:35:27.937Z", extra = {}]) => ({ type: "user", sessionId: session, timestamp: at, message: { role: "user", content }, ...extra }))];
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\nnot json\n");
  return file;
}
const reconcile = (task, args) => cli(task, ["claim", "reconcile", "--id", "claim-1", ...args]);
const claim = (task) => task.state().claims.find((entry) => entry.id === "claim-1");

test("--confirm accepts transcript evidence after the destination pane is gone, keeps the row, and the chain continues", (t) => {
  const task = pendingClaim(t);
  const evidence = transcript(task, [[`${instruction(task)}\n\n\n同步讓偵察兵檢查最新對話做一次 /retro`]]);
  const before = task.state().claims.length;
  const result = reconcile(task, ["--confirm", "--evidence", evidence]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const row = claim(task);
  assert.equal(task.state().claims.length, before);
  assert.deepEqual([row.phase, row.successor, row.generation, row.owner], ["confirmed", { host: "herdr", id: SUCCESSOR }, 1, OWNER]);
  assert.equal(row.nextAction, undefined);
  assert.ok(row.confirmedAt);
  assert.deepEqual({ ...row.reconciled, at: undefined }, { action: "confirm", at: undefined, by: { host: "local", id: "task-cli" }, evidence, promptAt: "2026-10-25T14:35:27.937Z", match: { text: true, hash: "prefix" } });
  assert.deepEqual(result.json.result.match, { text: true, hash: "prefix" });
  assert.equal(task.state().events.at(-1).command, "claim reconcile");
  const next = reserveCommanderHandoff(task.root, { owner: { host: "herdr", id: "current" }, role: "commander", requestId: "handoff:current", hostIds: { pane: "w1:p40" } }, () => true);
  assert.deepEqual([next.claim.generation, next.claim.adoptedFrom, next.launch], [2, { host: "herdr", id: SUCCESSOR }, true]);
});

test("--confirm reports an exact hash match, and a text match without the hash", (t) => {
  for (const [suffix, hash] of [["", "exact"], ["（改寫過）", "mismatch"]]) {
    const task = pendingClaim(t);
    const evidence = transcript(task, [[[{ type: "text", text: instruction(task) + suffix }]]]);
    const result = reconcile(task, ["--confirm", "--evidence", evidence]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(claim(task).reconciled.match.hash, hash);
  }
});

test("--confirm reads an instruction delivered as a paste, wrapped in <pasted_content>", (t) => {
  // Shape of a pasted prompt: two newlines, the wrapper with an id on both tags, the source session only inside the notes path.
  const task = pendingClaim(t);
  const evidence = transcript(task, [[`\n\n<pasted_content id="38f9">\n${instruction(task)}\n</pasted_content id="38f9">\n`]]);
  const result = reconcile(task, ["--confirm", "--evidence", evidence]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual([claim(task).phase, claim(task).successor], ["confirmed", { host: "herdr", id: SUCCESSOR }]);
  assert.equal(claim(task).reconciled.match.hash, "exact");
  const other = pendingClaim(t);
  const wrongSource = transcript(other, [[`<pasted_content id="1">\n接手交棒：先完整讀 /notes/someone-else.md\n</pasted_content id="1">`]]);
  assert.equal(reconcile(other, ["--confirm", "--evidence", wrongSource]).json.code, "CLAIM_EVIDENCE", "a pasted instruction for another source still does not count");
});

test("--confirm refuses evidence that does not show this handoff, leaving the state unchanged", (t) => {
  const task = pendingClaim(t);
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const cases = {
    "other source": transcript(task, [["接手交棒：先完整讀 /notes/someone-else.md"]], { session: "s1" }),
    "before the request": transcript(task, [[instruction(task), "2026-10-25T14:00:00Z"]], { session: "s2" }),
    "meta entry": transcript(task, [[instruction(task), undefined, { isMeta: true }]], { session: "s3" }),
    "the owner itself": transcript(task, [[instruction(task)]], { session: OWNER.id }),
    missing: path.join(task.home, "missing.jsonl"),
  };
  for (const [name, evidence] of Object.entries(cases)) {
    const result = reconcile(task, ["--confirm", "--evidence", evidence]);
    assert.equal(result.status, 1, name);
    assert.equal(result.json.code, "CLAIM_EVIDENCE", `${name}: ${result.stdout}`);
    assert.deepEqual(fs.readFileSync(file), before, name);
  }
});

test("--confirm with a recorded /goal needs that goal in the successor's transcript", (t) => {
  const goal = "修好登入並貼出測試";
  const task = pendingClaim(t, { goal });
  const without = transcript(task, [[instruction(task)]]);
  assert.equal(reconcile(task, ["--confirm", "--evidence", without]).json.code, "CLAIM_EVIDENCE");
  const withGoal = transcript(task, [[instruction(task)], [`<command-name>/goal</command-name>\n<command-args>${goal}</command-args>`, "2026-10-25T14:36:00Z"]]);
  const result = reconcile(task, ["--confirm", "--evidence", withGoal]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(claim(task).reconciled.match.goal, true);
});

test("--void needs an active authorisation scoped to this claim; it keeps the row and only a proven commander reserves the next generation", (t) => {
  const task = pendingClaim(t);
  assert.equal(reconcile(task, ["--void", "--authorization", "a-none", "--reason", "目的 pane 已不在"]).json.code, "NOT_FOUND");
  assert.equal(cli(task, ["authorization", "record", "--text", "可作廢別的 claim", "--source", "chat", "--scope", "claim-0", "--id", "a-other"]).status, 0);
  assert.equal(reconcile(task, ["--void", "--authorization", "a-other", "--reason", "目的 pane 已不在"]).json.code, "AUTH_SCOPE");
  assert.equal(cli(task, ["authorization", "record", "--text", "可作廢第 1 代 claim", "--source", "chat 2026-10-27", "--scope", "claim-1", "--id", "a1"]).status, 0);
  assert.equal(reconcile(task, ["--void", "--authorization", "a1"]).json.code, "INVALID_COMMAND");
  const result = reconcile(task, ["--void", "--authorization", "a1", "--reason", "目的 pane 已不在"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const row = claim(task);
  assert.deepEqual([row.phase, row.reason, row.authorizationId, row.voidedBy, row.owner, row.successor], ["void", "目的 pane 已不在", "a1", { host: "local", id: "task-cli" }, OWNER, null]);
  assert.ok(row.voidedAt);
  assert.equal(row.nextAction, undefined);
  assert.equal(task.state().authorizations.find((auth) => auth.id === "a1").status, "used");
  const current = { owner: { host: "herdr", id: "current" }, role: "commander", requestId: "handoff:current", hostIds: { pane: "w1:p40" } };
  assert.throws(() => prepareHandoff(task.root, { ...current, sourceGeneration: 2 }), { code: "GENERATION_CONFLICT" });
  assert.throws(() => reserveCommanderHandoff(task.root, current, () => false), { code: "OWNER_MISMATCH" });
  const next = reserveCommanderHandoff(task.root, current, () => true);
  assert.deepEqual([next.claim.generation, next.claim.supersedes, next.claim.adoptedFrom], [2, "claim-1", undefined]);
});

test("reconcile refuses a settled claim, both or neither action, and an older generation", (t) => {
  const task = pendingClaim(t);
  const evidence = transcript(task, [[instruction(task)]]);
  assert.equal(reconcile(task, ["--confirm", "--void", "--evidence", evidence]).json.code, "INVALID_COMMAND");
  assert.equal(reconcile(task, []).json.code, "INVALID_COMMAND");
  assert.equal(cli(task, ["claim", "reconcile", "--id", "claim-0", "--confirm", "--evidence", evidence]).json.code, "CLAIM_SETTLED");
  assert.equal(reconcile(task, ["--confirm", "--evidence", evidence]).status, 0);
  assert.equal(reconcile(task, ["--confirm", "--evidence", evidence]).json.code, "CLAIM_SETTLED");
});

test("claim reconcile on a reduced task names task-upgrade", (t) => {
  const task = makeTask(t, { upgraded: false });
  const result = cli(task, ["claim", "reconcile", "--id", "c", "--void", "--authorization", "a", "--reason", "r"]);
  assert.equal(result.json.code, "UPGRADE_REQUIRED");
});

const voidClaim = (task) => {
  assert.equal(cli(task, ["authorization", "record", "--text", "可作廢第 1 代 claim", "--source", "chat", "--scope", "claim-1", "--id", "a1"]).status, 0);
  const result = reconcile(task, ["--void", "--authorization", "a1", "--reason", "目的 pane 已不在"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
};

test("a voided claim cannot be replayed, launched or accepted by its owner", (t) => {
  const task = pendingClaim(t);
  voidClaim(task);
  const before = claim(task);
  assert.throws(() => prepareHandoff(task.root, { owner: OWNER, role: "commander", sourceGeneration: 1, requestId: `handoff:${OWNER.id}` }), { code: "CLAIM_VOID" });
  assert.throws(() => recordHandoff(task.root, "claim-1", OWNER, { successor: { host: "herdr", id: "late" }, phase: "launched" }), { code: "CLAIM_VOID" });
  assert.throws(() => acceptHandoff(task.root, "claim-1", { host: "herdr", id: "late" }), { code: "CLAIM_VOID" });
  assert.deepEqual(claim(task), before);
});

test("after a void, the disowned successor cannot take the next generation, proven or not", (t) => {
  const late = { host: "herdr", id: "late-successor" };
  const task = pendingClaim(t, { successor: late });
  voidClaim(task);
  const request = { owner: late, role: "commander", requestId: "handoff:late", hostIds: { pane: "w1:p25" } };
  assert.throws(() => prepareHandoff(task.root, { ...request, sourceGeneration: 2 }), { code: "GENERATION_CONFLICT" });
  assert.throws(() => reserveCommanderHandoff(task.root, request, () => true), { code: "GENERATION_CONFLICT" });
  assert.equal(task.state().claims.length, 2);
});

test("a voided worker line: an earlier member stays out, the voided owner or a new proven worker continues", (t) => {
  const task = pendingClaim(t, { role: "worker:a" });
  voidClaim(task);
  const reserve = (id) => reserveCommanderHandoff(task.root, { owner: { host: "herdr", id }, role: "worker:a", requestId: `handoff:${id}`, hostIds: { pane: "w1:p50" } }, () => true);
  assert.throws(() => reserve("first"), { code: "OWNER_RETIRED" });
  const next = reserve(OWNER.id);
  assert.deepEqual([next.claim.role, next.claim.generation, next.claim.supersedes], ["worker:a", 2, "claim-1"]);
});

test("--confirm refuses a transcript whose session is already on the chain", (t) => {
  const task = pendingClaim(t);
  const evidence = transcript(task, [[instruction(task)]], { session: "first" });
  assert.equal(reconcile(task, ["--confirm", "--evidence", evidence]).json.code, "CLAIM_EVIDENCE");
  assert.equal(claim(task).phase, "unknown");
});

// Seen on two real lines: a worker's handoff no one took over sat in alerts until the owner named an authorisation.
test("a worker handoff with no successor lapses after six hours and is voided by the next read, without an authorisation", (t) => {
  const task = pendingClaim(t, { role: "worker:a" });
  const read = cli(task, ["read"]);
  assert.equal(read.status, 0, read.stdout + read.stderr);
  const row = claim(task);
  assert.equal(row.phase, "void");
  assert.match(row.lapsed, /^交棒 \d+ 小時沒有接手者$/);
  assert.deepEqual([row.voidedBy, row.authorizationId], [{ host: "local", id: "task-reconcile" }, undefined]);
  assert.doesNotMatch(cli(task, ["digest"]).stdout, /\[要核對\] 交棒/);
  const next = reserveCommanderHandoff(task.root, { owner: OWNER, role: "worker:a", requestId: "handoff:again", hostIds: { pane: "w1:p50" } }, () => true);
  assert.deepEqual([next.claim.generation, next.claim.supersedes], [2, "claim-1"]);
});

test("a closed line lapses its worker handoff at once; a recorded successor or a commander claim still needs evidence or an authorisation", (t) => {
  const fresh = pendingClaim(t, { role: "worker:a" });
  const file = path.join(fresh.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.claims.find((entry) => entry.id === "claim-1").handoffRequest.requestedAt = new Date().toISOString();
  state.lines.push({ id: "a", label: "a", status: "closed", closedAt: new Date().toISOString() });
  fs.writeFileSync(file, JSON.stringify(state));
  const voided = reconcile(fresh, ["--void"]);
  assert.equal(voided.status, 0, voided.stdout + voided.stderr);
  assert.equal(claim(fresh).lapsed, "工作線已關，交棒不再需要接手");
  const working = pendingClaim(t, { role: "worker:b", successor: { host: "herdr", id: SUCCESSOR } });
  assert.equal(cli(working, ["read"]).status, 0);
  assert.equal(claim(working).phase, "unknown");
  assert.equal(reconcile(working, ["--void"]).json.code, "INVALID_COMMAND");
  const commander = pendingClaim(t);
  assert.equal(cli(commander, ["read"]).status, 0);
  assert.equal(claim(commander).phase, "unknown");
});

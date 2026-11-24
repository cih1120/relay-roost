import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTask, cli, read, consoleScript } from "./fixtures/task-cli.mjs";
import { executeCoreOrRename } from "../skills/worktree-console/scripts/task-fork-commands.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { taskStateView } from "../skills/worktree-console/scripts/task-core-generated.mjs";

const pending = (task) => read(path.join(task.root, "pending-owner.md"));

test("task rename changes the task title and records an event", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  assert.equal(cli(task, ["rename", "--title", "新的任務名稱"]).status, 0);
  const state = task.state();
  assert.equal(state.title, "新的任務名稱");
  assert.equal(state.revision, before + 1);
  assert.equal(state.events.at(-1).command, "rename");
});

test("task rename over the 30-cell limit fails without a revision", (t) => {
  const task = makeTask(t);
  const before = task.state();
  const result = cli(task, ["rename", "--title", "中".repeat(16)]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "INVALID_STATE");
  assert.match(result.json.message, /30/);
  assert.deepEqual(task.state(), before);
});

test("question ask then answer round-trips and moves through the pending view", (t) => {
  const task = makeTask(t);
  const asked = cli(task, ["question", "ask", "--text", "要先修哪一段", "--option", "登入", "--option", "結帳", "--recommend", "登入", "--item", "leaf-a", "--source", "chat 2026-10-12", "--id", "q1"]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const question = task.state().questions[0];
  assert.deepEqual([question.status, question.options, question.recommendation, question.affectedItemIds, question.sourceRef], ["open", ["登入", "結帳"], "登入", ["leaf-a"], "chat 2026-10-12"]);
  assert.match(pending(task), /要先修哪一段（q1）/);
  const answered = cli(task, ["question", "answer", "--id", "q1", "--answer", "先登入"]);
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.deepEqual([task.state().questions[0].status, task.state().questions[0].answer], ["answered", "先登入"]);
  assert.doesNotMatch(pending(task), /要先修哪一段/);
  assert.equal(cli(task, ["question", "answer", "--id", "q1", "--answer", "again"]).json.code, "QUESTION_CLOSED");
});

test("question ask works with only the text and keeps an over-limit option in full", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["question", "ask", "--text", "只有題目"]).status, 0);
  const long = cli(task, ["question", "ask", "--text", "題目", "--option", "中".repeat(13)]);
  assert.equal(long.status, 0, long.stdout);
  const question = task.state().questions.at(-1);
  assert.equal(question.options[0], "中".repeat(11) + "…");
  assert.deepEqual(question.optionsFull, ["中".repeat(13)]);
});

test("decision record by flags supersedes an older decision", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["decision", "record", "--text", "先用方案 A", "--source", "chat 10-12", "--id", "d1"]).status, 0);
  assert.equal(cli(task, ["decision", "record", "--text", "改用方案 B", "--source", "chat 10-13", "--supersedes", "d1", "--id", "d2"]).status, 0);
  const state = task.state();
  assert.deepEqual(state.decisions.map((entry) => entry.id), ["d1", "d2"]);
  assert.deepEqual(state.decisions[1].supersedes, ["d1"]);
});

test("authorization record, use and revoke", (t) => {
  const task = makeTask(t);
  const recorded = cli(task, ["authorization", "record", "--text", "可以 commit", "--source", "chat 10-12", "--expires", "2099-01-01T00:00:00Z", "--id", "a1"]);
  assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
  let auth = task.state().authorizations[0];
  assert.deepEqual([auth.status, auth.expiresAt, auth.sourceRef, auth.scope], ["active", "2099-01-01T00:00:00Z", "chat 10-12", "task"]);
  assert.equal(cli(task, ["authorization", "record", "--text", "沒有來源"]).status, 1);
  assert.equal(cli(task, ["authorization", "use", "--id", "a1"]).status, 0);
  assert.equal(task.state().authorizations[0].status, "used");
  assert.equal(cli(task, ["authorization", "revoke", "--id", "a1"]).json.code, "AUTH_CLOSED");
  assert.equal(cli(task, ["authorization", "use", "--id", "a1"]).json.code, "AUTH_CLOSED");
  assert.equal(cli(task, ["authorization", "record", "--text", "可以 push", "--source", "chat", "--id", "a2"]).status, 0);
  assert.equal(cli(task, ["authorization", "revoke", "--id", "a2", "--reason", "改變主意"]).status, 0);
  auth = task.state().authorizations[1];
  assert.deepEqual([auth.status, auth.closedReason], ["revoked", "改變主意"]);
  assert.ok(auth.closedAt);
  const before = task.state().revision;
  assert.equal(cli(task, ["authorization", "use", "--id", "a2"]).json.code, "AUTH_CLOSED");
  assert.equal(task.state().revision, before);
});

test("an expired authorization cannot be used", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["authorization", "record", "--text", "短期授權", "--source", "chat", "--expires", "2020-01-01T00:00:00Z", "--id", "a1"]).status, 0);
  assert.equal(cli(task, ["authorization", "use", "--id", "a1"]).json.code, "AUTH_EXPIRED");
  assert.equal(task.state().authorizations[0].status, "active");
});

test("line add and item bind then unbind", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["line", "add", "--label", "登入線", "--worktree", "/tmp/wt-login", "--id", "l1"]).status, 0);
  assert.equal(cli(task, ["line", "add", "--label", "無 worktree", "--id", "l2"]).status, 0);
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--line", "l1"]).status, 0);
  assert.equal(task.state().items[0].lineId, "l1");
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--line", "ghost"]).json.code, "NOT_FOUND");
  assert.equal(task.state().items[0].lineId, "l1");
  assert.equal(cli(task, ["item", "update", "--id", "leaf-a", "--no-line", "--next", "改做別的"]).status, 0);
  const item = task.state().items[0];
  assert.equal(item.lineId, null);
  assert.equal(item.nextAction, "改做別的");
  assert.equal(cli(task, ["line", "add", "--label", "超過十二個字的工作線名稱", "--id", "l-wide"]).status, 0);
  assert.equal(task.state().lines.find((line) => line.id === "l-wide").labelFull, "超過十二個字的工作線名稱");
});

test("every owner-facing command refuses on a reduced state and names task-upgrade", (t) => {
  const task = makeTask(t, { upgraded: false });
  const before = task.state().revision;
  const calls = [["question", "ask", "--text", "x"], ["question", "answer", "--id", "q", "--answer", "x"], ["decision", "record", "--text", "x", "--source", "s"],
    ["authorization", "record", "--text", "x", "--source", "s"], ["authorization", "use", "--id", "a"], ["authorization", "revoke", "--id", "a"], ["line", "add", "--label", "x"],
    ["item", "update", "--id", "leaf-a", "--line", "l1"], ["item", "update", "--id", "leaf-a", "--no-line"]];
  for (const args of calls) {
    const result = cli(task, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.json.code, "UPGRADE_REQUIRED", args.join(" "));
    assert.match(result.json.message, /task-upgrade/);
  }
  assert.equal(task.state().revision, before);
});

test("decision and authorization --at set the recorded time; future and unparsable times are refused", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["decision", "record", "--text", "舊決策", "--source", "chat", "--at", "2026-10-01T09:00:00+08:00", "--id", "d1"]).status, 0);
  assert.equal(task.state().decisions[0].decidedAt, "2026-10-01T01:00:00.000Z");
  assert.equal(cli(task, ["authorization", "record", "--text", "舊授權", "--source", "chat", "--at", "2026-10-02T00:00:00Z", "--id", "a1"]).status, 0);
  assert.equal(task.state().authorizations[0].decidedAt, "2026-10-02T00:00:00.000Z");
  const stateFile = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(stateFile);
  for (const args of [["decision", "record", "--text", "x", "--source", "s", "--at", "2999-01-01T00:00:00Z"], ["decision", "record", "--text", "x", "--source", "s", "--at", "yesterday"], ["authorization", "record", "--text", "x", "--source", "s", "--at", "2999-01-01T00:00:00Z"]]) {
    const result = cli(task, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.json.code, "INVALID_COMMAND");
    assert.deepEqual(fs.readFileSync(stateFile), before, args.join(" "));
  }
  const now = Date.now();
  cli(task, ["decision", "record", "--text", "現在", "--source", "chat", "--id", "d2"]);
  assert.ok(Math.abs(Date.parse(task.state().decisions[1].decidedAt) - now) < 60000);
});

test("decision text allows 60 cells, question text keeps 28", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["decision", "record", "--text", "中".repeat(30), "--source", "s"]).status, 0);
  assert.equal(cli(task, ["decision", "record", "--text", "中".repeat(31), "--source", "s"]).json.code, "INVALID_STATE");
  assert.equal(cli(task, ["question", "ask", "--text", "中".repeat(15)]).status, 0);
  assert.equal(task.state().questions.at(-1).text, "中".repeat(13) + "…");
});

test("a reduced task with a 39-cell title can be renamed, checked and upgraded", (t) => {
  const task = makeTask(t, { upgraded: false });
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(read(file));
  state.title = "題".repeat(19) + "a";
  fs.writeFileSync(file, JSON.stringify(state));
  const check = (args) => spawnSync(process.execPath, [consoleScript, "task-upgrade", ...args, "--dir", task.root], { encoding: "utf8", env: task.env, timeout: 30000, killSignal: "SIGKILL" });
  assert.equal(check(["--check"]).status, 1);
  const renamed = cli(task, ["rename", "--title", "短標題"]);
  assert.equal(renamed.status, 0, renamed.stdout + renamed.stderr);
  assert.equal(check(["--check"]).status, 0);
  assert.equal(check([]).status, 0);
  assert.equal(task.state().title, "短標題");
});

test("reduced rename accepts a 30-cell title", (t) => {
  const task = makeTask(t, { upgraded: false });
  const file = path.join(task.root, "task-state.json");
  const state = task.state();
  state.title = "題".repeat(20);
  fs.writeFileSync(file, JSON.stringify(state));
  const result = cli(task, ["rename", "--title", "中".repeat(15)]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(task.state().title, "中".repeat(15));
});

test("reduced rename rejects a 31-cell title and leaves task-state.json byte-identical", (t) => {
  const task = makeTask(t, { upgraded: false });
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const result = cli(task, ["rename", "--title", "中".repeat(15) + "a"]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "INVALID_COMMAND");
  assert.deepEqual(fs.readFileSync(file), before);
});

for (const command of ["decision", "authorization"]) {
  for (const at of ["2026-02-30T09:00:00Z", "2026-10-01T09:00:00", "2026-10-01"]) {
    test(`${command} record --at ${at} is INVALID_COMMAND, file byte-identical`, (t) => {
      const task = makeTask(t);
      const file = path.join(task.root, "task-state.json");
      const before = fs.readFileSync(file);
      const result = cli(task, [command, "record", "--text", "舊紀錄", "--source", "chat", "--at", at]);
      assert.equal(result.json.code, "INVALID_COMMAND", result.stdout + result.stderr);
      assert.equal(result.status, 1);
      assert.deepEqual(fs.readFileSync(file), before);
    });
  }
}

const renameEnvelope = (task, commandId, actor, title) => ({ commandId, expectedRevision: task.state().revision, actor, data: { title } });
const rename = (task, envelope) => {
  try { return { result: executeCoreOrRename(task.root, "rename", envelope) }; } catch (error) { return { error }; }
};

test("reduced rename: same commandId with actor keys reordered replays; a different title conflicts", (t) => {
  const task = makeTask(t, { upgraded: false });
  const first = rename(task, renameEnvelope(task, "r1", { host: "local", id: "task-cli" }, "新標題"));
  assert.equal(first.error, undefined);
  const revision = task.state().revision;
  const replay = rename(task, { ...renameEnvelope(task, "r1", { id: "task-cli", host: "local" }, "新標題"), expectedRevision: revision - 1 });
  assert.equal(replay.error, undefined, replay.error?.message);
  assert.equal(task.state().revision, revision);
  const conflict = rename(task, { ...renameEnvelope(task, "r1", { host: "local", id: "task-cli" }, "別的標題"), expectedRevision: revision - 1 });
  assert.equal(conflict.error?.code, "COMMAND_ID_CONFLICT");
});

test("reduced rename: actor with an unexpected key is INVALID_COMMAND, file byte-identical", (t) => {
  const task = makeTask(t, { upgraded: false });
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const { error } = rename(task, renameEnvelope(task, "r2", { host: "local", id: "task-cli", unexpected: true }, "新標題"));
  assert.equal(error?.code, "INVALID_COMMAND");
  assert.deepEqual(fs.readFileSync(file), before);
});

for (const kind of ["run", "report"]) {
  test(`${kind} submit refuses an outcome outside success|partial|failed, file byte-identical`, (t) => {
    const task = makeTask(t);
    if (kind === "run") assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
    const file = path.join(task.root, "task-state.json");
    const before = fs.readFileSync(file);
    const args = kind === "run" ? ["run", "submit", "--id", "r1"] : ["report", "submit", "--item", "leaf-a"];
    for (const outcome of ["開發完成，待試用", "failure", "done"]) {
      const result = cli(task, [...args, "--outcome", outcome, "--evidence", "lines/a/report.md", "--reviewer", "owner"]);
      assert.equal(result.status, 1, outcome);
      assert.equal(result.json.code, "INVALID_OUTCOME", outcome);
      assert.match(result.json.message, /success.*partial.*failed.*--summary/);
      assert.deepEqual(fs.readFileSync(file), before, outcome);
    }
  });

  test(`${kind} submit keeps success as before and stores --summary; partial and failed block the item`, (t) => {
    const task = makeTask(t);
    const submit = (item, outcome, summary) => {
      const id = `r-${item}-${outcome ?? "default"}`;
      if (kind === "run") assert.equal(cli(task, ["run", "start", "--item", item, "--id", id]).status, 0);
      const head = kind === "run" ? ["run", "submit", "--id", id] : ["report", "submit", "--item", item];
      return cli(task, [...head, ...(outcome ? ["--outcome", outcome] : []), ...(summary ? ["--summary", summary] : []), "--evidence", "lines/a/report.md", "--reviewer", "owner"]);
    };
    const ok = submit("leaf-a", undefined, "開發完成，待試用");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    let state = task.state();
    assert.deepEqual([state.reports[0].outcome, state.reports[0].summary, state.items[0].status], ["success", "開發完成，待試用", "review"]);
    const partial = submit("leaf-b", "partial", "兩項中一項通過");
    assert.equal(partial.status, 0, partial.stdout + partial.stderr);
    state = task.state();
    assert.deepEqual([state.reports[1].outcome, state.reports[1].summary, state.items[1].status], ["partial", "兩項中一項通過", "blocked"]);
    assert.equal(cli(task, ["item", "reopen", "--id", "leaf-b", "--reason", "重做"]).status, 0);
    const failed = submit("leaf-b", "failed");
    assert.equal(failed.status, 0, failed.stdout + failed.stderr);
    assert.deepEqual([task.state().reports[2].outcome, task.state().reports[2].summary, task.state().items[1].status], ["failed", undefined, "blocked"]);
  });
}

test("--summary over 22 cells is stored in full with a clipped panel copy", (t) => {
  const task = makeTask(t);
  const result = cli(task, ["report", "submit", "--item", "leaf-a", "--summary", "中".repeat(12), "--evidence", "lines/a/report.md", "--reviewer", "owner"]);
  assert.equal(result.status, 0, result.stdout);
  const report = task.state().reports.at(-1);
  assert.deepEqual([report.summary, report.summaryFull], ["中".repeat(10) + "…", "中".repeat(12)]);
});

test("item add refuses an open same-titled sibling with DUPLICATE_TITLE naming its id; --allow-duplicate forces it", (t) => {
  const task = makeTask(t);
  const add = (...extra) => cli(task, ["item", "add", "--criterion", "完成", "--next", "執行工作", ...extra]);
  assert.equal(add("--group-title", "大項甲", "--title", "工作 x", "--id", "x").status, 0);
  const group = task.state().items.find((item) => item.id === "x").parentId;
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const resend = add("--title", " 工作 x", "--parent", group);
  assert.equal(resend.status, 1);
  assert.equal(resend.json.code, "DUPLICATE_TITLE");
  assert.match(resend.json.message, /x）.*--allow-duplicate/);
  assert.deepEqual(fs.readFileSync(file), before);
  const forced = add("--title", "工作 x", "--parent", group, "--allow-duplicate");
  assert.equal(forced.status, 0, forced.stdout + forced.stderr);
  assert.equal(task.state().items.filter((item) => item.title === "工作 x").length, 2);
  assert.equal(cli(task, ["item", "add", "--title", "大項乙", "--id", "g2", "--group"]).status, 0);
  assert.equal(add("--title", "工作 y", "--id", "y", "--parent", "g2").status, 0);
  assert.equal(add("--title", "工作 y", "--parent", group).status, 0, "another parent");
  assert.equal(cli(task, ["item", "cancel", "--id", "y", "--reason", "不做"]).status, 0);
  assert.equal(add("--title", "工作 y", "--parent", "g2").status, 0, "the old one is cancelled");
});

// An add that forgot --criterion used to leave an empty group no one closes (ten of them on the fork task, 10-25).
test("item add without --criterion is refused unless --group asks for a group, and writes nothing", (t) => {
  const task = makeTask(t);
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const result = cli(task, ["item", "add", "--title", "加入 skill"]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "CRITERION_REQUIRED");
  assert.match(result.json.message, /--group-title <大項名稱>/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(cli(task, ["run", "start", "--new-item", "--title", "x", "--criterion", "ok", "--next", "做", "--group", "--executor", "codex:w1"]).json.code, "INVALID_COMMAND", "--group with a criterion is refused");
  const group = cli(task, ["item", "add", "--title", "空大項", "--group"]);
  assert.equal(group.status, 0, group.stdout + group.stderr);
  assert.equal(task.state().items.find((item) => item.title === "空大項").kind, "group");
});

test("--group-title adds a group and its first leaf in one revision; a duplicate leaf leaves no group behind", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  const added = cli(task, ["item", "add", "--group-title", "面板改善", "--title", "擋空大項", "--criterion", "CLI 測試通過", "--next", "寫測試"]);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  assert.doesNotMatch(added.stderr, /沒有掛在大項底下/);
  const state = task.state();
  assert.equal(state.revision, before + 1);
  const group = state.items.find((item) => item.title === "面板改善"), leaf = state.items.find((item) => item.title === "擋空大項");
  assert.deepEqual([group.kind, group.parentId, leaf.kind, leaf.parentId], ["group", undefined, "leaf", group.id]);
  assert.equal(added.json.result.groupId, group.id);
  const started = cli(task, ["run", "start", "--new-item", "--group-title", "第二組", "--title", "修登入", "--criterion", "ok", "--next", "等回報", "--executor", "codex:w1"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const second = task.state();
  assert.equal(second.items.find((item) => item.title === "修登入").parentId, second.items.find((item) => item.title === "第二組").id);
  assert.equal(cli(task, ["item", "add", "--group-title", "第一組", "--parent", group.id, "--title", "y", "--criterion", "ok", "--next", "做"]).json.code, "INVALID_COMMAND");
  const twice = cli(task, ["item", "add", "--group-title", "面板改善", "--title", "別的", "--criterion", "ok", "--next", "做"]);
  assert.equal(twice.json.code, "DUPLICATE_TITLE");
  assert.equal(task.state().items.filter((item) => item.title === "面板改善").length, 1);
});

test("a leaf without --parent or --group-title is refused with the open groups and the exact form, and writes nothing", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--title", "大項甲", "--id", "g1", "--group"]).status, 0);
  const before = task.state();
  for (const args of [["item", "add", "--title", "獨立小項", "--criterion", "ok", "--next", "做"],
    ["run", "start", "--new-item", "--title", "獨立小項", "--criterion", "ok", "--next", "做", "--executor", "codex:w1"]]) {
    const loose = cli(task, args);
    assert.equal(loose.status, 1, loose.stdout + loose.stderr);
    assert.equal(loose.json.code, "GROUP_REQUIRED");
    assert.match(loose.json.message, /沒有寫入[\s\S]*--group-title <大項> --title <小項>[\s\S]*g1  大項甲/);
    assert.deepEqual(task.state(), before);
  }
  assert.equal(cli(task, ["item", "add", "--title", "掛好的", "--criterion", "ok", "--next", "做", "--parent", "g1"]).status, 0);
});

test("a root leaf is refused through a --file envelope too, and a leaf cannot be moved out of its group", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--title", "大項甲", "--id", "g1", "--group"]).status, 0);
  const file = path.join(task.root, "add.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "c1", expectedRevision: task.state().revision, actor: { host: "t", id: "t" },
    data: { kind: "leaf", title: "檔案小項", nextAction: "做", sourceRef: "README.md", order: 9, completionPolicy: [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "human" }] } }));
  assert.equal(cli(task, ["item", "add", "--file", file]).json.code, "GROUP_REQUIRED");
  assert.equal(cli(task, ["item", "add", "--title", "掛好的", "--id", "l1", "--criterion", "ok", "--next", "做", "--parent", "g1"]).status, 0);
  const move = path.join(task.root, "move.json");
  fs.writeFileSync(move, JSON.stringify({ commandId: "c2", expectedRevision: task.state().revision, actor: { host: "t", id: "t" }, data: { id: "l1", parentId: null, order: 0 } }));
  assert.equal(cli(task, ["item", "move", "--file", move]).json.code, "GROUP_REQUIRED");
  assert.equal(task.state().items.find((item) => item.id === "l1").parentId, "g1");
});

test("a leaf an answer creates goes under its question's group, else into one 未分組 group, never refused", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--group-title", "大項甲", "--title", "既有", "--id", "l1", "--criterion", "ok", "--next", "做"]).status, 0);
  const group = task.state().items.find((item) => item.id === "l1").parentId;
  const leaf = (title) => ({ command: "item add", data: { kind: "leaf", title, nextAction: "做", sourceRef: "README.md", order: 0, completionPolicy: [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "human" }] } });
  const answer = (id, item, title) => {
    assert.equal(cli(task, ["question", "ask", "--text", `題 ${id}`, "--option", "好", "--id", id, ...(item ? ["--item", item] : [])]).status, 0);
    const file = path.join(task.root, `${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ commandId: `a-${id}`, expectedRevision: task.state().revision, actor: { host: "t", id: "t" }, data: { id, answer: "好", operations: [leaf(title)] } }));
    const result = cli(task, ["question", "answer", "--file", file]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return task.state().items.find((item) => item.title === title);
  };
  assert.equal(answer("q1", "l1", "跟著題目").parentId, group);
  const loose = answer("q2", null, "沒有歸屬");
  const bucket = task.state().items.find((item) => item.id === loose.parentId);
  assert.deepEqual([bucket.kind, bucket.title], ["group", "未分組"]);
  assert.equal(answer("q3", null, "也沒有歸屬").parentId, bucket.id, "one 未分組 group, reused");
});

test("item regroup previews by line, then 【】 tag, then 未分組, writes only with --yes and never touches finished items", (t) => {
  const task = makeTask(t, { leaves: [] });
  const policy = [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "human" }];
  const state = task.state();
  state.lines = [...(state.lines ?? []), { id: "ln", label: "結帳歷史" }];
  let order = 1;
  const leaf = (id, title, extra = {}) => ({ id, kind: "leaf", title, status: "queued", order: order++, nextAction: "做", sourceRef: "README.md", attemptId: `a-${id}`, specRevision: 1, blockedBy: [], completionPolicy: policy, ...extra });
  state.items.push({ id: "g0", kind: "group", title: "結帳 API", status: "queued", order: 0, nextAction: "依各小項執行", sourceRef: "README.md", attemptId: "a-g0", specRevision: 1, blockedBy: [] });
  state.items.push(leaf("by-line", "【其他】有線的", { lineId: "ln" }), leaf("by-tag", "【結帳 API】補欄位"), leaf("new-tag", "【報表】匯出"), leaf("plain", "沒標記"), leaf("done", "【報表】已完成", { status: "done" }));
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(state));
  const before = fs.readFileSync(path.join(task.root, "task-state.json"), "utf8");
  const preview = cli(task, ["item", "regroup"]);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.match(preview.stdout, /預覽（沒有寫入）：4 個未掛大項的未完成小項 → 4 個大項/);
  assert.match(preview.stdout, /【結帳 API】沿用 g0（標題【】）· 1 項\n  by-tag  【結帳 API】補欄位 → 補欄位/);
  assert.match(preview.stdout, /【結帳歷史】新建（工作線）· 1 項\n  by-line  【其他】有線的\n/);
  assert.match(preview.stdout, /【未分組】新建（無來源）· 1 項/);
  assert.equal(fs.readFileSync(path.join(task.root, "task-state.json"), "utf8"), before);
  const applied = cli(task, ["item", "regroup", "--yes"]);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const after = task.state();
  const at = (id) => after.items.find((item) => item.id === id);
  const groupOf = (id) => at(at(id).parentId);
  assert.deepEqual([groupOf("by-line").title, groupOf("by-tag").id, at("by-tag").title, groupOf("new-tag").title, at("new-tag").title, groupOf("plain").title],
    ["結帳歷史", "g0", "補欄位", "報表", "匯出", "未分組"]);
  assert.equal(at("done").parentId, undefined);
  assert.equal(at("done").title, "【報表】已完成");
  assert.match(cli(task, ["item", "regroup"]).stdout, /沒有未掛大項的未完成小項/);
});

test("item regroup keeps the leaves' order and sends an empty 【】 tag to 未分組", (t) => {
  const task = makeTask(t, { leaves: [] });
  const policy = [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "human" }];
  const state = task.state();
  const leaf = (id, title, order) => ({ id, kind: "leaf", title, status: "queued", order, nextAction: "做", sourceRef: "README.md", attemptId: `a-${id}`, specRevision: 1, blockedBy: [], completionPolicy: policy });
  state.items.push(leaf("second", "第二", 5), leaf("first", "第一", 2), leaf("blank", "【 】空標籤", 7));
  fs.writeFileSync(path.join(task.root, "task-state.json"), JSON.stringify(state));
  const applied = cli(task, ["item", "regroup", "--yes"]);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const after = task.state();
  const at = (id) => after.items.find((item) => item.id === id);
  assert.equal(at(at("blank").parentId).title, "未分組");
  assert.equal(at("blank").title, "【 】空標籤");
  assert.deepEqual(["first", "second", "blank"].map((id) => at(id).order), [0, 1, 2]);
});

test("a leaf item add without --next is refused with the full form", (t) => {
  const task = makeTask(t);
  const before = task.state().revision;
  const result = cli(task, ["item", "add", "--title", "寫測試", "--criterion", "測試通過"]);
  assert.equal(result.status, 1);
  assert.equal(result.json.code, "NEXT_REQUIRED");
  assert.match(result.json.message, /task item add --title 寫測試 --criterion <完成條件> --next </);
  assert.equal(task.state().revision, before);
  assert.equal(cli(task, ["item", "add", "--title", "大項", "--group"]).status, 0, "a group needs no --next");
});

test("run start --new-item adds the leaf and starts its run in one revision", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--title", "大項", "--id", "g1", "--group"]).status, 0);
  const before = task.state().revision;
  const started = cli(task, ["run", "start", "--new-item", "--title", "修登入", "--criterion", "登入測試通過", "--parent", "g1", "--next", "等 w1 回報", "--executor", "codex:w1", "--id", "run-1"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const state = task.state();
  assert.equal(state.revision, before + 1);
  const item = state.items.find((entry) => entry.title === "修登入");
  assert.deepEqual([item.parentId, item.status, item.nextAction, item.completionPolicy[0].criterion], ["g1", "doing", "等 w1 回報", "登入測試通過"]);
  assert.deepEqual([state.runs[0].id, state.runs[0].itemId, state.runs[0].status], ["run-1", item.id, "running"]);
  assert.equal(started.json.result.itemId, item.id);
});

test("run start --new-item that fails leaves no item; it refuses --item, a missing --next and a duplicate title", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["item", "add", "--group-title", "大項甲", "--title", "既有", "--id", "x", "--criterion", "c", "--next", "n"]).status, 0);
  const group = task.state().items.find((item) => item.id === "x").parentId;
  const file = path.join(task.root, "task-state.json");
  const before = fs.readFileSync(file);
  const cases = [
    [["--title", "修登入", "--criterion", "c", "--next", "n"], "GROUP_REQUIRED"],
    [["--title", "修登入", "--criterion", "c", "--next", "n", "--group-title", "大項", "--mode", "沒有這種模式"], "INVALID_STATE"],
    [["--title", "修登入", "--criterion", "c", "--next", "n", "--item", "leaf-a"], "INVALID_COMMAND"],
    [["--title", "修登入", "--criterion", "c"], "NEXT_REQUIRED"],
    [["--title", "修登入", "--next", "n"], "INVALID_COMMAND"],
    [["--title", "既有", "--criterion", "c", "--next", "n", "--parent", group], "DUPLICATE_TITLE"],
  ];
  for (const [args, code] of cases) {
    const result = cli(task, ["run", "start", "--new-item", ...args]);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.json.code, code, args.join(" ") + result.stdout);
    assert.deepEqual(fs.readFileSync(file), before, args.join(" "));
  }
});

test("a runner result written before the narrowing (outcome failure, free-form reviewer) is still collected on read", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
  const run = task.state().runs[0];
  const submission = { commandId: "run:r1:result", actor: run.executor, data: { id: "r1", reportId: "r1-report", outcome: "failure", evidence: [],
    review: { reviewer: "驗收者", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" } } };
  fs.writeFileSync(path.join(task.root, "runs/r1/submission.json"), JSON.stringify({ run: { id: "r1", itemId: run.itemId, attemptId: run.attemptId, specRevision: run.specRevision }, submission }));
  const read = executeTaskCommand(task.root, "read");
  assert.deepEqual(read.collectionErrors, []);
  const state = task.state();
  assert.deepEqual([state.runs[0].status, state.reports[0].outcome, state.items[0].status], ["completed", "failed", "blocked"]);
});

test("a reduced task keeps the core ★: a rejected report stays unread until acked", (t) => {
  const task = makeTask(t, { upgraded: false });
  assert.equal(cli(task, ["report", "submit", "--item", "leaf-a", "--evidence", "lines/a/report.md", "--reviewer", "owner"]).status, 0);
  const id = task.state().reports[0].id;
  assert.equal(cli(task, ["report", "reject", "--id", id, "--by", "owner", "--reason", "不完整"]).status, 0);
  const state = task.state();
  assert.equal(state.reports[0].ack, false);
  assert.equal(taskStateView(state).reports[0].unread, true);
});

test("a reduced task applies the same --criterion and group rules (flags, --file, item move) and asks to upgrade for --group-title", (t) => {
  const task = makeTask(t, { upgraded: false });
  const before = fs.readFileSync(path.join(task.root, "task-state.json"));
  assert.equal(cli(task, ["item", "add", "--title", "空"]).json.code, "CRITERION_REQUIRED");
  assert.equal(cli(task, ["item", "add", "--title", "小項", "--criterion", "C", "--next", "N"]).json.code, "GROUP_REQUIRED");
  assert.equal(cli(task, ["item", "add", "--title", "小項", "--criterion", "C", "--next", "N", "--group-title", "大項"]).json.code, "UPGRADE_REQUIRED");
  assert.deepEqual(fs.readFileSync(path.join(task.root, "task-state.json")), before);
  assert.equal(cli(task, ["item", "add", "--title", "大項", "--group", "--id", "g1"]).status, 0);
  const file = path.join(task.root, "add.json");
  fs.writeFileSync(file, JSON.stringify({ commandId: "c1", expectedRevision: task.state().revision, actor: { host: "t", id: "t" },
    data: { kind: "leaf", title: "檔案小項", nextAction: "做", sourceRef: "README.md", order: 9, completionPolicy: [{ criterion: "ok", target: "ok", evidenceType: "report", verifier: "human" }] } }));
  assert.equal(cli(task, ["item", "add", "--file", file]).json.code, "GROUP_REQUIRED");
  assert.equal(cli(task, ["item", "add", "--title", "掛好的", "--id", "l1", "--criterion", "C", "--next", "N", "--parent", "g1"]).status, 0);
  const moved = cli(task, ["item", "move", "--id", "l1", "--order", "3"]);
  assert.equal(moved.json.code, "GROUP_REQUIRED");
  assert.match(moved.json.message, /同一個大項裡排序也要帶它的 --parent/);
  assert.equal(task.state().items.find((item) => item.id === "l1").parentId, "g1");
  assert.equal(cli(task, ["item", "move", "--id", "l1", "--order", "3", "--parent", "g1"]).status, 0);
});

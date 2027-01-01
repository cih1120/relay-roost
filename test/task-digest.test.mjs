import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTask, cli, consoleScript, cardFlags } from "./fixtures/task-cli.mjs";
import { displayWidth } from "../skills/worktree-console/scripts/display-width.mjs";
import { executeTaskCommand } from "../skills/worktree-console/scripts/task-commands.mjs";
import { renderDigest } from "../skills/worktree-console/scripts/task-digest.mjs";

const digest = (task, extra = []) => {
  const run = spawnSync(process.execPath, [consoleScript, "task", "digest", "--dir", task.root, ...extra], { encoding: "utf8", env: task.env, timeout: 30000, killSignal: "SIGKILL" });
  return { status: run.status, out: run.stdout.trimEnd(), lines: run.stdout.trimEnd().split("\n") };
};
const patch = (task, change) => {
  const file = path.join(task.root, "task-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  change(state);
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
};
const openLeaves = (task) => cli(task, ["read"]).json.state.items.filter((item) => item.kind === "leaf" && !["done", "cancelled"].includes(item.status)).length;

/** Every section populated, built with the real commands; waiting, parked, unknown runs and passed dates have no command, so those are patched in. */
function fullTask(t) {
  const ids = ["doing-1", "review-1", "block-1", "wait-1", "park-1", "run-1", "unk-1", "done-1", "cancel-1", ...Array.from({ length: 30 }, (_, i) => `q-${String(i).padStart(2, "0")}`)];
  const task = makeTask(t, { leaves: ids });
  const ok = (args) => assert.equal(cli(task, args).status, 0, args.join(" "));
  ok(["line", "add", "--label", "主線", "--id", "line-1"]);
  ok(["item", "update", "--id", "doing-1", "--line", "line-1"]);
  ok(["item", "start", "--id", "doing-1", "--next", "寫完 digest"]);
  ok(["report", "submit", "--item", "review-1", "--evidence", "a.txt", "--reviewer", "owner"]);
  ok(["report", "submit", "--item", "block-1", "--evidence", "b.txt", "--reviewer", "owner"]);
  const blockedReport = task.state().reports.find((report) => report.itemId === "block-1");
  ok(["report", "reject", "--id", blockedReport.id, "--by", "owner", "--reason", "不完整"]);
  ok(["run", "start", "--item", "run-1", "--id", "run-aaaa", "--executor", "codex:w1", "--next", "等 w1 回報"]);
  ok(["run", "start", "--item", "unk-1", "--id", "run-bbbb", "--executor", "codex:w2"]);
  ok(["question", "ask", "--text", "要不要分兩個 MR", "--option", "要", "--option", "不要", ...cardFlags(2), "--id", "question-1"]);
  ok(["authorization", "record", "--text", "可以推 s1 分支", "--source", "chat", "--expires", "2099-01-01T00:00:00Z", "--id", "auth-1"]);
  ok(["report", "submit", "--item", "done-1", "--evidence", "c.txt", "--reviewer", "owner"]);
  ok(["report", "accept", "--id", task.state().reports.find((report) => report.itemId === "done-1").id, "--by", "owner"]);
  ok(["report", "ack", "--id", task.state().reports.find((report) => report.itemId === "done-1").id]);
  ok(["item", "cancel", "--id", "cancel-1", "--reason", "不做"]);
  patch(task, (state) => {
    const item = (id) => state.items.find((entry) => entry.id === id);
    item("wait-1").status = "waiting"; item("wait-1").nextAction = "等後端回覆";
    item("park-1").status = "parked"; item("park-1").nextAction = "之後再說";
    item("q-00").dueAt = "2020-01-01T00:00:00Z";
    state.runs.find((run) => run.id === "run-bbbb").status = "unknown";
    state.runs.find((run) => run.id === "run-bbbb").nextAction = "核對 pane";
  });
  return task;
}

test("digest on a full state shows every section on one screen and the first line matches task read", (t) => {
  const task = fullTask(t);
  const { status, lines, out } = digest(task);
  assert.equal(status, 0, out);
  assert.equal(lines[0], `open leaves: ${openLeaves(task)}`);
  assert.equal(openLeaves(task), 37);
  assert.ok(lines.length <= 45, `${lines.length} lines\n${out}`);
  for (const section of ["## lines", "## doing", "## review", "## blocked", "## waiting", "## queued", "## parked", "## runs not finished", "## reports pending", "## open questions", "## active authorisations", "## alerts"]) {
    assert.ok(lines.some((line) => line.startsWith(section)), section);
  }
  for (const line of lines) assert.ok(displayWidth(line) <= 100, line);
  assert.match(out, /寫完 digest/);
  assert.match(out, /run-bbbb .*unknown/);
  assert.match(out, /expires 2099-01-01/);
  assert.doesNotMatch(out, /done-1|cancel-1/);
});

test("digest prints the remaining count in the cut section's own row and one command in the footer", (t) => {
  const task = fullTask(t);
  const { lines } = digest(task);
  const start = lines.findIndex((line) => line.startsWith("## queued"));
  const hintAt = lines.findIndex((line, index) => index > start && line.includes("more (--section queued)"));
  assert.ok(hintAt > start, lines.join("\n"));
  assert.ok(displayWidth(lines[hintAt]) <= 100);
  assert.equal(hintAt - start - 1 + Number(lines[hintAt].match(/\+(\d+) more/)[1]), 30);
  assert.equal(lines.filter((line) => line.includes("full list:")).length, 1, "命令只印一次");
  const full = digest(task, ["--section", "queued"]);
  assert.equal(full.status, 0);
  assert.equal(full.lines.filter((line) => line.startsWith("  q-")).length, 30);
});

test("digest rejects an unknown section name", (t) => {
  const task = fullTask(t);
  const bad = cli(task, ["digest", "--section", "nope"]);
  assert.equal(bad.status, 1);
  assert.equal(bad.json.code, "INVALID_COMMAND");
});

test("digest on a reduced state prints only the item sections", (t) => {
  const task = makeTask(t, { upgraded: false, leaves: ["a", "b", "c"] });
  assert.equal(cli(task, ["item", "start", "--id", "a", "--next", "核心路徑"]).status, 0);
  const { status, lines, out } = digest(task);
  assert.equal(status, 0, out);
  assert.equal(lines[0], "open leaves: 3");
  assert.deepEqual(lines.filter((line) => line.startsWith("## ")), ["## doing (1)", "## queued (2)"]);
  assert.doesNotMatch(out, /lines|runs|questions|authorisations/);
});

test("digest 補收未提交的 durable 結果，與正式 read 一致", (t) => {
  const task = makeTask(t);
  assert.equal(cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]).status, 0);
  assert.throws(() => executeTaskCommand(task.root, "run submit", {
    commandId: "durable-submit", expectedRevision: task.state().revision,
    actor: { host: "local", id: "task-cli" },
    data: { id: "r1", outcome: "success", evidence: [], review: { reviewer: "使用者", revisitAt: "2099-01-01T00:00:00Z", nextAction: "核對結果" } },
  }, { fault(point, file) { if (point === "beforeRename" && file.endsWith("task-state.json")) throw new Error("模擬中斷"); } }), /模擬中斷/);
  assert.equal(task.state().runs[0].status, "running");
  const result = digest(task);
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /## review/);
  assert.doesNotMatch(result.out, /## runs not finished/);
  assert.equal(cli(task, ["read"]).json.state.runs[0].status, "completed");
});

test("digest 拒絕缺 startedAt 的 full state，不印摘要", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  patch(task, (state) => { delete state.runs[0].startedAt; });
  const result = digest(task);
  assert.equal(result.status, 1, result.out);
  assert.equal(JSON.parse(result.out).code, "INVALID_STATE");
  assert.doesNotMatch(result.out, /open leaves/);
});

test("digest 回報 durable 補收失敗，不印摘要", (t) => {
  const task = makeTask(t);
  cli(task, ["run", "start", "--item", "leaf-a", "--id", "r1"]);
  fs.writeFileSync(path.join(task.root, "runs/r1/result.json"), "{}");
  const result = digest(task);
  assert.equal(result.status, 2, result.out);
  assert.doesNotMatch(result.out, /open leaves/);
});

/** The footer's command as the user would paste it: the text after the label, or the lines after it up to the last one without a trailing backslash. */
function footerCommand(lines) {
  const index = lines.findIndex((line) => line.startsWith("  full list:"));
  assert.ok(index >= 0, lines.join("\n"));
  const inline = lines[index].slice("  full list:".length).trim();
  if (inline) return { command: inline, form: "one line" };
  let command = lines[index + 1];
  for (let next = index + 2; command.endsWith("\\"); next++) command += `\n${lines[next]}`;
  return { command, form: command.includes("\n") ? "continued" : "label + command" };
}
/** Runs a printed command through sh with a console.mjs stub on PATH; returns the arguments the stub received. */
function runPrinted(t, command) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-dg-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "console.mjs"), "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done\n", { mode: 0o755 });
  const run = spawnSync("/bin/sh", ["-c", command], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8", timeout: 30000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return run.stdout.split("\n").slice(0, -1);
}
const leaf = (id, status, extra = {}) => ({ id: `${id}-aaaa`, kind: "leaf", status, title: `工作 ${id}`, nextAction: "往下做", ...extra });
/** Twelve sections with `rows` rows each. */
function allSections(rows) {
  const make = (prefix, status, extra) => Array.from({ length: rows }, (_, i) => leaf(`${prefix}${i}`, status, extra));
  const past = "2020-01-01T00:00:00Z";
  return {
    title: "digest 單元", revision: 7,
    items: [...make("dg", "doing"), ...make("rv", "review"), ...make("bl", "blocked"), ...make("wt", "waiting"), ...make("qu", "queued"), ...make("pk", "parked", { dueAt: past })],
    lines: Array.from({ length: rows }, (_, i) => ({ id: `line-${i}`, label: `工作線 ${i}` })),
    runs: Array.from({ length: rows }, (_, i) => ({ id: `run-${i}-aaaa`, itemId: `dg${i}-aaaa`, status: "running", startedAt: past })),
    reports: Array.from({ length: rows }, (_, i) => ({ id: `rep-${i}-aaaa`, itemId: `rv${i}-aaaa`, acceptance: { status: "pending" }, ack: false })),
    questions: Array.from({ length: rows }, (_, i) => ({ id: `que-${i}-aaaa`, status: "open", text: `問題 ${i}` })),
    authorizations: Array.from({ length: rows }, (_, i) => ({ id: `aut-${i}-aaaa`, text: `授權 ${i}` })),
  };
}
const NOW = Date.parse("2026-10-13T00:00:00Z");
const sectionHeadings = (lines) => lines.filter((line) => line.startsWith("## "));
const withinScreen = (lines) => {
  assert.ok(lines.length <= 45, `${lines.length} lines\n${lines.join("\n")}`);
  for (const line of lines) assert.ok(displayWidth(line) <= 100, line);
};

test("renderDigest：110 格的任務路徑、十二區各三列以上，仍在 45 行內且每區都在", () => {
  const dir = `/tmp/${"x".repeat(105)}`;
  assert.equal(displayWidth(dir), 110);
  const lines = renderDigest(allSections(4), { dir, now: NOW }).split("\n");
  withinScreen(lines);
  assert.equal(sectionHeadings(lines).length, 12);
  assert.equal(lines.filter((line) => line.includes("full list:")).length, 1);
});

test("renderDigest：十二區各兩列時全部列出，不因提示佔位而被砍", () => {
  const lines = renderDigest(allSections(2), { dir: `/tmp/${"x".repeat(105)}`, now: NOW }).split("\n");
  withinScreen(lines);
  assert.equal(sectionHeadings(lines).length, 12);
  assert.ok(!lines.some((line) => line.includes("more (--section") || line.includes("full list:")), lines.join("\n"));
});

test("renderDigest：每區一列加頁尾都放不下時從底部砍區並說明砍了幾區", () => {
  const dir = `/tmp/${"很長路徑".repeat(70)}`;
  const lines = renderDigest(allSections(4), { dir, now: NOW }).split("\n");
  withinScreen(lines);
  const note = lines.find((line) => /more sections not shown/.test(line));
  assert.ok(note, lines.join("\n"));
  assert.equal(sectionHeadings(lines).length + Number(note.match(/(\d+) more sections/)[1]), 12);
  assert.equal(lines.filter((line) => line.includes("full list:")).length, 1);
});

test("renderDigest：空白與引號的短路徑印成一行，貼上去在 sh 裡還原成原路徑", (t) => {
  const dir = "/tmp/my task's dir";
  const lines = renderDigest(allSections(4), { dir, now: NOW }).split("\n");
  withinScreen(lines);
  const { command, form } = footerCommand(lines);
  assert.equal(form, "one line");
  const args = runPrinted(t, command);
  assert.deepEqual([args[0], args[1], args[2], args[4], args[5]], ["task", "digest", "--section", "--dir", dir]);
});

test("renderDigest：中等長度路徑印成標籤一行加命令一行，貼上去還原成原路徑", (t) => {
  const dir = `/tmp/it's ${"m".repeat(30)}`;
  const lines = renderDigest(allSections(4), { dir, now: NOW }).split("\n");
  withinScreen(lines);
  const { command, form } = footerCommand(lines);
  assert.equal(form, "label + command");
  assert.equal(runPrinted(t, command).at(-1), dir);
});

test("renderDigest：超長路徑分段續行，貼上去還原成原路徑", (t) => {
  const dir = `/tmp/it's ${"很長路徑".repeat(20)}`;
  const lines = renderDigest(allSections(4), { dir, now: NOW }).split("\n");
  withinScreen(lines);
  const { command, form } = footerCommand(lines);
  assert.equal(form, "continued");
  assert.equal(runPrinted(t, command).at(-1), dir);
});

test("digest 只有檢視檔寫入失敗時仍印摘要，錯誤走 stderr、結束碼 2", (t) => {
  const task = makeTask(t);
  fs.mkdirSync(path.join(task.root, ".console/events.json"), { recursive: true });
  const run = spawnSync(process.execPath, [consoleScript, "task", "digest", "--dir", task.root], { encoding: "utf8", env: task.env, timeout: 30000, killSignal: "SIGKILL" });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /^open leaves: 2/);
  const error = JSON.parse(run.stderr.trim());
  assert.equal(error.code, "VIEW_ERROR");
  assert.match(error.message, /事件鏡像/);
});

test("digest 重開後的歷史報告只算進 +N history，已驗收（驗收即核對）或只核對的歷史報告不算", (t) => {
  const task = makeTask(t, { leaves: ["leaf-a", "leaf-b", "leaf-c"] });
  for (const id of ["leaf-a", "leaf-b", "leaf-c"]) {
    assert.equal(cli(task, ["report", "submit", "--item", id, "--evidence", "結果", "--reviewer", "owner"]).status, 0);
    const report = task.state().reports.find((entry) => entry.itemId === id);
    if (id === "leaf-b") assert.equal(cli(task, ["report", "accept", "--id", report.id, "--by", "owner"]).status, 0);
    if (id === "leaf-c") assert.equal(cli(task, ["report", "ack", "--id", report.id]).status, 0);
    assert.equal(cli(task, ["item", "reopen", "--id", id, "--reason", "重做"]).status, 0);
  }
  const reports = task.state().reports;
  assert.equal(reports.find((entry) => entry.itemId === "leaf-a").history, true);
  assert.equal(reports.find((entry) => entry.itemId === "leaf-b").ack, true);
  const result = digest(task, ["--section", "reports"]);
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /^## reports pending \(0\) \+1 history → report ack --settled$/m);
  assert.doesNotMatch(result.out, /leaf-a/);
  assert.doesNotMatch(result.out, /leaf-b/);
  assert.doesNotMatch(result.out, /leaf-c/);
});

test("renderDigest：alerts 排第一段，逐項標出要處理、要核對、可恢復、到期與離座", () => {
  const past = "2020-01-01T00:00:00Z";
  const state = {
    title: "警告", revision: 3,
    items: [
      leaf("done", "done"), leaf("blk", "blocked", { blockedBy: ["done-aaaa"] }),
      leaf("wt", "waiting", { revisitAt: past }), leaf("qu", "queued", { dueAt: past }), leaf("run", "doing"),
    ],
    runs: [{ id: "run-x-aaaa", itemId: "run-aaaa", status: "unknown", startedAt: past, nextAction: "看外派分頁還在不在" }],
    claims: [{ id: "claim-1-aaaa", role: "commander", generation: 4, phase: "launched" }, { id: "claim-0-aaaa", role: "commander", generation: 3, phase: "confirmed" }],
  };
  const lines = renderDigest(state, { dir: "/tmp/t", now: NOW, presence: { away: true, since: "2026-11-03T23:00:00+08:00", noHandoff: true } }).split("\n");
  const start = lines.findIndex((line) => line.startsWith("## alerts"));
  assert.equal(start, 2, lines.join("\n"));
  const alerts = lines.slice(start + 1, lines.findIndex((line, i) => i > start && line.startsWith("## ")));
  assert.match(alerts.join("\n"), /\[離座\] 使用者 離座（自 2026-11-03T23:00:00\+08:00），不交接；工作照跑，不問本人/);
  assert.match(alerts.join("\n"), /\[要處理\] 工作 run · run 外派查不到 → 看外派分頁還在不在/);
  assert.match(alerts.join("\n"), /\[要核對\] 交棒 commander 第 4 代未確認（launched）/);
  assert.doesNotMatch(alerts.join("\n"), /第 3 代/);
  assert.match(alerts.join("\n"), /\[可恢復\] 工作 blk/);
  assert.match(alerts.join("\n"), /\[到期·合法等待\] 工作 wt · revisitAt 2020-01-01/);
  assert.match(alerts.join("\n"), /\[到期\] 工作 qu · dueAt 2020-01-01/);
});

test("renderDigest：--section due 是 alerts 的舊名", () => {
  const state = { title: "舊名", revision: 1, items: [leaf("qu", "queued", { dueAt: "2020-01-01T00:00:00Z" })] };
  const lines = renderDigest(state, { dir: "/tmp/t", now: NOW, section: "due" }).split("\n");
  assert.ok(lines.some((line) => line.startsWith("## alerts")), lines.join("\n"));
});

test("renderDigest：只開不交接時標 [不交接]，不說本人離座", () => {
  const state = { title: "不交接", revision: 1, items: [] };
  const out = renderDigest(state, { dir: "/tmp/t", now: NOW, presence: { away: false, noHandoff: true } });
  assert.match(out, /\[不交接\] 自動交棒暫停/);
  assert.doesNotMatch(out, /離座|不問本人/);
});

import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTask, cli } from "./fixtures/task-cli.mjs";
import { bindTask } from "../skills/worktree-console/scripts/task-home.mjs";
import { dispatchCall } from "../hooks/dispatch-record.mjs";

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "dispatch-record.mjs");
const PANE = "w1:p1";

function commander(t, { enabled = true } = {}) {
  const task = makeTask(t);
  const env = { ...task.env, HERDR_PANE_ID: PANE, HERDR_SOCKET_PATH: "/fixture/herdr.sock", HERDR_SESSION: "fixture", CLAUDE_CODE_SESSION_ID: "",
    COMMANDER_REGISTRY_DIR: path.join(task.home, "registry"), COMMANDER_RECEIPTS_DIR: path.join(task.home, "receipts"), AUTO_HANDOFF_HOME: path.join(task.home, "handoff") };
  fs.mkdirSync(env.AUTO_HANDOFF_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.AUTO_HANDOFF_HOME, "config.json"), JSON.stringify({ dispatchRecord: { enabled } }));
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, "consoles.json"), JSON.stringify([PANE]));
  bindTask(task.root, env);
  const run = (input) => {
    const result = spawnSync(process.execPath, [hook, "post-tool-use"], { input: JSON.stringify({ session_id: "s1", cwd: task.home, ...input }), env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.additionalContext : "";
  };
  return { ...task, env, run };
}
const bash = (command, id = "toolu_1") => ({ tool_name: "Bash", tool_use_id: id, tool_input: { command, run_in_background: true }, tool_response: { backgroundTaskId: "b1" } });

test("指令解析：只認 TASK_ITEM 前綴、角色與 --result，不讀 brief", () => {
  assert.deepEqual(dispatchCall("TASK_ITEM=leaf-a ~/.claude/skills/dispatch/scripts/dispatch.sh code /tmp/b.md --result out.json --cwd /r", "/w"), { item: "leaf-a", role: "code", result: "/w/out.json", unclear: false });
  assert.deepEqual(dispatchCall("cd /x && dispatch.sh review '/tmp/b.md' --result /s/r.json"), { item: null, role: "review", result: "/s/r.json", unclear: false });
  for (const command of ["dispatch.sh show /s/r.json", "dispatch.sh status", "dispatch.sh followup /a.json /b.md --result /c.json", "echo dispatch.sh is great", "git push"]) assert.equal(dispatchCall(command), null, command);
});

test("帶 TASK_ITEM 的外派自動記開始；結果檔寫好後讀任務就自動交件給總指揮核對", (t) => {
  const task = commander(t);
  assert.equal(cli(task, ["item", "add", "--id", "g", "--title", "大項", "--group"]).status, 0);
  assert.equal(cli(task, ["item", "add", "--id", "leaf", "--parent", "g", "--title", "做事", "--criterion", "ok", "--next", "派工"]).status, 0);
  const result = path.join(task.home, "r1.json");
  assert.equal(task.run(bash(`TASK_ITEM=leaf dispatch.sh code /tmp/brief.md --result ${result}`)), "");
  let run = task.state().runs.find((entry) => entry.itemId === "leaf");
  assert.deepEqual([run.status, run.executor, run.label, run.resultFile], ["running", { host: "dispatch", id: "code" }, "code", result]);
  assert.equal(task.state().items.find((item) => item.id === "leaf").status, "doing");
  assert.equal(cli(task, ["read"]).status, 0);
  assert.equal(task.state().runs[0].status, "running", "no result file yet");
  fs.writeFileSync(result, JSON.stringify({ status: "ok", model: "codex/x", taskItem: "leaf" }));
  assert.equal(cli(task, ["read"]).status, 0);
  run = task.state().runs[0];
  const item = task.state().items.find((entry) => entry.id === "leaf");
  const report = task.state().reports.find((entry) => entry.runId === run.id);
  assert.deepEqual([run.status, item.status, item.review.reviewer, report.evidence[0], report.outcome], ["completed", "review", "總指揮", result, "success"]);
});

test("結果檔是別的小項的、或比外派還舊的，不交件；失敗的外派交成 failed", (t) => {
  const task = commander(t);
  assert.equal(cli(task, ["item", "add", "--id", "g", "--title", "大項", "--group"]).status, 0);
  for (const id of ["a", "b"]) assert.equal(cli(task, ["item", "add", "--id", id, "--parent", "g", "--title", id, "--criterion", "ok", "--next", "派工"]).status, 0);
  const stale = path.join(task.home, "old.json");
  fs.writeFileSync(stale, JSON.stringify({ status: "ok" }));
  fs.utimesSync(stale, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
  task.run(bash(`TASK_ITEM=a dispatch.sh code /b.md --result ${stale}`, "t1"));
  const other = path.join(task.home, "other.json");
  task.run(bash(`TASK_ITEM=b dispatch.sh code /b.md --result ${other}`, "t2"));
  fs.writeFileSync(other, JSON.stringify({ status: "ok", taskItem: "a" }));
  assert.equal(cli(task, ["read"]).status, 0);
  assert.deepEqual(task.state().runs.map((run) => run.status), ["running", "running"]);
  fs.writeFileSync(other, JSON.stringify({ status: "exhausted", taskItem: "b" }));
  assert.equal(cli(task, ["read"]).status, 0);
  assert.equal(task.state().runs.find((run) => run.itemId === "b").status, "completed");
  assert.equal(task.state().items.find((item) => item.id === "b").status, "blocked");
});

test("沒帶 TASK_ITEM 只提醒一次、不寫任務；關閉時什麼都不做", (t) => {
  const task = commander(t);
  const before = task.state().revision;
  assert.match(task.run(bash("dispatch.sh code /b.md --result /tmp/x.json")), /指令前沒有 TASK_ITEM/);
  assert.equal(task.run(bash("dispatch.sh code /b.md --result /tmp/y.json", "t2")), "");
  assert.equal(task.state().revision, before);
  const off = commander(t, { enabled: false });
  assert.equal(off.run(bash("TASK_ITEM=leaf-a dispatch.sh code /b.md --result /tmp/z.json")), "");
  assert.equal(off.state().runs.length, 0);
});

test("瞬間結束的外派（結果檔比 hook 記開始還早寫好）也收得回；結果檔沒寫 taskItem 的不收", (t) => {
  const task = commander(t);
  assert.equal(cli(task, ["item", "add", "--id", "g", "--title", "大項", "--group"]).status, 0);
  for (const id of ["a", "b"]) assert.equal(cli(task, ["item", "add", "--id", id, "--parent", "g", "--title", id, "--criterion", "ok", "--next", "派工"]).status, 0);
  const instant = path.join(task.home, "instant.json");
  fs.writeFileSync(instant, JSON.stringify({ status: "usage", taskItem: "a" }));
  task.run(bash(`TASK_ITEM=a dispatch.sh code /missing.md --result ${instant}`, "t1"));
  const untagged = path.join(task.home, "untagged.json");
  task.run(bash(`TASK_ITEM=b dispatch.sh code /b.md --result ${untagged}`, "t2"));
  fs.writeFileSync(untagged, JSON.stringify({ status: "ok" }));
  assert.equal(cli(task, ["read"]).status, 0);
  const statusOf = (id) => task.state().runs.find((run) => run.itemId === id).status;
  assert.deepEqual([statusOf("a"), statusOf("b")], ["completed", "running"]);
});

test("指令解析：變數、~、cd 之後的相對路徑都不猜，改成提醒", () => {
  for (const command of ['TASK_ITEM=a dispatch.sh code /b --result "$SP/r.json"', "TASK_ITEM=a dispatch.sh code /b --result ~/r.json", "cd x && TASK_ITEM=a dispatch.sh code /b --result r.json"]) {
    const call = dispatchCall(command, "/w");
    assert.deepEqual([call.item, call.result, call.unclear], ["a", null, true], command);
  }
  assert.equal(dispatchCall("cd x && TASK_ITEM=a nohup dispatch.sh code /b --result /abs/r.json", "/w").result, "/abs/r.json");
});

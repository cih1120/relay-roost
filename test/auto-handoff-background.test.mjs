import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { backgroundRunning } from "../hooks/handoff-background.mjs";

// Fork-only: waitForBackground defers the automatic threshold handoff while this session's background work is running.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hook = path.join(root, "hooks", "auto-handoff.mjs");
const fakeHerdr = path.join(root, "test", "fixtures", "worktree-console", "fake-herdr.mjs");

let tmp;
let repo;
let seq = 0;
let uuid = 0;

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "handoff-bg-")));
  repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, timeout: 20_000 });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "init");
  fs.chmodSync(fakeHerdr, 0o755);
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const user = (text) => ({ type: "user", uuid: `u${++uuid}`, entrypoint: "cli", message: { role: "user", content: text } });
const assistant = (content, used) => ({
  type: "assistant",
  uuid: `a${++uuid}`,
  entrypoint: "cli",
  message: { role: "assistant", model: "claude-opus-5-5", content, usage: { input_tokens: 3, cache_creation_input_tokens: 1000, cache_read_input_tokens: used - 1003, output_tokens: 50 } },
});
const reply = (used = 500_000) => assistant([{ type: "text", text: "好了。" }], used);
// A background launch: Agent (or Task) / Bash with run_in_background, as an assistant tool_use block.
const launch = (name, id, flag = true) => assistant([{ type: "tool_use", id, name, input: { description: "x", ...(name === "Bash" ? { command: "sleep 1" } : { prompt: "p" }), run_in_background: flag } }], 400_000);
const notification = (id, status) => user(`<task-notification>\n<task-id>t-${id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>/x</output-file>\n<status>${status}</status>\n<summary>s</summary>\n</task-notification>`);

function rig(entries, { config = {}, env = {} } = {}) {
  const dir = path.join(tmp, `r${++seq}`);
  const home = path.join(dir, "home");
  const projects = path.join(dir, "projects");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(path.join(dir, "host"), { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ enabled: true, ...config }));
  const session = `sess-${seq}`;
  const transcript = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const pane = { pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: repo, foreground_cwd: repo };
  fs.writeFileSync(path.join(dir, "host", "state.json"), JSON.stringify({ panes: [pane], agents: [{ pane_id: "w1:p1", cwd: repo, agent: "claude", agent_status: "done", agent_session: { kind: "id", value: session } }] }));
  const baseEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HERDR_|ORCA_|AUTO_HANDOFF_|ANTHROPIC_MODEL|CLAUDE_CODE_DISABLE_1M_CONTEXT)/.test(k))),
    AUTO_HANDOFF_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
    WORKTREE_CONSOLE_HOME: path.join(dir, "console"),
    AUTO_HANDOFF_POLL_MS: "10",
    AUTO_HANDOFF_DELIVER_MS: "500",
    HERDR_ENV: "1",
    HERDR_PANE_ID: "w1:p1",
    HERDR_WORKSPACE_ID: "w1",
    HERDR_SOCKET_PATH: path.join(dir, "h.sock"),
    HERDR_SESSION: "fixture",
    HERDR_BIN: fakeHerdr,
    FAKE_HERDR_DIR: path.join(dir, "host"),
    FAKE_HERDR_TRANSCRIPTS: projects,
    CLAUDE_PROJECTS_DIR: projects,
    ...env,
  };
  const note = path.join(home, "notes", `${session}.md`);
  const run = (command = "stop") => {
    const res = spawnSync(process.execPath, [hook, command], { input: JSON.stringify({ session_id: session, transcript_path: transcript, cwd: repo, permission_mode: "acceptEdits" }), encoding: "utf8", env: baseEnv, timeout: 30_000, killSignal: "SIGKILL" });
    let json = null;
    try {
      json = res.stdout.trim() ? JSON.parse(res.stdout) : null;
    } catch {}
    return { code: res.status, out: res.stdout.trim(), json, err: res.stderr };
  };
  const calls = () => {
    const f = path.join(dir, "host", "calls.log");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  const eventFile = path.join(home, "events", `${session}.json`);
  const event = () => (fs.existsSync(eventFile) ? JSON.parse(fs.readFileSync(eventFile, "utf8")) : {});
  const state = () => JSON.parse(fs.readFileSync(path.join(home, "sessions", `${session}.json`), "utf8"));
  const hasState = () => fs.existsSync(path.join(home, "sessions", `${session}.json`));
  const append = (...more) => fs.appendFileSync(transcript, more.map((e) => JSON.stringify(e)).join("\n") + "\n");
  // First Stop asks for the note; after it exists the second Stop hands off and the old tab gets closed.
  const handoff = async () => {
    const ask = run().json?.reason;
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, "# 交棒說明\n\n下一步：補測試。\n");
    const res = run();
    for (let i = 0; i < 200 && !calls().some((c) => c[1] === "close"); i++) await new Promise((r) => setTimeout(r, 20));
    return { ask, res, closed: calls().some((c) => c[1] === "close") };
  };
  return { run, handoff, event, state, hasState, calls, append, note, transcript };
}

// An Agent launched without run_in_background: only its result record says it went to the background.
const asyncLaunch = (id) => assistant([{ type: "tool_use", id, name: "Agent", input: { description: "x", prompt: "p" } }], 400_000);
const result = (id, toolUseResult) => ({ type: "user", uuid: `u${++uuid}`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, toolUseResult });
const launched = (id, agentId) => result(id, { isAsync: true, status: "async_launched", agentId });
function subagentRecord(transcript, agentId, ageMinutes) {
  const file = path.join(path.dirname(transcript), "t", "subagents", `agent-${agentId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}\n");
  const at = new Date(Date.now() - ageMinutes * 60_000);
  fs.utimesSync(file, at, at);
  return file;
}
const base = (...mid) => [user("做事"), ...mid, reply()];
const ON = { waitForBackground: true };

test("沒開 waitForBackground 時，背景 Agent 還在跑也照舊交棒", async () => {
  const s = rig(base(launch("Agent", "toolu_a")));
  const { ask, closed } = await s.handoff();
  assert.ok(ask?.includes("交棒說明"), String(ask));
  assert.ok(closed);
  assert.equal(s.event().deferred, undefined);
});

test("開著且有背景 Agent 在跑：延後，記進事件，不要求寫說明", () => {
  const s = rig(base(launch("Agent", "toolu_a")), { config: ON });
  const res = s.run();
  assert.equal(res.code, 0, res.err);
  assert.equal(res.json, null);
  assert.equal(s.event().deferred, "background");
  assert.equal(s.event().background, 1);
  assert.equal(s.hasState() && s.state().pending, undefined);
  assert.equal(s.calls().length, 0);
});

test("開著且有背景 Bash 在跑：延後；Task 也算；run_in_background 為 false 的不算", async () => {
  const bash = rig(base(launch("Bash", "toolu_b")), { config: ON });
  assert.equal(bash.run().json, null);
  assert.equal(bash.event().background, 1);
  const task = rig(base(launch("Task", "toolu_t")), { config: ON });
  assert.equal(task.run().json, null);
  const fg = rig(base(launch("Bash", "toolu_f", false), launch("Agent", "toolu_g", false)), { config: ON });
  const { closed } = await fg.handoff();
  assert.ok(closed);
});

test("開著、背景工作都有完成通知（completed、failed、killed、stopped）：照常交棒", async () => {
  const s = rig(base(launch("Agent", "toolu_a"), launch("Bash", "toolu_b"), launch("Bash", "toolu_c"), launch("Agent", "toolu_d"), notification("toolu_a", "completed"), notification("toolu_b", "failed"), notification("toolu_c", "killed"), notification("toolu_d", "stopped")), { config: ON });
  const { ask, closed } = await s.handoff();
  assert.ok(ask?.includes("交棒說明"), String(ask));
  assert.ok(closed);
  assert.equal(s.event().deferred, undefined);
});

test("開著、只完成一部分：仍延後，數量是還沒完成的", () => {
  const s = rig(base(launch("Agent", "toolu_a"), launch("Bash", "toolu_b"), notification("toolu_a", "completed")), { config: ON });
  assert.equal(s.run().json, null);
  assert.equal(s.event().background, 1);
});

test("通知晚到：下一次 Stop 重新判斷，之後照常交棒", async () => {
  const s = rig(base(launch("Agent", "toolu_a")), { config: ON });
  assert.equal(s.run().json, null);
  s.append(notification("toolu_a", "completed"), reply());
  const { ask, closed } = await s.handoff();
  assert.ok(ask?.includes("交棒說明"), String(ask));
  assert.ok(closed);
  assert.equal(s.event().deferred, undefined);
  assert.equal(s.event().deferrals, undefined);
});

test("環境變數 AUTO_HANDOFF_WAIT_FOR_BACKGROUND 開、關都蓋過設定檔", () => {
  const on = rig(base(launch("Agent", "toolu_a")), { env: { AUTO_HANDOFF_WAIT_FOR_BACKGROUND: "1" } });
  assert.equal(on.run().json, null);
  const off = rig(base(launch("Agent", "toolu_a")), { config: ON, env: { AUTO_HANDOFF_WAIT_FOR_BACKGROUND: "0" } });
  assert.ok(off.run().json?.reason.includes("交棒說明"));
});

test("對話紀錄讀不到或解析不了時不延後（回傳 null）", () => {
  assert.equal(backgroundRunning(path.join(tmp, "no-such-file.jsonl")), null);
  const junk = path.join(tmp, "junk.jsonl");
  fs.writeFileSync(junk, "not json\n{broken\n");
  assert.equal(backgroundRunning(junk), null);
  const ok = path.join(tmp, "ok.jsonl");
  fs.writeFileSync(ok, [user("x"), launch("Agent", "toolu_a")].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.equal(backgroundRunning(ok), 1);
});

test("手動 /worktree-console:handoff 不受影響：背景工作在跑也照樣要求寫說明", () => {
  const manual = user("<command-name>/worktree-console:handoff</command-name>");
  const s = rig([user("做事"), launch("Agent", "toolu_a"), manual, reply(1000)], { config: ON });
  const res = s.run();
  assert.ok(res.json?.reason.includes("交棒說明"), res.out);
  assert.equal(s.event().deferred, undefined);
});

test("連續延後到 waitForBackgroundMax 次後放行，並在事件記下", async () => {
  const s = rig(base(launch("Agent", "toolu_a")), { config: { ...ON, waitForBackgroundMax: 3 } });
  for (let i = 1; i <= 3; i++) {
    assert.equal(s.run().json, null, `deferral ${i}`);
    assert.equal(s.event().deferrals, i);
  }
  const { ask, closed } = await s.handoff();
  assert.ok(ask?.includes("交棒說明"), String(ask));
  assert.ok(closed);
  assert.deepEqual([s.event().backgroundWait.proceeded, s.event().backgroundWait.deferrals, s.event().backgroundWait.background], [true, 3, 1]);
  assert.equal(s.event().deferred, undefined);
});

test("status 在開啟時列出 waitForBackground，沒設時輸出不多一行", () => {
  const off = rig(base()).run("status");
  assert.ok(!off.out.includes("waitForBackground"), off.out);
  const on = rig(base(), { config: { ...ON, waitForBackgroundMax: 5 } }).run("status");
  assert.match(on.out, /waitForBackground：開啟（最多連續延後 5 次）/);
});

test("延後到上限仍有背景工作在跑：照常交棒，交棒說明列出還在跑的工作", async () => {
  const s = rig(base(launch("Agent", "toolu_a")), { config: { ...ON, waitForBackgroundMax: 1 } });
  assert.equal(s.run().json, null);
  const { closed } = await s.handoff();
  assert.ok(closed);
  const note = fs.readFileSync(s.note, "utf8");
  assert.match(note, /## 交棒時仍在跑的背景工作/);
  assert.match(note, /- Agent：x（toolu_a）/);
});

// A worker that handed in its result: the transcript shows the submit and the task's reply.
const submit = (id, command = "node /x/console.mjs task run submit --id r1 --outcome success --evidence /n/report.md") => assistant([{ type: "tool_use", id, name: "Bash", input: { command } }], 400_000);
const submitted = (id, output = '{"result":{"id":"rep-1"},"revision":12,"viewErrors":[]}') => ({ type: "user", uuid: `u${++uuid}`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output }] } });

test("已交出 run 結果的 worker 不自動換人", () => {
  const s = rig(base(submit("toolu_s"), submitted("toolu_s")));
  const res = s.run();
  assert.match(res.json?.systemMessage ?? "", /已交出成果/);
  assert.equal(res.json?.decision, undefined);
  assert.ok(!s.calls().some((c) => c[1] === "create" || c[1] === "start"));
});

test("交出後又改了檔案，自動交棒照常", () => {
  const s = rig(base(submit("toolu_s"), submitted("toolu_s"), assistant([{ type: "tool_use", id: "toolu_e", name: "Edit", input: { file_path: "/x", old_string: "a", new_string: "b" } }], 400_000)));
  assert.ok(s.run().json?.reason?.includes("交棒說明"));
});

test("被拒的 submit（沒有 revision）不算交出", () => {
  const s = rig(base(submit("toolu_s"), submitted("toolu_s", '{"ok":false,"code":"RUN_FINISHED"}')));
  assert.ok(s.run().json?.reason?.includes("交棒說明"));
});

test("交出成果後手動交棒照常", () => {
  const s = rig([user("做事"), submit("toolu_s"), submitted("toolu_s"), user("<command-name>/worktree-console:handoff</command-name>"), reply(100_000)]);
  assert.ok(s.run().json?.reason?.includes("交棒說明"));
});

test("交出後使用者又下新指令（之後用 Bash 繼續做）：自動交棒照常", () => {
  const s = rig(base(submit("toolu_s"), submitted("toolu_s"), user("再幫我修一下測試")));
  assert.ok(s.run().json?.reason?.includes("交棒說明"));
});

test("交出後只來了背景任務通知：仍算已交出", () => {
  const late = { ...notification("toolu_b", "completed"), origin: { kind: "task-notification" }, promptSource: "system" };
  const s = rig(base(submit("toolu_s"), submitted("toolu_s"), late));
  assert.match(s.run().json?.systemMessage ?? "", /已交出成果/);
});

test("已交出的提示同一次交出只印一次", () => {
  const s = rig(base(submit("toolu_s"), submitted("toolu_s")));
  assert.match(s.run().json?.systemMessage ?? "", /已交出成果/);
  assert.equal(s.run().json?.systemMessage, undefined);
});

test("背景工作清單只用 description，不把 command 或 prompt 抄進交棒說明", async () => {
  const { backgroundItems } = await import("../hooks/handoff-background.mjs");
  const file = path.join(tmp, `items-${++seq}.jsonl`);
  const bare = assistant([{ type: "tool_use", id: "toolu_k", name: "Bash", input: { command: "TOKEN=sk-secret curl x", run_in_background: true } }], 400_000);
  fs.writeFileSync(file, [user("做事"), bare].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.deepEqual(backgroundItems(file).map((item) => item.label), [""]);
});

test("中控台的 watch.mjs 監看不算背景工作：只有它在跑時照常交棒，另有背景 Bash 時仍延後", async () => {
  const watcher = assistant([{ type: "tool_use", id: "toolu_w", name: "Bash", input: { description: "監看", command: "node /x/skills/worktree-console/scripts/watch.mjs --takeover", run_in_background: true } }], 400_000);
  const only = rig(base(watcher), { config: ON });
  const { closed } = await only.handoff();
  assert.ok(closed);
  const both = rig(base(watcher, launch("Bash", "toolu_b2")), { config: ON });
  assert.equal(both.run().json, null);
  assert.equal(both.event().background, 1);
  const other = assistant([{ type: "tool_use", id: "toolu_o", name: "Bash", input: { description: "別的", command: "node ./my/watch.mjs", run_in_background: true } }], 400_000);
  const unrelated = rig(base(other), { config: ON });
  assert.equal(unrelated.run().json, null, "another project's watch.mjs is still background work");
});

test("沒帶 run_in_background 的 Agent 以啟動結果的 isAsync 辨認為背景工作", () => {
  const s = rig(base(asyncLaunch("toolu_a"), launched("toolu_a", "a1")), { config: ON });
  assert.equal(backgroundRunning(s.transcript), 1);
  assert.equal(s.run().json, null);
  assert.equal(s.event().background, 1);
  s.append(notification("toolu_a", "completed"));
  assert.equal(backgroundRunning(s.transcript), 0);
});

test("前景 Agent（結果 status completed）不算背景工作", () => {
  const s = rig(base(asyncLaunch("toolu_a"), result("toolu_a", { status: "completed", agentId: "a1" })), { config: ON });
  assert.equal(backgroundRunning(s.transcript), 0);
  assert.ok(s.run().json?.reason.includes("交棒說明"));
});

test("子代理紀錄檔 15 分鐘內有更新：延後不計次，超過上限次數的 Stop 仍延後", async () => {
  const s = rig(base(asyncLaunch("toolu_a"), launched("toolu_a", "a1")), { config: { ...ON, waitForBackgroundMax: 1 } });
  subagentRecord(s.transcript, "a1", 14);
  for (let i = 1; i <= 3; i++) {
    assert.equal(s.run().json, null, `stop ${i}`);
    assert.deepEqual([s.event().deferred, s.event().background, s.event().deferrals, s.event().liveAgents], ["background", 1, 0, 1]);
  }
  assert.equal(s.calls().length, 0);
  s.append(notification("toolu_a", "completed"), reply());
  const { closed } = await s.handoff();
  assert.ok(closed);
  assert.deepEqual([s.event().deferred, s.event().deferrals, s.event().liveAgents], [undefined, undefined, undefined]);
});

test("子代理紀錄檔超過 15 分鐘沒動或不存在：照原本計次，到上限放行", async () => {
  for (const age of [16, null]) {
    const s = rig(base(asyncLaunch("toolu_a"), launched("toolu_a", "a1")), { config: { ...ON, waitForBackgroundMax: 1 } });
    if (age !== null) subagentRecord(s.transcript, "a1", age);
    assert.equal(s.run().json, null);
    assert.deepEqual([s.event().deferrals, s.event().liveAgents], [1, undefined]);
    const { closed } = await s.handoff();
    assert.ok(closed);
    assert.equal(s.event().backgroundWait.proceeded, true);
  }
});

test("交棒說明列出中斷的子代理紀錄檔路徑與重派提示", async () => {
  const s = rig(base(asyncLaunch("toolu_a"), launched("toolu_a", "a1"), launch("Bash", "toolu_b")), { config: { ...ON, waitForBackgroundMax: 1 } });
  const record = subagentRecord(s.transcript, "a1", 16);
  assert.equal(s.run().json, null);
  const { closed } = await s.handoff();
  assert.ok(closed);
  const note = fs.readFileSync(s.note, "utf8");
  assert.ok(note.includes("## 交棒時仍在跑的背景工作\n\n這些工作隨舊分頁關閉而中斷，結果不會送到接手者；要結果就照紀錄裡的工作單重派。\n"), note);
  assert.ok(note.includes(`- Agent：x（toolu_a；子代理紀錄 ${record}）`), note);
  assert.ok(note.includes("- Bash：x（toolu_b）"), note);
});

test("沒有真的跑起來（啟動被拒）與自己停掉的背景工作不算還在跑；停止失敗的仍算", async () => {
  const { backgroundItems } = await import("../hooks/handoff-background.mjs");
  const launch = (id, name) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input: { description: id, run_in_background: true } }] } });
  const result = (id, content, { toolUseResult, ...block } = {}) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...block }] }, ...(toolUseResult ? { toolUseResult } : {}) });
  const stop = (id, task) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "TaskStop", input: { task_id: task } }] } });
  const file = path.join(tmp, "stopped-background.jsonl");
  fs.writeFileSync(file, [
    launch("refused", "Agent"), result("refused", "has no model", { is_error: true }),
    launch("stopped", "Bash"), result("stopped", "Command running in background", { toolUseResult: { backgroundTaskId: "b1" } }),
    stop("s1", "b1"), result("s1", "Successfully stopped task: b1"),
    launch("agent-stopped", "Agent"), result("agent-stopped", "launched", { toolUseResult: { agentId: "a1" } }),
    stop("s2", "a1"), result("s2", "Successfully stopped task: a1"),
    launch("still", "Bash"), result("still", "Command running in background", { toolUseResult: { backgroundTaskId: "b2" } }),
    stop("s3", "b2"), result("s3", "No task found", { is_error: true }),
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  assert.deepEqual(backgroundItems(file).map((item) => item.label), ["still"]);
});

import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CACHE_HANDOFF_TEXT } from "../hooks/auto-handoff.mjs";
import { blockNotice, dispatchBlock, enterHandoff, flagKeptNotice, runtimeTool } from "../hooks/handoff-dispatch.mjs";

// Fork-only: the automatic handoff (manual, context and cache triggers; herdr and Orca) refuses while this session's dispatches run.
// A fake dispatch_runtime.py stands in for the real tool: its `.mode` file picks what the next query answers.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hook = path.join(root, "hooks", "auto-handoff.mjs");
const fakeOrca = path.join(root, "test", "fixtures", "auto-handoff", "fake-orca.mjs");
const fakeHerdr = path.join(root, "test", "fixtures", "worktree-console", "fake-herdr.mjs");

const FAKE_TOOL = `import json, sys, time
from pathlib import Path
here = Path(__file__).resolve()
mode_file = here.with_suffix(".mode")
mode = mode_file.read_text().strip() if mode_file.exists() else "none"
calls = here.with_suffix(".calls")
with calls.open("a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\\n")
count = len(calls.read_text().splitlines())
session = sys.argv[sys.argv.index("--session") + 1]
rec = {"session_id": session, "pid": 4242, "process_start": "x", "role": "code", "brief": "/b/brief.md", "cwd": "/w", "started_at": 1760000000, "model": "m", "log": "/l/run.jsonl", "result": None, "state": "live"}
if mode.startswith("late"):
    mode = "live" if count >= int(mode[4:]) else "none"
if mode == "none":
    print("[]")
elif mode == "live":
    print(json.dumps([rec, {**rec, "pid": 4243, "role": "review", "brief": "/b/review.md", "log": None, "started_at": None}]))
    sys.exit(3)
elif mode == "unknownrec":
    print(json.dumps([{**rec, "state": "unknown"}]))
    sys.exit(3)
elif mode == "exit2":
    sys.exit(2)
elif mode == "crash":
    raise RuntimeError("boom")
elif mode == "garbage":
    print("not json")
elif mode == "zeroexit-nonempty":
    print(json.dumps([rec]))
elif mode == "slow":
    time.sleep(30)
`;

let tmp;
let repo;
let seq = 0;
let uuid = 0;

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "handoff-dispatch-")));
  repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "init");
  fs.chmodSync(fakeOrca, 0o755);
  fs.chmodSync(fakeHerdr, 0o755);
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const user = (text) => ({ type: "user", uuid: `u${++uuid}`, entrypoint: "cli", message: { role: "user", content: text } });
const reply = (used, text = "好了。") => ({
  type: "assistant",
  uuid: `a${++uuid}`,
  entrypoint: "cli",
  message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }], usage: { input_tokens: 3, cache_creation_input_tokens: 1000, cache_read_input_tokens: used - 1003, output_tokens: 50 } },
});
const background = (id) => ({ type: "assistant", uuid: `a${++uuid}`, entrypoint: "cli", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id, name: "Agent", input: { prompt: "p", run_in_background: true } }], usage: { input_tokens: 3, cache_creation_input_tokens: 1000, cache_read_input_tokens: 400_000, output_tokens: 5 } } });

const TRIGGERS = {
  manual: { entries: () => [user("做事"), reply(20_000), user("<command-name>/worktree-console:handoff</command-name>"), reply(21_000)], config: {} },
  threshold: { entries: () => [user("做事"), reply(500_000)], config: { enabled: true } },
  cache: { entries: () => [user("做事"), reply(160_000, "要哪個？"), user(CACHE_HANDOFF_TEXT), reply(160_500, "好。")], config: {} },
};
const HOSTS = ["herdr", "orca"];
const SQ = (s) => `'${s}'`;

// tool: false = nothing configured; otherwise the fake tool's first mode.
function rig(host, { trigger = "manual", tool = "none", config = {}, env = {}, entries } = {}) {
  const dir = path.join(tmp, `r${++seq}`);
  const home = path.join(dir, "home");
  const projects = path.join(dir, "projects");
  const hostDir = path.join(dir, "host");
  const tmpdir = path.join(dir, "tmp");
  for (const d of [home, projects, hostDir, tmpdir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ ...TRIGGERS[trigger].config, ...config }));
  const session = `sess-${seq}`;
  const transcript = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcript, (entries ?? TRIGGERS[trigger].entries()).map((e) => JSON.stringify(e)).join("\n") + "\n");
  const toolFile = path.join(dir, "dispatch_runtime.py");
  fs.writeFileSync(toolFile, FAKE_TOOL);
  const setMode = (mode) => fs.writeFileSync(path.join(dir, "dispatch_runtime.mode"), mode);
  if (tool) setMode(tool);
  const hostEnv = host === "herdr"
    ? { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: path.join(dir, "h.sock"), HERDR_SESSION: "fixture", HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: hostDir, FAKE_HERDR_TRANSCRIPTS: projects, CLAUDE_PROJECTS_DIR: projects }
    : { ORCA_TERMINAL_HANDLE: "term_old", ORCA_PANE_KEY: "tab_old:leaf_old", ORCA_BIN: fakeOrca, FAKE_ORCA_DIR: hostDir, FAKE_WORKTREE: repo };
  if (host === "herdr") {
    const pane = { pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: repo, foreground_cwd: repo };
    fs.writeFileSync(path.join(hostDir, "state.json"), JSON.stringify({ panes: [pane], agents: [{ pane_id: "w1:p1", cwd: repo, agent: "claude", agent_status: "done", agent_session: { kind: "id", value: session } }] }));
  }
  const baseEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HERDR_|ORCA_|AUTO_HANDOFF_|ANTHROPIC_MODEL|CLAUDE_CODE_DISABLE_1M_CONTEXT)/.test(k))),
    AUTO_HANDOFF_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
    WORKTREE_CONSOLE_HOME: path.join(dir, "console"),
    AUTO_HANDOFF_POLL_MS: "10",
    AUTO_HANDOFF_DELIVER_MS: "500",
    TMPDIR: tmpdir,
    ...(tool ? { AUTO_HANDOFF_DISPATCH_RUNTIME: toolFile } : {}),
    ...hostEnv,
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
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const calls = () => lines(path.join(hostDir, "calls.log"));
  const sends = () => lines(path.join(hostDir, "sends.jsonl"));
  const toolCalls = () => lines(path.join(dir, "dispatch_runtime.calls"));
  const flag = path.join(tmpdir, "claude-dispatch-running", `.handoff-${session}`);
  const event = () => JSON.parse(fs.readFileSync(path.join(home, "events", `${session}.json`), "utf8"));
  const statePath = path.join(home, "sessions", `${session}.json`);
  const state = () => (fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : {});
  const closed = async () => {
    for (let i = 0; i < 200 && !calls().some((c) => c[1] === "close"); i++) await new Promise((r) => setTimeout(r, 20));
    return calls().some((c) => c[1] === "close");
  };
  const writeNote = () => {
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, "# 交棒說明\n\n下一步：補測試。\n");
  };
  const launchArgv = () => {
    if (host === "herdr") {
      const start = calls().find((c) => c[0] === "agent" && c[1] === "start");
      return start.slice(start.indexOf("--") + 1);
    }
    const create = calls().find((c) => c[0] === "terminal" && c[1] === "create");
    return create[create.indexOf("--command") + 1];
  };
  return { run, calls, sends, toolCalls, flag, event, state, closed, writeNote, setMode, note, session, dir, tmpdir, toolFile, launchArgv, transcript };
}

const noHostCalls = (s) => assert.deepEqual(s.calls(), [], "no host call: no tab, no successor, no close");

for (const host of HOSTS) {
  for (const trigger of Object.keys(TRIGGERS)) {
    test(`${host}：${trigger} 觸發時有外派在跑，不要求寫說明、不認領、不開接手者、不關頁，印出逐筆清單`, () => {
      const s = rig(host, { trigger, tool: "live" });
      const res = s.run();
      assert.equal(res.code, 0, res.err);
      assert.equal(res.json.decision, undefined, "no block decision: the model is not asked to write a note");
      const msg = res.json.systemMessage;
      assert.match(msg, /^交接已擋下：本 session 尚有 2 筆外派執行中；未啟動接手 session。\n/);
      assert.match(msg, /role=code \| pid=4242 \| brief=\/b\/brief\.md \| started=2025-10-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d \| log=\/l\/run\.jsonl\n/);
      assert.match(msg, /role=review \| pid=4243 \| brief=\/b\/review\.md \| started=\? \| log=\?\n/);
      assert.match(msg, /下一步：等待完成通知並收回結果；或核對 PID 後以 kill -TERM <pid> 中止 dispatch，再重試交接。$/);
      assert.equal(s.state().pending, undefined);
      assert.equal(s.state().consumed, undefined, "the trigger is not consumed");
      noHostCalls(s);
      assert.equal(fs.existsSync(s.flag), false);
      assert.deepEqual(s.toolCalls()[0].slice(0, 3), ["list", "--session", s.session]);
    });
  }

  test(`${host}：外派結束後同一個觸發再停一次就照常交棒，旗標用完即移除`, async () => {
    const s = rig(host, { trigger: "manual", tool: "live" });
    assert.ok(s.run().json.systemMessage);
    s.setMode("none");
    const ask = s.run().json;
    assert.equal(ask.decision, "block");
    s.writeNote();
    const res = s.run();
    assert.equal(res.code, 0, res.err);
    assert.ok(await s.closed());
    assert.equal(s.event().status, "done");
    assert.equal(fs.existsSync(s.flag), false, "flag removed after a finished handoff");
  });

  test(`${host}：已在等說明時外派冒出來：不設 done、不開接手者，外派結束後接著交棒（pending_dispatch_blocks_without_done）`, async () => {
    const s = rig(host, { trigger: "manual", tool: "none" });
    assert.equal(s.run().json.decision, "block");
    s.writeNote();
    s.setMode("live");
    const res = s.run();
    assert.match(res.json.systemMessage, /^交接已擋下：本 session 尚有 2 筆外派執行中/);
    assert.notEqual(s.state().done, true);
    assert.ok(s.state().pending);
    noHostCalls(s);
    assert.equal(fs.existsSync(s.flag), false);
    s.setMode("none");
    s.run();
    assert.ok(await s.closed());
    assert.equal(s.state().done, true);
  });

  for (const mode of ["unknownrec", "exit2", "crash", "garbage", "zeroexit-nonempty"]) {
    test(`${host}：查詢結果「${mode}」算無法確認，照樣擋下並說無法確認`, () => {
      const s = rig(host, { trigger: "manual", tool: mode });
      const msg = s.run().json.systemMessage;
      assert.match(msg, /^交接已擋下：無法確認外派是否結束；未啟動接手 session。\n/);
      assert.match(msg, new RegExp(`下一步：先重試一次；再跑 python3 ${s.toolFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} list --session ${s.session} 查看；仍失敗就手動開接手 session。$`));
      assert.doesNotMatch(msg, /role=|kill -TERM/);
      assert.equal(s.state().pending, undefined);
      noHostCalls(s);
    });
  }

  test(`${host}：已有交接旗標（上一次結果不明）時擋下並教怎麼清，不開接手者`, () => {
    const s = rig(host, { trigger: "manual", tool: "none" });
    s.run();
    s.writeNote();
    fs.mkdirSync(s.flag, { recursive: true });
    const msg = s.run().json.systemMessage;
    assert.match(msg, new RegExp(`^交接已開始或結果不明：.*\\.handoff-${s.session}；.*rmdir .* 再重試。$`));
    noHostCalls(s);
    assert.equal(s.state().done, undefined);
    assert.ok(fs.existsSync(s.flag), "someone else's flag is left alone");
  });

  test(`${host}：沒設工具而且預設路徑不存在：行為與加這個功能前相同（啟動參數與接手指令逐字、不查、不建旗標）`, async () => {
    const s = rig(host, { trigger: "manual", tool: false });
    assert.equal(s.run().json.decision, "block");
    s.writeNote();
    s.run();
    assert.ok(await s.closed());
    const takeover = `接手交棒：先完整讀 ${s.note} ，第一則回覆先用兩三句引用交棒說明裡的進度與下一步（標明「依交棒說明」），不要回頭問說明裡已經講清楚的事。引用完照交棒說明的下一步接著做。`;
    assert.equal(s.sends()[0].text, takeover);
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.launchArgv(), `cd ${SQ(repo)} && claude --permission-mode 'acceptEdits'`);
    assert.deepEqual(s.toolCalls(), []);
    assert.equal(fs.existsSync(path.join(s.tmpdir, "claude-dispatch-running")), false);
    assert.equal(s.state().dispatchNotice, undefined);
  });

  test(`${host}：live_dispatch_never_released_by_deferral_count：waitForBackground 的延後次數已到上限，外派還在跑照樣擋`, async () => {
    const s = rig(host, { trigger: "threshold", tool: "live", config: { waitForBackground: true, waitForBackgroundMax: 2 }, entries: [user("做事"), background("toolu_a"), reply(500_000)] });
    fs.mkdirSync(path.dirname(path.join(s.dir, "home", "sessions", `${s.session}.json`)), { recursive: true });
    fs.writeFileSync(path.join(s.dir, "home", "sessions", `${s.session}.json`), JSON.stringify({ bgDeferrals: 2 }));
    for (let i = 0; i < 4; i++) {
      const res = s.run();
      assert.equal(res.json?.decision, undefined, `stop ${i}`);
      assert.equal(s.state().pending, undefined, `stop ${i}: still no pending`);
    }
    assert.equal(s.state().bgDeferrals, 2, "the dispatch hold neither used up nor reset the deferral count");
    noHostCalls(s);
    s.setMode("none");
    assert.equal(s.run().json.decision, "block", "only once the dispatches are gone does the old release rule apply");
  });

  test(`${host}：自動觸發同一份擋下通知只印一次；內容變了再印`, () => {
    const s = rig(host, { trigger: "threshold", tool: "live" });
    assert.ok(s.run().json.systemMessage);
    assert.equal(s.run().json, null, "same notice: silent");
    assert.equal(s.state().pending, undefined);
    s.setMode("unknownrec");
    assert.match(s.run().json.systemMessage, /無法確認外派是否結束/);
  });
}

test("herdr：交棒前最後一刻外派冒出來：不關舊分頁、說明原因", async () => {
  const s = rig("herdr", { trigger: "manual", tool: "none" });
  s.run();
  s.writeNote();
  s.setMode("late4");
  const res = s.run();
  assert.match(res.json.systemMessage, /自動交棒失敗：卡在「保護原工作」/);
  assert.match(res.json.systemMessage, /交接已擋下：本 session 尚有 2 筆外派執行中/);
  assert.equal(await s.closed(), false);
  assert.ok(s.calls().some((c) => c[0] === "agent" && c[1] === "start"), "the successor had started by then");
  assert.ok(fs.existsSync(s.flag), "flag kept: a successor started");
  assert.match(res.json.systemMessage, /交接旗標保留/);
});

test("orca：交棒前最後一刻外派冒出來：不關舊分頁、說明原因", async () => {
  const s = rig("orca", { trigger: "manual", tool: "none" });
  s.run();
  s.writeNote();
  s.setMode("late4");
  const res = s.run();
  assert.match(res.json.systemMessage, /卡在「關舊分頁前確認外派」/);
  assert.match(res.json.systemMessage, /本 session 尚有 2 筆外派執行中/);
  assert.equal(await s.closed(), false);
  assert.ok(fs.existsSync(s.flag));
});

test("交接旗標：接手者還沒啟動就失敗會移除旗標；啟動後失敗或結果不明會保留並說明", () => {
  const orcaEarly = rig("orca", { trigger: "manual", tool: "none", env: { FAKE_FAIL_STEP: "create" } });
  orcaEarly.run();
  orcaEarly.writeNote();
  const failedEarly = orcaEarly.run().json.systemMessage;
  assert.match(failedEarly, /卡在「開新分頁」/);
  assert.doesNotMatch(failedEarly, /交接旗標保留/);
  assert.equal(fs.existsSync(orcaEarly.flag), false, "no successor was made: flag removed");

  const herdrEarly = rig("herdr", { trigger: "manual", tool: "none", env: { FAKE_HERDR_FAIL: "1" } });
  herdrEarly.run();
  herdrEarly.writeNote();
  const failedHerdr = herdrEarly.run().json.systemMessage;
  assert.match(failedHerdr, /卡在「開新分頁」/);
  assert.equal(fs.existsSync(herdrEarly.flag), false);

  const orcaLate = rig("orca", { trigger: "manual", tool: "none", env: { FAKE_FAIL_STEP: "wait" } });
  orcaLate.run();
  orcaLate.writeNote();
  const failedLate = orcaLate.run().json.systemMessage;
  assert.match(failedLate, /卡在「等新分頁就緒」/);
  assert.ok(failedLate.includes(`交接旗標保留：${orcaLate.flag}`));
  assert.ok(fs.existsSync(orcaLate.flag), "a tab with claude exists: flag kept");

  const herdrLate = rig("herdr", { trigger: "manual", tool: "none", env: { FAKE_HERDR_START_FAIL: "1" } });
  herdrLate.run();
  herdrLate.writeNote();
  const failedStart = herdrLate.run().json.systemMessage;
  assert.match(failedStart, /交接旗標保留/);
  assert.ok(fs.existsSync(herdrLate.flag));
});

// In-process checks of the module itself.
const withEnv = (env, fn) => {
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test("runtimeTool：環境變數蓋過設定檔；空字串關掉；設定檔次之；沒設定就關閉", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "rt-"));
  const home = path.join(dir, "home");
  const handoffHome = path.join(dir, "h");
  fs.mkdirSync(handoffHome);
  withEnv({ HOME: home, AUTO_HANDOFF_HOME: handoffHome, AUTO_HANDOFF_DISPATCH_RUNTIME: undefined }, () => {
    assert.equal(runtimeTool(), null, "nothing configured");
    assert.equal(dispatchBlock("s1"), null);
    assert.deepEqual(enterHandoff("s1"), { ok: true, flag: null });
    const old = path.join(home, "Documents", "GitHub", "tools", "scripts", "lib", "dispatch_runtime.py");
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, "");
    assert.equal(runtimeTool(), null, "a dispatch_runtime.py under HOME is not picked up without configuration");
    fs.writeFileSync(path.join(handoffHome, "config.json"), JSON.stringify({ dispatchRuntime: "~/cfg.py" }));
    assert.equal(runtimeTool(), path.join(home, "cfg.py"));
    process.env.AUTO_HANDOFF_DISPATCH_RUNTIME = "/env/tool.py";
    assert.equal(runtimeTool(), "/env/tool.py");
    process.env.AUTO_HANDOFF_DISPATCH_RUNTIME = "";
    assert.equal(runtimeTool(), null, "empty env value = off, even with a config key");
  });
});

test("設了工具但檔案不存在、或查詢逾時：算無法確認，擋下", () => {
  withEnv({ AUTO_HANDOFF_DISPATCH_RUNTIME: path.join(tmp, "missing.py") }, () => {
    assert.match(dispatchBlock("s1"), /^交接已擋下：無法確認外派是否結束/);
    assert.match(dispatchBlock(""), /^交接已擋下：無法確認外派是否結束/, "no session id cannot be shown to have no dispatch");
    assert.equal(enterHandoff("").ok, false);
  });
  const dir = fs.mkdtempSync(path.join(tmp, "slow-"));
  fs.writeFileSync(path.join(dir, "dispatch_runtime.py"), FAKE_TOOL);
  fs.writeFileSync(path.join(dir, "dispatch_runtime.mode"), "slow");
  const started = Date.now();
  withEnv({ AUTO_HANDOFF_DISPATCH_RUNTIME: path.join(dir, "dispatch_runtime.py") }, () => {
    assert.match(dispatchBlock("s1"), /無法確認外派是否結束/);
  });
  assert.ok(Date.now() - started < 15_000, "the 5 s cap holds");
});

test("blockNotice：混著 live 與 unknown 時列出 live 並說無法確認；started 轉成帶時區的本地時間", () => {
  const text = blockNotice([{ state: "live", role: "code", pid: 1, brief: "/b", started_at: 1760000000, log: null }, { state: "unknown" }], "S", "/t.py");
  const [head, line, ...rest] = text.split("\n");
  assert.equal(head, "交接已擋下：無法確認外派是否結束；未啟動接手 session。");
  assert.match(line, /^role=code \| pid=1 \| brief=\/b \| started=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d \| log=尚未啟動$/);
  assert.equal(rest.length, 2);
  assert.equal(new Date(line.match(/started=(\S+)/)[1]).getTime(), 1760000000 * 1000);
});

test("enterHandoff：旗標與查詢；有外派時不留旗標，已有旗標時不碰", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "enter-"));
  const toolFile = path.join(dir, "dispatch_runtime.py");
  fs.writeFileSync(toolFile, FAKE_TOOL);
  const env = { ...process.env, AUTO_HANDOFF_DISPATCH_RUNTIME: toolFile, TMPDIR: path.join(dir, "tmp") };
  const flag = path.join(dir, "tmp", "claude-dispatch-running", ".handoff-S");
  fs.writeFileSync(path.join(dir, "dispatch_runtime.mode"), "live");
  assert.equal(enterHandoff("S", env).ok, false);
  assert.equal(fs.existsSync(flag), false);
  fs.writeFileSync(path.join(dir, "dispatch_runtime.mode"), "none");
  const got = enterHandoff("S", env);
  assert.deepEqual(got, { ok: true, flag });
  assert.ok(fs.existsSync(flag));
  assert.equal(enterHandoff("S", env).ok, false, "second entry finds the flag");
  assert.ok(fs.existsSync(flag));
});

test("含單引號路徑的復原指令可直接由 shell 移除確切旗標", () => {
  const flag = path.join(tmp, "Morgan's flag");
  fs.mkdirSync(flag);
  const notice = flagKeptNotice(flag);
  const command = notice.slice(notice.indexOf("rmdir "));
  const result = spawnSync("sh", ["-c", command], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(flag), false);
});

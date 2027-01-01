import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCommanderScope, scopeStatePath } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { bindTask } from "../skills/worktree-console/scripts/task-home.mjs";

// Fork-only: the optional handoff settings (claudeArgs, afterNote, noteInstructions, effortFromNote) on both hosts.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hook = path.join(root, "hooks", "auto-handoff.mjs");
const fakeOrca = path.join(root, "test", "fixtures", "auto-handoff", "fake-orca.mjs");
const fakeHerdr = path.join(root, "test", "fixtures", "worktree-console", "fake-herdr.mjs");

let tmp;
let repo;
let seq = 0;
let uuid = 0;

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "handoff-config-")));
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
const reply = (used) => ({
  type: "assistant",
  uuid: `a${++uuid}`,
  entrypoint: "cli",
  message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "好了。" }], usage: { input_tokens: 3, cache_creation_input_tokens: 1000, cache_read_input_tokens: used - 1003, output_tokens: 50 } },
});

// host: "herdr" | "orca". One fresh home, transcript and fake host per rig.
function rig(host, { config = {}, env = {}, bound = false } = {}) {
  const dir = path.join(tmp, `r${++seq}`);
  const home = path.join(dir, "home");
  const projects = path.join(dir, "projects");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(path.join(dir, "host"), { recursive: true });
  fs.mkdirSync(path.join(dir, "registry"), { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ enabled: true, ...config }));
  const session = `sess-${seq}`;
  const transcript = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcript, [user("做事"), reply(500_000)].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const hostEnv = host === "herdr"
    ? { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: path.join(dir, "h.sock"), HERDR_SESSION: "fixture", HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: path.join(dir, "host"), FAKE_HERDR_TRANSCRIPTS: projects, CLAUDE_PROJECTS_DIR: projects }
    : { ORCA_TERMINAL_HANDLE: "term_old", ORCA_PANE_KEY: "tab_old:leaf_old", ORCA_BIN: fakeOrca, FAKE_ORCA_DIR: path.join(dir, "host"), FAKE_WORKTREE: repo };
  if (host === "herdr") {
    const pane = { pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: repo, foreground_cwd: repo };
    fs.writeFileSync(path.join(dir, "host", "state.json"), JSON.stringify({ panes: [pane], agents: [{ pane_id: "w1:p1", cwd: repo, agent: "claude", agent_status: "done", agent_session: { kind: "id", value: session } }] }));
  }
  const baseEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HERDR_|ORCA_|AUTO_HANDOFF_|ANTHROPIC_MODEL|CLAUDE_CODE_DISABLE_1M_CONTEXT)/.test(k))),
    AUTO_HANDOFF_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
    WORKTREE_CONSOLE_HOME: path.join(dir, "console"),
    COMMANDER_REGISTRY_DIR: path.join(dir, "registry"),
    AUTO_HANDOFF_POLL_MS: "10",
    AUTO_HANDOFF_DELIVER_MS: "500",
    ...hostEnv,
    ...env,
  };
  // A bound commander: this rig's own registry binds the pane to a task, and consoles.json lists it as a console.
  if (bound) {
    const task = path.join(dir, "task");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(path.join(task, "board.md"), "## 活著的線\n");
    bindTask(task, { ...baseEnv, CLAUDE_CODE_SESSION_ID: session });
    fs.mkdirSync(path.join(dir, "console"), { recursive: true });
    fs.writeFileSync(path.join(dir, "console", "consoles.json"), JSON.stringify(["w1:p1"]));
  }
  // Notes and events live where the hook puts them: under the bound task's scope folder, or at the home's top for "global".
  const scope = readCommanderScope({ env: baseEnv });
  const note = scopeStatePath(home, path.join("notes", `${session}.md`), scope);
  const eventFile = scopeStatePath(home, path.join("events", `${session}.json`), scope);
  const run = (command, input = {}) => {
    const res = spawnSync(process.execPath, [hook, command], { input: JSON.stringify({ session_id: session, transcript_path: transcript, cwd: repo, permission_mode: "acceptEdits", ...input }), encoding: "utf8", env: baseEnv });
    let json = null;
    try {
      json = res.stdout.trim() ? JSON.parse(res.stdout) : null;
    } catch {}
    return { code: res.status, out: res.stdout.trim(), json, err: res.stderr };
  };
  const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const calls = () => readLines(path.join(dir, "host", "calls.log"));
  const sends = () => readLines(path.join(dir, "host", "sends.jsonl"));
  const event = () => JSON.parse(fs.readFileSync(eventFile, "utf8"));
  // Asks for the note, writes it, then lets the second Stop do the handoff. Returns once the old tab was closed.
  const handoff = async (noteText = "# 交棒說明\n\n下一步：補測試。\n") => {
    const ask = run("stop").json?.reason;
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, noteText);
    const res = run("stop");
    for (let i = 0; i < 200 && !calls().some((c) => c[1] === "close"); i++) await new Promise((r) => setTimeout(r, 20));
    return { ask, res };
  };
  const launchArgv = () => {
    if (host === "herdr") {
      const start = calls().find((c) => c[0] === "agent" && c[1] === "start");
      return start.slice(start.indexOf("--") + 1);
    }
    return calls().find((c) => c[0] === "terminal" && c[1] === "create");
  };
  const command = () => launchArgv()[launchArgv().indexOf("--command") + 1];
  const takeover = () => sends().find((s) => !(s.text ?? "").startsWith("/goal "))?.text;
  return { dir, home, note, session, run, handoff, calls, sends, event, launchArgv, command, takeover };
}

const HOSTS = ["herdr", "orca"];
const SQ = (s) => `'${s}'`;

// A one-file stand-in for the owner's afterNote command: mode picks what it prints or does.
function afterNoteScript(name, body) {
  const file = path.join(tmp, `${name}-${++seq}.mjs`);
  fs.writeFileSync(file, body);
  return `node ${file}`;
}

for (const host of HOSTS) {
  test(`${host}：沒設任何新鍵時，啟動參數與接手指令跟加這些設定之前逐字相同`, async () => {
    const s = rig(host);
    const { ask } = await s.handoff();
    const takeover = `接手交棒：先完整讀 ${s.note} ，第一則回覆先用兩三句引用交棒說明裡的進度與下一步（標明「依交棒說明」），不要回頭問說明裡已經講清楚的事。引用完照交棒說明的下一步接著做。`;
    assert.equal(s.takeover(), takeover);
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude --permission-mode 'acceptEdits'`);
    assert.ok(ask.endsWith("6. 使用者的偏好與限制"), ask);
    assert.equal(s.event().afterNote, undefined);
    assert.equal(s.event().claudeArgsIgnored, undefined);
  });

  test(`${host}：claudeArgs 設定檔的參數放在新 session 的啟動參數裡正確的位置`, async () => {
    const s = rig(host, { config: { claudeArgs: ["--model", "opus[1m]", "--effort", "medium"] } });
    await s.handoff();
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--model", "opus[1m]", "--effort", "medium", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--model' 'opus[1m]' '--effort' 'medium' --permission-mode 'acceptEdits'`);
  });

  test(`${host}：claudeArgs 裡單獨的 -- 被丟掉並記進事件，-n 與權限模式仍在啟動參數最後`, async () => {
    for (const source of ["config", "env"]) {
      const s = source === "config"
        ? rig(host, { config: { claudeArgs: ["--model", "sonnet", "--", "--effort", "low"] } })
        : rig(host, { env: { AUTO_HANDOFF_CLAUDE_ARGS: "--model sonnet -- --effort low" } });
      const { res } = await s.handoff();
      assert.equal(res.code, 0, res.err);
      if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--model", "sonnet", "--effort", "low", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"], source);
      else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--model' 'sonnet' '--effort' 'low' --permission-mode 'acceptEdits'`, source);
      assert.match(String(s.event().claudeArgsIgnored), /單獨的 --/, source);
    }
  });

  test(`${host}：環境變數 AUTO_HANDOFF_CLAUDE_ARGS 以 shell 規則切開，並蓋過設定檔`, async () => {
    const s = rig(host, { config: { claudeArgs: ["--model", "sonnet"] }, env: { AUTO_HANDOFF_CLAUDE_ARGS: `--model opus --append-system-prompt "two words"` } });
    await s.handoff();
    const expected = ["--model", "opus", "--append-system-prompt", "two words"];
    if (host === "herdr") assert.deepEqual(s.launchArgv().slice(0, 4), expected);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--model' 'opus' '--append-system-prompt' 'two words' --permission-mode 'acceptEdits'`);
  });

  test(`${host}：claudeArgs 不是字串陣列時忽略並記進事件，交棒照常、參數同預設`, async () => {
    for (const bad of ["--model opus", [1, 2], { a: 1 }, ["--model", null]]) {
      const s = rig(host, { config: { claudeArgs: bad } });
      const { res } = await s.handoff();
      assert.equal(res.code, 0, res.err);
      if (host === "herdr") assert.deepEqual(s.launchArgv(), ["-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
      else assert.equal(s.command(), `cd ${SQ(repo)} && claude --permission-mode 'acceptEdits'`);
      assert.match(String(s.event().claudeArgsIgnored), /config/, JSON.stringify(bad));
    }
    const s = rig(host, { env: { AUTO_HANDOFF_CLAUDE_ARGS: `--model "unclosed` } });
    await s.handoff();
    assert.match(String(s.event().claudeArgsIgnored), /AUTO_HANDOFF_CLAUDE_ARGS/);
  });

  test(`${host}：afterNote 印出存在的絕對路徑時，接手指令改用那個路徑，且指令拿到四個環境變數`, async () => {
    const out = path.join(tmp, `after-out-${++seq}.json`);
    const copy = path.join(tmp, `copy-${seq}.md`);
    fs.writeFileSync(copy, "copy\n");
    const afterNote = afterNoteScript("ok", `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ n: process.env.HANDOFF_NOTE, s: process.env.HANDOFF_SESSION, c: process.env.HANDOFF_CWD, t: process.env.HANDOFF_TASK, noteExists: fs.existsSync(process.env.HANDOFF_NOTE), appendix: fs.readFileSync(process.env.HANDOFF_NOTE, "utf8").includes("## 交棒附錄（hook 自動附加）") }));\nconsole.log(${JSON.stringify(copy)});\n`);
    const s = rig(host, { config: { afterNote } });
    await s.handoff();
    const seen = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.deepEqual([seen.n, seen.s, seen.c, seen.t, seen.noteExists], [s.note, s.session, repo, "", true]);
    assert.ok(s.takeover().startsWith(`接手交棒：先完整讀 ${copy} ，`), s.takeover());
    assert.ok(!s.takeover().includes(s.note));
    assert.equal(s.event().afterNote.outcome, "ok");
  });

  test(`${host}：afterNote 失敗（非零、逾時、空輸出、相對路徑、檔案不存在、多行）一律退回原說明路徑並記進事件`, async () => {
    const real = path.join(tmp, `real-${++seq}.md`);
    fs.writeFileSync(real, "x\n");
    const cases = {
      exit: `console.log(${JSON.stringify(real)}); process.exit(3);`,
      timeout: `setTimeout(() => console.log(${JSON.stringify(real)}), 5000);`,
      empty: `process.exit(0);`,
      relative: `console.log("notes/x.md");`,
      missing: `console.log(${JSON.stringify(path.join(tmp, "nope.md"))});`,
      multiple: `console.log(${JSON.stringify(real)}); console.log(${JSON.stringify(real)});`,
    };
    for (const [outcome, body] of Object.entries(cases)) {
      const s = rig(host, { config: { afterNote: afterNoteScript(outcome, body) }, env: { AUTO_HANDOFF_AFTER_NOTE_MS: "400" } });
      const started = Date.now();
      const { res } = await s.handoff();
      assert.equal(res.code, 0, `${outcome}: ${res.err}`);
      assert.ok(Date.now() - started < 4000, `${outcome} 不能等到指令跑完`);
      assert.ok(s.takeover().startsWith(`接手交棒：先完整讀 ${s.note} ，`), `${outcome}: ${s.takeover()}`);
      assert.equal(s.event().afterNote.outcome, outcome);
      assert.equal(s.event().status, "done", `${outcome}: 交棒仍要完成`);
    }
  });
}

test("noteInstructions 是文字時接在要求寫說明的那段話後面", () => {
  const s = rig("orca", { config: { noteInstructions: "7. 說明開頭加一行 Effort: low|medium。" } });
  const ask = s.run("stop").json.reason;
  assert.ok(ask.endsWith("6. 使用者的偏好與限制\n7. 說明開頭加一行 Effort: low|medium。"), ask);
});

test("noteInstructions 是可讀檔案的路徑時，接上檔案內容（去掉結尾換行）", () => {
  const file = path.join(tmp, `ni-${++seq}.md`);
  fs.writeFileSync(file, "7. 第一行\n8. 第二行\n");
  const s = rig("herdr", { config: { noteInstructions: file } });
  const ask = s.run("stop").json.reason;
  assert.ok(ask.endsWith("6. 使用者的偏好與限制\n7. 第一行\n8. 第二行"), ask);
  const absent = rig("herdr", { config: { noteInstructions: path.join(tmp, "absent.md") } });
  assert.ok(absent.run("stop").json.reason.endsWith("6. 使用者的偏好與限制"), "像路徑但讀不到：不把路徑當指示塞進去");
});

test("status 在設了新鍵時列出它們，沒設時輸出跟原來相同", () => {
  const plain = rig("orca");
  const before = plain.run("status").out;
  assert.equal(before, `auto-handoff：開啟，門檻 40%，絕對上限 250,000 tokens（取小；設定檔 ${path.join(plain.home, "config.json")}）`);
  const set = rig("orca", { config: { claudeArgs: ["--model", "opus"], afterNote: "echo hi", noteInstructions: "7. x" } });
  const out = set.run("status").out;
  assert.match(out, /claudeArgs.*--model opus/);
  assert.match(out, /afterNote.*echo hi/);
  assert.match(out, /noteInstructions.*7\. x/);
});

// effortFromNote: the successor's effort comes from the handoff note's Effort line, else from the configured default.
const NOTE_WITH = (effort) => `# 交棒說明\n\nEffort: ${effort}\n\n下一步：補測試。\n`;

for (const host of HOSTS) {
  test(`${host}：說明裡有 Effort 行時，接手的新 session 用那個 effort，事件記下來源`, async () => {
    const s = rig(host, { config: { effortFromNote: "low" } });
    await s.handoff(NOTE_WITH("medium"));
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--effort", "medium", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--effort' 'medium' --permission-mode 'acceptEdits'`);
    assert.deepEqual(s.event().effort, { value: "medium", source: "note" });
    assert.equal(s.event().effortIgnored, undefined);
  });

  test(`${host}：說明裡沒有 Effort 行時，用設定檔的預設值`, async () => {
    const s = rig(host, { config: { effortFromNote: "low" } });
    await s.handoff();
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--effort", "low", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--effort' 'low' --permission-mode 'acceptEdits'`);
    assert.deepEqual(s.event().effort, { value: "low", source: "default" });
  });

  test(`${host}：說明裡的 Effort 不是有效值時，用設定檔的預設值`, async () => {
    const s = rig(host, { config: { effortFromNote: "low" } });
    await s.handoff(NOTE_WITH("turbo"));
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--effort", "low", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--effort' 'low' --permission-mode 'acceptEdits'`);
    assert.deepEqual(s.event().effort, { value: "low", source: "default" });
    const nextLine = rig(host, { config: { effortFromNote: "low" } });
    await nextLine.handoff("# 交棒說明\n\nEffort:\nhigh\n");
    assert.deepEqual(nextLine.event().effort, { value: "low", source: "default" }, "值要寫在同一行");
  });

  test(`${host}：說明的 Effort 鍵不分大小寫`, async () => {
    const s = rig(host, { config: { effortFromNote: "low" } });
    await s.handoff("# 交棒說明\n\neffort: High\n");
    assert.deepEqual(s.event().effort, { value: "high", source: "note" });
  });

  test(`${host}：claudeArgs 裡已有 --effort 時，只留一個 --effort，值來自說明`, async () => {
    const s = rig(host, { config: { effortFromNote: "low", claudeArgs: ["--model", "opus[1m]", "--effort", "high"] } });
    await s.handoff(NOTE_WITH("medium"));
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--model", "opus[1m]", "--effort", "medium", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--model' 'opus[1m]' '--effort' 'medium' --permission-mode 'acceptEdits'`);
    assert.deepEqual(s.event().effort, { value: "medium", source: "note" });
  });

  test(`${host}：claudeArgs 裡是 --effort=high 形式時也換成說明的值`, async () => {
    const s = rig(host, { config: { effortFromNote: "low", claudeArgs: ["--effort=high"] } });
    await s.handoff(NOTE_WITH("max"));
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--effort", "max", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--effort' 'max' --permission-mode 'acceptEdits'`);
  });

  test(`${host}：環境變數 AUTO_HANDOFF_EFFORT_FROM_NOTE 蓋過設定檔`, async () => {
    const s = rig(host, { config: { effortFromNote: "low" }, env: { AUTO_HANDOFF_EFFORT_FROM_NOTE: "high" } });
    await s.handoff(NOTE_WITH("medium"));
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["--effort", "medium", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude '--effort' 'medium' --permission-mode 'acceptEdits'`);
    assert.deepEqual(s.event().effort, { value: "medium", source: "note" });
    const defaultOnly = rig(host, { config: { effortFromNote: "low" }, env: { AUTO_HANDOFF_EFFORT_FROM_NOTE: "high" } });
    await defaultOnly.handoff();
    if (host === "herdr") assert.deepEqual(defaultOnly.launchArgv(), ["--effort", "high", "-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(defaultOnly.command(), `cd ${SQ(repo)} && claude '--effort' 'high' --permission-mode 'acceptEdits'`);
    assert.deepEqual(defaultOnly.event().effort, { value: "high", source: "default" });
  });

  test(`${host}：設定值無效時完全不套用 effort，參數同沒設定時相同，事件記下原因`, async () => {
    for (const bad of ["fast", 42, true, ""]) {
      const s = rig(host, { config: { effortFromNote: bad } });
      const { res } = await s.handoff(NOTE_WITH("medium"));
      assert.equal(res.code, 0, res.err);
      if (host === "herdr") assert.deepEqual(s.launchArgv(), ["-n", "交棒接手 v2", "--permission-mode", "acceptEdits"], JSON.stringify(bad));
      else assert.equal(s.command(), `cd ${SQ(repo)} && claude --permission-mode 'acceptEdits'`, JSON.stringify(bad));
      assert.equal(s.event().effort, undefined, JSON.stringify(bad));
      assert.match(String(s.event().effortIgnored), /^config\.effortFromNote: /, JSON.stringify(bad));
    }
  });

  test(`${host}：環境變數的設定值無效時同樣不套用，事件記下原因`, async () => {
    const s = rig(host, { env: { AUTO_HANDOFF_EFFORT_FROM_NOTE: "turbo" } });
    await s.handoff(NOTE_WITH("medium"));
    if (host === "herdr") assert.deepEqual(s.launchArgv(), ["-n", "交棒接手 v2", "--permission-mode", "acceptEdits"]);
    else assert.equal(s.command(), `cd ${SQ(repo)} && claude --permission-mode 'acceptEdits'`);
    assert.equal(s.event().effort, undefined);
    assert.match(String(s.event().effortIgnored), /^AUTO_HANDOFF_EFFORT_FROM_NOTE: /);
  });
}

test("herdr：綁定任務的總指揮仍用自己釘的 --model opus[1m] --effort high，忽略說明裡的 Effort", async () => {
  const s = rig("herdr", { config: { effortFromNote: "low" }, bound: true });
  await s.handoff(NOTE_WITH("medium"));
  assert.deepEqual(s.launchArgv(), ["-n", "交棒接手 v2", "--model", "opus[1m]", "--effort", "high", "--settings", '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"300000","AUTO_HANDOFF_OFF":"1"}}', "--permission-mode", "acceptEdits"]);
  assert.equal(s.event().effort, undefined, "總指揮的 effort 不來自說明");
  const pinned = rig("herdr", { config: { effortFromNote: "low", claudeArgs: ["--effort", "low"] }, bound: true });
  await pinned.handoff(NOTE_WITH("medium"));
  assert.deepEqual(pinned.launchArgv(), ["--effort", "low", "-n", "交棒接手 v2", "--model", "opus[1m]", "--effort", "high", "--settings", '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"300000","AUTO_HANDOFF_OFF":"1"}}', "--permission-mode", "acceptEdits"], "總指揮的 claudeArgs 照舊，後面釘的 high 為準");
});

test("status 在設了 effortFromNote 時列出它，沒設時不列", () => {
  const plain = rig("orca");
  assert.doesNotMatch(plain.run("status").out, /effortFromNote/);
  const set = rig("orca", { config: { effortFromNote: "medium" } });
  assert.match(set.run("status").out, /effortFromNote：medium/);
});

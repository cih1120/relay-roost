import "../isolate-env.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { taskBoardModel } from "../../../skills/worktree-console/scripts/task-view.mjs";
import { forkTaskStateView } from "../../../skills/worktree-console/scripts/task-generated.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// The mod's own poll interval: a test that waits for a poll to show a changed answer must wait longer than one tick.
export const POLL_MS = Number(/export const POLL_MS = ([\d_]+)/.exec(fs.readFileSync(path.join(root, "hooks/worktree-console-focus.tsx"), "utf8"))[1].replaceAll("_", ""));

export function focusFixture(counts, summaries = []) {
  const [pending, all, hidden, idle] = counts;
  const make = (prefix, count, extra) => Array.from({ length: count }, (_, i) => ({
    key: `${prefix}${i}@1`, tag: `${prefix}${i}`, repo: "fixture", status: "回覆完畢", stage: "實作中",
    summary: "假資料摘要", question: "假資料問題", options: [], archived: false, pending: false, report: "假資料", ...extra,
  }));
  const queue = make("reply", pending, { pending: true }).map((s, i) => (summaries[i] ? { ...s, summary: summaries[i] } : s));
  return { active: true, current: queue[0].key, queue: queue.slice(1).map(s => ({ key: s.key, isNew: false })),
    sessions: [...queue, ...make("work", all - pending, { status: "執行中" }), ...make("archive", hidden, { archived: true }), ...make("idle", idle, { status: "閒置" })] };
}

// `config` is the console's config.json as written; without an `appearance` in it the session tabs draw the fork look.
export async function terminalFixture({ counts = [1, 1, 0, 0], summaries, columns = 120, taskBoard, commander, socket = `wtc-focus-test-${process.pid}`, appearance = "refined", config = { appearance, motion: false }, source = process.env.WTC_FOCUS_SOURCE, motion } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-focus-"));
  fs.mkdirSync(path.join(home, ".claude"));
  fs.writeFileSync(path.join(home, ".claude/.claude.json"), JSON.stringify({
    hasCompletedOnboarding: true, lastOnboardingVersion: "2.1.294",
    customApiKeyResponses: { approved: ["fixture-no-network"], rejected: [] },
    projects: { [fs.realpathSync(home)]: { hasTrustDialogAccepted: true } },
  }));
  const consoleHome = path.join(home, "console");
  fs.mkdirSync(consoleHome);
  const plugin = path.join(home, "plugin");
  fs.mkdirSync(path.join(plugin, ".claude-plugin"), { recursive: true });
  fs.mkdirSync(path.join(plugin, "hooks"));
  fs.writeFileSync(path.join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ name: "relay-roost", version: "1.0.0" }));
  fs.writeFileSync(path.join(plugin, "hooks/hooks.json"), JSON.stringify({ modules: ["./worktree-console-focus.tsx"] }));
  for (const name of ["worktree-console-focus.tsx", "console-theme.ts", "status-view.ts", "board-theme.ts", "status-icon.ts"])
    fs.copyFileSync(name === "worktree-console-focus.tsx" && source ? source : path.join(root, "hooks", name), path.join(plugin, "hooks", name));
  fs.mkdirSync(path.join(plugin, "skills/worktree-console/scripts"), { recursive: true });
  for (const name of ["display-width.mjs", "fork-glyphs.mjs", "state-dirs.mjs"])
    fs.copyFileSync(path.join(root, "skills/worktree-console/scripts", name), path.join(plugin, "skills/worktree-console/scripts", name));
  const input = path.join(home, "input");
  fs.mkdirSync(path.join(input, ".claude-plugin"), { recursive: true });
  fs.mkdirSync(path.join(input, "hooks"));
  fs.writeFileSync(path.join(input, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fixture-input", version: "1.0.0" }));
  fs.writeFileSync(path.join(input, "hooks/hooks.json"), JSON.stringify({ modules: ["./fixture.tsx"] }));
  // Every poll reads what the console answers from this file, so a test can change it while the panel is open.
  const answer = path.join(fs.realpathSync(home), "focus.json");
  // The stub counts the console runs it answered, so a test can wait for a poll instead of sleeping.
  const pollCount = path.join(fs.realpathSync(home), "poll-count");
  // Console commands other than the poll (focus-pick, focus-later, …) are appended here, one per line.
  const callLog = path.join(fs.realpathSync(home), "calls.log");
  const serve = focus => fs.writeFileSync(answer, JSON.stringify(focus));
  serve({ ...focusFixture(counts, summaries), ...(taskBoard ? { taskBoard } : {}), ...(commander ? { commander } : {}), ...(motion === false ? { motion: false } : {}) });
  fs.writeFileSync(path.join(input, "hooks/fixture.tsx"), `export const register = on => {
  on('fs.read', async (_$, e, next) => e.path === ${JSON.stringify(answer)} ? next(e) : ({ value: ${JSON.stringify(JSON.stringify(config))} }))
  on('env.get', async (_$, e) => ({ value: e.name === 'ORCA_TERMINAL_HANDLE' ? 'fixture-only' : e.name === 'WORKTREE_CONSOLE_HOME' ? ${JSON.stringify(consoleHome)} : undefined }))
  let runs = 0
  const calls = []
  on('process.run', async ($, e) => {
    runs += 1
    if (e.argv[2] !== 'focus') {
      calls.push(e.argv.slice(2).join(' '))
      await $.fs.write(${JSON.stringify(callLog)}, calls.join('\\n'))
    }
    await $.fs.write(${JSON.stringify(pollCount)}, String(runs))
    return { value: { exitCode: 0, stdout: await $.fs.read(${JSON.stringify(answer)}), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}
`);
  const tmux = (...args) => {
    const result = spawnSync("tmux", ["-L", socket, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  };
  const env = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    WORKTREE_CONSOLE_HOME: consoleHome,
    ANTHROPIC_API_KEY: "fixture-no-network", ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", FORCE_COLOR: "3", COLORTERM: "truecolor", TERM: "xterm-256color", LANG: "en_US.UTF-8" };
  const launch = spawnSync("tmux", ["-L", socket, "-f", "/dev/null", "new-session", "-d", "-s", "fixture", "-x", String(columns), "-y", "48", "-c", home,
    "env", "-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "claude", "--plugin-dir", plugin, "--plugin-dir", input, "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--settings", '{"skipDangerousModePermissionPrompt":true}', "--dangerously-skip-permissions"], { encoding: "utf8" });
  assert.equal(launch.status, 0, launch.stderr);
  const capture = () => tmux("capture-pane", "-p", "-t", "fixture:0.0");
  const plain = text => text.replace(/\x1b\[[0-9;:]*m/g, "");
  // The prompt row is empty, and inside the panel the selected row (framed upstream, barred in the fork look) holds the inverse focus run.
  const forkLook = !!taskBoard || ["roost", "fork"].includes(config.appearance ?? "roost");
  const ready = () => {
    const lines = tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0").split("\n");
    const text = lines.map(plain);
    const prompt = text.find(line => line.startsWith("❯"));
    if (!prompt || !/^❯\s*(?:│|$)/.test(prompt) || !text.some(line => line.includes(taskBoard ? "工作線" : "│q:"))) return false;
    // The task panel selects no row by a marker; it is ready once its tabs show and the prompt is empty.
    if (taskBoard) return true;
    return lines.some((line, i) => {
      const at = text[i].indexOf("│", 40);
      if (at < 0 || !text[i].slice(at + 1).startsWith(forkLook ? "▌" : "║")) return false;
      return /\x1b\[7m[^\x1b]*\S/.test(line);
    });
  };
  const typedZero = () => capture().split("\n").some(line => /^❯\s+0+\s*(?:│|$)/.test(line));
  const waitFor = async (predicate, description, timeoutMs = 10_000) => {
    for (let i = 0; i < timeoutMs / 100; i++) {
      const frame = capture();
      if (predicate(frame)) return frame;
      await delay(100);
    }
    throw new Error(`${description}\n${capture()}`);
  };
  return {
    home, tmux, capture, waitFor, serve,
    calls: () => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").split("\n").filter(Boolean) : []),
    polls: () => (fs.existsSync(pollCount) ? Number(fs.readFileSync(pollCount, "utf8")) : 0),
    // Polls never overlap, so once two more runs have started the first of them has been applied.
    async afterPolls(count = 2) {
      const target = this.polls() + count;
      await waitFor(() => this.polls() >= target, `等待 ${count} 次輪詢`, POLL_MS * (count + 1) + 5_000);
    },
    async open() {
      await waitFor(frame => frame.includes("開面板 0") || frame.includes("0: 面板"), "等待假資料專注列");
      // The band's digits arm only once the engine has laid out its window, some 500ms after it first paints; a `0`
      // before that stays typed in the prompt (an armed one shows there briefly too, then opens the panel and is wiped).
      for (let attempt = 0; attempt < 5; attempt++) {
        tmux("send-keys", "-t", "fixture:0.0", "0");
        const deadline = Date.now() + 1_500;
        while (Date.now() < deadline) {
          if (ready()) return capture();
          await delay(50);
        }
        if (typedZero()) tmux("send-keys", "-t", "fixture:0.0", "C-u");
        await delay(300);
      }
      throw new Error(`按 0 後面板沒有就緒（輸入框為空且選取卡片反白）\n${capture()}`);
    },
    async press(key, expectedContent) {
      tmux("send-keys", "-t", "fixture:0.0", key);
      let frame = "";
      const deadline = Date.now() + 5_000;
      do {
        frame = capture();
        const lines = frame.split("\n");
        const row = lines.findIndex(line => line.includes("│q:"));
        if (row >= 0) {
          const start = lines[row].indexOf("q:");
          const tabs = lines[row].slice(start).trimEnd();
          const segmentStart = tabs.indexOf(`${key}:`);
          const segment = tabs.slice(segmentStart).split(/  (?=[qwer]:)/)[0];
          const width = text => [...text].reduce((sum, char) => sum + (/[^\x00-\x7f]/.test(char) ? 2 : 1), 0);
          const markerStart = width(tabs.slice(0, segmentStart));
          // Each row is cut at its own sidebar divider: wide characters left of it can shift string indexes between rows.
          const below = lines[row + 1] ?? "";
          const divider = below.search(/│(?=[─━])/);
          const underline = divider >= 0 ? below.slice(divider + 1).trimEnd() : "";
          if (segmentStart >= 0 && underline.slice(markerStart, markerStart + width(segment)) === "━".repeat(width(segment))
            && !underline.slice(0, markerStart).includes("━") && !underline.slice(markerStart + width(segment)).includes("━")
            && expectedContent(frame)) return frame;
        }
        await delay(50);
      } while (Date.now() < deadline);
      throw new Error(`等待 ${key} 分頁選取標記與內容逾時\n${frame}`);
    },
    async close() {
      const pids = spawnSync("tmux", ["-L", socket, "list-panes", "-a", "-F", "#{pane_pid}"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
      spawnSync("tmux", ["-L", socket, "kill-server"]);
      // claude keeps writing into its home (plugin marketplace staging) until it exits; removing the home earlier races it.
      const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
      for (const deadline = Date.now() + 15_000; pids.some(alive) && Date.now() < deadline;) await delay(50);
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

// A bound task drawn the way the console's task view emits it: four live groups with 18 items, one finished group that
// still holds a cancelled item. `todos` is the same tree for the 待辦 tab, where the live group keeps a cancelled child
// the tab must leave out.
export function uiBoard({ commander = true } = {}) {
  const now = 6_000_000;
  const at = now - 3 * 60_000;
  const groups = [
    ["魔改版自動交棒整併", ["三個通用設定（step 10）", "交棒前先查背景工作（step 11）", "acme-storefront 那一半", "review＋隔離演練", "套用新版並關掉舊的自動觸發"]],
    ["最終 retro（施工暫停中）", ["任務模式直接套給 Morgan 看", "回顧魔改版分支", "整理上游差異", "寫最終報告"]],
    ["UI 試用修正", ["工作線群組與項目分開", "捲動範圍", "Pin／Ping 圖例", "已取消項目與提醒"]],
    ["遠端驗證", ["Herdr 實機檢查", "遠端瀏覽器測試", "看板標籤影子試驗", "回滾演練", "收尾"]],
  ];
  const next = { "三個通用設定（step 10）": "Sonnet 施工中，等回報", "Herdr 實機檢查": "等 Morgan" };
  const cards = [];
  groups.forEach(([title, items], g) => {
    cards.push({ key: `t:item:g${g}`, name: title, line: null, detail: "", star: 0, at, rails: "", status: "queued", state: "idle", progress: { done: 0, total: items.length } });
    items.forEach((name, i) => cards.push({ key: `t:item:g${g}i${i}`, name, line: null, detail: next[name] ?? "", star: 0, at, rails: i === items.length - 1 ? "╰─ " : "├─ ", status: "queued", state: "idle" }));
  });
  const done = [{ key: "t:item:e", name: "已完成的舊工作", line: null, detail: "", star: 0, at, rails: "", status: "done", state: "done", progress: { done: 1, total: 1 } },
    { key: "t:item:e0", name: "舊檢查", line: null, detail: "", star: 0, at, rails: "├─ ", status: "done", state: "done" },
    { key: "t:item:e1", name: "不做了的提醒", line: null, detail: "已取消", star: 0, at, rails: "╰─ ", status: "cancelled", state: "done" }];
  const leaf = (id, title, status = "queued") => ({ id, title, status, tone: status, stars: 0, progress: null, at: null, blockers: [], children: [] });
  const todos = groups.map(([title, items], g) => ({ ...leaf(`g${g}`, title), progress: { done: 0, total: items.length }, at,
    children: [...items.map((name, i) => leaf(`g${g}i${i}`, name)), ...(g === 2 ? [leaf("g2x", "已取消的提醒", "cancelled")] : [])] }));
  todos.push({ ...leaf("e", "已完成的舊工作", "done"), progress: { done: 1, total: 1 }, at, children: [leaf("e0", "舊檢查", "done"), leaf("e1", "不做了的提醒", "cancelled")] });
  return {
    taskBoard: {
      key: "ui-board", name: "acme-storefront│魔改版收尾與最終 retro", current: "總指揮", now, workers: 0, unacked: 0, orphanReports: [], pending: [], problems: [], notice: "",
      sections: [{ key: "idle", symbol: "◦", label: "待辦", stars: 0, cards }, { key: "done", symbol: "✓", label: "已完成", stars: 0, cards: done }],
      todos,
    },
    ...(commander ? { commander: { pin: false, pingUntil: "15:01", pingBlocked: null, handoffBlocked: "這輪結束後可操作", handoff: null, lastAction: null } } : {}),
  };
}

// The approved demo's sample task, built as a canonical task state and run through the real view model, so a capture of the panel
// can be set beside the demo's own rendering: same name, groups, items, sessions, runs, question, timeline and clock (2026-10-07 16:35).
// Tomorrow's titles and statuses live here, not in the tests, so one place says what the demo showed.
export function demoBoard({ commander = true, empty = false } = {}) {
  const at = (hour, minute) => new Date(2026, 9, 7, hour, minute).getTime();
  const now = at(16, 35);
  const iso = (ms) => new Date(ms).toISOString();
  const ago = (minutes) => iso(now - minutes * 60_000);
  const items = [];
  const attempt = (id) => `attempt-${id}`;
  const item = (id, title, status, extra = {}) => items.push({ id, title, status, kind: extra.parentId ? "leaf" : "group", order: items.length, nextAction: "依完成條件執行", blockedBy: [], attemptId: attempt(id), specRevision: 1, ...extra });
  item("m0", "M0 格式與驗證器", "done");
  item("tidy", "Herdr tidy", "done", { parentId: "m0" });
  item("keymap", "Herdr keymap", "done", { parentId: "m0" });
  item("panel", "fork panel v2", "waiting");
  item("panel-a", "面板配色", "done", { parentId: "panel" });
  item("panel-b", "外觀整併", "done", { parentId: "panel" });
  item("ghostty", "Ghostty 實機檢查", "waiting", { parentId: "panel" });
  item("m1", "task-state M1", "doing", { nextAction: "完成傳播 · ETA 20 分" });
  item("store", "store 交易", "done", { parentId: "m1" });
  item("propagate", "完成傳播", "doing", { parentId: "m1" });
  item("smoke", "整合檢查", "queued", { parentId: "m1", blockedBy: ["propagate"] });
  item("m2", "M2 在途與交接", "queued", { nextAction: "M1 驗收後" });
  item("claim", "單次交接 claim", "queued", { parentId: "m2", blockedBy: ["runner"] });
  item("runner", "durable runner", "queued", { parentId: "m2", blockedBy: ["smoke"] });
  item("writeback", "交接回寫", "queued", { parentId: "m2" });
  item("herdr", "Herdr 收線", "queued", { parentId: "m2" });
  item("regression", "回歸測試", "queued", { parentId: "m2" });
  item("retro", "retro · 10-08", "parked");
  item("review-retro", "工作流複盤", "parked", { parentId: "retro" });
  items.forEach((entry, index) => { entry.order = index; });
  const report = (id, itemId, extra) => ({ id, itemId, attemptId: attempt(itemId), specRevision: 1, outcome: "success", evidence: [], ack: true, acceptance: { status: "accepted" }, unmetCriteria: [], ...extra });
  const reports = [
    report("r-tidy", "tidy"), report("r-keymap", "keymap"),
    report("r-store", "store", { ack: false, acceptance: { status: "pending" } }),
    report("r-ghostty", "ghostty", { ack: true, acceptance: { status: "pending" } }),
  ];
  const run = (id, itemId, label, status, startedMinutes, extra = {}) => ({ id, itemId, label, launchLabel: label, status, attemptId: attempt(itemId), specRevision: 1, executor: { host: "local", id: "Codex" }, mode: "independent", startedAt: ago(startedMinutes), endedAt: null, resultRef: null, ...extra });
  const runs = [
    run("r-M1-03", "propagate", "結果提交（D3）", "running", 8),
    run("r-M1-02", "smoke", "整合 smoke（D2）", "interrupted", 12, { nextAction: "host 中斷 · 待續跑" }),
    run("r-M2-04", "claim", "claim 核對（D4）", "queued", 0, { nextAction: "待啟動", startedAt: undefined }),
  ];
  const event = (id, minutes, command, resultId) => ({ id, revision: 1, occurredAt: typeof minutes === "number" ? ago(minutes) : iso(at(...minutes)), command, result: { id: resultId }, entity: { type: "task", id: "demo" } });
  const events = [
    event("e1", [13, 10], "report accept", "r-tidy"),
    event("e2", [13, 25], "report submit", "r-store"),
    event("e3", [13, 30], "run start", "r-M1-03"),
    event("e4", [13, 35], "report submit", "r-ghostty"),
    event("e5", [15, 22], "report accept", "r-keymap"),
    event("e6", 12, "item update", "review-retro"),
    event("e7", 3, "item update", "ghostty"),
    event("e8", 3, "item update", "propagate"),
  ];
  const questions = [];
  const state = { taskId: "demo", revision: 8, title: "acme-storefront｜魔改版收尾", createdAt: iso(at(9, 0)), items, reports, events, questions, decisions: [], authorizations: [], lines: [], runs, claims: [] };
  const session = (paneKey, branch, kind, raw, minutes) => ({ handle: paneKey, paneKey, cwd: `/work/${paneKey}`, branch, status: { kind, raw }, agent: { sessionId: `s-${paneKey}`, stateStartedAt: now - minutes * 60_000 } });
  const sessions = [session("panel", "fork panel v2", "waiting", "", 3), session("install", "Ghostty 安裝版更新", "permission", "", 6), session("reviewer", "reviewer（S3）", "idle", "D3 未回", 3), session("observer", "observer（S5）", "unknown", "狀態讀不到", 5)];
  const folder = { dir: "/demo", name: state.title, lines: [], view: forkTaskStateView(state), state, problems: [] };
  const model = taskBoardModel({ folder, sessions, self: { handle: "console" }, now });
  const board = { ...model, freshness: { observedAt: now, observedAgoMs: 0, boardEditedAt: null, boardAgoMs: null, unacked: model.unacked, stale: false } };
  if (empty) board.buckets = { attention: [], lines: [], sessions: [], runs: [] };
  return {
    taskBoard: board,
    ...(commander ? { commander: { pin: false, pingUntil: "16:50", pingBlocked: null, handoffBlocked: null, handoff: null, lastAction: null } } : {}),
  };
}

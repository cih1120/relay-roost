import "./fixtures/isolate-env.mjs";
import base from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { focusFixture, terminalFixture, demoBoard, POLL_MS } from "./fixtures/worktree-console/focus-terminal.mjs";

// Locally a missing tmux skips these with the reason; on CI it fails, so they are never skipped unnoticed.
const noTmux = spawnSync("tmux", ["-V"]).status !== 0;
if (noTmux && process.env.CI) {
  base("真實終端：CI 必須安裝 tmux", () => assert.fail("CI 上找不到 tmux：真實終端測試不能被略過，請在 workflow 安裝 tmux"));
}
const skip = noTmux && !process.env.CI ? "本機沒有 tmux，略過真實終端測試" : false;
const test = (name, options, fn) => base(name, { ...options, skip: noTmux ? skip || "CI 缺 tmux，見上方失敗" : false }, fn);

const tabs = [["q", "待回覆"], ["w", "全部"], ["e", "封存"], ["r", "閒置"]];

// Read the real terminal's cells, not the mount kit's unpainted element tree.
function panel(frame) {
  const lines = frame.split("\n");
  const tabIndex = lines.findIndex(line => line.includes("q:"));
  assert.ok(tabIndex >= 0, frame);
  // Crop after the dock divider; never simulate wrapping or clipping.
  return lines.slice(0, 43).map(line => {
    const divider = line.indexOf("│", 40);
    return divider < 0 ? "" : line.slice(divider + 1).trimEnd();
  });
}

for (const [cols, counts] of [[39, [6, 12, 0, 0]], [39, [12, 24, 10, 11]], [46, [6, 12, 0, 0]], [46, [12, 24, 1, 1]]]) {
  test(`真實終端：${cols} 欄、${counts.join("／")}，四個所選分頁完整且不覆畫標頭`, { timeout: 30_000 }, async () => {
    const terminal = await terminalFixture({ counts, columns: cols + 71 });
    try {
      await terminal.open();
      for (const [index, [key, label]] of tabs.entries()) {
        const expectedContent = frame => {
          const content = panel(frame).join("\n");
          if (!counts[index]) return content.includes("目前沒有符合條件的 session");
          return content.includes(`${["reply", "reply", "archive", "idle"][index]}0`)
            && (index !== 1 || content.includes("── fixture"));
        };
        const frame = await terminal.press(key, expectedContent);
        const lines = panel(frame);
        const row = lines.findIndex(line => line.startsWith("q:"));
        assert.ok(lines[row].includes(`${key}: ${label} ${counts[index]}`), lines.join("\n"));
        for (const [hotkey] of tabs) assert.ok(lines[row].includes(`${hotkey}:`), lines[row]);
        assert.match(lines[row + 1], /^[─━]+$/, "分頁只有一行，下一行必須是底線");
        assert.equal([...lines[row + 1]].length, cols, "確認面板的實際欄寬");
        const segmentStart = lines[row].indexOf(`${key}:`);
        const segment = lines[row].slice(segmentStart).split(/  (?=[qwer]:)/)[0];
        const cellWidth = text => [...text].reduce((sum, char) => sum + (/[^\x00-\x7f]/.test(char) ? 2 : 1), 0);
        const start = cellWidth(lines[row].slice(0, segmentStart));
        const end = start + cellWidth(segment);
        assert.equal(lines[row + 1], `${"─".repeat(start)}${"━".repeat(end - start)}${"─".repeat(cols - end)}`, `${key} 的粗底線必須只在所選分頁下方`);
        assert.ok(expectedContent(frame), "所選分頁內容必須完成繪製");
        if (cols === 46) {
          assert.equal(lines[row], `q: 待回覆 ${counts[0]}  w: 全部 ${counts[1]}  e: 封存 ${counts[2]}  r: 閒置 ${counts[3]}`);
        }
        if (counts[index]) {
          const prefix = ["reply", "reply", "archive", "idle"][index];
          const header = lines.find(line => line.includes(`${prefix}0`) && /[║│]/.test(line));
          assert.ok(header, lines.join("\n"));
          assert.match(header, new RegExp(`${index === 3 ? '閒置    ' : '已回覆  '}${prefix}0${index === 2 ? '  取消封存' : ''}(?: +(?:規劃中|實作中|已推送))? +[║│]$`), "首卡標頭右側沒有覆畫的數字");
        } else {
          assert.ok(lines.some(line => line.includes("目前沒有符合條件的 session")), lines.join("\n"));
        }
      }
    } finally {
      await terminal.close();
    }
  });
}

// Foreground in effect for each printed character of one captured line ("default" when reset).
function foregrounds(line) {
  const out = [];
  let fg = "default";
  for (let i = 0; i < line.length;) {
    const m = /^\x1b\[([0-9;:]*)m/.exec(line.slice(i));
    if (m) {
      const p = m[1].split(/[;:]/);
      for (let j = 0; j < p.length; j++) {
        const n = Number(p[j] || 0);
        if (n === 0 || n === 39) fg = "default";
        else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) fg = String(n);
        else if (n === 38) { fg = p[j + 1] === "5" ? `5;${p[j + 2]}` : `2;${p.slice(j + 2, j + 5).join(";")}`; j += p[j + 1] === "5" ? 2 : 4; }
        else if (n === 48) j += p[j + 1] === "5" ? 2 : 4;
      }
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i));
    out.push({ ch, fg });
    i += ch.length;
  }
  return out;
}
const fgOf = (line, text) => {
  const cells = foregrounds(line);
  const at = cells.map(c => c.ch).join("").indexOf(text);
  return at < 0 ? undefined : cells.slice(at, at + [...text].length).map(c => c.fg);
};

test("真實終端：neutral 摘要開頭的數字用預設前景色、其餘灰色；字中數字不拆", { timeout: 30_000 }, async () => {
  const terminal = await terminalFixture({ counts: [2, 2, 0, 0], summaries: ["1 未核對", "面板 v2 改版"], columns: 151 });
  try {
    await terminal.open();
    const frame = await terminal.waitFor(f => f.includes("未核對") && f.includes("面板 v2 改版"), "等待摘要");
    assert.ok(frame);
    const lines = terminal.tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0").split("\n");
    const counted = lines.find(line => line.includes("未核對"));
    const [lead] = fgOf(counted, "1 未核對") ?? [];
    const rest = fgOf(counted, "未核對");
    assert.equal(lead, "default", `開頭數字應是預設前景色：${JSON.stringify(counted)}`);
    assert.ok(rest.every(fg => fg !== "default"), "標籤應是灰色");
    const word = lines.find(line => line.includes("面板 v2 改版"));
    assert.equal(new Set(fgOf(word, "面板 v2 改版")).size, 1, "字中數字維持同色");
  } finally {
    await terminal.close();
  }
});

test("真實終端：精緻版與經典版切分頁、重按同一分頁與上下移動後，選中卡逐步正確，焦點反白只在選中的卡名上", { timeout: 180_000 }, async () => {
  for (const appearance of ["refined", "classic"]) {
    const terminal = await terminalFixture({ counts: [4, 6, 0, 0], columns: 151, appearance });
    const width = text => [...text].reduce((sum, char) => sum + (/[^\x00-\x7f]/.test(char) ? 2 : 1), 0);
    const plain = text => text.replace(/\x1b\[[0-9;]*m/g, "");
    // The shown tab (the label over the ━ underline), the framed card's name and every inverse run in the panel.
    const read = () => {
      // The panel's part of each row: after its dock divider; the prompt's own cursor block sits left of it.
      const parts = terminal.tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0").split("\n").map(line => line.indexOf("│", 40) < 0 ? "" : line.slice(line.indexOf("│", 40) + 1));
      const text = parts.map(plain);
      const row = text.findIndex(line => line.startsWith("q:"));
      // Classic has no underline: the shown tab's label keeps the default foreground, the others are grey.
      if (appearance === "classic") {
        const cells = foregrounds(parts[row] ?? "");
        const line = cells.map(c => c.ch).join("");
        const shown = [...line.matchAll(/[qwer]: (\S+)/g)].find(m => cells[m.index + 3]?.fg === "default")?.[1];
        const selected = text.find(line => line.startsWith("║") && /\b(reply|work)\d\b/.test(line))?.match(/\b(reply|work)\d\b/)[0];
        const inverse = parts.flatMap((part, i) => [...part.matchAll(/\x1b\[7m(.*?)\x1b\[(?:0|27)m/g)].map(m => ({ framed: text[i].startsWith("║"), label: plain(m[1]).trim() }))).filter(run => run.label);
        return { tab: shown, selected, inverse };
      }
      const under = text[row + 1] ?? "";
      // The underline row is only ─ and ━, one column each.
      const mark = under.indexOf("━");
      let start = 0;
      const tab = (text[row] ?? "").trimEnd().split(/  (?=[qwer]:)/).find(segment => {
        const hit = mark >= start && mark < start + width(segment);
        start += width(segment) + 2;
        return hit;
      })?.replace(/^[qwer]: (\S+).*$/, "$1");
      const selected = text.find(line => line.startsWith("║") && /\b(reply|work)\d\b/.test(line))?.match(/\b(reply|work)\d\b/)[0];
      const inverse = parts.flatMap((part, i) => [...part.matchAll(/\x1b\[7m(.*?)\x1b\[(?:0|27)m/g)].map(m => ({ framed: text[i].startsWith("║"), label: plain(m[1]).trim() }))).filter(run => run.label);
      return { tab, selected, inverse };
    };
    const settled = (state, tab, card) => state.tab === tab && state.selected === card && state.inverse.length > 0 && state.inverse.every(run => run.framed && run.label === card);
    try {
      await terminal.open();
      const steps = [
        ["w", "全部", "reply0"], ["Down", "全部", "reply1"],
        ["q", "待回覆", "reply0"], ["Down", "待回覆", "reply1"],
        ["w", "全部", "reply0"], ["Down", "全部", "reply1"],
        // Pressing the shown tab's key again puts the selection back on its first card; the next ↓ still moves one card.
        ["w", "全部", "reply0"], ["Down", "全部", "reply1"], ["Down", "全部", "reply2"],
        // `0` reopens the panel on 待回覆 with the band's question selected, wherever the ring was before.
        ["0", "待回覆", "reply0"], ["Down", "待回覆", "reply1"],
        ["q", "待回覆", "reply0"], ["Down", "待回覆", "reply1"],
      ];
      for (const [i, [key, tab, card]] of steps.entries()) {
        terminal.tmux("send-keys", "-t", "fixture:0.0", key);
        const deadline = Date.now() + 5_000;
        let state = read();
        while (Date.now() < deadline && !settled(state, tab, card)) {
          await new Promise(resolve => setTimeout(resolve, 100));
          state = read();
        }
        assert.ok(settled(state, tab, card), `${appearance} 第 ${i + 1} 步 ${key} 後應在「${tab}」選中 ${card}，焦點反白在它的名字上：${JSON.stringify(state)}`);
        // Re-read once the delayed re-focus has had its frames: the ring must not drift off the selected card.
        await new Promise(resolve => setTimeout(resolve, 600));
        state = read();
        assert.ok(settled(state, tab, card), `${appearance} 第 ${i + 1} 步 ${key} 之後焦點漂移：${JSON.stringify(state)}`);
      }
    } finally {
      await terminal.close();
    }
  }
});

// The fork look's selected card (the barred row) and every inverse run in the panel.
function sessionSelection(terminal) {
  const plain = text => text.replace(/\x1b\[[0-9;:]*m/g, "");
  const parts = terminal.tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0").split("\n").map(line => line.indexOf("│", 40) < 0 ? "" : line.slice(line.indexOf("│", 40) + 1));
  const selected = parts.map(plain).filter(line => line.startsWith("▌")).map(line => line.match(/\b(reply|work)\d\b/)?.[0]);
  const inverse = parts.flatMap(part => [...part.matchAll(/\x1b\[7m(.*?)\x1b\[(?:0|27)m/g)].map(match => plain(match[1]).trim())).filter(Boolean);
  return { selected, inverse };
}

// Sends the key, if any, then waits until only `card` is selected and the focus sits on its name, and stays there.
async function sessionStep(terminal, key, card) {
  const settled = state => state.selected.length === 1 && state.selected[0] === card && state.inverse.length > 0 && state.inverse.every(label => label === card);
  if (key) terminal.tmux("send-keys", "-t", "fixture:0.0", key);
  const deadline = Date.now() + 5_000;
  let state = sessionSelection(terminal);
  while (Date.now() < deadline && !settled(state)) {
    await new Promise(resolve => setTimeout(resolve, 100));
    state = sessionSelection(terminal);
  }
  assert.ok(settled(state), `${key ?? "輪詢"} 後應選中 ${card}，焦點反白在它的名字上：${JSON.stringify(state)}`);
  await new Promise(resolve => setTimeout(resolve, 600));
  state = sessionSelection(terminal);
  assert.ok(settled(state), `${key ?? "輪詢"} 之後焦點漂移：${JSON.stringify(state)}`);
}

// In the fork look the selected card carries its 查看問題 button right after its name: every move reshapes the ring
// under the index the engine keeps.
test("真實終端：魔改版外觀的 session 分頁，切分頁與上下移動後選中卡逐步正確，焦點反白只在選中的卡名上", { timeout: 60_000 }, async () => {
  const terminal = await terminalFixture({ counts: [4, 6, 0, 0], columns: 151, appearance: "roost" });
  try {
    await terminal.open();
    for (const [key, card] of [["w", "reply0"], ["Down", "reply1"], ["Down", "reply2"], ["Up", "reply1"], ["Up", "reply0"], ["q", "reply0"], ["Down", "reply1"], ["Up", "reply0"]])
      await sessionStep(terminal, key, card);
  } finally {
    await terminal.close();
  }
});

// A poll that takes a row away shifts every button after it, while the engine keeps the place it had.
for (const dense of [false, true]) {
  test(`真實終端：魔改版外觀${dense ? "密集模式" : ""}的 session 分頁，輪詢拿掉前一張卡或選中的卡後焦點在選中的卡名，下一個 ↓ 只移一張`, { timeout: 120_000 }, async () => {
    const terminal = await terminalFixture({ counts: [4, 6, 0, 0], columns: 151, appearance: "roost" });
    try {
      await terminal.open();
      await sessionStep(terminal, "w", "reply0");
      if (dense) await sessionStep(terminal, "d", "reply0");
      await sessionStep(terminal, "Down", "reply1");
      await sessionStep(terminal, "Down", "reply2");
      const focus = focusFixture([4, 6, 0, 0]);
      terminal.serve({ ...focus, queue: focus.queue.filter(item => item.key !== "reply1@1"), sessions: focus.sessions.filter(session => session.tag !== "reply1") });
      await terminal.waitFor(frame => !frame.includes("reply1"), "等待輪詢拿掉 reply1", POLL_MS + 5_000);
      await sessionStep(terminal, null, "reply2");
      await sessionStep(terminal, "Down", "reply3");
      // Taking the selected card itself away hands the selection, and the focus with it, to the first card.
      const gone = ["reply1", "reply3"];
      terminal.serve({ ...focus, queue: focus.queue.filter(item => !gone.includes(item.key.replace(/@1$/, ""))), sessions: focus.sessions.filter(session => !gone.includes(session.tag)) });
      await terminal.waitFor(frame => !frame.includes("reply3"), "等待輪詢拿掉 reply3", POLL_MS + 5_000);
      await sessionStep(terminal, null, "reply0");
      await sessionStep(terminal, "Down", "reply2");
    } finally {
      await terminal.close();
    }
  });
}

test("真實終端：config.json 只設主題時仍是魔改版外觀", { timeout: 30_000 }, async () => {
  const terminal = await terminalFixture({ counts: [2, 2, 0, 0], columns: 151, config: { theme: "dracula" } });
  try {
    // `open` waits for the fork look's barred selected row holding the focus.
    await terminal.open();
    const lines = terminal.capture().split("\n").map(line => line.indexOf("│", 40) < 0 ? "" : line.slice(line.indexOf("│", 40) + 1));
    assert.ok(lines.some(line => line.startsWith("▌") && line.includes("reply0")), lines.join("\n"));
    assert.ok(lines.some(line => line.includes("d: 密集  l: 圖例")), lines.join("\n"));
    assert.ok(!lines.some(line => /^[║╔]/.test(line)), lines.join("\n"));
  } finally {
    await terminal.close();
  }
});

function taskFixture(ids = [0, 1, 2]) {
  const leaf = i => ({ id: `leaf${i}`, title: `待辦${i}`, status: "queued", tone: "queued", stars: 0, progress: null, at: null, blockers: [], children: [] });
  const groups = ids.map(i => ({
    ...leaf(i), id: `group${i}`, title: `group${i}`, progress: { done: 0, total: 1 }, children: [leaf(i)],
  }));
  return {
    key: "terminal-task", name: "終端選取驗收", current: "總指揮", now: 1000, workers: 0, unacked: 0, orphanReports: [],
    pending: ["決定第一項", "決定第二項", "決定第三項"], problems: [], notice: "",
    sections: [{ key: "idle", symbol: "◦", label: "待辦", stars: 0, cards: groups.map(group => ({
      key: group.id, name: group.title, line: null, detail: "", star: 0, at: null, state: "idle", status: "queued",
    })) }],
    todos: groups, timeline: [], timelineRows: [],
    buckets: { attention: [], runs: groups.map(group => ({ key: group.id, name: group.title, state: "queued", detail: "", at: null })) },
  };
}

// Inspect the actual visible pane. The selected row is the one with the SEL background; its label is drawn as Text beside a zero-width Button,
// so the host's inverse focus run (still reported here, to catch one on any other row) no longer marks it.
function taskSelection(terminal) {
  const parts = terminal.tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0").split("\n").flatMap(line => {
    const at = line.indexOf("│", 40);
    return at < 0 ? [] : [line.slice(at + 1)];
  });
  const plain = text => text.replace(/\x1b\[[0-9;:]*m/g, "");
  const text = parts.map(plain);
  const tab = text.find(line => line.includes("│ ⋄ 工作線 ⋄ │")) ? "task"
    : text.find(line => line.includes("│ ⋄ 待辦")) ? "todo" : null;
  const selected = parts.find(line => /48;2;68;71;90/.test(line) && /group\d+/.test(plain(line)))?.match(/group\d+/)?.[0];
  const inverse = parts.filter(part => [...part.matchAll(/\x1b\[7m(.*?)\x1b\[(?:0|27)m/g)].some(match => plain(match[1]).trim())).map(part => plain(part).trim());
  return { tab, selected, inverse, screen: text.join("\n") };
}

async function taskStep(terminal, key, tab, selected) {
  if (key) terminal.tmux("send-keys", "-t", "fixture:0.0", key);
  try {
    await terminal.waitFor(() => {
      const state = taskSelection(terminal);
      return state.tab === tab && state.selected === selected;
    }, `${key} 後應在 ${tab} 選中且聚焦 ${selected}`);
  } catch (error) {
    throw new Error(`${error.message}\n${JSON.stringify(taskSelection(terminal))}\n${JSON.stringify(terminal.tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0"))}`, { cause: error });
  }
  // Re-read once the delayed re-focus has had its frames: the ring must not drift off the selected row.
  await new Promise(resolve => setTimeout(resolve, 600));
  const state = taskSelection(terminal);
  assert.equal(state.selected, selected, state.screen);
  assert.ok(state.inverse.every(label => label.includes(selected)), JSON.stringify(state));
}

test("真實終端 4a：工作線切走再按 t，第一個 ↓ 只移到下一列", { timeout: 30_000 }, async () => {
  const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
  try {
    await terminal.open();
    await taskStep(terminal, "g", "todo", "group0");
    await taskStep(terminal, "Down", "todo", "group1");
    await taskStep(terminal, "Down", "todo", "group2");
    await taskStep(terminal, "Up", "todo", "group1");
    await taskStep(terminal, "t", "task", "group0");
    await taskStep(terminal, "Down", "task", "group1");
  } finally { await terminal.close(); }
});

test("真實終端 4b：待辦選第二組後切走再按 g，第一個 ↓ 移到第三組", { timeout: 30_000 }, async () => {
  const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
  try {
    await terminal.open();
    await taskStep(terminal, "g", "todo", "group0");
    await taskStep(terminal, "Down", "todo", "group1");
    await taskStep(terminal, "t", "task", "group0");
    await taskStep(terminal, "g", "todo", "group1");
    await taskStep(terminal, "Down", "todo", "group2");
  } finally { await terminal.close(); }
});

test("真實終端 4c：約 30 列終端切 t／g 後選取列仍在實際可見區", { timeout: 30_000 }, async () => {
  const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
  try {
    await terminal.open();
    terminal.tmux("resize-window", "-t", "fixture:0", "-y", "30");
    assert.equal(terminal.tmux("display-message", "-p", "-t", "fixture:0", "#{window_height}").trim(), "30");
    await taskStep(terminal, "g", "todo", "group0");
    await taskStep(terminal, "Down", "todo", "group1");
    await taskStep(terminal, "t", "task", "group0");
    await taskStep(terminal, "Down", "task", "group1");
    await taskStep(terminal, "g", "todo", "group1");
  } finally { await terminal.close(); }
});

for (const [tab, key] of [["task", null], ["todo", "g"]]) {
  test(`真實終端：輪詢拿掉前一列或選中列後，${tab === "task" ? "工作線" : "待辦"}的焦點留在選中列，下一個 ↓ 只移一列`, { timeout: 120_000 }, async () => {
    const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
    try {
      await terminal.open();
      await taskStep(terminal, key, tab, "group0");
      await taskStep(terminal, "Down", tab, "group1");
      terminal.serve({ ...focusFixture([1, 1, 0, 0]), taskBoard: taskFixture([1, 2]) });
      await terminal.waitFor(frame => !frame.includes("group0"), "等待輪詢拿掉 group0", POLL_MS + 5_000);
      await taskStep(terminal, null, tab, "group1");
      await taskStep(terminal, "Down", tab, "group2");
      // Taking the selected row itself away hands the selection, and the focus with it, to the first row.
      terminal.serve({ ...focusFixture([1, 1, 0, 0]), taskBoard: taskFixture([1]) });
      await terminal.waitFor(frame => !frame.includes("group2"), "等待輪詢拿掉 group2", POLL_MS + 5_000);
      await taskStep(terminal, null, tab, "group1");
    } finally { await terminal.close(); }
  });
}

// Folding is the act that needs the host's focus on the row: Enter reaches only the focused element's press.
test("真實終端：host 焦點確實在選中的待辦列，Enter 只收合那一組", { timeout: 30_000 }, async () => {
  const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
  try {
    await terminal.open();
    await taskStep(terminal, "g", "todo", "group0");
    await taskStep(terminal, "Down", "todo", "group1");
    // Arrow keys move the selection by themselves; handing the keys away and back makes Enter depend on where the host focus landed.
    terminal.tmux("send-keys", "-t", "fixture:0.0", "C-x");
    await new Promise(resolve => setTimeout(resolve, 300));
    terminal.tmux("send-keys", "-t", "fixture:0.0", "Tab");
    await terminal.waitFor(() => taskSelection(terminal).selected === undefined, "提示字元拿走鍵盤後面板不應有 SEL 列");
    terminal.tmux("send-keys", "-t", "fixture:0.0", "-l", "\x1b[<0;120;28M\x1b[<0;120;28m");
    await taskStep(terminal, null, "todo", "group1");
    terminal.tmux("send-keys", "-t", "fixture:0.0", "Enter");
    await terminal.waitFor(() => {
      const { screen } = taskSelection(terminal);
      return /group1 ▸/.test(screen) && !screen.includes("待辦1");
    }, "Enter 後 group1 應收合");
    const { screen } = taskSelection(terminal);
    assert.match(screen, /group0 ▾/, screen);
    assert.match(screen, /group2 ▾/, screen);
    assert.ok(screen.includes("待辦0") && screen.includes("待辦2"), screen);
  } finally { await terminal.close(); }
});

// ctrl+x tab hands the keys to the prompt; a click on the pane's blank body gives them back, with the selection kept.
for (const [tab, key] of [["task", null], ["todo", "g"]]) {
  test(`真實終端：提示字元有鍵盤時${tab === "task" ? "工作線" : "待辦"}選中列沒有 SEL 底色，窗格拿回鍵盤後同一列的 SEL 回來`, { timeout: 60_000 }, async () => {
    const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
    try {
      await terminal.open();
      await taskStep(terminal, key, tab, "group0");
      await taskStep(terminal, "Down", tab, "group1");
      terminal.tmux("send-keys", "-t", "fixture:0.0", "C-x");
      await new Promise(resolve => setTimeout(resolve, 300));
      terminal.tmux("send-keys", "-t", "fixture:0.0", "Tab");
      await terminal.waitFor(() => {
        const state = taskSelection(terminal);
        return state.tab === tab && state.selected === undefined;
      }, "提示字元拿走鍵盤後面板不應有 SEL 列");
      const away = taskSelection(terminal);
      assert.ok(away.screen.includes("group1"), "列仍畫在面板裡");
      terminal.tmux("send-keys", "-t", "fixture:0.0", "-l", "\x1b[<0;120;28M\x1b[<0;120;28m");
      await taskStep(terminal, null, tab, "group1");
      await taskStep(terminal, "Down", tab, "group2");
    } finally { await terminal.close(); }
  });
}

test("真實終端：一次輪詢失敗不清掉綁定任務的面板，分頁與選取留著", { timeout: 120_000 }, async () => {
  const terminal = await terminalFixture({ taskBoard: taskFixture(), columns: 151 });
  try {
    await terminal.open();
    await taskStep(terminal, "g", "todo", "group0");
    await taskStep(terminal, "Down", "todo", "group1");
    // The console command printed nothing usable (e.g. it lost the task's transaction lock to a writer).
    fs.writeFileSync(path.join(fs.realpathSync(terminal.home), "focus.json"), "");
    await terminal.afterPolls();
    const failed = taskSelection(terminal);
    assert.ok(!failed.screen.includes("中控台沒有在專注模式"), failed.screen);
    terminal.serve({ ...focusFixture([1, 1, 0, 0]), taskBoard: taskFixture() });
    await terminal.afterPolls();
    await taskStep(terminal, null, "todo", "group1");
    await taskStep(terminal, "Down", "todo", "group2");
  } finally { await terminal.close(); }
});

// A poll that adds rows above the selection moves its block down the list while the pane's window keeps its offset:
// the selected card must stay the same card and stay inside the drawn list.
for (const [tab, key] of [["task", null], ["todo", "g"]]) {
  test(`真實終端：輪詢在選中列上方加列，${tab === "task" ? "工作線" : "待辦"}選取仍是同一列且留在可見區`, { timeout: 120_000 }, async () => {
    const ids = Array.from({ length: 60 }, (_, i) => i);
    const terminal = await terminalFixture({ taskBoard: taskFixture(ids), columns: 151 });
    try {
      await terminal.open();
      await taskStep(terminal, key, tab, "group0");
      // Walk down until the window has scrolled, so the selection sits on the bottom visible row.
      for (let i = 1; i <= 25; i++) await taskStep(terminal, "Down", tab, `group${i}`);
      terminal.serve({ ...focusFixture([1, 1, 0, 0]), taskBoard: taskFixture([100, 101, 102, ...ids]) });
      await terminal.afterPolls();
      const state = taskSelection(terminal);
      assert.equal(state.selected, "group25", `選取應仍是 group25 且看得見：${state.screen}`);
      assert.ok(state.inverse.every(label => label.includes("group25")), JSON.stringify(state));
      await taskStep(terminal, "Down", tab, "group26");
    } finally { await terminal.close(); }
  });
}

test("真實終端：卡片是卡片底色、選中的等你處理列 SEL 底，使用中分頁粗體，窗外有內容時 ↑／↓ N 落在分頁線右端與下方留白行", { timeout: 90_000 }, async () => {
  const { taskBoard, commander } = demoBoard();
  // The demo has three runs; more queued ones make the window too short for all of them.
  taskBoard.buckets.runs.push(...Array.from({ length: 12 }, (_, i) => ({ key: `run:extra${i}`, name: `補跑${i}`, state: "queued", detail: "待啟動", at: null })));
  const terminal = await terminalFixture({ taskBoard, commander, columns: 117, motion: false });
  try {
    await terminal.open();
    terminal.tmux("resize-window", "-t", "fixture:0", "-y", "32");
    await new Promise(resolve => setTimeout(resolve, 1200));
    const raw = () => terminal.tmux("capture-pane", "-p", "-e", "-t", "fixture:0.0").split("\n").flatMap(line => {
      const at = line.indexOf("\x1b[38;2;177;185;249m\x1b[48;2;38;38;38m│");
      return at < 0 ? [] : [line.slice(at)];
    });
    const plain = lines => lines.map(line => line.replace(/\x1b\[[0-9;:]*m/g, ""));
    let lines = raw();
    const first = lines.find((line, i) => plain(lines)[i].includes("外派中 完成傳播"));
    const second = lines.find((line, i) => plain(lines)[i].includes("整合檢查"));
    // The first 等你處理 row is the fresh selection, so every dispatch card keeps the card background.
    const pending = lines.find((line, i) => plain(lines)[i].includes("要看一眼｜Ghostty 安裝版更新"));
    assert.ok(pending && pending.includes("48;2;68;71;90"), JSON.stringify(pending));
    assert.ok(first && first.includes("48;2;47;50;64") && !first.includes("48;2;68;71;90"), JSON.stringify(first));
    assert.ok(second && second.includes("48;2;47;50;64") && !second.includes("48;2;68;71;90"), JSON.stringify(second));
    const tab = lines.find((line, i) => plain(lines)[i].includes("│ ⋄ 工作線 ⋄ │"));
    assert.match(tab, /\x1b\[1m(?:\x1b\[[0-9;]*m)*工作線/, JSON.stringify(tab));
    assert.match(plain(lines).join("\n"), /↓ \d+\n│本視窗/);
    assert.ok(!/↑ \d+/.test(plain(lines).join("\n")));
    for (let i = 0; i < 9; i++) {
      terminal.tmux("send-keys", "-t", "fixture:0.0", "Down");
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    await terminal.waitFor(frame => /─ ↑ \d+/.test(frame) || /↑ \d+/.test(frame), "等待分頁線右端的 ↑ N");
    lines = plain(raw());
    assert.match(lines.find(line => /^│─┘/.test(line)), /↑ \d+$/);
  } finally { await terminal.close(); }
});

test("真實終端：魔改版專注帶的佇列數字熱鍵藏在高度 0 的按鈕上，按 2 仍選第二題，8 也照常", { timeout: 60_000 }, async () => {
  const terminal = await terminalFixture({ counts: [4, 2, 0, 0], columns: 151, config: { theme: "dracula" }, motion: false });
  try {
    await terminal.waitFor(frame => frame.includes("開面板 0"), "等待專注帶");
    await new Promise(resolve => setTimeout(resolve, 1_000));
    const band = terminal.capture();
    assert.ok(!/其他[^\n]*[1-7]/.test(band.split("\n").find(line => line.includes("其他")) ?? ""), "佇列晶片不畫數字");
    for (const [key, call] of [["2", "focus-pick reply2@1"], ["8", "focus-later"]]) {
      terminal.tmux("send-keys", "-t", "fixture:0.0", key);
      await terminal.waitFor(() => terminal.calls().includes(call), `按 ${key} 後應呼叫 ${call}：${JSON.stringify(terminal.calls())}`, 5_000);
    }
  } finally {
    await terminal.close();
  }
});

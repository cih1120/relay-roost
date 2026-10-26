import "./fixtures/isolate-env.mjs";
import base from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { terminalFixture, demoBoard } from "./fixtures/worktree-console/focus-terminal.mjs";

// What the panel draws, read from the real terminal's cells (SGR bold, inverse, 24-bit foreground and background) under each theme.
// The hex values are the preview's fork palette, written out here on purpose: a typo in the palette module must fail this test.
const noTmux = spawnSync("tmux", ["-V"]).status !== 0;
if (noTmux && process.env.CI) base("面板樣式：CI 必須安裝 tmux", () => assert.fail("CI 上找不到 tmux：真實終端測試不能被略過"));
const test = (name, options, fn) => base(name, { ...options, skip: noTmux ? "本機沒有 tmux，略過真實終端測試" : false }, fn);

const PALETTES = {
  dracula: { sel: "#44475a", text1: "#f8f8f2", text2: "#c3c8de", text3: "#9aa1c2", busy: "#50fa7b", waiting: "#ff79c6", blocked: "#ffb86c", error: "#ff7b7b", trunk: "#565a78", star: "#f1fa8c", card: "#2f3240", railWaiting: "#a9598c" },
  gruvbox: { sel: "#504945", text1: "#ebdbb2", text2: "#d5c4a1", text3: "#bdae93", busy: "#b8bb26", waiting: "#d3869b", blocked: "#fe8019", error: "#fb4934", trunk: "#665c54", star: "#fabd2f", card: "#2e2d2c", railWaiting: "#946370" },
};
// The window width at which the dock is exactly the panel width asked for (measured by the capture script's size probe).
const WINDOW = { 80: 182, 46: 117 };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hex = rgb => `#${rgb.split(";").map(n => Number(n).toString(16).padStart(2, "0")).join("")}`;
const wide = ch => /[⺀-꓏가-힯豈-﫿！-｠]/.test(ch);

function cellsOf(line) {
  const out = [];
  let bg = null, fg = null, bold = false, inverse = false;
  for (let i = 0; i < line.length;) {
    const m = /^\x1b\[([0-9;:]*)m/.exec(line.slice(i));
    if (m) {
      const p = m[1].split(/[;:]/).map(Number);
      for (let j = 0; j < p.length; j++) {
        const n = p[j] || 0;
        if (n === 0) { bg = null; fg = null; bold = false; inverse = false; }
        else if (n === 1) bold = true; else if (n === 22) bold = false; else if (n === 7) inverse = true; else if (n === 27) inverse = false;
        else if (n === 39) fg = null; else if (n === 49) bg = null;
        else if (n === 48 && p[j + 1] === 2) { bg = hex(p.slice(j + 2, j + 5).join(";")); j += 4; }
        else if (n === 38 && p[j + 1] === 2) { fg = hex(p.slice(j + 2, j + 5).join(";")); j += 4; }
      }
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i));
    i += ch.length;
    out.push({ ch, fg, bg, bold, inverse });
  }
  return out;
}
// The panel is what follows the dock divider on each row.
const panelRows = frame => frame.split("\n").map(line => {
  const cells = cellsOf(line);
  const divider = cells.findIndex(c => c.ch === "│" && c.bg === "#262626" && c.fg === "#b1b9f9");
  return divider < 0 ? [] : cells.slice(divider + 1);
});
const textOf = cells => cells.map(c => c.ch).join("");
// Terminal cells: a CJK character takes two.
const widthOf = cells => cells.reduce((n, c) => n + (/[\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff01-\uff60]/.test(c.ch) ? 2 : 1), 0);
const rowWith = (rows, text) => {
  const row = rows.find(cells => textOf(cells).includes(text));
  assert.ok(row, `沒有找到「${text}」\n${rows.map(textOf).join("\n")}`);
  return row;
};
const part = (row, text) => {
  const at = textOf(row).indexOf(text);
  assert.ok(at >= 0, `列內沒有「${text}」：${textOf(row)}`);
  return row.slice(at, at + [...text].length);
};
const allStyled = (cells, want, label) => {
  for (const c of cells) {
    if (c.ch === " " && !("bg" in want)) continue;
    for (const [key, value] of Object.entries(want)) assert.equal(c[key], value, `${label}：「${c.ch}」的 ${key} 是 ${c[key]}，應為 ${value}\n${textOf(cells)}`);
  }
};
const barsOf = rows => rows.flatMap(cells => {
  const at = textOf(cells).search(/[⣿⠶⠒·]{20}/);
  return at < 0 ? [] : [cells.slice(at, at + 20)];
});

function board() {
  const model = demoBoard();
  const { buckets, todos } = model.taskBoard;
  // Progress on states the demo has none for: a queued line, a waiting and an unknown session, an interrupted run, a queued todo group.
  buckets.lines[1].progress = { done: 2, total: 6 };
  Object.assign(buckets.sessions[0], { state: "decision", progress: { done: 1, total: 4 } });
  Object.assign(buckets.sessions[1], { state: "unknown", progress: { done: 1, total: 4 } });
  buckets.runs[1].progress = { done: 1, total: 4 };
  todos.find(node => node.id === "m2").progress = { done: 2, total: 5 };
  todos.find(node => node.id === "m1").children.find(node => node.id === "store").stars = 2;
  return model;
}

async function withPanel(theme, cols, body) {
  const data = board();
  const socket = `wtc-style-${process.pid}-${theme}-${cols}`;
  let terminal;
  const timer = setTimeout(() => { spawnSync("tmux", ["-L", socket, "kill-server"]); }, 100_000);
  try {
    terminal = await terminalFixture({ taskBoard: data.taskBoard, commander: data.commander, columns: WINDOW[cols], socket, config: { appearance: "roost", theme, motion: false }, motion: false });
    await terminal.open();
    const snapshot = async (ready = () => true) => {
      for (let i = 0; i < 60; i++) {
        const rows = panelRows(terminal.tmux("capture-pane", "-p", "-e", "-N", "-t", "fixture:0.0"));
        if (rows.some(cells => textOf(cells).includes("t 工作線")) && ready(rows)) return rows;
        await delay(100);
      }
      throw new Error(`面板沒有畫出預期內容\n${panelRows(terminal.tmux("capture-pane", "-p", "-e", "-N", "-t", "fixture:0.0")).map(textOf).join("\n")}`);
    };
    const press = async (...keys) => { for (const key of keys) { terminal.tmux("send-keys", "-t", "fixture:0.0", key); await delay(500); } };
    await body({ snapshot, press });
  } finally {
    clearTimeout(timer);
    // A launch that failed halfway may have started the server without handing back a fixture.
    if (terminal) await terminal.close();
    else spawnSync("tmux", ["-L", socket, "kill-server"]);
  }
}

for (const [theme, P] of Object.entries(PALETTES)) {
  test(`面板樣式（${theme}，80 欄）：工作線進度條、計數與選取列`, { timeout: 120_000 }, async () => {
    await withPanel(theme, 80, async ({ snapshot }) => {
      const rows = await snapshot(r => barsOf(r).length >= 6);
      const bars = barsOf(rows);
      assert.equal(bars.length, 6, "六張卡片有進度條：工作中、排隊中、待回答、未確認、外派中、中斷");
      assert.ok(bars.every(bar => widthOf(bar) === 20), "每條進度條正好 20 欄");
      const [working, queued, decision, unknown, running, interrupted] = bars;
      const colors = bar => bar.map(c => `${c.ch}${c.fg}`).join(" ");
      // 工作中 1/3: 7 filled, one ⠶, one ⠒ in the state colour, eleven dots in the dim colour.
      assert.equal(textOf(working), `${"⣿".repeat(7)}⠶⠒${"·".repeat(11)}`, colors(working));
      allStyled(working.slice(0, 9), { fg: P.busy, inverse: false }, "工作中的填色格");
      allStyled(working.slice(9), { fg: P.text3 }, "工作中的空格");
      // A queued bar draws no filled cell however many items are done.
      assert.equal(textOf(queued), "·".repeat(20), "排隊中有完成數也不填色");
      allStyled(queued, { fg: P.text3 }, "排隊中的空格");
      assert.equal(textOf(decision).slice(0, 5), "⣿⣿⣿⣿⣿");
      allStyled(decision.slice(0, 7), { fg: P.waiting }, "待回答的填色格");
      allStyled(decision.slice(7), { fg: P.text3 }, "待回答的空格");
      assert.equal(textOf(unknown), "·".repeat(20), "未確認不填色");
      allStyled(unknown, { fg: P.blocked }, "未確認的點");
      allStyled(running.filter(c => c.ch !== "·"), { fg: P.busy }, "外派中的滑動窗");
      assert.equal(textOf(running), `${"·".repeat(7)}⠒⠶⣿⣿⠶⠒${"·".repeat(7)}`);
      assert.equal(textOf(interrupted).slice(0, 5), "⣿⣿⣿⣿⣿");
      allStyled(interrupted, { fg: P.error }, "中斷的填色格與點");
      // 「n/m」 is bold fg, 「項」 dim and not bold.
      const queuedRow = rows.find(cells => textOf(cells).includes("2/6 項"));
      assert.ok(queuedRow);
      allStyled(part(queuedRow, "2/6"), { fg: P.text1, bold: true }, "2/6");
      allStyled(part(queuedRow, "項"), { fg: P.text3, bold: false }, "項");
      // The chosen card has the theme's selection background all along its row, no inverse run, and the name in fg.
      const chosen = rowWith(rows, "task-state M1");
      allStyled(chosen, { bg: P.sel, inverse: false }, "選中的卡片列");
      allStyled(part(chosen, "task-state M1"), { fg: P.text1, bold: false }, "選中卡片的名稱");
      const other = rowWith(rows, "M2 在途與交接");
      assert.ok(other.every(c => c.bg !== P.sel && !c.inverse), "沒選中的卡片不用選取底色、不反相");
      allStyled(part(other, "M2 在途與交接"), { fg: P.text1, bold: false, inverse: false }, "沒選中卡片的名稱");
      // A card is as wide as the panel on both lines, and its second line carries the same background as the first.
      assert.equal(widthOf(chosen), 80);
      assert.equal(widthOf(other), 80);
      allStyled(other, { bg: P.card }, "沒選中卡片第一列");
      const chosenSecond = rows[rows.indexOf(chosen) + 1];
      assert.ok(textOf(chosenSecond).includes("完成傳播 · ETA 20 分"), textOf(chosenSecond));
      assert.equal(widthOf(chosenSecond), 80, "選中卡片第二列也滿寬");
      allStyled(chosenSecond, { bg: P.sel, inverse: false }, "選中卡片第二列");
      assert.equal(chosenSecond.at(-1).bg, P.sel);
      const otherSecond = rows[rows.indexOf(other) + 1];
      assert.ok(textOf(otherSecond).includes("M1 驗收後"), textOf(otherSecond));
      assert.equal(widthOf(otherSecond), 80, "沒選中卡片第二列也滿寬");
      allStyled(otherSecond, { bg: P.card }, "沒選中卡片第二列");
      assert.equal(otherSecond.at(-1).bg, P.card);
    });
  });

  test(`面板樣式（${theme}，80 欄）：待辦進度條、符號、選取列、還有 N 項、已完成與時間線`, { timeout: 120_000 }, async () => {
    await withPanel(theme, 80, async ({ snapshot, press }) => {
      await press("g");
      let rows = await snapshot(r => r.some(cells => textOf(cells).includes("fork panel v2 ▾")));
      const bars = barsOf(rows);
      const [waitingBar, doingBar, queuedBar, parkedBar] = bars;
      assert.equal(bars.length, 4);
      assert.equal(textOf(waitingBar).slice(0, 13), "⣿".repeat(13), "2/3 填 13 格");
      allStyled(waitingBar.slice(0, 15), { fg: P.waiting }, "待回答群組的條");
      allStyled(doingBar.slice(0, 9), { fg: P.busy }, "進行群組的條");
      assert.equal(textOf(queuedBar), "·".repeat(20), "待辦群組有完成數也不填色");
      allStyled(queuedBar, { fg: P.text3 }, "待辦群組的點");
      assert.equal(textOf(parkedBar), "·".repeat(20));
      const first = rowWith(rows, "fork panel v2 ▾");
      allStyled(first, { bg: P.sel, inverse: false }, "選中的群組列");
      assert.ok(textOf(first).startsWith("├─ ◊ fork panel v2 ▾"), `選中的群組列保有完整的 ├─ 與 ▾：${textOf(first)}`);
      allStyled(part(first, "├─"), { fg: P.waiting }, "選中的待回答群組樹狀線取狀態色");
      allStyled(part(first, "fork panel v2"), { fg: P.text1, bold: true }, "群組標題");
      allStyled(part(first, "▾"), { fg: P.text1, bold: false, inverse: false }, "▾");
      const m2 = rowWith(rows, "M2 在途與交接 ▾");
      allStyled(part(m2, "├─"), { fg: P.trunk }, "沒選中的群組樹狀線");
      allStyled(part(m2, "2/5"), { fg: P.text1, bold: true }, "群組計數");
      allStyled(part(m2, "項"), { fg: P.text3, bold: false }, "群組計數的項");
      allStyled(part(rowWith(rows, "Ghostty 實機檢查"), "╰─"), { fg: P.railWaiting }, "子項樹狀線是狀態色混底色");
      // Two unchecked reports are two stars, as the preview repeats the glyph.
      const stored = rowWith(rows, "store 交易");
      assert.ok(textOf(stored).includes("store 交易 ✶✶"), textOf(stored));
      allStyled(part(stored, "✶✶"), { fg: P.star }, "子項的星");
      const done = rowWith(rows, "已完成");
      allStyled(part(done, "已完成"), { fg: P.text2, bold: false }, "已完成");
      allStyled(part(done, "5"), { fg: P.text1, bold: true }, "已完成的數字");
      allStyled(part(done, "項 ▸"), { fg: P.text2, bold: false }, "項 ▸");
      const timeline = rowWith(rows, "時間線");
      allStyled(part(timeline, "時間線 · "), { fg: P.text2, bold: false }, "時間線 ·");
      allStyled(part(timeline, "5"), { fg: P.text1, bold: true }, "時間線的數字");
      allStyled(part(timeline, "▸"), { fg: P.text1, bold: false }, "時間線的 ▸");

      // 還有 2 項: only the number is bold fg; the rest is dim, and the chosen row is a background, not an inverse.
      await press("Down", "Down", "Down");
      rows = await snapshot(r => r.some(cells => textOf(cells).includes("還有") && cells.some(c => c.bg === P.sel)));
      const more = rowWith(rows, "還有");
      assert.equal(textOf(more).trim().replace(/^[│ ]*╰─ /, ""), "還有 2 項");
      // The selection background starts at the ╰─ connector, where the row's own content starts, and runs to the panel's edge.
      const body = more.findIndex(c => c.ch === "╰");
      assert.ok(body > 0 && more.slice(0, body).every(c => c.bg !== P.sel && !c.inverse), "樹幹的線不在選取底色下");
      allStyled(more.slice(body), { bg: P.sel, inverse: false }, "選中的還有列");
      assert.equal(widthOf(more), 80, "選取底色到面板右緣");
      allStyled(part(more, "還有"), { fg: P.text3, bold: false }, "還有");
      allStyled(part(more, "2"), { fg: P.text1, bold: true }, "還有 N 項的 N");
      allStyled(part(more, "項"), { fg: P.text3, bold: false }, "還有 N 項的項");
      assert.equal(more.filter(c => c.bold).map(c => c.ch).join(""), "2", "還有那一列只有數字是粗體");

      // 已完成 expanded: the finished group's title keeps bold fg like any other group's.
      await press("Down", "Down", "Enter");
      rows = await snapshot(r => r.some(cells => textOf(cells).includes("M0 格式與驗證器")));
      const finished = rowWith(rows, "M0 格式與驗證器 ▾");
      allStyled(part(finished, "M0 格式與驗證器"), { fg: P.text1, bold: true }, "已完成群組的標題");
      const finishedBar = barsOf(rows).at(-1);
      assert.equal(textOf(finishedBar), "⣿".repeat(20), "完成群組畫滿");
      allStyled(finishedBar, { fg: P.text3 }, "完成群組的條用淡色");
      const completed = rowWith(rows, "已完成 5 項 ▾");
      allStyled(completed, { bg: P.sel, inverse: false }, "選中的已完成列");
      assert.equal(widthOf(completed), 80, "選取底色到面板右緣");
    });
  });

  test(`面板樣式（${theme}，46 欄）：進度條在第三列，同樣的顏色與不填色規則`, { timeout: 120_000 }, async () => {
    await withPanel(theme, 46, async ({ snapshot, press }) => {
      const rows = await snapshot(r => barsOf(r).length >= 6);
      const bars = barsOf(rows);
      assert.equal(bars.length, 6);
      allStyled(bars[0].slice(0, 9), { fg: P.busy }, "工作中的填色格");
      assert.equal(textOf(bars[1]), "·".repeat(20), "排隊中有完成數也不填色");
      allStyled(bars[1], { fg: P.text3 }, "排隊中的空格");
      allStyled(bars[3], { fg: P.blocked }, "未確認的點");
      allStyled(bars[5], { fg: P.error }, "中斷的條");
      const barRow = rows.find(cells => textOf(cells).includes("2/6 項"));
      allStyled(part(barRow, "2/6"), { fg: P.text1, bold: true }, "2/6");
      assert.equal(widthOf(barRow), 46, "窄版的條那一列也滿寬");
      allStyled(barRow, { bg: P.card }, "窄版的條那一列底色");
      assert.ok(textOf(barRow).trimStart().startsWith("·".repeat(20)), "窄版的條在自己那一列開頭");
      await press("g");
      const todo = await snapshot(r => barsOf(r).length >= 3);
      const groupBars = barsOf(todo);
      allStyled(groupBars[0].slice(0, 13), { fg: P.waiting }, "待回答群組的條");
      assert.equal(textOf(groupBars[2]), "·".repeat(20), "待辦群組有完成數也不填色");
    });
  });
}

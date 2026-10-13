import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { BOARD_PALETTES, BOARD_THEME, RAIL_THEME, applyBoardTheme, paletteOf } from "../hooks/board-theme.ts";

// The preview's fork variant (`.window[data-palette=…]`, `--button`, `--button-hover`), written out token by token.
const PREVIEW = {
  dracula: { S0: "#282a36", S1: "#343746", SEL: "#44475a", text1: "#f8f8f2", text2: "#c3c8de", text3: "#9aa1c2", waiting: "#ff79c6", blocked: "#ffb86c", busy: "#50fa7b", star: "#f1fa8c", self: "#bd93f9", error: "#ff7b7b", button: "#565a78", buttonHover: "#62689a", ornament: "#e6c7cd" },
  gruvbox: { S0: "#282828", S1: "#32302f", SEL: "#504945", text1: "#ebdbb2", text2: "#d5c4a1", text3: "#bdae93", waiting: "#d3869b", blocked: "#fe8019", busy: "#b8bb26", star: "#fabd2f", self: "#d3869b", error: "#fb4934", button: "#665c54", buttonHover: "#7c6f64", ornament: "#d3869b" },
};
const RAILS = {
  // The preview mixes the tone into --bg at 60% and 40%; Gruvbox waiting and self use 63%, error 77% and 51%.
  dracula: { waiting: ["#a9598c", "#7e4a70"], busy: ["#40a75f", "#387d52"], self: ["#8169ab", "#645484"], error: ["#a95b5f", "#7e4a52"] },
  gruvbox: { waiting: ["#946370", "#6c4e56"], busy: ["#7e8027", "#626327"], self: ["#946370", "#6c4e56"], error: ["#ca4131", "#94392e"] },
};

for (const [name, tokens] of Object.entries(PREVIEW)) {
  test(`${name} 配色的每個 token 與預覽一致，樹狀線混色照預覽的百分比`, () => {
    applyBoardTheme(name);
    for (const [token, value] of Object.entries(tokens)) assert.equal(BOARD_THEME[token], value, token);
    assert.deepEqual({ ...RAIL_THEME }, RAILS[name]);
    assert.deepEqual(Object.fromEntries(Object.keys(tokens).map(token => [token, BOARD_PALETTES[name][token]])), tokens);
  });
}

test("config 的 theme 對應面板配色：neutral 系列退回 Dracula（預覽魔改版沒有中性色），light 用 light，切換後整套換掉", () => {
  assert.deepEqual(["neutral", "neutral-light", "dracula", "gruvbox", "light"].map(paletteOf), ["dracula", "dracula", "dracula", "gruvbox", "light"]);
  applyBoardTheme("gruvbox");
  assert.equal(BOARD_THEME.busy, "#b8bb26");
  applyBoardTheme("neutral");
  assert.equal(BOARD_THEME.busy, "#50fa7b");
  assert.equal(RAIL_THEME.busy[0], "#40a75f");
});

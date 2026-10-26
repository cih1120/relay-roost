import type { THEMES } from './console-theme.ts'

export type BoardTokens = {
  S0: string; S1: string; SEL: string
  text1: string; text2: string; text3: string
  waiting: string; blocked: string; busy: string; star: string; self: string; error: string
  button: string; buttonHover: string; ornament: string
  // The header badge's text on PILL: the preview's text1, except light, whose text1 is too dark on it.
  pillText: string
  // The colour of a tree's trunk (rail level 0): the button grey, except where the preview gives it the dim text colour.
  trunk: string
}
// Tokens worked out from the palette rather than copied from the preview.
export type BoardTheme = BoardTokens & {
  // A work-line card's resting background: the preview paints S1 at 60% (80% on light) over the window, and a terminal cell cannot be translucent.
  card: string
}

// Each palette is the preview's fork variant (`.window[data-palette=…]` plus `--button` and `--button-hover`), hex for hex.
export const BOARD_PALETTES = {
  dracula: {
    S0: '#282a36', S1: '#343746', SEL: '#44475a',
    text1: '#f8f8f2', text2: '#c3c8de', text3: '#9aa1c2',
    waiting: '#ff79c6', blocked: '#ffb86c', busy: '#50fa7b', star: '#f1fa8c', self: '#bd93f9', error: '#ff7b7b',
    button: '#565a78', buttonHover: '#62689a', ornament: '#e6c7cd', trunk: '#565a78', pillText: '#f8f8f2',
  },
  gruvbox: {
    S0: '#282828', S1: '#32302f', SEL: '#504945',
    text1: '#ebdbb2', text2: '#d5c4a1', text3: '#bdae93',
    waiting: '#d3869b', blocked: '#fe8019', busy: '#b8bb26', star: '#fabd2f', self: '#d3869b', error: '#fb4934',
    button: '#665c54', buttonHover: '#7c6f64', ornament: '#d3869b', trunk: '#665c54', pillText: '#ebdbb2',
  },
  light: {
    S0: '#fdf6e3', S1: '#eee8d5', SEL: '#e2dbc5',
    text1: '#394c52', text2: '#4d6267', text3: '#586e75',
    waiting: '#a82b73', blocked: '#a34f00', busy: '#397900', star: '#856100', self: '#6755aa', error: '#b62e32',
    button: '#cfc6ad', buttonHover: '#c2b897', ornament: '#7c4a5c', trunk: '#586e75', pillText: '#fdf6e3',
  },
} as const satisfies Record<string, BoardTokens>
// The header badge's background, the same in every palette (the preview's `.badge`).
export const PILL = '#7c4a5c'
export type BoardPalette = keyof typeof BOARD_PALETTES

// The preview's fork look has no neutral palette: choosing one there falls back to Dracula.
export const paletteOf = (theme: keyof typeof THEMES): BoardPalette => theme === 'gruvbox' ? 'gruvbox' : theme === 'light' ? 'light' : 'dracula'

// Ink cannot blend at runtime, so a 待辦 rail is the tone mixed into S0 ahead of time: the first colour for a group's children, the second for deeper ones.
// Percentages are the preview's: 60/40 by default, 75/55 on light, and the few Gruvbox tones that need more to keep their contrast.
const mix = (tone: string, base: string, percent: number) => {
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16)
  return '#' + [1, 3, 5].map(at => Math.round(channel(tone, at) * percent / 100 + channel(base, at) * (1 - percent / 100)).toString(16).padStart(2, '0')).join('')
}
const railsOf = (name: BoardPalette) => {
  const p = BOARD_PALETTES[name]
  const [first, deeper] = name === 'light' ? [75, 55] : [60, 40]
  const pair = (tone: string, firstPercent = first, deeperPercent = deeper) => [mix(tone, p.S0, firstPercent), mix(tone, p.S0, deeperPercent)] as const
  const gruvbox = name === 'gruvbox'
  return {
    waiting: pair(p.waiting, gruvbox ? 63 : first),
    busy: pair(p.busy),
    self: pair(p.self, gruvbox ? 63 : first),
    error: gruvbox ? pair(p.error, 77, 51) : pair(p.error),
  }
}

// Mutable on purpose: every panel colour reads from here at draw time, and `applyBoardTheme` swaps the whole palette when the config's theme is read.
export const BOARD_THEME: BoardTheme = { ...BOARD_PALETTES.dracula, card: mix(BOARD_PALETTES.dracula.S1, BOARD_PALETTES.dracula.S0, 60) }
export const RAIL_THEME: ReturnType<typeof railsOf> = railsOf('dracula')

export function applyBoardTheme(theme: keyof typeof THEMES) {
  const name = paletteOf(theme)
  const palette = BOARD_PALETTES[name]
  Object.assign(BOARD_THEME, palette, { card: mix(palette.S1, palette.S0, name === 'light' ? 80 : 60) })
  Object.assign(RAIL_THEME, railsOf(name))
}

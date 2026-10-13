import { BOARD_THEME } from './board-theme.ts'
import { TODO_GLYPHS } from '../skills/worktree-console/scripts/fork-glyphs.mjs'

export type Status = '等待回應' | '等待授權' | '回覆完畢' | '執行中' | '閒置' | 'session 異常，需手動排程'
export type IconStatus = Status | '工作中' | '未連' | '不明' | '待驗收' | '任務完成' | '已交接' | '卡住'
export type StatusGlyph = { glyph: string; color: string; labelColor: string }

export const ANIMATION_FRAMES = {
  waiting: ['◊', '⋄'],
  completion: ['◜', '◝', '◞', '◟'],
  writing: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
} as const
export type EventKind = 'arrival' | 'completion' | 'writing'
export function eventIcon(kind: EventKind, tick: number, base: StatusGlyph = statusIcon('等待回應', 0, { animated: false })): StatusGlyph {
  if (kind === 'arrival') {
    const frame = Math.floor(Math.max(0, tick) / 2)
    if (frame >= 6) return base
    // A waiting arrival trades ◊ for its outline; any other glyph (⊛, !) blinks against a dot.
    return { ...base, glyph: frame % 2 ? base.glyph === '◊' ? '⋄' : '·' : base.glyph }
  }
  const frames = ANIMATION_FRAMES[kind]
  const index = Math.floor(Math.max(0, tick))
  const color = kind === 'writing' ? BOARD_THEME.self : BOARD_THEME.busy
  return { glyph: kind === 'writing' ? frames[index % frames.length]! : frames[index] ?? '✓', color, labelColor: color }
}
// The palette follows the config theme, so these tables are read when drawn, never at load.
const staticIcons = () => ({
  等待回應: { glyph: '◊', color: BOARD_THEME.waiting },
  等待授權: { glyph: '⊛', color: BOARD_THEME.blocked },
  回覆完畢: { glyph: '↩', color: BOARD_THEME.text2 },
  閒置: { glyph: '-', color: BOARD_THEME.text3 },
  'session 異常，需手動排程': { glyph: '!', color: BOARD_THEME.error },
  未連: { glyph: '◌', color: BOARD_THEME.text3 },
  待驗收: { glyph: TODO_GLYPHS.review, color: BOARD_THEME.self },
  不明: { glyph: '?', color: BOARD_THEME.text3 },
  任務完成: { glyph: '✓', color: BOARD_THEME.text3 },
  已交接: { glyph: '↪', color: BOARD_THEME.text3 },
  卡住: { glyph: '!', color: BOARD_THEME.blocked },
}) as const

export function statusIcon(status: IconStatus, tick: number, { primary = false, animated = true }: { primary?: boolean; animated?: boolean } = {}): StatusGlyph {
  // The console can learn a new status before this file does; an unknown one must not take the pane down.
  const base = status === '執行中' || status === '工作中' ? { glyph: '✳', color: BOARD_THEME.busy } : staticIcons()[status] ?? { glyph: '?', color: BOARD_THEME.text3 }
  const labelColor = base.color
  if (animated && status === '等待授權') return { glyph: base.glyph, color: tick % 12 < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3, labelColor }
  if (primary && animated && status === '等待回應') return { glyph: ANIMATION_FRAMES.waiting[Math.floor(tick / 6) % 2]!, color: labelColor, labelColor }
  return { ...base, labelColor }
}

type TodoStatus = keyof typeof TODO_GLYPHS
const todoTone = (): Record<TodoStatus, string> => ({
  waiting: BOARD_THEME.waiting, blocked: BOARD_THEME.error, review: BOARD_THEME.self, doing: BOARD_THEME.busy,
  queued: BOARD_THEME.text3, todo: BOARD_THEME.text3, parked: BOARD_THEME.text3, done: BOARD_THEME.text3, cancelled: BOARD_THEME.text3, dropped: BOARD_THEME.text3, unset: BOARD_THEME.text3,
})
// A todo item's static glyph; only the 工作線 card picked as primary animates, never the 待辦 tree.
export function todoIcon(status: string): StatusGlyph {
  const known: TodoStatus = status in TODO_GLYPHS ? status as TodoStatus : 'unset'
  return { glyph: TODO_GLYPHS[known], color: todoTone()[known], labelColor: todoTone()[known] }
}

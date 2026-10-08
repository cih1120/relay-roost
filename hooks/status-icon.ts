import { BOARD_THEME } from './board-theme.ts'

export type Status = '等待回應' | '等待授權' | '回覆完畢' | '執行中' | '閒置' | 'session 異常，需手動排程'
export type IconStatus = Status | '工作中' | '未連' | '不明' | '待驗收' | '任務完成' | '已交接' | '卡住'
export type StatusGlyph = { glyph: string; color: string; labelColor: string }

export const ANIMATION_FRAMES = {
  waiting: ['◆', '◇'],
  completion: ['◜', '◝', '◞', '◟'],
  writing: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
} as const
export type EventKind = 'arrival' | 'completion' | 'writing'
export function eventIcon(kind: EventKind, tick: number, base: StatusGlyph = statusIcon('等待回應', 0, { animated: false })): StatusGlyph {
  if (kind === 'arrival') {
    const frame = Math.floor(Math.max(0, tick) / 2)
    if (frame >= 6) return base
    return { ...base, glyph: frame % 2 ? base.glyph === '!' ? '·' : '◇' : base.glyph }
  }
  const frames = ANIMATION_FRAMES[kind]
  const index = Math.floor(Math.max(0, tick))
  const color = kind === 'writing' ? BOARD_THEME.self : BOARD_THEME.busy
  return { glyph: kind === 'writing' ? frames[index % frames.length]! : frames[index] ?? '✓', color, labelColor: color }
}
const STATIC = {
  等待回應: { glyph: '◆', color: BOARD_THEME.waiting },
  等待授權: { glyph: '◆', color: BOARD_THEME.blocked },
  回覆完畢: { glyph: '↩', color: BOARD_THEME.text2 },
  閒置: { glyph: '-', color: BOARD_THEME.text3 },
  'session 異常，需手動排程': { glyph: '!', color: BOARD_THEME.error },
  未連: { glyph: '◌', color: BOARD_THEME.text3 },
  待驗收: { glyph: '◇', color: BOARD_THEME.text2 },
  不明: { glyph: '?', color: BOARD_THEME.text3 },
  任務完成: { glyph: '✓', color: BOARD_THEME.text3 },
  已交接: { glyph: '↪', color: BOARD_THEME.text3 },
  卡住: { glyph: '!', color: BOARD_THEME.blocked },
} as const
// The console can learn a new status before this file does; an unknown one must not take the pane down.
const UNKNOWN = { glyph: '?', color: BOARD_THEME.text3 }

export function statusIcon(status: IconStatus, tick: number, { primary = false, animated = true }: { primary?: boolean; animated?: boolean } = {}): StatusGlyph {
  const base = status === '執行中' || status === '工作中' ? { glyph: '✳', color: BOARD_THEME.busy } : STATIC[status] ?? UNKNOWN
  const labelColor = base.color
  if (animated && status === '等待授權') return { glyph: '◆', color: tick % 12 < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3, labelColor }
  if (primary && animated && status === '等待回應') return { glyph: ANIMATION_FRAMES.waiting[Math.floor(tick / 6) % 2]!, color: labelColor, labelColor }
  return { ...base, labelColor }
}

import type { EngineInterface, Register, Timer } from 'claude-code'
import { BOARD_THEME, PILL, RAIL_THEME, applyBoardTheme } from './board-theme.ts'
import { statusIcon, eventIcon, todoIcon, type EventKind, type Status, type IconStatus, type StatusGlyph } from './status-icon.ts'
import { displayWidth as width, graphemes } from '../skills/worktree-console/scripts/display-width.mjs'
import { TODO_GLYPHS, STAR } from '../skills/worktree-console/scripts/fork-glyphs.mjs'
import { dataHome } from '../skills/worktree-console/scripts/state-dirs.mjs'
import { loadAppearance, DEFAULT_APPEARANCE, ROOST_APPEARANCE, THEMES, type Appearance, type ConsoleTheme } from './console-theme.ts'
import { statusCell, columns, truncateColumns } from './status-view.ts'

type Session = {
  key: string
  tag: string
  repo: string
  status: Status
  stage: string
  summary: string
  question: string
  options: string[]
  archived: boolean
  pending: boolean
  report: string
  at?: number | null
  activityAt?: number | null
  sessionId?: string | null
  worktree?: string
}

type TaskState = 'waiting' | 'permission' | 'blocked' | 'anomaly' | 'busy' | 'idle' | 'offline' | 'unknown' | 'review' | 'done'
// Item cards carry their own status, rails and progress; the section they sit in belongs to their whole tree.
type TaskCard = { key: string; name: string; line: string | null; detail: string; star: number; at: number | null; attemptId?: string; lineState?: string; sessionState?: string; reportPath?: string | null; reportAt?: number | null; sessionId?: string | null; worktree?: string; activityAt?: number | null; state?: TaskState; status?: string; rails?: string; progress?: { done: number; total: number; review?: number } | null }
// tone is the tree's most urgent unfinished status, decided by the task view.
type TodoNode = { id: string; title: string; status: string; tone: string; stars: number; progress: { done: number; total: number } | null; at: number | null; blockers: string[]; ambiguous?: boolean; accept?: string[]; merged?: number; children: TodoNode[] }
// stoppedAt is when a running run's worker tab went quiet; the task view sets it only when it can prove which tab that is.
type PanelCard = { key: string; name: string; state: string; detail: string; at: number | null; stoppedAt?: number | null; under?: string }
// 待決 rows come from question-card.mjs: name is the whole row (「要選｜對象：題目｜建議 …」), card the lines 9 prints.
// waiting, permission and anomaly rows are sessions: their key is the session's own focus key.
type Attention = { key: string; kind: 'permission' | 'waiting' | 'question' | 'accept' | 'glance' | 'anomaly'; group?: 'answer' | 'accept' | 'glance'; name: string; card?: string[]; urgent?: boolean; sessionId: string | null }
type Buckets = { attention: Attention[]; runs: PanelCard[] }
type OverviewRow = { id: string; name: string; status: string; word: string; full: string; detail: string; checked: boolean; members?: string[]; under?: string }
type OverviewSection = { key: 'you' | 'ready' | 'doing' | 'wait'; label: string; rows: OverviewRow[]; lead?: number }
type Overview = { checkedAt: number; stale: boolean; checked: number; total: number; sections: OverviewSection[] }
type TaskBoard = {
  overview?: Overview | null
  buckets?: Buckets
  execution?: { doing: PanelCard[]; preview: string[]; previewUnder?: string[]; total: number; note: string; planned?: number; parallel?: number }
  timelineRows?: { id: string; time: string; text: string }[]
  key?: string
  commander?: { label: string | null; sessionId: string | null; offline: boolean }
  revision?: number
  runAlerts?: { status: 'unknown' | 'interrupted' }[]
  name: string
  pending: string[]
  unacked: number
  orphanReports: string[]
  workers: number
  // stars counts unread reports in the section; the model owns the rule for board and Focus alike.
  sections?: { key: TaskState; symbol: string; label: string; cards: TaskCard[]; stars: number }[]
  todos?: TodoNode[]
  current: string
  now: number
  freshness?: { stale: boolean; observedAgoMs: number; boardAgoMs: number | null }
  notice?: string
  problems: string[]
  // The four numbers at the top of 「狀況」; a canonical bound task only.
  summary?: StatusCounts
}
type StatusCounts = { answer: number; accept: number; oldest: string; glance: number; running: number }

type Commander = {
  pin: boolean
  pingUntil: string | null
  pingBlocked: string | null
  handoffBlocked: string | null
  sayBlocked?: string | null
  recommend?: { id: string; answer: string } | null
  handoff: { state: 'sent' | 'writing' | 'confirmed' | 'failed' | 'uncertain'; path: string; sentAt: number; changedAt?: number } | null
  nextBlocked?: string | null
  next?: { state: 'opening' | 'opened' | 'failed'; at: number; pane?: string; name?: string | null; reason?: string; handoff?: string | null; auto?: 'limit' } | null
  lastAction: { kind: string; at: number; ok: boolean | null; reason: string | null } | null
}

type Focus = {
  active: boolean
  motion?: boolean
  home?: string
  current?: string | null
  waiting?: { tag: string | null; seconds: number } | null
  queue?: { key: string; isNew: boolean }[]
  sessions?: Session[]
  taskBoard?: TaskBoard
  commander?: Commander
  scopeReason?: string
  // The bound task folder the console could not read; the board on screen stays when it is the same task.
  taskReadFailed?: string
  quota?: string
  presence?: { away: boolean; since: string | null; noHandoff: boolean }
}

type Tab = 'task' | 'todo' | 'pending' | 'all' | 'hidden' | 'idle'
type RuleMark = { arrow: '↑' | '↓'; n: number; show: boolean }

export const POLL_MS = 15_000
const IDLE_EVERY = 4
const PANE = 'worktree-console-pending'
const PANE_TITLE = '中控台'
const QUEUE_MAX = 7
const TOAST_MAX = 30
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const FOOTER = 'qwer 分頁　↑↓ 選取'
const CHROME = 2
const FOOT = 2
const CARD_ROWS = 5
const SUMMARY_MAX = 20
const CORNER_GAP = 2
const REPO_MIN = 4
const STATUS_BG: Record<string, string> = { 等待回應: '#3b3624', 等待授權: '#3e2a2a', 回覆完畢: '#26323f', 執行中: '#263a2d', 閒置: '#303030' }
const STAGE_BG: Record<string, string> = { 未開工: '#303030', 規劃中: '#352c40', 實作中: '#24363a', 已推送: '#28382c' }
const TAG_FG = '#c8c8c8'
const CORNER_FG = '#6a6a6a'
const EMPTY_BORDER = '#4a4a4a'

const TABS: { id: Tab; key: string; label: string; pick: (s: Session) => boolean }[] = [
  { id: 'pending', key: 'q', label: '待回覆', pick: s => s.pending },
  { id: 'all', key: 'w', label: '全部', pick: s => !s.archived && s.status !== '閒置' },
  { id: 'hidden', key: 'e', label: '封存', pick: s => s.archived },
  { id: 'idle', key: 'r', label: '閒置', pick: s => s.status === '閒置' },
]

// A bound task replaces the session tabs with the two 魔改版 tabs; hotkeys sit on hidden Buttons so labels draw without `t:`.
const TASK_TABS: { id: 'task' | 'todo'; key: string; label: string }[] = [
  { id: 'task', key: 't', label: '工作線' },
  { id: 'todo', key: 'g', label: '待辦' },
]
// Wall-style tab row and its rule; the window starts right under the rule.
const TASK_CHROME = 2
const TIMELINE_MAX = 20
const TODO_LABEL: Record<string, string> = { waiting: '待回答', blocked: '受阻', review: '待驗收', doing: '進行', queued: '待辦', todo: '待辦', parked: '停泊', done: '完成', cancelled: '取消', dropped: '取消', unset: '未設定' }
const FINISHED = new Set(['done', 'cancelled', 'dropped'])
const ATTENTION = new Set(['waiting', 'blocked', 'review'])

const ANIMATION_MS = 150
const EMPTY = '目前沒有符合條件的 session'


function cut(text: string, max: number): string {
  if (max < 1) return ''
  if (width(text) <= max) return text
  let out = ''
  for (const c of graphemes(text)) {
    if (width(out + c) > max - 1) break
    out += c
  }
  return `${out}…`
}

function wrapCells(text: string, max: number): string[] {
  const result: string[] = []
  for (const paragraph of text.split('\n')) {
    let row = ''
    let used = 0
    for (const char of graphemes(paragraph.replace(/\t/g, ' '))) {
      const size = width(char)
      if (used + size > max && row) { result.push(row); row = ''; used = 0 }
      row += char
      used += size
    }
    result.push(row)
  }
  return result
}
const lineCount = (text: string, w: number) => wrapCells(text, w).length

export const inViewport = (row: number, height: number, offset = 0) => row >= offset && row < offset + height

export function focusBandRows({ cols, maxRows, question, queue, hiddenCount, hasCurrent = true }: {
  cols: number
  maxRows: number
  question: string
  queue: { tag: string; isNew: boolean }[]
  hiddenCount: number
  hasCurrent?: boolean
}) {
  const inner = Math.max(1, cols - 6)
  const nameLimit = Math.max(1, cols < 60 ? cols - 26 : 20)
  const visible = queue.slice(0, cols < 60 ? 1 : 5)
  const hidden = hiddenCount + queue.length - visible.length
  const queueLabels = visible.map(q => `${truncateColumns(q.tag, nameLimit)}${q.isNew ? ' ✨' : ''}`)
  // Reserve four cells for the hotkey decoration, independent of its terminal style.
  const keyWidths = [2, ...(visible.length ? [5] : []), ...queueLabels.map(label => columns(label) + 7), ...(hidden ? [columns(`＋${hidden} · `)] : []), 8]
  const keyLines: { index: number; width: number }[][] = [[]]
  let used = 0
  for (const [index, size] of keyWidths.entries()) {
    if (used > 0 && used + size > cols - 2) {
      keyLines.push([])
      used = 0
    }
    keyLines[keyLines.length - 1]!.push({ index, width: size })
    used += size
  }
  const keys = keyLines.length
  const actions = hasCurrent ? Math.ceil((2 + 12 + (queue.length || hiddenCount ? 15 : 0)) / Math.max(1, cols - 2)) : 0
  const margin = 1
  const separator = 1
  const header = 1
  const available = Math.max(0, maxRows - margin - separator - header - actions - keys)
  const questionRows = hasCurrent ? Math.min(lineCount(question, inner), available) : 0
  let questionText = questionRows ? question : ''
  if (questionRows && lineCount(question, inner) > questionRows) {
    const chars = [...question]
    let low = 0
    let high = chars.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (lineCount(chars.slice(0, mid).join('') + '…', inner) <= questionRows) low = mid
      else high = mid - 1
    }
    questionText = chars.slice(0, low).join('') + '…'
  }
  return { margin, separator, header, actions, keys, question: questionRows, questionText, queueLabels, keyLines }
}

// Only a leading count lifts to the foreground; digits inside words (面板 v2 改版) stay dim.
const leadNumbers = (Text: (props: any) => any, text: string, theme: ConsoleTheme) => {
  const lead = /^\d+(?=\s)/.exec(text)?.[0]
  // The quiet part is its own run: a parent colour would leak into neutral's colourless fg.
  return lead ? [<Text key="lead" color={theme.fg}>{lead}</Text>, <Text key="rest" color={theme.dim}>{text.slice(lead.length)}</Text>] : <Text color={theme.dim}>{text}</Text>
}

let focus: Focus = { active: false }
let tab: Tab = 'pending'
let sel: string | null = null
let top = 0
let follow = true
// A poll keeps the selection in view while rows move around it, but never after the wheel moved the window: that wins until the selection itself moves.
let pollFollow = false
let userScrolled = false
// A standalone panel survives a failed run (a busy machine, a slow disk) and clears only on the third failure in a row.
const STANDALONE_FAILURES = 3
let failedPolls = 0
let lastGoodAt = 0
let lastFailedAt = 0
// While polls fail the screen keeps the last good data: how many minutes old it was at the last failed poll, null while polls succeed.
function staleMinutes(): number | null {
  if (failedPolls === 0) return null
  return lastGoodAt ? Math.floor((lastFailedAt - lastGoodAt) / 60000) : 0
}
// Each run alert adds two lines to `problems`; anything beyond those is a record that could not be read.
const unread = (model: TaskBoard) => model.problems.length > 2 * (model.runAlerts?.length ?? 0)
function staleHint() {
  const minutes = staleMinutes()
  return minutes === null ? '' : minutes >= 1 ? `~ 資料 ${minutes} 分前` : '更新失敗，保留上次資料'
}
let frame: { cols: number; avail: number; listAvail?: number } | null = null
// The task tabs keep their tab row and action rows in place and window the content between, so the host never scrolls them.
// `span` is the selected 工作線 card's blocks, which ↑↓ read through before leaving a card taller than the window.
let taskWindow: { heights: number[]; avail: number; span?: [number, number]; target?: number } | null = null

// Past the last row ↓ keeps scrolling what trails it (timeline end, a legend carried in the content); ↑ first brings
// back a selection the wheel scrolled above the window.
function trailingStep(dir: number, atLast: boolean): boolean {
  if (!taskWindow || dir === 0) return false
  const { heights, avail, target } = taskWindow
  if (dir === 1 && atLast && windowEnd(heights, top, avail) < heights.length) top += 1
  else if (dir === -1 && target !== undefined && target >= 0 && target < top) top -= 1
  else return false
  return true
}
function selectionInWindow(): boolean {
  if (!taskWindow || (tab !== 'task' && tab !== 'todo')) return false
  const { heights, avail, target } = taskWindow
  return target !== undefined && target >= 0 && inViewport(target, windowEnd(heights, top, avail) - top, top)
}
let ring: string[] = []
let held: number | null = null
const heldKey = () => held === null ? null : ring[held] ?? null
let known: Set<string> | null = null
let tick = 0
let sessionId = ''
let animationTick = 0
let animation: Timer | null = null
let animatedPrimary: string | null = null
let paneKeys: string[] = []
let animatedKeys: string[] = []
let bandKey: string | null = null
let visibleTasks: { key: string }[] = []
let paneOpen = false
let eventKey: string | null = null
let eventVisible = false
let permissionVisible = false
let runningVisible = false
let primaryVisible = false
let dense = false
let legendOpen = false
// The task panel's legend is a page of its own and never persists; the session tabs keep the persisted legendOpen.
let legendOverlay = false

// Every path that leaves the legend page (l, a click, a tab, d, a vanished selection, a new task) brings the selected row back into view,
// except where a fresh task opens on its first screen.
function leaveLegend(reveal = true) {
  if (reveal) follow = true
}
let preferencesLoaded = false
let appearance: Appearance = DEFAULT_APPEARANCE
const refined = () => appearance.appearance === 'refined'
// Either switch can veto the fork animations: `focus.motion` is a per-payload flag, config.json's `motion` is the user's setting. Neither can turn them back on over the other.
const forkMotion = () => focus.motion !== false && appearance.motion
const forkView = () => !!focus.taskBoard || appearance.appearance === ROOST_APPEARANCE
const warned = new Set<string>()
let timelineOpen = false
let taskSel: string | null = null
let todoSel: string | null = null
let todoCompletedOpen = false
const todoFolded = new Set<string>()
const todoShowAll = new Set<string>()
const overviewShowAll = new Set<string>()
let pendingShowAll = false
let detailOffset = 0
let detailIdentity: string | null = null
let commanderVisible = false
type MotionEvent = { kind: EventKind; tick: number }
const events = new Map<string, MotionEvent>()
const seenEvents = new Set<string>()
let previousCards: Map<string, TaskCard> | null = null
let previousSessions: Set<string> | null = null

async function consoleHomeOf($: EngineInterface) {
  const env = { RELAY_ROOST_HOME: await $.env.get('RELAY_ROOST_HOME'), WORKTREE_CONSOLE_HOME: await $.env.get('WORKTREE_CONSOLE_HOME') }
  return dataHome(env, await $.env.get('HOME'))
}

async function loadPreferences($: EngineInterface) {
  const home = await consoleHomeOf($)
  const warnings: string[] = []
  let text = '{}'
  try { text = await $.fs.read(`${home}/config.json`) } catch {}
  const previousTheme = appearance.theme
  appearance = loadAppearance(text, warnings)
  applyBoardTheme(appearance.theme)
  // A theme change alone leaves everything else the panel keeps the same, so nothing else would redraw it.
  if (appearance.theme !== previousTheme) $.ui.invalidate('ui.render')
  for (const message of warnings) if (!warned.has(message)) {
    warned.add(message)
    $.ui.toast(message)
  }
  if (preferencesLoaded) return
  preferencesLoaded = true
  const value = await $.store.get('panel-v2')
  const saved = value && typeof value === 'object' ? value : {}
  dense = 'dense' in saved && saved.dense === true
  legendOpen = 'used' in saved && saved.used === true && 'legendOpen' in saved && saved.legendOpen === true
}
// Says how many rows are missing; the short form is for a pane too narrow for the full sentence.
const tallerNotice = (missing: number, cols: number) => {
  const full = `視窗太矮：再多 ${missing} 列才顯示清單`
  return cut(width(full) <= cols ? full : `太矮，少 ${missing} 列`, cols)
}
const TASK_STATUS = { waiting: '等待回應', permission: '等待授權', blocked: '卡住', anomaly: 'session 異常，需手動排程', busy: '工作中', idle: '閒置', offline: '未連', unknown: '不明', review: '待驗收', done: '任務完成' } as const
const taskStatus = (state: TaskState) => TASK_STATUS[state]
// An older console may still send lines and sessions; the panel draws only these two lists.
const panelBuckets = (): Buckets => ({ attention: focus.taskBoard?.buckets?.attention ?? [], runs: focus.taskBoard?.buckets?.runs ?? [] })
// 工作線 keeps two acceptances and looks in sight and folds the rest; one with a due date or someone waiting on it stays.
const compactPending = (rows: Attention[]) => {
  let kept = 0
  return rows.filter(row => row.urgent || row.kind !== 'accept' && row.kind !== 'glance' || kept++ < 2)
}
const shownPending = (rows: Attention[]) => pendingShowAll ? rows : compactPending(rows)
const taskCards = (): { key: string }[] => {
  const { attention, runs } = panelBuckets()
  const execution = focus.taskBoard?.execution
  return execution ? [...shownPending(attention), ...runs, ...execution.doing] : runs
}
const isStopped = (card: PanelCard) => card.state === 'running' && Number.isFinite(card.stoppedAt)
const attentionRows = () => panelBuckets().attention

// The demo's status words: a glyph, a six-cell word and a tone token per run state.
// Tones are palette token names, resolved when drawn, because the palette follows the config theme.
type Token = 'busy' | 'blocked' | 'error' | 'text3' | 'self'
const CARD_STATE: Record<string, { glyph: string; word: string; tone: Token }> = {
  review: { glyph: '⍚', word: '待驗收', tone: 'self' },
  unknown: { glyph: '?', word: '未確認', tone: 'blocked' },
  lost: { glyph: '?', word: '查不到', tone: 'blocked' },
  gone: { glyph: '?', word: '無分頁', tone: 'error' },
  running: { glyph: '↠', word: '外派中', tone: 'busy' },
  doing: { glyph: TODO_GLYPHS.doing, word: '總指揮', tone: 'busy' },
  queued: { glyph: '▷', word: '排隊中', tone: 'text3' },
  interrupted: { glyph: '⊘', word: '中斷', tone: 'error' },
}
// What the 工作線 and 待辦 tabs can draw; two columns, so the last row has one entry when the count is odd.
const legendPairs = () => [
  ['◊', '待回答', BOARD_THEME.waiting], ['⊛', '待授權', BOARD_THEME.blocked], ['?', '未確認', BOARD_THEME.blocked], ['↠', '外派中', BOARD_THEME.busy],
  ['▷', '排隊中', BOARD_THEME.text3], ['⊘', '中斷', BOARD_THEME.error], ['➞', '進行', BOARD_THEME.busy], ['✓', '完成', BOARD_THEME.text3],
  ['=', '停泊', BOARD_THEME.text3], ['⍚', '待驗收', BOARD_THEME.self], ['◦', '待辦', BOARD_THEME.text3], ['✶', '未核對', BOARD_THEME.star],
  ['!', '異常／受阻', BOARD_THEME.error],
] as const
const LEGEND_HELP = ['◊⋄ 交替＝目前要回答', '⊛ 明暗＝待授權', '⋄ 標記＝區段／目前分頁', '2/5 項 已完成／全部待辦', '⠒⠶⣿ 移動＝外派中，進度未定', '12 分＝開始後經過時間', '3 分前＝最後動靜', '前置＝要先完成的項目', '本視窗的操作只影響本任務']
// A title is never cut: what does not fit beside the row's right side goes on below it, as wide as `rest`.
const wrapTitle = (title: string, first: number, rest: number) => {
  const flat = title.replace(/[\r\n\t]/g, ' ')
  const [head = '', ...more] = wrapCells(flat, Math.max(2, first))
  return more.length ? [head, ...wrapCells(flat.slice(head.length).trimStart(), Math.max(2, rest))] : [head]
}
// A shared row's own titles, whole ones only; the last line says how many did not fit.
const memberLines = (members: string[], cells: number, rows: number) => {
  const lines: string[] = []
  for (const [i, member] of members.entries()) {
    const wrapped = wrapCells(`· ${member}`, cells)
    if (lines.length + wrapped.length > rows - (i < members.length - 1 ? 1 : 0)) return [...lines, `…還有 ${members.length - i} 項`]
    lines.push(...wrapped)
  }
  return lines
}
const BAR = 20
// A running run's bar slides while its end is unknown; the blank cells after it keep the time column where the todo tab's count column sits.
const BAR_GAP = 9
const DETAIL_MAX = 4
const OVERVIEW_MAX = 8
type BarPart = [string, string]
// Six-cell status word: the ideographic space pads a two-character word the way the demo does.
const wordCell = (word: string) => word + '　'.repeat(Math.max(0, Math.floor((6 - width(word)) / 2)))
const ageText = (at: number | null, now: number, suffix = '') => {
  if (at == null || !Number.isFinite(at) || !Number.isFinite(now)) return '—'
  const minutes = Math.max(0, Math.floor((now - at) / 60000))
  return minutes < 1 ? '剛剛' : minutes < 60 ? `${minutes} 分${suffix}` : minutes < 1440 ? `${Math.floor(minutes / 60)} 小時${suffix}` : `${Math.floor(minutes / 1440)} 天${suffix}`
}
// ⣿ filled, ⠶ ⠒ the two edge cells (braille dots stand in for the demo's 75/50/25% dotted mask), · the rest. Like the demo, a queued group's bar never fills;
// `state` is the todo group's own.
function barParts(done: number, total: number, tone: string, state = ''): BarPart[] {
  const fill = total ? Math.round(done / total * BAR) : 0
  const filled = done > 0 && state !== 'queued'
  const dot = BOARD_THEME.text3
  const cells: BarPart[] = Array.from({ length: BAR }, (_, i) => {
    const edge = i - fill
    if (filled && i < fill) return ['⣿', tone]
    if (filled && edge < 2 && fill < BAR) return [edge === 0 ? '⠶' : '⠒', tone]
    return ['·', dot]
  })
  return merge(cells)
}
// A bright window slides through the dots while the end is unknown; tick 0 is the demo's resting frame.
// The window runs 0 to BAR - 6 and starts over, as the demo's does; it never wraps around the right end.
function slideParts(tick: number): BarPart[] {
  const window = '⠒⠶⣿⣿⠶⠒'
  const at = (7 + tick) % (BAR - window.length + 1)
  const cells: BarPart[] = Array.from({ length: BAR }, (_, i) => {
    const k = i - at
    return k >= 0 && k < window.length ? [window[k]!, BOARD_THEME.busy] : ['·', BOARD_THEME.text3]
  })
  return merge(cells)
}
function merge(cells: BarPart[]): BarPart[] {
  const out: BarPart[] = []
  for (const [glyph, color] of cells) {
    const last = out[out.length - 1]
    if (last && last[1] === color) last[0] += glyph
    else out.push([glyph, color])
  }
  return out
}
// `still` is a glyph that never animates on its own (a todo item); it still blinks once on arrival.
const iconFor = (status: IconStatus, key: string, still?: StatusGlyph) => {
  const base = still ?? statusIcon(status, 0, { animated: false })
  const arrival = events.get(key)
  if (forkMotion() && arrival?.kind === 'arrival' && key === eventKey && arrival.tick <= 12) return eventIcon('arrival', arrival.tick, base)
  return still ?? statusIcon(status, animationTick, { primary: key === primaryKey(), animated: forkMotion() })
}
const eventFor = (key: string) => {
  const event = events.get(key)
  if (!event || event.kind === 'arrival') return null
  return eventIcon(event.kind, forkMotion() && key === eventKey ? event.tick : 4)
}
let commanderSending = false
let commanderFailure: string | null = null
let commanderToastVersion = ''
let commanderFailureVersion = ''
const commanderVersion = (c?: Commander) => JSON.stringify([c?.lastAction, c?.handoff])

function commanderLine(c: Commander): string {
  if (commanderSending || c.lastAction?.ok === null) return '送出中…'
  if (commanderFailure) return `! 失敗：${commanderFailure}`
  if (c.lastAction?.kind === 'handoff') {
    if (c.handoff?.state === 'confirmed') return `✓ handoff 已確認：${c.handoff.path}`
    if (c.handoff?.state === 'failed') return '! handoff 未寫出'
    if (c.handoff?.state === 'uncertain') return `? handoff 結果不明：${c.handoff.path}`
    if (c.handoff?.state === 'writing') return `${eventIcon('writing', forkMotion() ? animationTick : 0).glyph} handoff 撰寫中`
  }
  if (c.lastAction?.ok === false) return `! 失敗：${c.lastAction.reason}`
  if (c.lastAction?.kind === 'next' && c.next) {
    if (c.next.state === 'opened') return `✓ ${c.next.auto === 'limit' ? '額度重置後自動' : '已'}開下一任 ${c.next.name ?? ''}（${c.next.pane}）`
    if (c.next.state === 'failed') return `! 開下一任失敗：${c.next.reason}`
    return `› 下一任開啟中（${c.next.handoff ? `讀 ${c.next.handoff.split('/').at(-1)}` : '沒有交接文件'}）`
  }
  if (c.lastAction?.kind === 'say') return `› 已送出「${SAID[(c.lastAction as { say?: string }).say ?? ''] ?? '狀況'}」 ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.lastAction?.kind === 'recommend') return `› 已照推薦回答 ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.lastAction?.kind === 'accept') return `› 已驗收 ${(c.lastAction as { count?: number }).count ?? 1} 項 ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.lastAction?.kind === 'return') return `› 已退回 ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}，原因請在對話補一句`
  if (c.lastAction?.kind === 'ping') return `› 已送出 Ping ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.lastAction?.kind === 'handoff') return `› 已送出 handoff ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.handoffBlocked === '這輪結束後可操作') return c.handoffBlocked
  return c.pingBlocked || (c.pingUntil ? `快取 ${c.pingUntil} 到期` : '快取到期時間不明')
}

const SAID: Record<string, string> = { status: '狀況', continue: '繼續', back: '回座', align: '整理文件', tidy: '清舊線' }

let todoActionKeys: string[] = []
async function commanderPress($: EngineInterface, args: string[]) {
  if (commanderSending) return
  commanderSending = true
  commanderFailure = null
  $.ui.invalidate('ui.render')
  try {
    const result = JSON.parse((await run($, args)).stdout)
    if (result.lastAction && focus.commander) focus.commander = result
    if (!result.ok) commanderFailure = result.reason || '操作未確認'
    commanderFailureVersion = commanderVersion(focus.commander)
  } catch {
    commanderFailure = '讀不到操作結果'
    commanderFailureVersion = commanderVersion(focus.commander)
  } finally {
    commanderSending = false
    if (commanderFailure) commanderToastVersion = ''
    $.ui.invalidate('ui.render')
  }
}

// The owner's 離座／回座 switch, one for every task. 回座 on a commander's panel also says 「回座」 to it, so it answers with the
// status view as it does when they type the word; a commander still in its turn is left alone.
let presenceSending = false
const presenceLabel = () => focus.presence?.away ? '回座' : '離座'
const awayNote = () => focus.presence?.away ? `離座中${focus.presence.since ? `（自 ${new Date(focus.presence.since).toTimeString().slice(0, 5)}）` : ''}` : ''
async function presencePress($: EngineInterface) {
  if (presenceSending) return
  presenceSending = true
  const wasAway = !!focus.presence?.away
  let recorded = false
  try {
    const result = JSON.parse((await run($, ['owner', wasAway ? 'back' : 'away', '--json'])).stdout)
    if (result.ok) {
      focus.presence = { away: result.away, since: result.since, noHandoff: result.noHandoff }
      recorded = true
    }
  } catch {}
  presenceSending = false
  $.ui.invalidate('ui.render')
  if (!recorded) $.ui.toast(`${wasAway ? '回座' : '離座'}沒有記下，再按一次`)
  else if (wasAway && focus.commander?.sayBlocked) $.ui.toast(`已回座；沒有對總指揮說「回座」（${focus.commander.sayBlocked}），之後按「狀況」`)
  else if (wasAway && focus.commander) await commanderPress($, ['commander-say', '--text', 'back'])
}

const elapsed = (at: number | null, now: number) => {
  if (at === null) return ''
  const minutes = Math.max(0, Math.floor((now - at) / 60000))
  return minutes < 1 ? '剛剛' : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`
}
function syncAnimation($: EngineInterface, consume = false) {
  const visible = paneOpen ? [...paneKeys, ...visibleTasks.map(card => card.key)] : []
  if (bandKey) visible.unshift(bandKey)
  animatedKeys = visible
  const writing = commanderVisible && focus.commander?.handoff?.state === 'writing'
  permissionVisible = visible.some(key => byKey(key)?.status === '等待授權' || attentionRows().some(row => row.kind === 'permission' && row.key === key))
  runningVisible = visible.some(key => panelBuckets().runs.some(run => run.state === 'running' && !isStopped(run) && run.key === key))
  eventKey = visible.find(key => {
    const event = events.get(key)
    return event && event.tick < (event.kind === 'arrival' ? 12 : 4)
  }) ?? null
  eventVisible = focus.active && !!eventKey
  if (consume) for (const [key, event] of events) if (key !== eventKey) event.tick = event.kind === 'arrival' ? 13 : 4
  const primary = primaryKey()
  if (primary !== animatedPrimary) {
    animatedPrimary = primary
    animationTick = 0
  }
  primaryVisible = !!primary && visible.includes(primary)
  const working = focus.active && (forkView() ? forkMotion() && (writing || eventVisible || permissionVisible || primaryVisible || runningVisible) : refined() && appearance.motion && visible.some(key => ['等待授權', '等待回應'].includes(byKey(key)?.status ?? '')))
  if (!working) {
    animation?.cancel()
    animation = null
    animationTick = 0
  } else if (!animation) {
    const signature = () => {
      if (!forkView()) return animatedKeys.map(key => {
        const cell = statusCell(byKey(key)?.status ?? '', animationTick, { primary: key === primaryKey(), animated: appearance.motion })
        return `${cell.glyph}:${cell.glyphColor}`
      }).join(',')
      const primary = primaryKey()
      const session = byKey(primary)
      const row = session ? null : attentionRows().find(row => row.key === primary)
      const status = session?.status ?? (row ? row.kind === 'permission' ? '等待授權' : '等待回應' : '不明')
      const icon = primaryVisible ? iconFor(status, primary) : null
      const event = eventKey && events.get(eventKey)
      const permission = permissionVisible ? statusIcon('等待授權', animationTick).color : ''
      return `${icon?.glyph}:${icon?.color}:${permission}:${runningVisible ? animationTick % 20 : ''}:${event ? `${eventIcon(event.kind, event.tick).glyph}:${event.tick >= (event.kind === 'arrival' ? 12 : 4)}` : ''}:${commanderVisible && focus.commander?.handoff?.state === 'writing' ? eventIcon('writing', animationTick).glyph : ''}`
    }
    animation = $.clock.every(ANIMATION_MS, () => {
      const before = signature()
      animationTick += 1
      const event = eventKey && events.get(eventKey)
      if (event) {
        event.tick += 1
      }
      if (before !== signature()) $.ui.invalidate('ui.render')
    })
  }
}

const sessions = () => focus.sessions ?? []
const byKey = (key: string | null | undefined) => sessions().find(s => s.key === key) ?? null
const queueOf = () => (focus.queue ?? []).flatMap(q => (byKey(q.key) ? [{ ...byKey(q.key)!, isNew: q.isNew }] : []))
const primaryKey = () => {
  const current = byKey(focus.current)
  if (current && ['等待回應', '等待授權'].includes(current.status)) return current.key
  // An anomaly row is a still mark, never the question that animates.
  const currentRow = attentionRows().find(row => row.key === focus.current && row.kind !== 'anomaly')
  if (currentRow) return currentRow.key
  for (const item of focus.queue ?? []) if (['等待回應', '等待授權'].includes(byKey(item.key)?.status ?? '')) return item.key
  const rows = attentionRows()
  return (rows.find(row => row.kind === 'question' || row.kind === 'waiting') ?? rows.find(row => row.kind === 'permission'))?.key ?? null
}

const starsIn = (node: TodoNode): number => node.stars + node.children.reduce((n, child) => n + starsIn(child), 0)
// Every level judges a child by its whole subtree: a finished subtree folds into 已完成 unless it still carries ✶; past four,
// every child whose subtree needs the owner stays and order fills to three.
function shownChildren(owner: TodoNode) {
  const open = owner.children.filter(child => !FINISHED.has(child.tone) || starsIn(child) || todoCompletedOpen)
  if (open.length <= 4 || todoShowAll.has(owner.id)) return { children: open, hidden: 0 }
  const keep = new Set(open.filter(child => ATTENTION.has(child.tone) || starsIn(child)))
  for (const child of open) if (keep.size < 3) keep.add(child)
  const children = open.filter(child => keep.has(child))
  return { children, hidden: open.length - children.length }
}
const holdsTerminal = (node: TodoNode): boolean => FINISHED.has(node.status) || node.children.some(holdsTerminal)
// `lead` is how many rows have started; the rest of that section folds whatever its length.
function shownOverviewRows({ key, rows, lead }: OverviewSection) {
  const most = lead ?? OVERVIEW_MAX
  if (key === 'you' || rows.length <= most || overviewShowAll.has(key)) return { rows, hidden: 0 }
  return { rows: rows.slice(0, most), hidden: rows.length - most }
}
// The 待辦 tab's selectable rows in screen order: group toggles, each level's 還有 N 項, 已完成, then 時間線;
// with an overview, its rows and each section's 還有 N 項 stand in for the tree.
function todoLayout() {
  const todos = focus.taskBoard?.todos ?? []
  const live = todos.filter(node => !FINISHED.has(node.tone))
  const done = todos.filter(node => FINISHED.has(node.tone))
  const leaves = (node: TodoNode): TodoNode[] => node.children.length ? node.children.flatMap(leaves) : [node]
  const completed = todos.flatMap(leaves).filter(node => node.status === 'done').length
  // Cancelled or dropped work folds there too, so the entry shows whenever anything ended, whatever the done count.
  const terminal = todos.some(holdsTerminal)
  const keys: string[] = []
  const moreRows = (owner: TodoNode) => {
    const shown = shownChildren(owner)
    shown.children.forEach(moreRows)
    if (shown.hidden) keys.push(`todo:more:${owner.id}`)
  }
  const selectable = (node: TodoNode) => {
    if (!node.children.length) return
    keys.push(`todo:${node.id}`)
    if (!todoFolded.has(node.id)) moreRows(node)
  }
  const overview = focus.taskBoard?.overview
  if (overview) {
    for (const section of overview.sections) {
      const shown = shownOverviewRows(section)
      keys.push(...shown.rows.map(row => `overview:${row.id}`))
      if (shown.hidden) keys.push(`overview:more:${section.key}`)
    }
  } else {
    live.forEach(selectable)
    if (terminal) keys.push('todo:completed')
    if (terminal && todoCompletedOpen) done.forEach(selectable)
  }
  const timeline = focus.taskBoard?.timelineRows ?? []
  if (timeline.length) keys.push('task-timeline')
  // Expanded events are rows ↑↓ can land on, so the last one is reachable without the wheel.
  if (timelineOpen) for (const event of timeline.slice(-TIMELINE_MAX)) keys.push(`event:${event.id}`)
  return { todos, live, done, completed, terminal, keys }
}

// 待回覆 always follows the band: the question on screen first, then the queue in order.
function rowsOf(t: Tab): Session[] {
  if (t === 'task' || t === 'todo') return []
  if (t !== 'pending') return sessions().filter(TABS.find(x => x.id === t)!.pick)
  return [byKey(focus.current), ...queueOf()].filter((s): s is Session => !!s)
}

const chosenOf = (rows: Session[]) => (rows.some(r => r.key === sel) ? sel : (rows[0]?.key ?? null))

// 待回覆 numbers the queue as the band does (the question on screen gets none); the other tabs number by place.
function numberOf(t: Tab, i: number): string | undefined {
  if (t !== 'pending') return DIGITS[i]
  const n = byKey(focus.current) ? i - 1 : i
  return n < 0 ? undefined : DIGITS[n]
}

// A card's own rows without its detail: the header, and the question line when it has one.
const cardRows = (r: Session) => (dense || !r.question ? 1 : 2)

// Compact rows have no borders or gaps; only the chosen card contributes expanded detail.
function blockRows(rows: Session[], i: number, first: number, cols: number): number {
  const r = rows[i]!
  const rule = tab !== 'pending' && (i === first || r.repo !== rows[i - 1]!.repo) ? (i === first ? 1 : 2) : 0
  if (!forkView()) return CARD_ROWS + rule
  const inner = Math.max(1, cols - 2)
  const detail = !dense && r.key === chosenOf(rows) ? detailRows(r).reduce((n, text) => n + lineCount(text, inner), 0) + (r.archived ? 2 : 1) : 0
  const card = cardRows(r) + detail
  return card + rule
}
const detailRows = (s: Session | null, card?: TaskCard) => (s ? [
  s.question || s.summary, card?.detail && card.detail !== s.question && card.detail !== s.summary ? card.detail : '', s.options.map((option, i) => `${LETTERS[i]}. ${option}`).join('　'), `階段：${s.stage}`,
  `repo：${s.repo}`, `worktree：${card?.worktree || s.worktree || '—'}`,
  `session：${card?.sessionId || s.sessionId || s.key}`,
  card?.reportPath ? `報告：${card.reportPath}` : '',
] : [card?.detail ?? '', `worktree：${card?.worktree || '—'}`, `session：${card?.sessionId || '未連'}`, card?.reportPath ? `報告：${card.reportPath}` : '']).filter(Boolean)

function fits(rows: Session[], from: number, to: number, cols: number, avail: number, extra = 0): boolean {
  let used = extra
  for (let i = from; i <= to; i++) used += blockRows(rows, i, from, cols)
  return used <= avail
}

function endOf(rows: Session[], from: number): number {
  if (!frame) return rows.length
  let end = Math.min(rows.length, from + 1)
  while (end < rows.length && fits(rows, from, end, frame.cols, frame.listAvail ?? frame.avail)) end += 1
  return end
}

// The first card when scrolled to the end, where the last cards and the keys line under them fit.
function lastTop(rows: Session[]): number {
  if (!frame) return 0
  let last = Math.max(0, rows.length - 1)
  while (last > 0 && fits(rows, last - 1, rows.length - 1, frame.cols, frame.avail, FOOT)) last -= 1
  return last
}

function clampTop(rows: Session[]) {
  top = Math.max(0, Math.min(top, lastTop(rows)))
}

function reveal(rows: Session[], i: number) {
  if (!frame || i < 0) return
  if (i < top) top = i
  while (top < i && !fits(rows, top, i, frame.cols, frame.listAvail ?? frame.avail)) top += 1
  if (i === rows.length - 1) top = Math.max(top, lastTop(rows))
}

// The task tabs window over blocks of known height the way the session tabs window over cards, `top` being the first block.
const rowsBetween = (heights: number[], from: number, to: number) => heights.slice(from, to + 1).reduce((n, rows) => n + rows, 0)

function windowEnd(heights: number[], from: number, avail: number): number {
  let end = Math.min(heights.length, from + 1)
  let used = heights[from] ?? 0
  while (end < heights.length && used + heights[end]! <= avail) used += heights[end++]!
  return end
}

function lastBlockTop(heights: number[], avail: number): number {
  let last = Math.max(0, heights.length - 1)
  while (last > 0 && rowsBetween(heights, last - 1, heights.length - 1) <= avail) last -= 1
  return last
}

// Brings the selected block into the window by the fewest blocks: its own rows (`extent` more blocks: detail rows, a group's
// children), then the next selectable block as a margin when that still fits. The first selectable block puts the
// window back to the top so the board's heading shows again. Revealing the last selectable block also brings in what
// trails it (timeline entries, the collapsed 已完成), never past the block itself.
function revealBlock(heights: number[], avail: number, { start, extent, next, first, last }: { start: number; extent: number; next: number; first: boolean; last: boolean }) {
  let end = next > start && rowsBetween(heights, start, next) <= avail ? next : start + extent
  while (end > start && rowsBetween(heights, start, end) > avail) end -= 1
  if (first && rowsBetween(heights, 0, end) <= avail) top = 0
  else {
    if (start < top) top = start
    while (top < end && rowsBetween(heights, top, end) > avail) top += 1
  }
  if (last) top = Math.max(top, Math.min(start, lastBlockTop(heights, avail)))
}

function run($: EngineInterface, args: string[]) {
  return $.process.run(['node', `${$.plugin.root}/skills/worktree-console/scripts/console.mjs`, ...args], { timeoutMs: 60_000 })
}

// Prints one question's full report through the focus-show mod, never through the model, and only on an explicit press.
// The command carries the tag alone; a result that is not the report gets one toast and no retry.
async function show($: EngineInterface, tag: string) {
  const s = sessions().find(x => x.tag === tag)
  if (!s || !focus.home) {
    $.ui.toast(`${tag} 的題目沒印出，按 9 重印`)
    return
  }
  await $.fs.write(`${focus.home}/show/${encodeURIComponent(tag)}.md`, s.report)
  const res = await $.command.run({ command: 'focus-show', args: tag }).catch(() => null)
  if (!res) $.ui.toast('印不出題目：需要另外安裝 focus-show')
  else if (res.text !== s.report) $.ui.toast(`${tag} 的題目沒印出，按 9 重印`)
}

// 9 on the 待決 frame prints every row's card through focus-show, the same text 「狀況」 prints, never through the model.
const PENDING_GROUPS = [['answer', '要回答'], ['accept', '要驗收'], ['glance', '要看一眼']] as const
export function pendingDocument(rows: Attention[]) {
  return PENDING_GROUPS.flatMap(([group, label]) => {
    const mine = rows.filter(row => (row.group ?? 'answer') === group)
    if (!mine.length) return []
    return [`## ${label}（${mine.length}）`, '', ...mine.flatMap((row, i) => {
      const [head, ...rest] = row.card?.length ? row.card : [row.name]
      return [`${i + 1}. ${head}`, ...rest.map(line => `   ${line}`), '']
    })]
  }).join('\n').trimEnd()
}
async function showPending($: EngineInterface, rows: Attention[]) {
  const tag = '待決'
  const text = pendingDocument(rows)
  if (!focus.home) {
    $.ui.toast('印不出待決：找不到中控台資料夾')
    return
  }
  await $.fs.write(`${focus.home}/show/${encodeURIComponent(tag)}.md`, text)
  const res = await $.command.run({ command: 'focus-show', args: tag }).catch(() => null)
  if (!res) $.ui.toast('印不出待決：需要另外安裝 focus-show')
  else if (res.text !== text) $.ui.toast('待決沒印出，按 9 重印')
}

// The bound task's band is one line of 「狀況」's counts; a press prints 狀況 through focus-show.
export function summaryText(counts: StatusCounts, oldest = true) {
  const accept = `🟠 驗收 ${counts.accept}${oldest && counts.oldest ? `（最久 ${counts.oldest}）` : ' '}`
  return `🔴 回答 ${counts.answer} · ${accept}· 🟡 看一眼 ${counts.glance} · ⚪ 在跑 ${counts.running}`
}
const STATUS_TAG = '狀況'
async function showStatus($: EngineInterface) {
  const dir = focus.taskBoard?.key
  if (!focus.home || !dir) {
    $.ui.toast('印不出狀況：找不到任務資料夾')
    return
  }
  const res = await run($, ['task', 'status', '--dir', dir]).catch(() => null)
  const text = res?.exitCode === 0 ? res.stdout.trimEnd() : ''
  if (!text) {
    $.ui.toast('印不出狀況：task status 沒有回應')
    return
  }
  await $.fs.write(`${focus.home}/show/${encodeURIComponent(STATUS_TAG)}.md`, text)
  const shown = await $.command.run({ command: 'focus-show', args: STATUS_TAG }).catch(() => null)
  if (!shown) $.ui.toast('印不出狀況：需要另外安裝 focus-show')
  else if (shown.text !== text) $.ui.toast('狀況沒印出，再點一次')
}

async function apply($: EngineInterface, next: Focus) {
  // Only the console reads config.json, so another tab never toasts about it.
  // session.start clears preferencesLoaded, so a load or reload re-reads config.json at the first apply even though the panel never went inactive.
  if (next.active && (!focus.active || !preferencesLoaded)) await loadPreferences($)
  if (next.active) {
    const live = [next.current, ...(next.queue ?? []).map(q => q.key)].filter((k): k is string => !!k)
    for (const q of next.queue ?? []) {
      const s = next.sessions?.find(x => x.key === q.key)
      if (known && s && !known.has(q.key)) $.ui.toast(`${s.tag} 進排隊：${truncateColumns(s.question.replace(/\s+/g, ' '), TOAST_MAX)}`)
    }
    known = new Set(live)
  }
  if (commanderFailure && next.commander && commanderVersion(next.commander) !== commanderFailureVersion) commanderFailure = null
  const sameBoard = (focus.taskBoard?.key ?? 'global') === (next.taskBoard?.key ?? 'global')
  // The window keeps its block offset across a poll while rows inserted above push the selection down, out of the list.
  // A selection that was inside the window stays there; one the wheel scrolled out of view is left where it was.
  if (sameBoard && selectionInWindow()) pollFollow = true
  if (!sameBoard) {
    previousSessions = null
    previousCards = null
    events.clear()
    taskSel = null
    legendOverlay = false
    timelineOpen = false
    todoSel = null
    todoCompletedOpen = false
    todoFolded.clear()
    todoShowAll.clear()
    overviewShowAll.clear()
    pendingShowAll = false
    top = 0
    leaveLegend(false)
  }
  const nextSessions = new Set(next.sessions?.map(s => s.sessionId ?? s.key) ?? [])
  const nextCards = new Map(next.taskBoard?.sections?.flatMap(section => section.cards.map(card => [next.taskBoard?.revision !== undefined ? card.key : card.line ? `line:${card.line}` : card.sessionId ? `session:${card.sessionId}` : card.key, { ...card, state: section.key }] as const)) ?? [])
  const record = (key: string, kind: EventKind, at: number | null | undefined, stableKey = key) => {
    if (at == null) return
    const identity = `${next.taskBoard?.key ?? 'global'}:${stableKey}:${kind}:${at}`
    if (seenEvents.has(identity)) return
    seenEvents.add(identity)
    events.set(key, { kind, tick: paneOpen ? 0 : kind === 'arrival' ? 13 : 4 })
  }
  if (previousSessions) for (const s of next.sessions ?? []) if (!previousSessions.has(s.sessionId ?? s.key)) record(s.key, 'arrival', s.at, s.sessionId ?? s.key)
  if (previousCards) for (const [key, card] of nextCards) {
    const prior = previousCards.get(key)
    if (prior && prior.lineState !== 'done' && card.lineState === 'done') record(card.key, 'completion', card.reportAt, key)
    if (prior?.attemptId && card.attemptId !== prior.attemptId) record(card.key, 'arrival', card.at, `${key}:${card.attemptId}`)
  }
  previousSessions = nextSessions
  previousCards = nextCards
  const liveCardKeys = new Set([...nextCards.values()].map(card => card.key))
  for (const key of events.keys()) if (!liveCardKeys.has(key) && !next.sessions?.some(s => s.key === key)) events.delete(key)
  focus = next
  if (!next.taskBoard && (tab === 'task' || tab === 'todo')) showTab('pending')
  // A bound task has only 工作線 and 待辦; a session tab left open from before the binding gives way.
  if (next.taskBoard && tab !== 'task' && tab !== 'todo') showTab('task')
  syncAnimation($, false)
  $.ui.invalidate('ui.render')
}

// An answer that must not replace the bound task on screen: it could not read the task, or it was read before what is shown.
function outdated(next: Focus) {
  const current = focus.taskBoard
  const incoming = next.taskBoard
  if (!current) return false
  if (next.taskReadFailed) return current.key === next.taskReadFailed
  // The ownership records could not be read, so the answer cannot say the task was unbound.
  if (!incoming && next.scopeReason) return true
  if (current.key !== incoming?.key || current.revision === undefined) return false
  return incoming?.revision === undefined || incoming.revision < current.revision
}

// Each `console.mjs focus` costs real CPU, so a slow machine must not stack polls: the timer skips a tick while one runs.
let polling = 0
// Actions whose answer has been applied: a poll that was already reading then may have read from before the action.
let actions = 0
// The older revision the last poll returned: one late answer is dropped, the same one twice means the task really went back.
let olderRevision: number | null = null

async function poll($: EngineInterface) {
  let next: Focus = { active: false }
  const started = actions
  polling += 1
  try {
    next = JSON.parse((await run($, ['focus', ...(sessionId ? ['--session', sessionId] : []), ...(paneOpen && focus.taskBoard?.overview ? ['--pane-open'] : [])])).stdout)
    if (started !== actions) return void poll($)
    const late = outdated(next)
    const older = late ? next.taskBoard?.revision ?? null : null
    const restored = older !== null && older === olderRevision
    olderRevision = older
    if (late && !restored) throw new Error('the task could not be read, or this answer is older than the screen')
    failedPolls = 0
    lastGoodAt = await $.clock.now()
  } catch {
    lastFailedAt = await $.clock.now()
    // A command that failed or timed out says nothing about the console; only an answer of {active:false} may blank a bound task panel.
    if (focus.taskBoard || (focus.active && failedPolls + 1 < STANDALONE_FAILURES)) {
      failedPolls += 1
      $.ui.invalidate('ui.render')
      return
    }
    failedPolls = 0
  } finally {
    polling -= 1
  }
  await apply($, next)
}

async function act($: EngineInterface, args: string[]) {
  const board = focus.taskBoard?.key
  try {
    const next: Focus = JSON.parse((await run($, args)).stdout)
    actions += 1
    if (board !== focus.taskBoard?.key) return
    if (outdated(next)) return void (polling || poll($))
    await apply($, next)
  } catch {
    $.ui.toast('操作沒有完成，請再按一次')
  }
}

function showTab(t: Tab) {
  tab = t
  sel = t === 'task' || t === 'todo' ? null : t === 'pending' ? (focus.current ?? null) : (rowsOf(t)[0]?.key ?? null)
  if (t === 'task' && !taskCards().some(card => card.key === taskSel)) taskSel = taskCards()[0]?.key ?? null
  if (t === 'todo' && !todoLayout().keys.includes(todoSel ?? '')) todoSel = todoLayout().keys[0] ?? null
  held = null
  top = 0
  leaveLegend(false)
  follow = true
}

// The ring resolves a key against the drawing on screen and keeps only the index, so a focus asked before a tab's
// new drawing lands on whatever takes that index there (an unselected card's number). A tab reset or a reopen stays
// pending until a focus asked a frame after a drawing lands with no newer drawing in between; the engine refusing it
// REPIN_TRIES times in a row, or a pane without the keys, ends it. Our own `$.ui.focus` does not come back through our
// `ui.focus` hook, so the held index is written where it is asked.
let repin = false
let repinTries = 0
let repinGen = 0
let drawing = 0
const FRAME_MS = 50
const REPIN_TRIES = 10
const startRepin = () => ((repin = true), (repinTries = 0), (repinGen += 1))

async function focusSel($: EngineInterface, at: number, gen: number) {
  if (at !== drawing) return
  const endRepin = () => void (gen === repinGen && (repin = false))
  const pane = (await $.ui.panes().catch(() => [])).find(p => p.id === PANE)
  const chosen = tab === 'task' ? taskSel : tab === 'todo' ? todoSel : sel
  if (!chosen || !pane?.isFocused) return endRepin()
  const want = tab === 'todo' ? chosen : `name:${chosen}`
  const res = await $.ui.focus({ requestId: PANE, key: want }).catch(() => ({ deny: 'failed' }))
  if (!res.deny && at === drawing) return void ((held = ring.indexOf(want)), endRepin())
  if (res.deny && ++repinTries >= REPIN_TRIES) return endRepin()
  $.ui.invalidate('ui.render')
}

export type CloseStep = 'legend' | 'close'
// A person's close first steps back out of the legend; the pane closes on the next one.
export function closeStep({ legend, person }: { legend: boolean; person: boolean }): { step: CloseStep; refusal: boolean } {
  if (person && legend) return { step: 'legend', refusal: true }
  return { step: 'close', refusal: false }
}

async function openPane($: EngineInterface) {
  legendOverlay = false
  showTab(focus.taskBoard ? 'task' : 'pending')
  startRepin()
  // Asked within the press itself, so the engine seats the pane at any width; an open after an await counts as unasked.
  // A bound task's legend promises Esc 返回, which the host only delivers as a person's close when the pane asks for it.
  const opened = $.ui.open({ id: PANE, title: PANE_TITLE, focus: true, ...(focus.taskBoard ? { closeOnEscape: true } : {}) })
  await loadPreferences($)
  $.ui.invalidate('ui.render')
  await opened
  // The pane takes the keys back only now (the band's `0` held them), its ring still on the old tab's index.
  startRepin()
  $.ui.invalidate('ui.render')
}

// Selecting a card only opens detail. Sending or showing is an explicit detail action.
async function pickCard($: EngineInterface, s: Session) {
  sel = s.key
  follow = true
  if (!forkView() && s.pending && s.key !== focus.current) await act($, ['focus-pick', s.key])
  $.ui.invalidate('ui.render')
  const res = await $.ui.focus({ requestId: PANE, key: `name:${s.key}` }).catch(() => ({ deny: 'failed' }))
  if (!res.deny) held = ring.indexOf(`name:${s.key}`)
}

// Explicit detail action prints the question; a pending item switches the band first.
async function printCard($: EngineInterface, s: Session) {
  sel = s.key
  if (s.pending && s.key !== focus.current) await act($, ['focus-pick', s.key])
  void show($, s.tag)
  $.ui.invalidate('ui.render')
}

// The 封存 tab's button: runs `console.mjs unarchive` straight from the mod, so nothing reaches the conversation.
async function unarchiveCard($: EngineInterface, s: Session) {
  try {
    await run($, ['unarchive', s.tag])
  } catch {}
  await poll($)
}

const countsText = () => {
  const count = (s: Status) => sessions().filter(x => !x.archived && x.status === s).length
  return !forkView() && refined() ? `工作中 ${count('執行中')} · 已回覆 ${count('回覆完畢')}` : `執行中 ${count('執行中')}  回覆完畢 ${count('回覆完畢')}`
}

// takeover cannot rename the Claude session it runs in; it leaves the title here and this pane's mod runs /rename once the turn ends.
async function applyRename($: EngineInterface) {
  // /clear gives the tab a new session without starting this mod again.
  const sid = await $.session.id().catch(() => '') || sessionId
  if (!sid) return
  if (sessionId) sessionId = sid
  const home = await consoleHomeOf($)
  const file = `${home}/renames/${sid}.json`
  let request: { title?: unknown }
  try { request = JSON.parse(await $.fs.read(file)) } catch { return }
  await $.fs.remove(file).catch(() => {})
  if (typeof request.title !== 'string' || !request.title.trim()) return
  await $.command.run({ command: 'rename', args: request.title }).catch((error: unknown) => $.ui.toast(`session 改名失敗，請打 /rename ${request.title}：${String(error)}`))
}

// The worktree-console focus band: polls `console.mjs focus`, draws the question on screen, the queue, the side pane and the counts.
export const register: Register = on => {
  on('turn.complete', async ($, e, next) => {
    // Not awaited: a command run inside a hook the turn waits on is refused; it queues for when the session is idle.
    if (!e.agentId) void applyRename($)
    return next(e)
  })
  on('session.start', async ($, e, next) => {
    bandKey = null
    paneKeys = []
    visibleTasks = []
    paneOpen = false
    commanderVisible = false
    preferencesLoaded = false
    pollFollow = false
    userScrolled = false
    failedPolls = 0
    lastGoodAt = 0
    olderRevision = null
    lastFailedAt = 0
    timelineOpen = false
    taskSel = null
    todoSel = null
    todoCompletedOpen = false
    todoFolded.clear()
    todoShowAll.clear()
    overviewShowAll.clear()
    pendingShowAll = false
    detailOffset = 0
    detailIdentity = null
    held = null
    previousCards = null
    previousSessions = null
    events.clear()
    seenEvents.clear()
    animation?.cancel()
    animation = null
    animationTick = 0
    if ((await $.env.get('ORCA_TERMINAL_HANDLE')) || (await $.env.get('HERDR_ENV')) === '1' || (await $.env.get('REX_BLOCK'))) {
      sessionId = await $.session.id().catch(() => '')
      void poll($)
      $.clock.every(POLL_MS, () => {
        tick += 1
        if (polling === 0 && (focus.active || tick % IDLE_EVERY === 0)) void poll($)
      })
    }
    return next(e)
  })

  // The engine walks ↑↓ one Button back or forth through the pane, keeping its place by index: a step from where it held is one card up or down.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (tab === 'todo') {
      // ↑↓ walk the 待辦 rows and stop at both ends; leaving the list goes on to the commander buttons.
      const keys = todoLayout().keys
      const n = ring.length
      const to = ring.indexOf(e.element ?? '')
      const from = held ?? -1
      const dir = e.origin.kind !== 'person' || to < 0 || from < 0 ? 0 : to === (from + 1) % n ? 1 : to === (from - 1 + n) % n ? -1 : 0
      const i = keys.indexOf(todoSel ?? '')
      if (i >= 0 && keys.includes(heldKey() ?? '') && trailingStep(dir, i === keys.length - 1)) {
        $.ui.invalidate('ui.render')
        const stay = keys[i]!
        const res = await next({ ...e, element: stay })
        if (!res.deny) held = ring.indexOf(stay)
        return res
      }
      const target = dir !== 0 && i >= 0 && keys.includes(heldKey() ?? '') && !(focus.commander && !keys.includes(e.element ?? '')) ? keys[Math.max(0, Math.min(keys.length - 1, i + dir))] : keys.find(key => key === e.element)
      if (!target) {
        const res = await next(e)
        if (!res.deny) held = to < 0 ? null : to
        return res
      }
      todoSel = target
      follow = true
      $.ui.invalidate('ui.render')
      const res = await next({ ...e, element: target })
      if (!res.deny) held = ring.indexOf(target)
      return res
    }
    const m = /^(num|name):(.+)$/.exec(e.element ?? '')
    const rows = tab === 'task' ? taskCards() : rowsOf(tab)
    const chosen = tab === 'task' ? taskSel : chosenOf(rowsOf(tab))
    const n = ring.length
    const to = ring.indexOf(e.element ?? '')
    const from = held !== null && held >= 0 && held < n ? held : null
    const dir =
      e.origin.kind !== 'person' || to < 0 ? 0 : from === null ? (to === 0 ? 1 : to === n - 1 ? -1 : 0) : to === (from + 1) % n ? 1 : to === (from - 1 + n) % n ? -1 : 0
    const i = rows.findIndex(r => r.key === chosen)
    // Focus still on the selected card, wherever the ring would send it next.
    const onCard = tab === 'task' && dir !== 0 && heldKey() === `name:${chosen}`
    // A selected card taller than the window is read row by row before ↑↓ leave it, and the last card also reads
    // what trails it, before any move on to the commander buttons.
    const span = onCard && taskWindow?.span ? taskWindow.span : null
    const reading = span && taskWindow && (dir === 1 ? windowEnd(taskWindow.heights, top, taskWindow.avail) <= span[1] : top > span[0])
    if (reading) top += dir
    if (reading || onCard && trailingStep(dir, i === rows.length - 1)) {
      $.ui.invalidate('ui.render')
      const stay = `name:${chosen}`
      const res = await next({ ...e, element: stay })
      if (!res.deny) held = ring.indexOf(stay)
      return res
    }
    const repinning = !!m && e.origin.kind !== 'person' && repin && i >= 0
    const target = repinning ? rows[i] : dir !== 0 && i >= 0 && !(focus.commander && !m) && !/^(commander:|density$|legend$)/.test(heldKey() ?? '') ? rows[Math.max(0, Math.min(rows.length - 1, i + dir))] : rows.find(r => r.key === m?.[2])
    if (!target) {
      const res = await next(e)
      if (!res.deny) held = to < 0 ? null : to
      return res
    }
    if (tab === 'task') taskSel = target.key
    else sel = target.key
    follow = true
    // On the session tabs the selected card's actions sit right after its name, so a move shifts the ring under the index the engine keeps.
    if (forkView() && !dense && target.key !== chosen) startRepin()
    $.ui.invalidate('ui.render')
    const want = `name:${target.key}`
    const res = await next({ ...e, element: want })
    if (!res.deny) held = ring.indexOf(want)
    return res
  })

  // The pane keeps its own window over the cards, the keys line riding after the last one: the wheel moves a card, a page key a screenful.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (focus.active && taskWindow && (tab === 'task' || tab === 'todo')) {
      const { heights, avail } = taskWindow
      const page = !e.pointer && Math.abs(e.by) >= e.bodyRows
      const before = top
      // The render clamps to the end of its own window, whose height can change as the legend follows what scrolls in.
      top = Math.max(0, Math.min(heights.length - 1, top + Math.sign(e.by) * (page ? Math.max(1, windowEnd(heights, top, avail) - top) : 1)))
      if (Math.min(top, lastBlockTop(heights, avail)) !== Math.min(before, lastBlockTop(heights, avail))) userScrolled = true
      $.ui.invalidate('ui.render')
      return {}
    }
    if (!focus.active || !frame || tab === 'task' || tab === 'todo') return next(e)
    const rows = rowsOf(tab)
    const page = !e.pointer && Math.abs(e.by) >= e.bodyRows
    top += Math.sign(e.by) * (page ? Math.max(1, endOf(rows, top) - top) : 1)
    clampTop(rows)
    $.ui.invalidate('ui.render')
    return {}
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      const { step, refusal } = closeStep({ legend: legendOverlay, person: e.origin.kind === 'person' })
      if (step === 'legend') {
        legendOverlay = false
        $.ui.invalidate('ui.render')
        return refusal ? { value: undefined } : undefined
      }
      paneOpen = false
      paneKeys = []
      visibleTasks = []
      commanderVisible = false
      syncAnimation($, true)
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    taskWindow = null
    if (!focus.active) {
      paneOpen = false
      paneKeys = []
      visibleTasks = []
      commanderVisible = false
      syncAnimation($)
      return <Text color={BOARD_THEME.text3}>中控台沒有在專注模式</Text>
    }
    const cols = e.props.bodyColumns
    const modern = refined()
    const theme = THEMES[appearance.theme]
    const dock = e.props.placement === 'dock'
    paneOpen = true
    visibleTasks = []
    commanderVisible = !!focus.commander
    const rows = tab === 'task' || tab === 'todo' ? [] : rowsOf(tab)
    const chosen = chosenOf(rows)
    if (!forkView()) {
      frame = dock ? { cols, avail: Math.max(1, e.props.scroll.bodyRows - CHROME) } : null
      if (chosen !== sel) (sel = chosen), (follow = true)
      if (follow) reveal(rows, rows.findIndex(r => r.key === chosen))
      follow = false
      clampTop(rows)
      const end = endOf(rows, top)
      paneKeys = rows.slice(top, end).map(r => r.key)
      syncAnimation($)
      ring = [...TABS.map(x => `tab:${x.id}`), ...rows.flatMap((r, i) => [...(numberOf(tab, i) ? [`num:${r.key}`] : []), `name:${r.key}`])]
      const at = (drawing += 1)
      if (repin) {
        const gen = repinGen
        $.clock.after(FRAME_MS, () => void focusSel($, at, gen))
      }
      const tabLabels = TABS.map(x => `${modern && cols < 46 && x.id !== tab ? '' : `${x.label} `}${rowsOf(x.id).length}`)
      const tabIndex = TABS.findIndex(x => x.id === tab)
      const tabStart = TABS.slice(0, tabIndex).reduce((n, x, i) => n + columns(`${x.key}: ${tabLabels[i]}`) + 2, 0)
      const tabWidth = Math.min(Math.max(0, cols - tabStart), columns(`${TABS[tabIndex]!.key}: ${tabLabels[tabIndex]}`))
      const tabs = <Box key="tabs" flexDirection="row" columnGap={2} marginBottom={modern ? 0 : 1} height={modern ? 1 : undefined} flexShrink={modern ? 0 : undefined} overflow={modern ? 'hidden' : undefined}>
        {TABS.map((x, i) => <Button key={`tab:${x.id}`} hotkey={x.key} label={tabLabels[i]!} plain dimColor={x.id !== tab} onPress={() => {
          showTab(x.id)
          startRepin()
          $.ui.invalidate('ui.render')
        }} />)}
      </Box>
      const hidden = tab === 'hidden'
      const press = (r: Session) => hidden ? unarchiveCard($, r) : printCard($, r)
      const inner = Math.max(1, cols - 6)
      const card = (r: Session, i: number) => {
        const isSel = r.key === chosen
        const num = numberOf(tab, i)
        const cell = statusCell(r.status, animationTick, { primary: r.key === primaryKey(), animated: appearance.motion })
        const stageWord = modern && r.stage !== '—' && r.stage !== '未開工' ? r.stage : ''
        const stageInHeader = !!stageWord && cols >= 46
        const tagRoom = modern ? inner - 13 - (hidden ? 10 : 0) - (stageInHeader ? 7 : 0) : inner - columns(` ${r.status} `) - columns(` ${r.stage} `) - 3 - (hidden ? columns('取消封存') + 2 : 0)
        const tag = truncateColumns(r.tag, Math.max(1, tagRoom))
        const summary = truncateColumns(r.summary, modern ? cols <= 36 ? 15 : SUMMARY_MAX : Math.min(SUMMARY_MAX, inner))
        const room = inner - columns(summary) - CORNER_GAP - (stageWord && !stageInHeader ? columns(stageWord) + 3 : 0)
        const repo = tab === 'pending' && room >= REPO_MIN && !(modern && cols <= 36) ? truncateColumns(r.repo, room) : ''
        const stage = <Text backgroundColor={STAGE_BG[r.stage] ?? '#303030'} color={TAG_FG} wrap="truncate-end">{` ${r.stage} `}</Text>
        return <Box key={`card:${r.key}`} flexDirection="column" flexShrink={0} borderStyle={isSel ? 'double' : 'round'} borderColor={modern ? isSel ? theme.accent : theme.border : isSel ? 'cyanBright' : '#7a7a7a'} paddingX={2}>
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexDirection="row">
              {modern ? <Box key={`number:${r.key}`} width={3} flexShrink={0} overflow="hidden">{num ? <Button key={`num:${r.key}`} hotkey={num} label="" plain onPress={() => pickCard($, r)} /> : <Text>   </Text>}</Box> : num && <Button key={`num:${r.key}`} hotkey={num} label="" plain onPress={() => pickCard($, r)} />}
              {modern && <Box flexDirection="row"><Box key={`status:${r.key}`} flexDirection="row" width={8} flexShrink={0}><Text color={theme[cell.glyphColor]}>{cell.glyph}</Text><Text color={theme[cell.color]}>{` ${cell.label}${' '.repeat(Math.max(0, 6 - columns(cell.label)))}`}</Text></Box><Text>  </Text></Box>}
              {hidden && <Text color={modern ? theme.fg : undefined}>{`${tag}  `}</Text>}
              <Button key={`name:${r.key}`} label={hidden ? '取消封存' : tag} plain autoFocus={isSel ? true : undefined} onPress={() => press(r)} />
              {!modern && <Text>  </Text>}
              {!modern && <Text backgroundColor={STATUS_BG[r.status]} color={TAG_FG} wrap="truncate-end">{` ${r.status} `}</Text>}
            </Box>
            {!modern && stage}
            {stageInHeader && <Box key={`stage:${r.key}`} width={columns(stageWord)} flexShrink={0} marginLeft={1}><Text color={theme.dim}>{stageWord}</Text></Box>}
          </Box>
          <Text dimColor={!modern} color={modern ? theme.dim : undefined} wrap="truncate-end">{truncateColumns(r.question.replace(/\s+/g, ' ').trim(), inner)}</Text>
          <Box flexDirection="row" justifyContent="space-between">
            <Box key={`corner:${r.key}`} flexDirection={modern ? 'row' : undefined} flexShrink={modern ? 0 : undefined}>
              {modern ? <Text wrap="truncate-end" color={theme.dim}>{stageInHeader || !stageWord ? repo : `${stageWord}${repo ? ` · ${repo}` : ''}`}</Text> : <Text color={CORNER_FG} wrap="truncate-end">{repo || ' '}</Text>}
            </Box>
            <Box key={`summary:${r.key}`} flexDirection={modern ? 'row' : undefined} flexShrink={modern ? 0 : undefined}>
              <Text color={modern ? undefined : CORNER_FG} wrap="truncate-end">{modern ? leadNumbers(Text, summary, theme) : summary}</Text>
            </Box>
          </Box>
        </Box>
      }
      const empty = <Box key="empty" width={cols} borderStyle="round" borderColor={modern ? theme.border : EMPTY_BORDER} paddingY={1}>
        <Text dimColor={!modern} color={focus.scopeReason ? theme.error : modern ? theme.dim : undefined}>{focus.scopeReason ?? `${' '.repeat(Math.max(0, Math.floor((cols - 2 - columns(EMPTY)) / 2)))}${EMPTY}`}</Text>
      </Box>
      const body = rows.slice(top, end).flatMap((r, j) => {
        const i = top + j
        const out = []
        if (tab !== 'pending' && (j === 0 || r.repo !== rows[i - 1]!.repo)) {
          const tail = ` 共 ${sessions().filter(x => x.repo === r.repo).length} 個`
          out.push(<Box key={`repo:${r.repo}`} flexShrink={0} marginTop={j === 0 ? 0 : 1}>
            {modern
              ? <Text wrap="truncate-end"><Text color={theme.dim}>{'── '}</Text><Text color={theme.fg}>{r.repo}</Text><Text color={theme.dim}>{` ${'─'.repeat(Math.max(2, cols - columns(r.repo) - columns(tail) - 4))}${tail}`}</Text></Text>
              : <Text dimColor wrap="truncate-end">{`── ${r.repo} ${'─'.repeat(Math.max(2, cols - columns(r.repo) - columns(tail) - 4))}${tail}`}</Text>}
          </Box>)
        }
        out.push(card(r, i))
        return out
      })
      const offscreen = (key: string, part: Session[], from: number) => <Box key={key} height={0} flexShrink={0} overflow="hidden">
        {part.flatMap((r, j) => [
          ...(numberOf(tab, from + j) ? [<Button key={`num:${r.key}`} hotkey={numberOf(tab, from + j)} label="" plain onPress={() => pickCard($, r)} />] : []),
          <Button key={`name:${r.key}`} label="" plain onPress={() => press(r)} />,
        ])}
      </Box>
      return <Box flexDirection="column" height={dock ? e.props.scroll.bodyRows : undefined} {...(modern && 'bg' in theme ? { backgroundColor: theme.bg } : {})}>
        {tabs}
        {modern && <Text color={theme.border}>{'─'.repeat(Math.min(cols, tabStart))}<Text color={theme.accent}>{'━'.repeat(tabWidth)}</Text>{'─'.repeat(Math.max(0, cols - tabStart - tabWidth))}</Text>}
        <Box key="cards" flexDirection="column" flexShrink={1} overflow="hidden">
          {offscreen('above', rows.slice(0, top), 0)}
          {rows.length === 0 ? empty : body}
          {offscreen('below', rows.slice(end), end)}
        </Box>
        {top >= lastTop(rows) && <Box key="footer" flexShrink={0} marginTop={1} paddingLeft={1}>
          <Text dimColor={!modern} color={modern ? theme.dim : undefined}>{modern ? 'qwer 切分頁 · 1-9,0/↑↓ 選卡片' : 'qwer 切分頁　1-9,0/↑↓ 選卡片'}</Text>
        </Box>}
      </Box>
    }
    const denseHeight = Math.min(8, Math.max(4, Math.floor(e.props.scroll.bodyRows / 3)))
    // The engine keeps its place by index. When the focus sat on the selected row and a poll takes that row away or
    // moves it, the pin puts the focus back on the selection once this drawing has landed, so ↓ moves from there.
    const selectionKey = () => tab === 'todo' ? todoSel : tab === 'task' ? taskSel && `name:${taskSel}` : sel && `name:${sel}`
    const focusOnSelection = held !== null && heldKey() === selectionKey()
    const pinMovedSelection = () => {
      const key = selectionKey()
      if (focusOnSelection && key && ring.indexOf(key) !== held) startRepin()
    }
    // A selection a poll took away hands over to the first row, and legend reading ends.
    // On 待辦 the 工作線 selection only changes in the background; the open tab's reading and focus stay put.
    if (focus.taskBoard && !taskCards().some(card => card.key === taskSel)) {
      const gone = taskSel
      taskSel = taskCards()[0]?.key ?? null
      if (tab === 'task' && gone !== null) leaveLegend()
    }
    const meanings = new Map<string, string>()
    const remember = (glyph: string, meaning: string) => {
      // Explain only present animation families, without animating the legend itself.
      // A session that waits on the owner (等你) is the one that may alternate; a waiting todo item stays a plain ◊.
      const answering = meaning === '等你'
      if (meaning === '執行中') meaning = '工作中'
      if (meaning === '等你') meaning = '待回答'
      const symbol = meaning === '工作中' ? '✳'
        : meaning === '新到' ? '◊⋄／⊛· → 狀態圖標'
        : answering && (glyph === '◊' || glyph === '⋄') ? '◊⋄ 交替＝目前要回答'
        : glyph === '⊛' ? '⊛ 明暗＝待授權'
        : meaning === '剛完成' ? '◜ ◝ ◞ ◟ → ✓'
        : meaning === 'handoff 撰寫中' ? '⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏' : glyph
      const prior = meanings.get(symbol)
      meanings.set(symbol, prior && prior !== meaning && !prior.includes(meaning) ? `${prior}／${meaning}` : prior ?? meaning)
    }
    const bodyRows = e.props.scroll.bodyRows
    const taskPanel = (tab === 'task' || tab === 'todo') && !!focus.taskBoard
    const denseRows = taskPanel ? 0 : dense && byKey(chosen) ? denseHeight : 0
    // The task panel adds a row for 整理文件／清舊線; the six buttons beside the status leave it too little room even at 80.
    const upkeepRows = focus.commander && taskPanel ? 1 : 0
    const stripRows = !focus.commander ? 0 : (cols >= 80 ? 1 : 2) + upkeepRows
    const baseAvail = Math.max(0, bodyRows - CHROME - 1 - stripRows - denseRows)
    frame = dock && tab !== 'task' && tab !== 'todo' ? { cols, avail: baseAvail } : null
    if (chosen !== sel) (sel = chosen), (follow = true)
    const requestedTop = top
    let showFooter = false
    let end = rows.length
    const sessionTab = tab !== 'task' && tab !== 'todo'
    paneKeys = []
    // Reserve visible legend families before determining the tail window; never shrink after drawing.
    // The task tabs keep their own window over `top`, so this one leaves it alone there.
    for (let reserved = 0; sessionTab && reserved <= baseAvail; reserved++) {
      top = requestedTop
      if (frame) {
        frame.avail = baseAvail - reserved
        frame.listAvail = frame.avail
      }
      if (follow) reveal(rows, rows.findIndex(r => r.key === chosen))
      clampTop(rows)
      showFooter = top >= lastTop(rows)
      if (frame) frame.listAvail = Math.max(0, frame.avail - (showFooter ? FOOT : 0))
      if (follow) reveal(rows, rows.findIndex(r => r.key === chosen))
      clampTop(rows)
      end = endOf(rows, top)
      let listRow = 0
      meanings.clear()
      paneKeys = rows.slice(top, end).flatMap((r, j) => {
        const i = top + j
        const rule = tab !== 'pending' && (j === 0 || r.repo !== rows[i - 1]!.repo) ? j === 0 ? 1 : 2 : 0
        listRow += rule
        const visible = !frame || inViewport(listRow, frame.listAvail ?? frame.avail)
        listRow += blockRows(rows, i, top, cols) - rule
        if (!visible) return []
        remember(statusIcon(r.status, 0, { animated: false }).glyph, r.status === '等待回應' ? '等你' : r.status)
        const event = events.get(r.key)
        if (event) remember(eventIcon(event.kind, 0).glyph, event.kind === 'arrival' ? '新到' : '剛完成')
        return [r.key]
      })
      const legendRows = legendOpen ? meanings.size + (focus.commander ? 2 : 0) : 0
      if (!frame || legendRows <= reserved) break
    }
    // The 本視窗 strip can leave a session list less than one card (its rows, plus the repo rule on the tabs that have one)
    // after the footer and the legend are reserved; then only the tabs, the notice and the strip are drawn.
    const cardAt = rows[Math.min(top, rows.length - 1)]
    const neededRows = cardAt ? cardRows(cardAt) + (tab !== 'pending' ? 1 : 0) : 0
    const tooShort = !!frame && sessionTab && !!focus.commander && !!cardAt && (frame.listAvail ?? frame.avail) < neededRows
    if (tooShort) paneKeys = []
    if (sessionTab) {
      follow = false
      syncAnimation($, true)
    }
    const commanderKeys = focus.commander && !commanderSending ? [
      ...(!focus.commander.handoffBlocked && (!focus.commander.handoff || ['confirmed', 'failed'].includes(focus.commander.handoff.state)) ? ['commander:handoff'] : []),
      ...(!focus.commander.sayBlocked ? ['commander:say-status', 'commander:say-continue'] : []),
      ...(focus.commander.recommend ? ['commander:recommend'] : []),
      ...(taskPanel && !focus.commander.sayBlocked ? ['commander:say-align', 'commander:say-tidy'] : []),
    ] : []
    ring = [...TABS.map(x => `tab:${x.id}`), ...rows.flatMap((r, i) => [
      ...(numberOf(tab, i) ? [`num:${r.key}`] : []), `name:${r.key}`,
      ...(!dense && r.key === chosen && i >= top && i < end ? [`show:${r.key}`, ...(r.archived ? [`unarchive:${r.key}`] : [])] : []),
    ]), ...(dense && chosen ? [`show:${chosen}`, ...(byKey(chosen)?.archived ? [`unarchive:${chosen}`] : [])] : []), ...commanderKeys, 'density', 'legend', 'presence']
    if (tooShort) ring = [...TABS.map(x => `tab:${x.id}`), ...commanderKeys]
    else if (sessionTab) pinMovedSelection()
    const tabLabels = TABS.map(x => `${x.label} ${rowsOf(x.id).length}`)
    const tabs = (
      <Box key="tabs" flexDirection="row" columnGap={2} marginBottom={1} flexShrink={0}>
        {TABS.map((x, i) => (
          <Button
            key={`tab:${x.id}`}
            hotkey={x.key}
            label={tabLabels[i]!}
            plain
            dimColor={x.id !== tab}
            onPress={() => {
              showTab(x.id)
              startRepin()
              $.ui.invalidate('ui.render')
            }}
          />
        ))}
      </Box>
    )
    const pickTaskTab = (id: 'task' | 'todo') => {
      showTab(id)
      startRepin()
      $.ui.invalidate('ui.render')
    }
    // Every tab reserves its walls and ⋄ marks, so the selected one is framed without shifting any label.
    // 「↑ N 項」 on a rule: N bold, the rest quiet. When the rule is too short the unit goes first, then the whole mark;
    // a bare arrow says something is out of the window but no group or item is.
    const ruleTail = (room: number, mark: RuleMark, fill = '─') => {
      const forms = !mark.show ? [] : mark.n ? [[`${mark.arrow} `, `${mark.n}`, '']] : [[mark.arrow, '', '']]
      const form = forms.find(parts => parts.reduce((n, part) => n + width(part), 0) + 1 <= room)
      const used = form ? form.reduce((n, part) => n + width(part), 0) + 1 : 0
      // Siblings of the rule's own row, not a fragment: the host stacks a fragment's children in a column.
      return [
        <Text key="rule-fill" color={BOARD_THEME.text3}>{fill.repeat(Math.max(0, room - used)) + (form ? ' ' : '')}</Text>,
        form && <Text key="rule-arrow" color={BOARD_THEME.text3}>{form[0]}</Text>,
        form?.[1] && <Text key="rule-count" color={BOARD_THEME.text1} bold>{form[1]}</Text>,
        form?.[2] && <Text key="rule-unit" color={BOARD_THEME.text3}>{form[2]}</Text>,
      ]
    }
    // These sit after everything else the pane draws: the host walks ↑↓ through every Button, drawn or not, and the ring has no place for them.
    const taskTabKeys = <Box key="tab-keys" height={0} overflow="hidden" flexShrink={0}>
      {TASK_TABS.map(item => <Button key={`tab-key:${item.id}`} hotkey={item.key} label="" plain onPress={() => pickTaskTab(item.id)} />)}
    </Box>
    const taskTabs = (above: RuleMark) => {
      const overview = focus.taskBoard?.overview
      const todoCount = overview ? overview.sections.reduce((n, section) => n + section.rows.length, 0) : todoLayout().live.length
      const labels = TASK_TABS.map(item => item.id === 'todo' ? `${item.label} ${todoCount}` : item.label)
      const active = Math.max(0, TASK_TABS.findIndex(item => item.id === tab))
      const left = 1 + labels.slice(0, active).reduce((n, label) => n + width(label) + 9, 0)
      const span = width(labels[active]!) + 8
      return <Box key="task-tabs" flexDirection="column" height={TASK_CHROME} flexShrink={0}>
        <Box key="tabs" flexDirection="row" height={1} flexShrink={0}>
          <Text> </Text>
          {TASK_TABS.map((item, i) => {
            const shown = item.id === tab
            const wall = shown ? '│' : ' '
            const gem = shown ? '⋄' : ' '
            return <Box key={`tab-slot:${item.id}`} flexDirection="row" flexShrink={0}>
              <Text color={BOARD_THEME.ornament}>{`${i ? ' ' : ''}${wall} ${gem} `}</Text>
              {shown && <Text color={BOARD_THEME.text1} bold>{labels[i]!}</Text>}
              <Button key={`tab:${item.id}`} label={shown ? '' : labels[i]!} plain dimColor={!shown} onPress={() => pickTaskTab(item.id)} />
              <Text color={BOARD_THEME.ornament}>{` ${gem} ${wall}`}</Text>
            </Box>
          })}
        </Box>
        <Box key="tab-rule" flexDirection="row" height={1} flexShrink={0}>
          <Text color={BOARD_THEME.text3}>{'─'.repeat(left)}</Text>
          <Text color={BOARD_THEME.ornament}>{`┘${' '.repeat(span - 2)}└`}</Text>
          {ruleTail(Math.max(0, cols - left - span), above)}
        </Box>
      </Box>
    }
    const toggle = async (kind: 'dense' | 'legend') => {
      if (kind === 'dense') dense = !dense
      else if (tab === 'task' || tab === 'todo') legendOverlay = !legendOverlay
      else {
        legendOpen = !legendOpen
      }
      leaveLegend()
      await $.store.set('panel-v2', { dense, legendOpen, used: true })
      $.ui.invalidate('ui.render')
      // The overlay takes the selected row away, so the keys (Esc included) follow it to its own button and back.
      if (kind === 'legend' && (tab === 'task' || tab === 'todo')) {
        const back = tab === 'task' ? taskSel && `name:${taskSel}` : todoSel
        const target = legendOverlay ? 'legend' : back
        if (target) await $.ui.focus({ requestId: PANE, key: target }).catch(() => {})
      }
    }
    const densityLabel = dense ? '一般' : '密集'
    const controlButtons = [
      <Button key="density" hotkey="d" label={densityLabel} plain onPress={() => toggle('dense')} />,
      <Button key="legend" hotkey="l" label="圖例" plain onPress={() => toggle('legend')} />,
      ...(awayNote() ? [<Text key="away-note" color={BOARD_THEME.blocked}>{awayNote()}</Text>] : []),
      <Button key="presence" label={presenceLabel()} plain onPress={() => void presencePress($)} />,
    ]
    const staleNote = staleHint()
    const controls = <Box key="panel-controls" height={1} flexDirection="row" columnGap={2} flexShrink={0}>{controlButtons}{!!staleNote && <Text color={BOARD_THEME.blocked}>{staleNote}</Text>}{!!focus.quota && <Text key="quota" color={BOARD_THEME.blocked} wrap="truncate-end">{focus.quota}</Text>}</Box>
    const commanderStrip = () => {
      const c = focus.commander
      if (!c) return null
      const cap = cols >= 46 ? 1 : 0
      // The task panel pads a chip only on the side where its label ends in a narrow character, as the demo does; a wide one already fills its cell.
      // The session tabs keep the uniform one cell on each side.
      const padOf = (label: string) => taskPanel ? [width([...label][0]!) === 1 ? 1 : 0, width([...label].at(-1)!) === 1 ? 1 : 0] as const : [1, 1] as const
      const handoffLabel = '寫交接文件'
      const chipWidth = (label: string) => width(label) + padOf(label)[0] + padOf(label)[1] + cap * 2
      const rowWidth = (list: string[]) => list.reduce((sum, label) => sum + chipWidth(label), 0) + list.length - 1
      // The 照推薦 slot is always reserved, so the others stay put when a recommendation shows up or goes.
      const buttonsWidth = rowWidth([handoffLabel, '狀況', '繼續', '照推薦'])
      const button = (key: string, label: string, disabled: boolean, args: string[]) => {
        const [left, right] = padOf(label)
        return (
        <Box key={`commander-box:${key}`} width={chipWidth(label)} height={1} flexDirection="row" flexShrink={0}>
          {disabled ? (taskPanel ? <Box key={`commander-chip:${key}`} flexDirection="row" height={1} flexShrink={0}>
            {!!cap && <Text color={BOARD_THEME.S0}>▐</Text>}
            <Text color={BOARD_THEME.text3}>{`${' '.repeat(left)}${label}${' '.repeat(right)}`}</Text>
            {!!cap && <Text color={BOARD_THEME.S0}>▌</Text>}
          </Box> : <Text color={BOARD_THEME.text3}>{`${' '.repeat(cap)} ${label} ${' '.repeat(cap)}`}</Text>) : taskPanel ? <Box key={`commander-chip:${key}`} flexDirection="row" height={1} flexShrink={0}>
            {!!cap && <Text color={BOARD_THEME.button}>▐</Text>}
            <Box key={`commander-fill:${key}`} backgroundColor={BOARD_THEME.button} hover={{ backgroundColor: BOARD_THEME.buttonHover }} flexDirection="row">
              {!!left && <Text color={BOARD_THEME.text1}> </Text>}
              <Button key={`commander:${key}`} label={label} plain hover={{ backgroundColor: BOARD_THEME.buttonHover }} onPress={() => commanderPress($, args)} />
              {!!right && <Text color={BOARD_THEME.text1}> </Text>}
            </Box>
            {!!cap && <Text color={BOARD_THEME.button}>▌</Text>}
          </Box> : <>
            {!!cap && <Text color={BOARD_THEME.button} hover={{ color: BOARD_THEME.buttonHover }}>▐</Text>}
            <Box key={`commander-fill:${key}`} backgroundColor={BOARD_THEME.button} hover={{ backgroundColor: BOARD_THEME.buttonHover }} flexDirection="row">
              <Text color={BOARD_THEME.text1}> </Text>
              <Button key={`commander:${key}`} label={label} plain hover={{ backgroundColor: BOARD_THEME.buttonHover }} onPress={() => commanderPress($, args)} />
              <Text color={BOARD_THEME.text1}> </Text>
            </Box>
            {!!cap && <Text color={BOARD_THEME.button} hover={{ color: BOARD_THEME.buttonHover }}>▌</Text>}
          </>}
        </Box>
        )
      }
      const label = `本視窗${c.pin ? ' ⌖' : ''}`
      const room = Math.max(0, cols - width(label) - 2 - (cols >= 80 ? buttonsWidth + 2 : 0))
      const raw = commanderLine(c)
      let line = raw
      if (width(raw) > room && c.handoff && ['confirmed', 'uncertain'].includes(c.handoff.state)) {
        const prefix = raw.slice(0, raw.indexOf(c.handoff.path))
        const suffix = `…/${c.handoff.path.split('/').at(-1)}`
        line = cut(prefix, Math.max(0, room - width(suffix))) + suffix
      } else line = cut(raw, room)
      const color = raw.startsWith('!') ? BOARD_THEME.error : raw.startsWith('?') ? BOARD_THEME.blocked : raw.startsWith('✓') ? BOARD_THEME.busy : raw.includes('handoff 撰寫中') || raw.startsWith('› 已送出 Ping') ? BOARD_THEME.self : BOARD_THEME.text2
      if (raw.startsWith('! 失敗：') && width(raw) > room) {
        const version = `${commanderVersion(c)}:${commanderFailure}`
        if (version !== commanderToastVersion) {
          commanderToastVersion = version
          $.ui.toast(raw.slice(2))
        }
      }
      const upkeepWidth = rowWidth(['整理文件', '清舊線'])
      const sayOff = commanderSending || !!c.sayBlocked
      return <Box key="commander-strip" flexDirection="column" height={stripRows} flexShrink={0}>
        <Box key="commander-controls" flexDirection={cols >= 80 ? 'row' : 'column'} height={stripRows - upkeepRows} flexShrink={0}>
          <Box key="commander-left" flexDirection="row" width={cols >= 80 ? cols - buttonsWidth : cols} height={1} flexShrink={0}>
            <Text color={BOARD_THEME.self}>{label + '  '}</Text>
            <Box key="commander-status" width={room} height={1} flexShrink={0}><Text color={color} wrap="truncate-end">{line}</Text></Box>
          </Box>
          <Box key="commander-buttons" width={buttonsWidth} height={1} flexDirection="row" columnGap={1} flexShrink={0}>
            {button('handoff', handoffLabel, commanderSending || !!c.handoffBlocked || (!!c.handoff && !['confirmed', 'failed'].includes(c.handoff.state)), ['commander-handoff'])}
            {button('say-status', '狀況', sayOff, ['commander-say', '--text', 'status'])}
            {button('say-continue', '繼續', sayOff, ['commander-say', '--text', 'continue'])}
            {c.recommend ? button('recommend', '照推薦', commanderSending, ['commander-recommend', '--id', c.recommend.id]) : <Box key="commander-slot:recommend" width={chipWidth('照推薦')} height={1} flexShrink={0} />}
          </Box>
        </Box>
        {!!upkeepRows && <Box key="commander-upkeep-row" flexDirection="row" width={cols} height={1} flexShrink={0}>
          {cols >= 80 && <Box key="commander-upkeep-gap" width={cols - buttonsWidth} height={1} flexShrink={0} />}
          <Box key="commander-upkeep" width={upkeepWidth} height={1} flexDirection="row" columnGap={1} flexShrink={0}>
            {button('say-align', '整理文件', sayOff, ['commander-say', '--text', 'align'])}
            {button('say-tidy', '清舊線', sayOff, ['commander-say', '--text', 'tidy'])}
          </Box>
        </Box>}
      </Box>
    }
    // A motion family already says what it means (「◊⋄ 交替＝目前要回答」), so only plain glyphs take the state word.
    const legendLines = () => [
      ...[...meanings].map(([glyph, meaning]) => ({ key: `legend:${glyph}`, text: glyph.includes('＝') ? glyph : `${glyph} ${meaning}` })),
    ]
    const legend = () => legendOpen && <Box key="legend-body" flexDirection="column" flexShrink={0}>
      {legendLines().map(line => <Text key={line.key} color={BOARD_THEME.text3} wrap="truncate-end">{cut(line.text, cols)}</Text>)}
    </Box>
    const badges = ({ star, done, event, time, stale }: { star?: number; done: boolean; event: StatusGlyph | null; time: string; stale: string }) => <Box flexDirection="row" flexShrink={0}>
      {!!star && <Text color={BOARD_THEME.star}>{` ${STAR}${star}`}</Text>}
      {done && <Text color={BOARD_THEME.text3}> ✓</Text>}
      {event && <Text color={event.color}>{` ${event.glyph}`}</Text>}
      {!!time && <Text color={BOARD_THEME.text3}>{` ${time}`}</Text>}
      {!!stale && <Text color={BOARD_THEME.blocked}>{` ${stale}`}</Text>}
    </Box>
    const details = (s: Session) => {
      const key = s.key
      if (detailIdentity !== key) {
        detailIdentity = key
        detailOffset = 0
      }
      const lines = detailRows(s).flatMap(value => wrapCells(value, Math.max(1, cols - 2)))
      const pageSize = Math.max(1, denseHeight - 3)
      const last = Math.max(0, Math.ceil(lines.length / pageSize) - 1) * pageSize
      detailOffset = Math.min(detailOffset, last)
      const paging = dense && lines.length > pageSize
      const navKeys = paging ? [...(detailOffset > 0 ? ['detail-prev'] : []), ...(detailOffset < last ? ['detail-next'] : [])] : []
      if (navKeys.length) {
        const actionIndex = ring.indexOf(`show:${key}`)
        const commanderAt = ring.findIndex(item => item.startsWith('commander:'))
        // On the task tabs the details come after the controls and before the commander buttons.
        ring.splice(actionIndex >= 0 ? actionIndex : taskPanel ? commanderAt >= 0 ? commanderAt : ring.length : ring.indexOf('density'), 0, ...navKeys)
      }
      const turn = (by: number) => {
        detailOffset = Math.max(0, Math.min(last, detailOffset + by * pageSize))
        $.ui.invalidate('ui.render')
      }
      return <Box key={`detail:${key}`} flexDirection="column" backgroundColor={BOARD_THEME.SEL} paddingLeft={2} height={dense ? denseHeight : undefined} flexShrink={0}>
        <Box key="detail-body" flexDirection="column" height={dense ? pageSize : undefined} flexShrink={0}>
          {(dense ? lines.slice(detailOffset, detailOffset + pageSize) : lines).map((value, i) =>
            <Text key={`detail-text:${i}`} color={BOARD_THEME.text1} wrap="truncate-end">{value}</Text>)}
        </Box>
        {dense && <Box key="detail-pages" height={1} flexDirection="row" columnGap={1} flexShrink={0}>
          <Text color={BOARD_THEME.text3}>{paging ? `詳情 ${Math.floor(detailOffset / pageSize) + 1}/${Math.ceil(lines.length / pageSize)}` : '詳情'}</Text>
          {detailOffset > 0 && paging && <Button key="detail-prev" label="上段" plain onPress={() => turn(-1)} />}
          {detailOffset < last && paging && <Button key="detail-next" label="下段" plain onPress={() => turn(1)} />}
        </Box>}
        {s && <Button key={`show:${s.key}`} label="查看問題" plain onPress={() => printCard($, s)} />}
        {s?.archived && <Button key={`unarchive:${s.key}`} label="取消封存" plain onPress={() => unarchiveCard($, s)} />}
      </Box>
    }
    if ((tab === 'task' || tab === 'todo') && focus.taskBoard) {
      const model = focus.taskBoard
      const execution = model.execution
      const buckets = panelBuckets()
      // The remembered selection is drawn only while the pane has the keys; autoFocus still follows it so the ring comes back to the same row.
      const lit = (selected: boolean) => selected && e.props.isFocused
      // Header, blank, tabs and rule, blank above; the ↓ row, the strip and the two key rows below; and two content rows in between (room for a card's name and detail, not a guarantee that a whole card fits).
      const minRows = 5 + 1 + stripRows + 2 + 2
      if (cols < 36) {
        ring = []
        taskWindow = null
        visibleTasks = []
        syncAnimation($, true)
        return <Text color={BOARD_THEME.blocked}>{`視窗太窄（${cols} 欄，最少 36）`}</Text>
      }
      if (dock && bodyRows < minRows) {
        ring = [...TASK_TABS.map(item => `tab:${item.id}`), ...commanderKeys]
        taskWindow = null
        visibleTasks = []
        syncAnimation($, true)
        return <Box flexDirection="column" height={bodyRows} overflow="hidden">
          <Box key="short-notice" height={1} flexShrink={0}><Text color={BOARD_THEME.blocked} wrap="truncate-end">{tallerNotice(minRows - bodyRows, cols)}</Text></Box>
          {taskTabs({ arrow: '↓', n: 0, show: false })}
          {commanderStrip()}
          {taskTabKeys}
        </Box>
      }
      const text = (key: string, value: string, color: string = BOARD_THEME.text1, bold = false, backgroundColor?: string) => (
        <Box key={key} height={1} width={cols} flexShrink={0}>
          <Text color={color} bold={bold} backgroundColor={backgroundColor} wrap="truncate-end">{cut(value.replace(/[\r\n\t]/g, ' '), cols)}</Text>
        </Box>
      )
      const count = (key: string, value: number | string) => <Text key={key} color={BOARD_THEME.text1} bold>{String(value)}</Text>
      const quiet = (key: string, value: string) => <Text key={key} color={BOARD_THEME.text3}>{value}</Text>
      // A row's label drawn the demo's way: the host's Button paints its own grey (or the terminal's default colour) and inverts the one the keys are on,
      // so the label is our Text and the Button beside it is empty, only the key and `ui.press` target.
      const rowLabel = (key: string, value: string, color: string, chosen: boolean, onPress: () => void) => [
        <Text key={`${key}:label`} color={color}>{value}</Text>,
        <Button key={key} label="" plain autoFocus={chosen ? true : undefined} onPress={onPress} />,
      ]
      const segments = (key: string, parts: BarPart[]) => parts.map(([value, color], i) => <Text key={`${key}:${i}`} color={color}>{value}</Text>)
      const cards = execution ? [...buckets.runs, ...execution.doing] : buckets.runs
      // Header, blank, tabs and their rule, blank above; below the window the ↓ row, the strip and the two key rows.
      const failing = staleMinutes()
      const updated = failing !== null ? (failing >= 1 ? `~ 資料 ${failing} 分前` : '更新失敗') : model.freshness?.stale ? `~ 資料 ${Math.max(0, Math.floor((model.freshness?.observedAgoMs ?? 0) / 60000))} 分前` : `更新 ${new Date(model.now).toTimeString().slice(0, 5)}`
      const clock = execution && model.revision !== undefined ? `版本 ${model.revision} · ${updated}` : updated
      const taskName = (model.name.split(/[｜|│]/)[0] ?? '').trim()
      const pillRoom = Math.max(1, cols - width(clock) - 6)
      // Only a pane too short to spare the rows still cuts the task name.
      const pillLines = wrapTitle(taskName, pillRoom, cols - 4)
      const [pill = '', ...pillRest] = !dock || bodyRows >= minRows + 4 + pillLines.length ? pillLines : [cut(taskName, pillRoom)]
      const room = Math.max(0, bodyRows - 5 - pillRest.length - (1 + stripRows + 2))
      type Block = { rows: number; draw: () => unknown; select?: string; buttons?: { key: string; press: () => void }[]; seen?: () => void; extent?: number; counted?: boolean }
      const blocks: Block[] = []
      const put = (rows: number, draw: () => unknown, extra: Omit<Block, 'rows' | 'draw'> = {}) => blocks.push({ rows, draw, ...extra })
      const header = <Box key="task-header" flexDirection="column" height={1 + pillRest.length} width={cols} flexShrink={0}>
        <Box key="task-header-row" flexDirection="row" height={1} width={cols}>
          <Text color={PILL}>▐</Text>
          <Text color={BOARD_THEME.pillText} backgroundColor={PILL}>{`✷ ${pill}`}</Text>
          <Text color={PILL}>▌</Text>
          <Text>{' '.repeat(Math.max(1, cols - 2 - width(`✷ ${pill}`) - width(clock)))}</Text>
          <Text color={failing !== null ? BOARD_THEME.blocked : BOARD_THEME.text3}>{clock}</Text>
        </Box>
        {pillRest.map((line, i) => <Box key={`task-header-more:${i}`} flexDirection="row" height={1} width={cols}>
          <Text color={PILL}>▐</Text>
          <Text color={BOARD_THEME.pillText} backgroundColor={PILL}>{`  ${line}`}</Text>
          <Text color={PILL}>▌</Text>
        </Box>)}
      </Box>
      const now = model.now
      const stateSegment = (state: string) => {
        const segment = CARD_STATE[state] ?? CARD_STATE.unknown!
        return { ...segment, tone: BOARD_THEME[segment.tone] }
      }
      const sectionHeader = (label: string) => <Box key={`task-label:${label}`} flexDirection="column" height={2} width={cols} flexShrink={0}>
        <Box key="gap" height={1} flexShrink={0} />
        <Box key="label" flexDirection="row" height={1} width={cols}>
          <Text color={BOARD_THEME.ornament}>⋄</Text>
          {quiet('label', ` ${label} `)}
          <Text color={BOARD_THEME.button}>{'╌'.repeat(Math.max(0, cols - width(label) - 4))}</Text>
        </Box>
      </Box>
      const cardBlock = (card: PanelCard, index: number) => {
        const info = stateSegment(card.state)
        const chosen = taskSel === card.key
        const icon = iconFor(info.word as IconStatus, card.key, { glyph: info.glyph, color: info.tone, labelColor: info.tone })
        const wide = cols >= 60
        const running = card.state === 'running'
        // A run whose worker tab went quiet still reads 外派中; how long it has been quiet stands beside that, and its bar stands still.
        const stopped = isStopped(card)
        const quietFor = stopped ? ageText(card.stoppedAt!, now) : ''
        const parts = running ? slideParts(!forkMotion() || stopped ? 0 : animationTick) : []
        const time = ageText(card.at, now)
        const timeSlot = Math.max(5, width(time))
        const tailWidth = (wide && running ? BAR + BAR_GAP : 0) + timeSlot
        const lead = dense ? 0 : 1
        // The dense row has no detail line, so the stop time follows the name and the name gives way first.
        const suffix = stopped && dense ? ` · ${quietFor === '剛剛' ? '剛停' : `停了 ${quietFor}`}` : ''
        const nameRoom = Math.max(1, cols - (lead + 9) - 1 - tailWidth - lead)
        const [name = '', ...nameRest] = wrapTitle(card.name, nameRoom - width(suffix), cols - 4)
        const spacer = Math.max(1, cols - (lead + 9) - width(name) - width(suffix) - tailWidth - lead)
        const barRow = !wide && running
        const wordText = wordCell(info.word)
        const flat = [stopped ? (quietFor === '剛剛' ? '分頁剛停' : `分頁停了 ${quietFor}`) : '', card.detail].filter(Boolean).concat(chosen && !dense && card.under ? [`大項：${card.under}`] : []).join('｜').replace(/[\r\n\t]/g, ' ')
        // The chosen card reads its whole next step (up to DETAIL_MAX rows); the others keep one clipped row.
        const wrapped = chosen && !dense ? wrapCells(flat, cols - 4) : []
        // Never taller than the window keeps room for: the name row and a narrow bar row stay visible.
        const most = Math.max(1, Math.min(DETAIL_MAX, room - 1 - nameRest.length - (barRow ? 1 : 0)))
        const details = wrapped.length > 1 ? [...wrapped.slice(0, most - 1), wrapped.length > most ? cut(wrapped.slice(most - 1).join(''), cols - 4) : wrapped[most - 1]].filter((row): row is string => row !== undefined) : [cut(flat, cols - 4)]
        const rows = 1 + nameRest.length + (dense ? 0 : details.length) + (barRow ? 1 : 0)
        return put(rows, () => <Box key={`task-card:runs:${index}`} flexDirection="column" flexShrink={0} backgroundColor={lit(chosen) ? BOARD_THEME.SEL : BOARD_THEME.card}>
          <Box key={`task-row:runs:${index}`} flexDirection="row" height={1} width={cols}>
            {!!lead && <Text> </Text>}
            <Text color={icon.color}>{`${icon.glyph} `}</Text>
            <Text color={info.tone}>{`${wordText} `}</Text>
            {rowLabel(`name:${card.key}`, name, BOARD_THEME.text1, chosen, pickTaskCard(card.key))}
            {!!suffix && quiet('stopped', suffix)}
            <Text>{' '.repeat(spacer)}</Text>
            {wide && running && segments('bar', parts)}
            {wide && running && <Text>{' '.repeat(BAR_GAP)}</Text>}
            {quiet('time', ' '.repeat(timeSlot - width(time)) + time)}
            {!!lead && <Text> </Text>}
          </Box>
          {nameRest.map((line, i) => <Box key={`task-name:runs:${index}:${i}`} flexDirection="row" height={1} width={cols}>
            <Text>{'   '}</Text>
            <Text color={BOARD_THEME.text1}>{line}</Text>
          </Box>)}
          {!dense && details.map((detail, i) => <Box key={i ? `task-detail:runs:${index}:${i}` : `task-detail:runs:${index}`} flexDirection="row" height={1} width={cols}>
            <Text>{'   '}</Text>
            <Text color={BOARD_THEME.text2} wrap="truncate-end">{detail}</Text>
            <Text>{' '.repeat(Math.max(0, cols - 3 - width(detail)))}</Text>
          </Box>)}
          {barRow && <Box key={`task-bar:runs:${index}`} flexDirection="row" height={1} width={cols}>
            <Text>{' '.repeat(lead + 2)}</Text>
            {segments('bar', parts)}
            <Text>{' '.repeat(Math.max(0, cols - (lead + 2 + BAR)))}</Text>
          </Box>}
        </Box>, {
          select: card.key,
          counted: true,
          buttons: [{ key: `name:${card.key}`, press: pickTaskCard(card.key) }],
          seen: () => {
            visibleTasks.push(card)
            remember(info.glyph, info.word)
          },
        })
      }
      const pickTaskCard = (key: string) => () => { taskSel = key; follow = true; $.ui.invalidate('ui.render') }
      const primaryRow = (execution && tab === 'task' ? buckets.attention.find(row => row.key === taskSel) : undefined) ?? buckets.attention[0]
      // These rows stand for a session's tab: a menu, a permission prompt, or a pane the console cannot read.
      const sessionRow = (row?: Attention) => !!row && (row.kind === 'waiting' || row.kind === 'permission' || row.kind === 'anomaly')
      const showRow = (row: Attention) => {
        // The console keys these rows with the session's own focus key; the session id covers a key that moved on.
        const match = sessionRow(row) ? sessions().find(s => s.key === row.key) ?? (row.sessionId ? sessions().find(s => s.sessionId === row.sessionId) : undefined) : undefined
        if (match) void printCard($, match)
        else if (sessionRow(row)) $.ui.toast(`找不到「${row.name}」的 session，沒有動作`)
        else void showPending($, buckets.attention)
      }
      const pressShow = () => { if (primaryRow) showRow(primaryRow) }
      // Enter or a click on a 等你處理 row is the same as 9 on that row.
      const pressRow = (row: Attention) => () => { pickTaskCard(row.key)(); showRow(row) }
      const canDefer = sessionRow(primaryRow) && (!execution || (primaryRow?.key === focus.current && !!focus.queue?.length))
      const pressLater = () => void act($, ['focus-later'])
      const pendingRows = execution ? shownPending(buckets.attention) : buckets.attention
      const foldable = execution && tab === 'task' ? buckets.attention.length - compactPending(buckets.attention).length : 0
      const togglePending = () => {
        pendingShowAll = !pendingShowAll
        if (!taskCards().some(row => row.key === taskSel)) taskSel = buckets.attention[0]?.key ?? null
        $.ui.invalidate('ui.render')
      }
      const hotkeys = <Box key="task-hotkeys" height={0} overflow="hidden" flexShrink={0}>
        <Button key="hotkey:density" hotkey="d" label="" plain onPress={() => toggle('dense')} />
        <Button key="hotkey:legend" hotkey="l" label="" plain onPress={() => toggle('legend')} />
        {!!foldable && <Button key="hotkey:pending" hotkey="a" label="" plain onPress={togglePending} />}
        {!!primaryRow && <Button key="hotkey:show" hotkey="9" label="" plain onPress={pressShow} />}
        {canDefer && <Button key="hotkey:later" hotkey="8" label="" plain onPress={pressLater} />}
      </Box>
      // The keys that act here, most needed first, as many as the width holds.
      const keyHint = () => {
        const keys = tab === 'todo'
          ? ['↑↓ 選列', model.overview ? 'Enter 看全文' : 'Enter 開／合', 'Esc 關面板', 't 工作線']
          : ['↑↓ 選列', ...(primaryRow ? ['Enter 看問題'] : []), 'Esc 關面板', ...(canDefer ? ['8 先放後面'] : []), 'g 待辦']
        let line = keys[0]!
        for (const key of keys.slice(1)) {
          if (width(`${line} · ${key}`) > cols) break
          line = `${line} · ${key}`
        }
        return line
      }
      const keyRows = (second: unknown) => <Box key="task-keys" flexDirection="column" height={2} width={cols} flexShrink={0}>
        <Box key="task-keys-1" flexDirection="row" height={1} width={cols}>
          {rowLabel('density', 'd 密集', BOARD_THEME.text3, false, () => toggle('dense'))}
          {quiet('sep1', ' · ')}
          {rowLabel('legend', 'l 圖例', BOARD_THEME.text3, false, () => toggle('legend'))}
          {quiet('sep2', ' · ')}
          {!!awayNote() && <Text key="away-note" color={BOARD_THEME.blocked}>{`${awayNote()} `}</Text>}
          {rowLabel('presence', presenceLabel(), awayNote() ? BOARD_THEME.blocked : BOARD_THEME.text3, false, () => void presencePress($))}
          {!!(staleNote || focus.quota) && <Text key={staleNote ? 'stale' : 'quota'} color={BOARD_THEME.blocked} wrap="truncate-end">{cut(` · ${staleNote || focus.quota}`, Math.max(0, cols - width(`d 密集 · l 圖例 · ${awayNote() ? `${awayNote()} ` : ''}${presenceLabel()}`)))}</Text>}
        </Box>
        <Box key="task-keys-2" flexDirection="row" height={1} width={cols}>{second}</Box>
      </Box>

      if (legendOverlay) {
        ring = ['legend']
        taskWindow = null
        visibleTasks = []
        syncAnimation($, true)
        const wideGrid = cols >= 46
        const cell = (pair: readonly [string, string, string]) => [<Text key="g" color={pair[2]}>{pair[0]}</Text>, <Text key="w" color={BOARD_THEME.text1}>{` ${pair[1]}`}</Text>]
        const column = Math.floor(cols / 2) + 1
        const pairs = legendPairs()
        const grid = wideGrid
          ? Array.from({ length: Math.ceil(pairs.length / 2) }, (_, i) => [pairs[i * 2]!, pairs[i * 2 + 1]] as const)
          : pairs.map(pair => [pair] as const)
        return <Box flexDirection="column" backgroundColor={BOARD_THEME.S0} height={dock ? bodyRows : undefined}>
          <Box key="legend-back" height={1} flexShrink={0}><Button key="legend" label="l／Esc 返回" plain dimColor onPress={() => toggle('legend')} /></Box>
          <Box key="legend-hotkey" height={0} overflow="hidden"><Button key="hotkey:legend" hotkey="l" label="" plain onPress={() => toggle('legend')} /></Box>
          {grid.map((pair, i) => <Box key={`legend-row:${i}`} flexDirection="row" height={1} flexShrink={0}>
            {cell(pair[0])}
            {pair[1] && <Text>{' '.repeat(Math.max(1, column - 2 - width(pair[0][1])))}</Text>}
            {pair[1] && cell(pair[1])}
          </Box>)}
          {LEGEND_HELP.map((line, i) => <Box key={`legend-help:${i}`} height={1} flexShrink={0}><Text color={BOARD_THEME.text2} wrap="truncate-end">{cut(line, cols)}</Text></Box>)}
        </Box>
      }
      const shell = (chosenKey: string | null, span?: [number, number]) => {
        meanings.clear()
        visibleTasks = []
        const heights = blocks.map(block => block.rows)
        const target = chosenKey === null ? -1 : blocks.findIndex(block => block.select === chosenKey)
        const lastSelectable = blocks.reduce((last, block, i) => block.select === undefined ? last : i, -1)
        const avail = room
        const reveal = follow || (pollFollow && !userScrolled)
        if (reveal && target >= 0) {
          const selectables = blocks.flatMap((block, i) => block.select === undefined ? [] : [i])
          const extent = blocks[target]!.extent ?? 0
          revealBlock(heights, avail, { start: target, extent, next: selectables.find(i => i > target + extent) ?? -1, first: target === selectables[0], last: target === lastSelectable })
        }
        top = Math.max(0, Math.min(top, lastBlockTop(heights, avail)))
        const from = top
        const to = windowEnd(heights, top, avail)
        for (const block of blocks.slice(from, to)) block.seen?.()
        // An anomaly row is a still mark: it takes no animation slot, so it is not among the keys the clock watches.
        if (!execution) for (const row of buckets.attention) if (row.kind !== 'anomaly') visibleTasks.push(row)
        taskWindow = { heights, avail, span, target }
        if (follow) userScrolled = false
        follow = false
        pollFollow = false
        syncAnimation($, true)
        const at = (drawing += 1)
        if (repin) {
          const gen = repinGen
          $.clock.after(FRAME_MS, () => void focusSel($, at, gen))
        }
        const offWindow = (key: string, part: Block[]) => <Box key={key} height={0} flexShrink={0} overflow="hidden">
          {part.flatMap(block => block.buttons ?? []).map(button => <Button key={button.key} label="" plain onPress={button.press} />)}
        </Box>
        const outside = (part: Block[]) => part.filter(block => block.counted).length
        const below: RuleMark = { arrow: '↓', n: outside(blocks.slice(to)), show: to < blocks.length }
        return <Box flexDirection="column" backgroundColor={BOARD_THEME.S0} height={dock ? bodyRows : undefined}>
          {header}
          <Box key="task-gap-top" height={1} flexShrink={0} />
          {taskTabs({ arrow: '↑', n: outside(blocks.slice(0, from)), show: from > 0 })}
          <Box key="task-gap-tabs" height={1} flexShrink={0} />
          <Box key="task-window" flexDirection="column" height={avail} flexShrink={0} overflow="hidden">
            {offWindow('task-above', blocks.slice(0, from))}
            {blocks.slice(from, to).map(block => block.draw())}
            {offWindow('task-below', blocks.slice(to))}
          </Box>
          <Box key="task-more" flexDirection="row" height={1} width={cols} flexShrink={0}>{ruleTail(cols, below, ' ')}</Box>
          {commanderStrip()}
          {keyRows([<Text key="t" color={BOARD_THEME.text3}>{keyHint()}</Text>])}
          {hotkeys}
          {taskTabKeys}
        </Box>
      }
      if (tab === 'todo') {
        todoActionKeys = []
        const layout = todoLayout()
        if (!layout.keys.includes(todoSel ?? '')) {
          todoSel = layout.keys[0] ?? null
        }
        const add = (element: unknown, glyphs: [string, string][] = [], pick?: { key: string; press: () => void }, counted = false, rows = 1) => blocks.push({
          rows,
          draw: () => element,
          seen: () => { for (const [glyph, meaning] of glyphs) remember(glyph, meaning) },
          ...(pick ? { select: pick.key, buttons: [pick] } : {}),
          counted,
        })
        const select = (key: string, act: () => void) => () => {
          todoSel = key
          act()
          // A clicked row opens to its whole text, which may need more rows than are left below it.
          follow = true
          $.ui.invalidate('ui.render')
        }
        const addTimeline = () => {
          const timeline = model.timelineRows ?? []
          if (timeline.length) {
            const pressTimeline = select('task-timeline', () => { timelineOpen = !timelineOpen })
            add(<Box key="task-timeline-row" flexDirection="row" height={1} width={cols} backgroundColor={lit(todoSel === 'task-timeline') ? BOARD_THEME.SEL : undefined} flexShrink={0}>
              {rowLabel('task-timeline', '時間線', BOARD_THEME.text2, todoSel === 'task-timeline', pressTimeline)}
              <Text color={BOARD_THEME.text2}> · </Text>
              {count('n', timeline.length)}
              <Text color={BOARD_THEME.text1}>{` ${timelineOpen ? '▾' : '▸'}`}</Text>
              <Text>{' '.repeat(Math.max(0, cols - width('時間線') - 3 - width(String(timeline.length)) - 2))}</Text>
            </Box>, [], { key: 'task-timeline', press: pressTimeline })
            if (timelineOpen) {
              for (const event of timeline.slice(-TIMELINE_MAX)) {
                const key = `event:${event.id}`
                const pick = { key, press: select(key, () => {}) }
                const lines = wrapTitle(`${event.time} ${event.text}`, cols, cols - 6)
                add(<Box key={`task-event:${event.id}`} flexDirection="column" width={cols} backgroundColor={lit(todoSel === key) ? BOARD_THEME.SEL : undefined} flexShrink={0}>
                  <Button key={key} label="" plain autoFocus={todoSel === key ? true : undefined} onPress={pick.press} />
                  {lines.map((line, i) => <Text key={`line:${i}`} color={BOARD_THEME.text3}>{`${i ? '      ' : ''}${line}`}</Text>)}
                </Box>, [], pick, false, lines.length)
              }
              if (timeline.length > TIMELINE_MAX) add(text('task-timeline-older', `較早 ${timeline.length - TIMELINE_MAX} 筆未顯示`, BOARD_THEME.text3))
            }
          }
        }
        const closeTodo = () => {
          ring = [...TASK_TABS.map(item => `tab:${item.id}`), ...layout.keys.flatMap(key => key === todoSel ? [key, ...todoActionKeys] : [key]), ...commanderKeys, 'density', 'legend', 'presence']
          pinMovedSelection()
          return shell(todoSel)
        }
        const overview = model.overview
        if (overview) {
          const clockText = new Date(overview.checkedAt).toTimeString().slice(0, 5)
          const oneLine = (value: string) => value.replace(/[\r\n\t]/g, ' ')
          const addRow = (section: OverviewSection, row: OverviewRow) => {
            const key = `overview:${row.id}`
            const chosen = todoSel === key
            const press = select(key, () => {})
            const icon = todoIcon(row.status)
            const word = cut(oneLine(row.word), Math.max(1, cols - 13))
            const [name = '', ...nameRest] = wrapTitle(row.name, cols - 5 - width(word), cols - 4)
            const wordColor = section.key === 'you' ? BOARD_THEME.waiting : section.key === 'ready' ? BOARD_THEME.busy : /失敗|衝突/.test(row.word) ? BOARD_THEME.error : BOARD_THEME.text3
            const flat = chosen ? oneLine([row.full === row.name ? '' : row.full, row.detail, row.under && `大項：${row.under}`].filter(Boolean).join('｜')) : ''
            const wrapped = flat ? wrapCells(flat, cols - 4) : []
            const most = Math.max(1, Math.min(DETAIL_MAX, room - 1 - nameRest.length))
            const details = wrapped.length > most ? [...wrapped.slice(0, most - 1), cut(wrapped.slice(most - 1).join(''), cols - 4)] : wrapped
            if (chosen && row.members) details.push(...memberLines(row.members.map(oneLine), cols - 4, Math.max(1, room - 1 - nameRest.length - details.length)))
            add(<Box key={`overview-row:${row.id}`} flexDirection="column" flexShrink={0} backgroundColor={lit(chosen) ? BOARD_THEME.SEL : undefined}>
              <Box key="row" flexDirection="row" height={1} width={cols}>
                <Text> </Text>
                <Text color={icon.color}>{`${icon.glyph} `}</Text>
                {rowLabel(key, name, BOARD_THEME.text1, chosen, press)}
                <Text>{' '.repeat(Math.max(0, cols - 4 - width(name) - width(word)))}</Text>
                <Text color={wordColor}>{word}</Text>
                <Text> </Text>
              </Box>
              {nameRest.map((line, i) => <Box key={`overview-name:${row.id}:${i}`} flexDirection="row" height={1} width={cols}>
                <Text>{'   '}</Text>
                <Text color={BOARD_THEME.text1}>{line}</Text>
              </Box>)}
              {details.map((detail, i) => <Box key={`overview-detail:${row.id}:${i}`} flexDirection="row" height={1} width={cols}>
                <Text>{'   '}</Text>
                <Text color={BOARD_THEME.text2} wrap="truncate-end">{detail}</Text>
                <Text>{' '.repeat(Math.max(0, cols - 3 - width(detail)))}</Text>
              </Box>)}
            </Box>, [[icon.glyph, TODO_LABEL[row.status] ?? row.status]], { key, press }, true, 1 + nameRest.length + details.length)
          }
          const filled = overview.sections.filter(section => section.rows.length)
          if (!filled.length) add(text('overview-empty', ' ✓ 沒有未完成的工作', BOARD_THEME.text3))
          for (const section of filled) {
            add(sectionHeader(`${section.label} · ${section.lead ?? section.rows.length}`), [], undefined, false, 2)
            const shown = shownOverviewRows(section)
            for (const row of shown.rows) addRow(section, row)
            if (shown.hidden) {
              const key = `overview:more:${section.key}`
              const press = select(key, () => overviewShowAll.add(section.key))
              const label = section.lead === undefined ? '還有' : '還沒開始'
              add(<Box key={`overview-more:${section.key}`} flexDirection="row" height={1} width={cols} flexShrink={0} backgroundColor={lit(todoSel === key) ? BOARD_THEME.SEL : undefined}>
                <Text> </Text>
                {rowLabel(key, label, BOARD_THEME.text3, todoSel === key, press)}
                <Text> </Text>
                {count('n', shown.hidden)}
                {quiet('unit', ' 項')}
                <Text>{' '.repeat(Math.max(0, cols - 1 - width(label) - 1 - width(String(shown.hidden)) - width(' 項')))}</Text>
              </Box>, [], { key, press })
            }
          }
          if (overview.stale) add(text('overview-checked', `? 核對停在 ${clockText}，之後的狀態沒查到`, BOARD_THEME.blocked))
          else if (overview.checked) add(text('overview-checked', `${clockText} 核對過`, BOARD_THEME.text3))
          addTimeline()
          return closeTodo()
        }
        const leaves = (node: TodoNode): TodoNode[] => node.children.length ? node.children.flatMap(leaves) : [node]
        const open = layout.todos.flatMap(leaves).filter(node => !FINISHED.has(node.status))
        const order = ['waiting', 'blocked', 'review', 'doing', 'queued', 'parked', 'unset']
        const parts = order.map(status => [status, open.filter(node => (node.status === 'todo' ? 'queued' : node.status) === status).length] as const).filter(([, n]) => n)
        const stars = layout.todos.reduce((n, node) => n + starsIn(node), 0)
        const labelled = new Set<string>([...parts.map(([status]) => status).filter(status => cols >= 80 || cols > 36 && ATTENTION.has(status)), ...(stars && cols > 36 ? ['star'] : [])])
        const lead = parts.length ? '' : layout.todos.length ? '沒有未完成項目' : '尚無待辦'
        const summaryWidth = () => {
          const counts = parts.map(([status, n]) => `${TODO_GLYPHS[status as keyof typeof TODO_GLYPHS]} ${n}${labelled.has(status) ? ` ${TODO_LABEL[status]}` : ''}`).join(' · ')
          return width(counts || lead) + (stars ? width(` · ${STAR} ${stars}${labelled.has('star') ? ' 未核對' : ''}`) : 0)
        }
        for (const label of [...parts.map(([status]) => status).filter(status => !ATTENTION.has(status)), 'review', 'star', 'blocked', 'waiting']) {
          if (summaryWidth() <= cols) break
          labelled.delete(label)
        }
        const gap = cols - summaryWidth() + 3
        const starLead = !stars ? '' : cols >= 80 && gap >= 2 ? ' '.repeat(gap) : ' · '
        add(<Box key="todo-summary" flexDirection="row" height={1} width={cols} flexShrink={0} overflow="hidden">
          {parts.length ? parts.map(([status, n], i) => {
            const icon = todoIcon(status)
            const label = labelled.has(status) ? ` ${TODO_LABEL[status]}` : ''
            return <Box key={`todo-part:${status}`} flexDirection="row" flexShrink={0}>
              {i > 0 && quiet('sep', ' · ')}
              <Text color={icon.color}>{icon.glyph}</Text>
              <Text> </Text>
              {count('n', n)}
              {!!label && quiet('label', label)}
            </Box>
          }) : quiet('todo-none', lead)}
          {!!stars && quiet('todo-star-lead', starLead)}
          {!!stars && <Text color={BOARD_THEME.star}>{STAR}</Text>}
          {!!stars && <Text> </Text>}
          {!!stars && count('todo-star-count', stars)}
          {!!stars && labelled.has('star') && quiet('todo-star-label', ' 未核對')}
        </Box>, [...parts.map(([status]) => [TODO_GLYPHS[status as keyof typeof TODO_GLYPHS], TODO_LABEL[status]!] as [string, string]), ...(stars ? [[STAR, '未核對報告'] as [string, string]] : [])])
        add(<Box key="todo-summary-gap" height={1} flexShrink={0} />)
        const railTone = (tone: string, depth: number) => {
          const rail = tone === 'waiting' ? RAIL_THEME.waiting : tone === 'blocked' ? RAIL_THEME.error : tone === 'review' ? RAIL_THEME.self : tone === 'doing' ? RAIL_THEME.busy : null
          return rail ? rail[Math.min(depth, 1)] : BOARD_THEME.button
        }
        const titleColor = (status: string, quietGroup: boolean) => quietGroup || ['parked', 'unset'].includes(status) || FINISHED.has(status) ? BOARD_THEME.text3 : status === 'queued' || status === 'todo' ? BOARD_THEME.text2 : BOARD_THEME.text1
        function children(group: TodoNode, owner: TodoNode, prefix: { text: string; color: string }[], depth: number, quietGroup: boolean) {
          const { children: nodes, hidden } = shownChildren(owner)
          nodes.forEach((child, j) => {
            const last = j === nodes.length - 1 && !hidden
            const icon = todoIcon(child.status)
            const lead = [...prefix, { text: last ? '╰─ ' : '├─ ', color: railTone(group.tone, depth) }]
            const leadWidth = lead.reduce((n, part) => n + width(part.text), 0)
            const star = child.stars ? ` ${STAR.repeat(child.stars)}` : ''
            const note = child.status === 'cancelled' ? '  已取消' : ''
            const [title = '', ...titleRest] = wrapTitle(child.title + (child.ambiguous ? ' (?)' : ''), cols - leadWidth - 2 - width(star) - width(note), cols - leadWidth - 2)
            const dependency = child.blockers.length ? `前置 ${child.blockers.join(' · ')}` : ''
            const roomLeft = cols - leadWidth - 2 - width(title) - width(star) - width(note) - 2
            const inline = cols > 36 && !titleRest.length && dependency && width(dependency) <= roomLeft ? dependency : ''
            add(<Box key={`todo-child:${child.id}`} flexDirection="row" height={1} width={cols} flexShrink={0}>
              {lead.map((part, i) => <Text key={`rail:${i}`} color={part.color}>{part.text}</Text>)}
              <Text color={icon.color}>{`${icon.glyph} `}</Text>
              <Text color={titleColor(child.status, quietGroup)}>{title}</Text>
              {!!star && <Text color={BOARD_THEME.star}>{star}</Text>}
              {!!note && quiet('note', note)}
              {!!inline && quiet('dependency', `  ${inline}`)}
            </Box>, [[icon.glyph, TODO_LABEL[child.status] ?? child.status], ...(star ? [[STAR, '未核對報告'] as [string, string]] : [])], undefined, true)
            const below = [...prefix, { text: last ? '   ' : '│  ', color: railTone(group.tone, depth) }]
            const under = (key: string, line: string, color: string) => add(<Box key={key} flexDirection="row" height={1} width={cols} flexShrink={0}>
              {below.map((part, i) => <Text key={`rail:${i}`} color={part.color}>{part.text}</Text>)}
              <Text key="line" color={color}>{`  ${line}`}</Text>
            </Box>)
            titleRest.forEach((line, i) => under(`todo-title:${child.id}:${i}`, line, titleColor(child.status, quietGroup)))
            if (dependency && !inline) wrapCells(dependency, Math.max(2, cols - leadWidth - 2)).forEach((line, i) => under(`todo-dependency:${child.id}${i ? `:${i}` : ''}`, line, BOARD_THEME.text3))
            if (child.children.length) children(group, child, below, depth + 1, quietGroup)
          })
          if (hidden) {
            const key = `todo:more:${owner.id}`
            const press = select(key, () => todoShowAll.add(owner.id))
            // The selection background starts where the row's own content does, at the ╰─ connector, not under the trunk rails before it.
            const indent = prefix.reduce((n, part) => n + width(part.text), 0)
            const used = indent + 3 + width('還有') + 1 + width(String(hidden)) + width(' 項')
            add(<Box key={`todo-more-row:${owner.id}`} flexDirection="row" height={1} width={cols} flexShrink={0}>
              {prefix.map((part, i) => <Text key={`rail:${i}`} color={part.color}>{part.text}</Text>)}
              <Box key="more-body" flexDirection="row" width={cols - indent} backgroundColor={lit(todoSel === key) ? BOARD_THEME.SEL : undefined} flexShrink={0}>
                <Text color={railTone(group.tone, depth)}>╰─ </Text>
                {rowLabel(key, '還有', BOARD_THEME.text3, todoSel === key, press)}
                <Text> </Text>
                {count('n', hidden)}
                {quiet('unit', ' 項')}
                <Text>{' '.repeat(Math.max(0, cols - used))}</Text>
              </Box>
            </Box>, [], { key, press })
          }
        }
        function group(node: TodoNode, quietGroup: boolean, last: boolean, spaced: boolean) {
          const key = `todo:${node.id}`
          const chosen = todoSel === key
          const glyphState = node.children.length ? node.tone : node.status
          const icon = todoIcon(glyphState)
          const folded = todoFolded.has(node.id)
          const star = folded ? starsIn(node) : node.stars
          const starText = star ? ` ${STAR}${star}` : ''
          const idle = ['queued', 'todo', 'unset'].includes(node.tone)
          const time = idle ? '—' : ageText(node.at, model.now, '前')
          const wide = cols >= 60
          const hasBar = !!node.progress && node.progress.total > 0
          const tone = node.tone === 'waiting' ? BOARD_THEME.waiting : node.tone === 'doing' ? BOARD_THEME.busy : BOARD_THEME.text3
          const barParts2 = hasBar ? barParts(node.progress!.done, node.progress!.total, tone, ['queued', 'todo'].includes(node.tone) ? 'queued' : '') : []
          const timeSlot = Math.max(8, width(time))
          const countText = hasBar ? `${node.progress!.done}/${node.progress!.total} 項` : ''
          const countSlot = Math.max(6, width(countText))
          const tailBar = wide && hasBar ? BAR + 1 + countSlot + 2 : 0
          const tail = tailBar + timeSlot
          const toggle = node.children.length ? 2 : 0
          const connector = last ? '╰─ ' : '├─ '
          const [title = '', ...titleRest] = wrapTitle(node.title + (node.ambiguous ? ' (?)' : ''), cols - 1 - 3 - 2 - toggle - width(starText) - tail - 1, cols - 5)
          const spacer = Math.max(1, cols - 1 - 3 - 2 - width(title) - toggle - width(starText) - tail)
          const press = select(key, () => { if (todoFolded.has(node.id)) todoFolded.delete(node.id); else todoFolded.add(node.id) })
          const first = blocks.length
          const continuation = !wide && hasBar
          add(<Box key={`todo-row:${node.id}`} flexDirection="column" flexShrink={0} backgroundColor={lit(chosen) ? BOARD_THEME.SEL : undefined}>
            <Box key="row" flexDirection="row" height={1} width={cols}>
              <Text color={lit(chosen) && ['waiting', 'blocked', 'review', 'doing'].includes(node.tone) ? icon.color : BOARD_THEME.trunk}>{connector}</Text>
              <Text color={icon.color}>{`${icon.glyph} `}</Text>
              <Text color={BOARD_THEME.text1} bold>{title}</Text>
              {!!toggle && <Text> </Text>}
              {!!toggle && rowLabel(key, folded ? '▸' : '▾', BOARD_THEME.text1, chosen, press)}
              {!!starText && <Text color={BOARD_THEME.star}>{starText}</Text>}
              <Text>{' '.repeat(spacer)}</Text>
              {wide && hasBar && segments('bar', barParts2)}
              {wide && hasBar && <Text> </Text>}
              {wide && hasBar && <Box key="count-slot" width={countSlot} flexDirection="row" flexShrink={0}>{count('n', `${node.progress!.done}/${node.progress!.total}`)}{quiet('unit', ' 項')}</Box>}
              {wide && hasBar && <Text>{'  '}</Text>}
              {quiet('time', ' '.repeat(timeSlot - width(time)) + time)}
            </Box>
            {titleRest.map((line, i) => <Box key={`title:${i}`} flexDirection="row" height={1} width={cols}>
              <Text color={BOARD_THEME.trunk}>{last ? '     ' : '│    '}</Text>
              <Text color={BOARD_THEME.text1} bold>{line}</Text>
            </Box>)}
            {continuation && <Box key="continuation" flexDirection="row" height={1} width={cols}>
              {!last && <Text color={BOARD_THEME.trunk}>│ </Text>}
              {segments('bar', barParts2)}
              <Text> </Text>
              {count('n', `${node.progress!.done}/${node.progress!.total}`)}
              {quiet('unit', ' 項')}
            </Box>}
          </Box>, [[icon.glyph, TODO_LABEL[glyphState] ?? glyphState], ...(starText ? [[STAR, '未核對報告'] as [string, string]] : [])], toggle ? { key, press } : undefined, true, (continuation ? 2 : 1) + titleRest.length)
          // The chosen group's own actions: what an earlier round handed over, and the owner's accept / return, which only the bound
          // commander panel offers (focus.commander). A round sends the report ids on screen; the command refuses if they changed.
          const accepts = focus.commander ? node.accept ?? [] : []
          if (chosen && (accepts.length || node.merged)) {
            const actions = accepts.length === 1
              ? [{ key: `accept:${node.id}`, label: '驗收', args: ['commander-accept', '--id', accepts[0]!] }, { key: `return:${node.id}`, label: '退回', args: ['commander-return', '--id', accepts[0]!] }]
              : accepts.length ? [{ key: `accept:${node.id}`, label: `整輪驗收 ${accepts.length} 項`, args: ['commander-accept', '--round', node.id, '--expect', accepts.join(',')] }] : []
            todoActionKeys = actions.map(action => action.key)
            // Once written, the buttons go at once instead of waiting for the next poll, so a second press cannot hide the result.
            const press = (args: string[]) => () => void commanderPress($, args).then(() => { if (focus.commander?.lastAction?.ok) node.accept = []; $.ui.invalidate('ui.render') })
            const buttons = actions.map(action => ({ key: action.key, press: press(action.args) }))
            const mergedText = node.merged ? cut(`併入前一輪 ${node.merged} 項（未驗收）`, Math.max(0, cols - 3 - actions.reduce((n, action) => n + width(action.label) + 4, 0))) : ''
            blocks.push({ rows: 1, counted: false, buttons, draw: () => <Box key={`todo-actions:${node.id}`} flexDirection="row" height={1} width={cols} flexShrink={0} columnGap={2}>
              <Text color={BOARD_THEME.trunk}>{last ? '   ' : '│  '}</Text>
              {!!mergedText && quiet('merged', mergedText)}
              {actions.map(action => <Box key={`chip:${action.key}`} flexDirection="row" backgroundColor={BOARD_THEME.button} hover={{ backgroundColor: BOARD_THEME.buttonHover }} flexShrink={0}>
                <Text color={BOARD_THEME.text1}> </Text>
                <Button key={action.key} label={action.label} plain hover={{ backgroundColor: BOARD_THEME.buttonHover }} onPress={press(action.args)} />
                <Text color={BOARD_THEME.text1}> </Text>
              </Box>)}
            </Box> })
          }
          if (!folded && node.children.length) children(node, node, [{ text: last ? '   ' : '│  ', color: BOARD_THEME.trunk }], 0, quietGroup || node.tone === 'parked')
          blocks[first]!.extent = blocks.length - 1 - first
          if (spaced) add(<Box key={`todo-spacer:${node.id}`} flexDirection="row" height={1} width={cols} flexShrink={0}><Text color={BOARD_THEME.trunk}>│</Text></Box>)
        }
        layout.live.forEach((node, i) => group(node, false, i === layout.live.length - 1, i < layout.live.length - 1))
        if (layout.terminal) {
          const completedTail = ` 項 ${todoCompletedOpen ? '▾' : '▸'}`
          const pressCompleted = select('todo:completed', () => { todoCompletedOpen = !todoCompletedOpen })
          add(<Box key="todo-completed-gap" height={1} flexShrink={0} />)
          add(<Box key="todo-completed" flexDirection="row" height={1} width={cols} backgroundColor={lit(todoSel === 'todo:completed') ? BOARD_THEME.SEL : undefined} flexShrink={0}>
            {rowLabel('todo:completed', '已完成', BOARD_THEME.text2, todoSel === 'todo:completed', pressCompleted)}
            <Text> </Text>
            {count('n', layout.completed)}
            <Text color={BOARD_THEME.text2}>{completedTail}</Text>
            <Text>{' '.repeat(Math.max(0, cols - width('已完成') - 1 - width(String(layout.completed)) - width(completedTail)))}</Text>
          </Box>, [], { key: 'todo:completed', press: pressCompleted })
          if (todoCompletedOpen) layout.done.forEach((node, i) => group(node, true, i === layout.done.length - 1, i < layout.done.length - 1))
        }
        addTimeline()
        return closeTodo()
      }
      const sourceProblems = model.problems.length - 2 * (model.runAlerts?.length ?? 0)
      model.problems.slice(0, Math.max(0, sourceProblems)).forEach((problem, i) => put(1, () => text(`task-problem:${i}`, problem, BOARD_THEME.error), { seen: () => remember('?', '歸屬不明／資料問題') }))
      if (model.notice) put(1, () => text('task-notice', `? 歸屬不明：${model.notice}`, BOARD_THEME.error))
      const groups = PENDING_GROUPS.flatMap(([group, label]) => { const n = buckets.attention.filter(row => (row.group ?? 'answer') === group).length; return n ? [[label, n] as const] : [] })
      const pendingLabel = execution ? '等你處理' : '待決'
      // 等你處理 is one list: each row already opens with its action (要選／要驗收…),
      // so the header carries only the total; the Markdown 待決 frame keeps its per-group counts.
      const pendingCounts = execution ? [['', buckets.attention.length] as const] : groups
      const pendingTitle = pendingCounts.map(([label, n]) => `${label ? `${label} ` : ''}${n}`).join(' · ')
      if (execution && !buckets.attention.length) put(1, () => text('task-pending', unread(model) ? '⋄ 等你處理 · 尚未核實' : '⋄ 等你處理 · 目前沒有', BOARD_THEME.text3))
      if (buckets.attention.length) {
        const heading = <Box key="task-pending" flexDirection="row" height={1} width={cols} flexShrink={0}>
          {quiet('corner', '╭ ')}
          <Text color={BOARD_THEME.ornament}>⋄</Text>
          {quiet('label', ` ${pendingLabel} · `)}
          {pendingCounts.flatMap(([label, n], i) => [
            ...(i ? [quiet(`sep:${label}`, ' · ')] : []),
            ...(label ? [quiet(`group:${label}`, `${label} `)] : []),
            count(`n:${label}`, n),
          ])}
          {quiet('rule', ` ${'─'.repeat(Math.max(0, cols - width(`╭ ⋄ ${pendingLabel} · ${pendingTitle} `) - 1))}╮`)}
        </Box>
        // 要選｜標題, then as many of its other cells as fit whole; the selected row reads them all in its card.
        const pendingLines = (row: Attention) => {
          const [action = '', object = '', ...rest] = row.name.split('｜')
          const lines = wrapTitle(object ? `${action}｜${object}` : action, cols - 4, cols - 4)
          for (const cell of rest) {
            const longer = `${lines[lines.length - 1]}｜${cell}`
            if (width(longer) > cols - 4) break
            lines[lines.length - 1] = longer
          }
          return lines
        }
        const pendingRow = (row: Attention, i: number, title = row.name, more: string[] = []) => {
          const icon = row.kind === 'accept' ? { glyph: CARD_STATE.review!.glyph, color: BOARD_THEME.self }
            : row.kind === 'anomaly' ? statusIcon('session 異常，需手動排程', 0, { animated: false })
            : iconFor(row.kind === 'permission' ? '等待授權' : '等待回應', row.key)
          const selected = execution && taskSel === row.key
          const line = <Box key={more.length ? 'row' : `task-pending-row:${i}`} flexDirection="row" height={1} width={cols} flexShrink={0} backgroundColor={lit(!!selected) ? BOARD_THEME.SEL : undefined}>
            {quiet('edge', '│')}
            <Text color={icon.color}>{`${icon.glyph} `}</Text>
            <Box key={`task-pending-name:${i}`} width={Math.max(0, cols - 4)} height={1} flexShrink={0}><Text color={BOARD_THEME.text1} wrap="truncate-end">{cut(title, Math.max(1, cols - 4))}</Text></Box>
            {quiet('edge-end', '│')}
            {execution && <Button key={`name:${row.key}`} label="" plain autoFocus={selected || undefined} onPress={pressRow(row)} />}
          </Box>
          return more.length ? <Box key={`task-pending-row:${i}`} flexDirection="column" flexShrink={0} backgroundColor={lit(!!selected) ? BOARD_THEME.SEL : undefined}>
            {line}
            {more.map((value, j) => <Box key={`more:${j}`} flexDirection="row" height={1} width={cols}>
              {quiet('edge', '│  ')}
              <Text color={BOARD_THEME.text1}>{value}</Text>
              {quiet('edge-end', `${' '.repeat(Math.max(0, cols - 4 - width(value)))}│`)}
            </Box>)}
          </Box> : line
        }
        const showLabel = execution ? '[9] 看問題' : '看問題 9'
        const laterLabel = execution ? '[8] 先放後面' : '先放後面 8'
        const actions = <Box key="task-pending-end" flexDirection="row" height={1} width={cols} flexShrink={0}>
          {quiet('corner', '╰ ')}
          <Button key="pending-show" label={showLabel} plain onPress={pressShow} />
          {canDefer && quiet('sep', '  ·  ')}
          {canDefer && <Button key="pending-later" label={laterLabel} plain onPress={pressLater} />}
          {quiet('rule', ` ${'─'.repeat(Math.max(0, cols - 2 - width(showLabel) - (canDefer ? width(`  ·  ${laterLabel}`) : 0) - 2))}╯`)}
        </Box>
        if (execution) {
          put(1, () => heading)
          pendingRows.forEach((row, i) => {
            // The selected row reads its whole card, due date and who waits first; the others keep one line.
            // A file is named by its last two parts here; 9 prints the whole path as a link.
            const card = !dense && taskSel === row.key && room >= 6 ? (row.card ?? []).map(line => line.replace(/^看：\/\S*\/([^/\s]+\/[^/\s]+)$/, '看：$1')) : []
            const [title = '', ...more] = card.length ? wrapCells(card[0]!, cols - 4) : pendingLines(row)
            const lines = card.slice(1).flatMap(line => wrapCells(line, cols - 4))
            const limit = Math.max(1, Math.floor(room / 3) - 1)
            const details = lines.length > limit ? [...lines.slice(0, limit - 1), '（按 9 看全部）'] : lines
            put(1 + more.length, () => pendingRow(row, i, title, more), {
              select: row.key, counted: true, extent: details.length,
              buttons: [{ key: `name:${row.key}`, press: pressRow(row) }],
              seen: () => { if (row.kind !== 'anomaly') visibleTasks.push(row) },
            })
            details.forEach((line, j) => put(1, () => text(`task-pending-detail:${i}:${j}`, `│  ${line}${' '.repeat(Math.max(0, cols - 4 - width(line)))}│`, BOARD_THEME.text2)))
          })
          if (foldable) {
            const label = pendingShowAll ? '[a] 收起' : `[a] 還有 ${foldable} 件要你看`
            put(1, () => <Box key="task-pending-fold" flexDirection="row" height={1} width={cols} flexShrink={0}>
              {quiet('edge', '│  ')}
              <Button key="pending-fold" label={label} plain onPress={togglePending} />
              {quiet('edge-end', `${' '.repeat(Math.max(0, cols - 4 - width(label)))}│`)}
            </Box>, { buttons: [{ key: 'pending-fold', press: togglePending }] })
          }
          put(1, () => actions, { buttons: [{ key: 'pending-show', press: pressShow }, ...(canDefer ? [{ key: 'pending-later', press: pressLater }] : [])] })
        } else put(2 + buckets.attention.length, () => <Box key="task-pending-frame" flexDirection="column" flexShrink={0}>
          {heading}
          {buckets.attention.map((row, i) => pendingRow(row, i))}
          {actions}
        </Box>, { seen: () => { remember('⊛', '待授權'); remember('◊', '待回答'); if (buckets.attention.some(row => row.kind === 'accept')) remember('⍚', '待驗收'); if (buckets.attention.some(row => row.kind === 'anomaly')) remember('!', '異常') } })
      }
      put(2, () => sectionHeader(execution ? '執行順序' : '外派'))
      cards.forEach(cardBlock)
      if (execution) {
        const { preview, total, note, planned, parallel } = execution
        if (!cards.length) put(1, () => text('task-no-runs', unread(model) ? '執行狀態尚未核實' : '目前沒有執行中的工作', BOARD_THEME.text3))
        if (parallel && parallel > 1) put(1, () => text('task-parallel', `外派並行 ${parallel} 項`, BOARD_THEME.text2))
        put(1, () => text('task-preview-title', planned ? note : `${note || '分組清單'}｜非執行承諾`, BOARD_THEME.text2))
        const under = execution.previewUnder ?? []
        preview.forEach((name, i) => {
          // Rows of one group in a row share a dim heading; a lone row names only itself.
          if (under[i] && under[i] !== under[i - 1] && under[i] === under[i + 1]) wrapTitle(under[i]!, cols - 1, cols - 1).forEach((line, j) => put(1, () => text(`task-preview-under:${i}:${j}`, ` ${line}`, BOARD_THEME.text3)))
          const lines = wrapTitle(name, cols - 3, cols - 3)
          put(lines.length, () => <Box key={`task-preview:${i}`} flexDirection="column" flexShrink={0}>
            {lines.map((line, j) => text(`line:${j}`, j ? `   ${line}` : ` ${TODO_GLYPHS.queued} ${line}`))}
          </Box>, { counted: true })
        })
        put(1, () => text('task-preview-more', `預覽 ${preview.length}/${total} · g 待辦看完整清單`, BOARD_THEME.text3))
      }
      const pendingKeys = execution ? [...pendingRows.map(row => `name:${row.key}`), ...(foldable ? ['pending-fold'] : [])] : []
      ring = [...TASK_TABS.map(item => `tab:${item.id}`), ...pendingKeys, ...(buckets.attention.length ? ['pending-show', ...(canDefer ? ['pending-later'] : [])] : []), ...cards.map(card => `name:${card.key}`), ...commanderKeys, 'density', 'legend', 'presence']
      pinMovedSelection()
      return shell(taskSel)
    }
    const inner = Math.max(1, cols - 3)
    const card = (r: Session, i: number) => {
      const isSel = r.key === chosen
      const num = numberOf(tab, i)
      const icon = iconFor(r.status, r.key)
      const event = eventFor(r.key)
      const visible = paneKeys.includes(r.key)
      if (visible) remember(icon.glyph, r.status === '等待回應' ? '等你' : r.status)
      if (visible && event) remember(event.glyph, events.get(r.key)?.kind === 'arrival' ? '新到' : '剛完成')
      // Session tabs exist only without a bound task, so a session card carries no task marks.
      const required = r.status === '等待授權' ? '等待授權' : r.status === 'session 異常，需手動排程' ? '異常' : ''
      const time = r.at != null ? elapsed(r.at, Date.now()) : ''
      const extra = `${event ? ` ${event.glyph}` : ''}${time ? ` ${time}` : ''}`
      const inlineSummary = dense || !r.question
      const name = cut(r.tag, Math.max(1, inlineSummary ? Math.floor((inner - width(required) - width(extra) - (num ? 3 : 0)) * 0.4) : inner - width(required) - width(extra) - (num ? 4 : 1)))
      const question = `${required ? `${required}：` : ''}${r.question || r.summary}`.replace(/[\r\n\t]/g, ' ')
      const tailRoom = Math.max(0, inner - (num ? 3 : 0) - width(name) - width(extra) - (required ? width(required) + 1 : 0))
      const tail = inlineSummary ? cut((r.question || r.summary).replace(/[\r\n\t]/g, ' '), Math.max(0, tailRoom - 1)) : ''
      return (
        <Box key={`card:${r.key}`} flexDirection="column" flexShrink={0} backgroundColor={isSel ? BOARD_THEME.SEL : BOARD_THEME.S1}>
          <Box key={`header:${r.key}`} flexDirection="row" height={1} width={cols}>
            <Text color={isSel ? BOARD_THEME.self : icon.color}>{isSel ? '▌' : ' '}</Text>
            <Text color={icon.color}>{`${icon.glyph} `}</Text>
            {num && <Button key={`num:${r.key}`} hotkey={num} label="" plain onPress={() => pickCard($, r)} />}
            <Button key={`name:${r.key}`} label={name} plain autoFocus={isSel ? true : undefined} onPress={() => pickCard($, r)} />
            {!!required && <Text color={icon.labelColor}>{` ${required}`}</Text>}
            {badges({ done: false, event, time, stale: '' })}
            {!!tail && <Text color={BOARD_THEME.text2}>{` ${tail}`}</Text>}
          </Box>
          {!dense && r.question && <Box key={`question:${r.key}`} height={1}><Text color={required ? icon.labelColor : BOARD_THEME.text2} wrap="truncate-end">{cut(`   ${question}`, cols)}</Text></Box>}
          {!dense && isSel && details(r)}
        </Box>
      )
    }
    // An unverifiable task scope hides every session; say why instead of looking like there is no work.
    const empty = focus.scopeReason ? (
      <Box key="empty" width={cols} borderStyle="round" borderColor={BOARD_THEME.SEL} paddingY={1} paddingX={1}>
        <Text color={BOARD_THEME.error} wrap="wrap">{focus.scopeReason}</Text>
      </Box>
    ) : (
      <Box key="empty" width={cols} borderStyle="round" borderColor={BOARD_THEME.SEL} paddingY={1}>
        <Text color={BOARD_THEME.text3}>{`${' '.repeat(Math.max(0, Math.floor((cols - 2 - width(EMPTY)) / 2)))}${EMPTY}`}</Text>
      </Box>
    )
    const body = rows.slice(top, end).flatMap((r, j) => {
      const i = top + j
      const out = []
      if (tab !== 'pending' && (j === 0 || r.repo !== rows[i - 1]!.repo)) {
        const tail = ` 共 ${sessions().filter(x => x.repo === r.repo).length} 個`
        out.push(
          <Box key={`repo:${r.repo}`} flexShrink={0} marginTop={j === 0 ? 0 : 1}>
            <Text color={BOARD_THEME.text3} wrap="truncate-end">{cut(`── ${r.repo} ${'─'.repeat(Math.max(2, cols - width(r.repo) - width(tail) - 4))}${tail}`, cols)}</Text>
          </Box>,
        )
      }
      out.push(card(r, i))
      return out
    })
    // Cards scrolled out of the window keep their buttons, in order and zero rows tall, so their numbers work and the ring keeps its places.
    const offscreen = (key: string, part: Session[], from: number) => (
      <Box key={key} height={0} flexShrink={0} overflow="hidden">
        {part.flatMap((r, j) => {
          const num = numberOf(tab, from + j)
          return [
            ...(num ? [<Button key={`num:${r.key}`} hotkey={num} label="" plain onPress={() => pickCard($, r)} />] : []),
            <Button key={`name:${r.key}`} label="" plain onPress={() => pickCard($, r)} />,
          ]
        })}
      </Box>
    )
    if (tooShort) return (
      <Box flexDirection="column" backgroundColor={BOARD_THEME.S0} height={bodyRows} overflow="hidden">
        {tabs}
        <Box key="short-notice" height={1} flexShrink={0}><Text color={BOARD_THEME.blocked} wrap="truncate-end">{cut(`${tallerNotice(neededRows - (frame?.listAvail ?? 0), cols)}${staleNote ? `　${staleNote}` : ''}`, cols)}</Text></Box>
        {commanderStrip()}
      </Box>
    )
    const at = (drawing += 1)
    if (repin) {
      const gen = repinGen
      $.clock.after(FRAME_MS, () => void focusSel($, at, gen))
    }
    return (
      <Box flexDirection="column" backgroundColor={BOARD_THEME.S0} height={dock ? e.props.scroll.bodyRows : undefined}>
        {tabs}
        <Box key="cards" flexDirection="column" height={frame?.listAvail} flexShrink={0} overflow="hidden">
          {offscreen('above', rows.slice(0, top), 0)}
          {rows.length === 0 ? empty : body}
          {offscreen('below', rows.slice(end), end)}
        </Box>
        {dense && byKey(chosen) && details(byKey(chosen))}
        {showFooter && (
          <Box key="footer" flexShrink={0} marginTop={1} paddingLeft={1}>
            <Text color={BOARD_THEME.text3}>{FOOTER}</Text>
          </Box>
        )}
        {legend()}
        {commanderStrip()}
        {controls}
      </Box>
    )
  })

  // The console's counts sit after 「auto mode on」 under the prompt box; any other session keeps the engine's hint.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    if (!focus.active) return next(e)
    return next({ ...e, props: { ...e.props, tail: countsText() } })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!focus.active || e.props.hasSurvey) {
      bandKey = null
      syncAnimation($)
      return next(e)
    }
    const cur = byKey(focus.current)
    bandKey = cur?.key ?? null
    syncAnimation($)
    const queue = queueOf().slice(0, QUEUE_MAX)
    if (!cur && queue.length === 0 && !focus.waiting && !focus.taskBoard) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    if (!forkView()) {
      const fullQueue = queueOf()
      const queue = fullQueue.slice(0, 5)
      const modern = refined()
      const theme = THEMES[appearance.theme]
      if (modern) {
        const cell = cur && statusCell(cur.status, animationTick, { primary: cur.key === primaryKey(), animated: appearance.motion })
        const others = queue.slice(0, cols < 60 ? 1 : 5)
        const budget = focusBandRows({ cols, maxRows: e.props.maxRows, question: cur?.question ?? '', queue, hiddenCount: fullQueue.length - queue.length, hasCurrent: !!cur })
        const rail = <Text color={cell ? theme[cell.color] : theme.dim}>│ </Text>
        const label = `── 待回覆 ${cur ? 1 : 0}/${fullQueue.length + (cur ? 1 : 0)} `
        const keyItems = [
          rail,
          ...(others.length ? [<Text color={theme.dim}>其他 </Text>] : []),
          ...others.map((q, i) => <Box key={`other:${i}`} flexDirection="row"><Button key={`queue:${i}`} hotkey={String(i + 1)} label={budget.queueLabels[i]!} plain dimColor onPress={() => act($, ['focus-pick', q.key])} /><Text color={theme.dim}> · </Text></Box>),
          ...(fullQueue.length > others.length ? [<Text color={theme.dim}>{`＋${fullQueue.length - others.length} · `}</Text>] : []),
          <Button key="pane" hotkey="0" label="面板" plain onPress={() => void openPane($)} />,
        ]
        return <Box flexDirection="column" marginTop={1}>
          <Box flexDirection="row"><Text color={theme.dim}>{label}</Text><Text color={theme.border}>{'─'.repeat(Math.max(0, cols - columns(label)))}</Text></Box>
          <Box flexDirection="row" paddingLeft={2}>
            {rail}
            {cur && cell ? <Box flexDirection="row"><Text color={theme[cell.glyphColor]}>{cell.glyph}</Text><Text color={theme[cell.color]}>{` ${cell.label}  `}</Text><Text key="band-name" bold color={theme.fg}>{truncateColumns(cur.tag, Math.max(1, cols - 14))}</Text></Box> : <Text color={theme.dim}>{`等 ${focus.waiting?.tag ?? '—'} 回應中…`}</Text>}
          </Box>
          {cur && budget.question > 0 && <Box flexDirection="row" paddingLeft={2} height={budget.question} flexShrink={0} overflow="hidden">{rail}<Box width={Math.max(1, cols - 6)} flexShrink={0}><Text key="question" color={theme.fg} wrap="wrap">{budget.questionText}</Text></Box></Box>}
          {cur && <Box flexDirection="row" paddingLeft={2} height={budget.actions} flexShrink={0}>{rail}<Button key="show" hotkey="9" label="顯示問題" plain onPress={() => void show($, cur.tag)} />{queue.length > 0 && <Box flexDirection="row"><Text color={theme.dim}> · </Text><Button key="later" hotkey="8" label="延後處理" plain onPress={() => act($, ['focus-later'])} /></Box>}</Box>}
          <Box key="keys" flexDirection="column" height={budget.keys} flexShrink={0}>
            {budget.keyLines.map((items, row) => <Box key={`keys:${row}`} flexDirection="row" paddingLeft={2} height={1} flexShrink={0}>
              {items.map(item => <Box key={`key:${item.index}`} width={item.width} flexShrink={0}>{keyItems[item.index]}</Box>)}
            </Box>)}
          </Box>
          <Box height={0} overflow="hidden">{queue.slice(others.length).map((q, j) => <Button key={`queue:${others.length + j}`} hotkey={String(others.length + j + 1)} label="" plain onPress={() => act($, ['focus-pick', q.key])} />)}</Box>
        </Box>
      }
      const room = Math.max(1, cols - 2) * Math.max(1, e.props.maxRows - 3)
      return <Box flexDirection="column" paddingLeft={2} marginTop={1}>
        {cur ? <Box key="head" flexDirection="row">
          <Text backgroundColor={STATUS_BG[cur.status]} color={TAG_FG}>{` ${cur.status} `}</Text>
          <Text> </Text>
          <Button key="show-tag" label={cur.tag} plain onPress={() => void show($, cur.tag)} />
          <Text> </Text>
          <Text backgroundColor={STAGE_BG[cur.stage] ?? '#303030'} color={TAG_FG}>{` ${cur.stage} `}</Text>
        </Box> : <Text key="head" dimColor>{`等 ${focus.waiting?.tag ?? '—'} 回應中…`}</Text>}
        {cur && <Text key="question" wrap="wrap">{truncateColumns(cur.question, room)}</Text>}
        <Box key="keys" flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Button key="pane" hotkey="0" label="面板" plain onPress={() => void openPane($)} />
          {queue.map((q, i) => <Button key={`queue:${i}`} hotkey={String(i + 1)} label={`${q.tag}${q.isNew ? ' ✨' : ''}`} plain dimColor onPress={() => act($, ['focus-pick', q.key])} />)}
          {cur && queue.length > 0 && <Button key="later" hotkey="8" label="延後處理" plain onPress={() => act($, ['focus-later'])} />}
          {cur && <Button key="show" hotkey="9" label="顯示問題" plain onPress={() => void show($, cur.tag)} />}
        </Box>
      </Box>
    }
    const summary = focus.taskBoard?.summary
    if (summary) {
      const padded = e.props.maxRows >= 5
      const bordered = e.props.maxRows >= 3
      const inner = Math.max(1, cols - (padded ? 2 : 0) - (bordered ? 2 : 0) - 2)
      const stale = staleHint()
      const gutter = cols < 46 ? 0 : 1
      const pane = '開面板 0'
      const room = Math.max(1, inner - width(pane) - gutter * 2 - 1 - (stale ? width(stale) + 1 : 0))
      const full = summaryText(summary)
      const label = width(full) <= room ? full : cut(summaryText(summary, false), room)
      return (
        <Box key="band-base" flexDirection="column" backgroundColor={BOARD_THEME.S0} paddingX={padded ? 1 : 0} paddingY={padded ? 1 : 0} width={cols}>
          <Box key="band-card" flexDirection="column" borderStyle={bordered ? 'round' : undefined} borderColor={summary.answer ? BOARD_THEME.waiting : BOARD_THEME.SEL} backgroundColor={BOARD_THEME.S1} paddingX={1}>
            <Box key="summary-row" flexDirection="row" height={1}>
              <Button key="band-summary" label={label} plain color={BOARD_THEME.text1} onPress={() => void showStatus($)} />
              <Text>{' '.repeat(Math.max(1, inner - width(label) - width(pane) - gutter * 2 - (stale ? width(stale) + 1 : 0)))}</Text>
              <Box key="action:pane" width={width(pane) + gutter * 2} height={1} flexShrink={0} paddingX={gutter}>
                <Button key="pane" label={pane} plain color={BOARD_THEME.text2} onPress={() => void openPane($)} />
              </Box>
              {!!stale && <Text key="stale" color={BOARD_THEME.blocked} wrap="truncate-end">{` ${stale}`}</Text>}
            </Box>
            <Box key="action-hotkeys" height={0} overflow="hidden" flexShrink={0}>
              <Button key="hotkey:pane" hotkey="0" label="" plain onPress={() => void openPane($)} />
            </Box>
          </Box>
        </Box>
      )
    }
    const rows = e.props.maxRows
    const baseRows = cur ? 3 : 2
    const queued = queueOf()
    const showQueue = queued.length > 0 && rows >= baseRows + 5
    const padded = rows >= baseRows + 4
    const bordered = rows >= baseRows + 2
    const inner = Math.max(1, cols - (padded ? 2 : 0) - (bordered ? 2 : 0) - 2)
    const icon = cur ? iconFor(cur.status, cur.key) : null
    const statusLabel = cur?.status === '等待回應' ? '待回答' : cur?.status === '等待授權' ? '待授權' : cur?.status ?? ''
    const newCount = queued.filter(q => q.isNew).length
    const stale = staleHint()
    const prefix = newCount ? `新 ${newCount} ` : ''
    const chips: { q: typeof queue[number]; i: number; label: string }[] = []
    let used = width(prefix + '其他 ')
    if (cols >= 80 && showQueue) {
      for (const [i, q] of queue.entries()) {
        const rest = queued.length - i - 1
        const reserve = rest ? width(` ＋${rest}`) : 0
        const suffix = /#\d+$/.exec(q.tag)?.[0] ?? ''
        const available = inner - used - reserve - 4
        if (available < width(suffix) + 2) break
        const label = cut(q.tag.slice(0, suffix ? -suffix.length : undefined), Math.min(16, available - width(suffix))) + suffix
        chips.push({ q, i, label })
        used += width(label) + 4
      }
    }
    const gutter = cols < 46 ? 0 : 1
    const action = (key: string, hotkey: string, word: string, press: () => void, primary = false) => {
      const label = `${word} ${hotkey}`
      return (
        <Box key={`action:${key}`} width={width(label) + gutter * 2} height={1} flexShrink={0} paddingX={gutter} backgroundColor={primary ? BOARD_THEME.button : undefined}>
          <Button key={key} label={label} plain color={primary ? BOARD_THEME.text1 : BOARD_THEME.text2} onPress={press} />
        </Box>
      )
    }
    return (
      <Box key="band-base" flexDirection="column" backgroundColor={BOARD_THEME.S0} paddingX={padded ? 1 : 0} paddingY={padded ? 1 : 0} width={cols}>
        <Box key="band-card" flexDirection="column" borderStyle={bordered ? 'round' : undefined}
          borderColor={cur?.status === '等待回應' ? BOARD_THEME.waiting : cur?.status === '等待授權' ? BOARD_THEME.blocked : cur?.status === 'session 異常，需手動排程' ? BOARD_THEME.error : BOARD_THEME.SEL}
          backgroundColor={BOARD_THEME.S1} paddingX={1}>
          {cur ? (
            <Box key="head" flexDirection="row" height={1}>
              <Text key="band-glyph" color={icon!.color}>{icon!.glyph}</Text>
              <Text color={icon!.labelColor}>{` ${statusLabel}  `}</Text>
              <Button key="show-tag" label={cut(cur.tag, Math.max(1, inner - width(`${icon!.glyph} ${statusLabel}  `)))} plain color={BOARD_THEME.text1} onPress={() => void show($, cur.tag)} />
            </Box>
          ) : <Text key="head" color={BOARD_THEME.text3} wrap="truncate-end">{cut(`等 ${focus.waiting?.tag ?? '—'} 回應中…`, inner)}</Text>}
          {cur && <Box key="question" height={1}><Text color={BOARD_THEME.text1} wrap="truncate-end">{cut(cur.question.replace(/[\r\n\t]/g, ' '), inner)}</Text></Box>}
          <Box key="keys" flexDirection="row" height={1} columnGap={1}>
            {cur && action('show', '9', '看問題', () => void show($, cur.tag), true)}
            {cur && action('later', '8', '先放後面', () => void act($, ['focus-later']))}
            {action('pane', '0', '開面板', () => void openPane($))}
            {!!stale && <Text key="stale" color={BOARD_THEME.blocked} wrap="truncate-end">{stale}</Text>}
          </Box>
          <Box key="action-hotkeys" height={0} overflow="hidden" flexShrink={0}>
            {cur && <Button key="hotkey:show" hotkey="9" label="" plain onPress={() => void show($, cur.tag)} />}
            {cur && <Button key="hotkey:later" hotkey="8" label="" plain onPress={() => void act($, ['focus-later'])} />}
            <Button key="hotkey:pane" hotkey="0" label="" plain onPress={() => void openPane($)} />
          </Box>
          {showQueue && <Box key="queue" flexDirection="row" height={1}>
            {newCount > 0 && <Text color={BOARD_THEME.waiting}>{prefix}</Text>}
            {cols < 80 ? <Text color={BOARD_THEME.text3}>{cut(`其他待處理 ${queued.length} 個 · 開面板 0`, inner - width(prefix))}</Text> : <>
              <Text color={BOARD_THEME.text3}>其他 </Text>
              {chips.map(({ q, i, label }) => <Button key={`queue:${i}`} label={label} plain dimColor onPress={() => act($, ['focus-pick', q.key])} />)}
              {queued.length > chips.length && <Text color={BOARD_THEME.text3}>{` ＋${queued.length - chips.length}`}</Text>}
            </>}
          </Box>}
          {cols >= 80 && <Box key="queue-hotkeys" height={0} overflow="hidden" flexShrink={0}>
            {queue.map((q, i) => {
              return <Button key={`queue-hidden:${i}`} hotkey={String(i + 1)} label="" plain onPress={() => act($, ['focus-pick', q.key])} />
            })}
          </Box>}
        </Box>
      </Box>
    )
  })
}

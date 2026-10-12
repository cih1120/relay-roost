import type { EngineInterface, Register, Timer } from 'claude-code'
import { BOARD_THEME, RAIL_THEME } from './board-theme.ts'
import { statusIcon, eventIcon, todoIcon, type EventKind, type Status, type IconStatus, type StatusGlyph } from './status-icon.ts'
import { displayWidth as width, graphemes } from '../skills/worktree-console/scripts/display-width.mjs'
import { TODO_GLYPHS, STAR } from '../skills/worktree-console/scripts/fork-glyphs.mjs'
import { loadAppearance, DEFAULT_APPEARANCE, FORK_APPEARANCE, THEMES, type Appearance, type ConsoleTheme } from './console-theme.ts'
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
type TodoNode = { id: string; title: string; status: string; tone: string; stars: number; progress: { done: number; total: number } | null; at: number | null; blockers: string[]; ambiguous?: boolean; children: TodoNode[] }
type TaskBoard = {
  key?: string
  commander?: { label: string | null; sessionId: string | null; offline: boolean }
  revision?: number
  timeline?: { id: string; revision: number; occurredAt: string; command?: string; result?: { id?: string } }[]
  runAlerts?: { status: 'unknown' | 'interrupted' }[]
  name: string
  pending: string[]
  unacked: number
  orphanReports: string[]
  workers: number
  // stars counts unread reports in the section; the model owns the rule for board and Focus alike.
  sections: { key: TaskState; symbol: string; label: string; cards: TaskCard[]; stars: number }[]
  todos?: TodoNode[]
  current: string
  now: number
  freshness?: { stale: boolean; observedAgoMs: number; boardAgoMs: number | null }
  notice?: string
  problems: string[]
}

type Commander = {
  pin: boolean
  pingUntil: string | null
  pingBlocked: string | null
  handoffBlocked: string | null
  handoff: { state: 'sent' | 'writing' | 'confirmed' | 'failed' | 'uncertain'; path: string; sentAt: number; changedAt?: number } | null
  lastAction: { kind: string; at: number; ok: boolean | null; reason: string | null } | null
}

type Focus = {
  active: boolean
  motion?: boolean
  home?: string
  current?: string | null
  announce?: string | null
  announceKey?: string | null
  waiting?: { tag: string | null; seconds: number } | null
  queue?: { key: string; isNew: boolean }[]
  sessions?: Session[]
  taskBoard?: TaskBoard
  commander?: Commander
  scopeReason?: string
}

type Tab = 'task' | 'todo' | 'pending' | 'all' | 'hidden' | 'idle'
type RuleMark = { arrow: '↑' | '↓'; n: number; show: boolean }

const POLL_MS = 5_000
const IDLE_EVERY = 3
const PANE = 'worktree-console-pending'
const PANE_TITLE = '中控台'
const QUEUE_MAX = 7
const TOAST_MAX = 30
const SENT_MAX = 50
const MISS_TOAST = 3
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

// task-core-cli fills this in when an item is added without --next; it only restates the completion criterion, so an
// item row leaves it out (the selected card's details still list it).
const DEFAULT_NEXT_ACTION = '依完成條件執行'
// task-completion writes these onto a group when its children change; they restate the 「n/m 項」 the row already shows.
const GENERATED_NEXT_ACTIONS = ['完成剩餘有效子項', '所有有效子項已完成']
const withoutNext = (detail: string, phrase: string) => detail === phrase ? '' : detail.endsWith(`：${phrase}`) ? detail.slice(0, -phrase.length - 1) : detail
const shownDetail = (card: TaskCard) => !card.status ? card.detail
  : [DEFAULT_NEXT_ACTION, ...GENERATED_NEXT_ACTIONS].reduce(withoutNext, card.detail)
// A note the row already says another way: = marks a parked item, and 已取消 reads inline after the title.
const BARE_NOTES = new Set(['停泊', '已取消'])
// What a card's reason line says: no CLI default, no bare status note, and no 「等待授權：」 the section already says.
const reasonOf = (card: TaskCard, own: TaskState) => {
  const detail = shownDetail(card)
  if (own === 'permission') return detail.replace(/^等待授權：?\s*/, '')
  return BARE_NOTES.has(detail) ? '' : detail
}
// Every place a 工作線 card's details show (normal rows, the dense box, their heights and pages) reads this one list:
// the reason as above, and no empty worktree or session line.
const taskDetailRows = (session: Session | null, card: TaskCard, own: TaskState) =>
  detailRows(session, { ...card, detail: reasonOf(card, own) }).filter(value => value !== 'worktree：—' && value !== 'session：未連')
const inlineNote = (card: TaskCard) => card.status && shownDetail(card) === '已取消' ? '已取消' : ''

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
  if (!taskWindow || legendReading || (tab !== 'task' && tab !== 'todo')) return false
  const { heights, avail, target } = taskWindow
  return target !== undefined && target >= 0 && inViewport(target, windowEnd(heights, top, avail) - top, top)
}
let ring: string[] = []
let held: number | null = null
const heldKey = () => held === null ? null : ring[held] ?? null
let known: Set<string> | null = null
let tick = 0
let sessionId = ''
const sent: string[] = []
const misses = new Map<string, number>()
let animationTick = 0
let animation: Timer | null = null
let animatedPrimary: string | null = null
let paneKeys: string[] = []
let animatedKeys: string[] = []
let bandKey: string | null = null
let visibleTasks: TaskCard[] = []
let paneOpen = false
let eventKey: string | null = null
let eventVisible = false
let permissionVisible = false
let primaryVisible = false
let dense = false
let legendOpen = false
// Set when `l` opens the legend; a short pane that carries the legend in its scrolled content jumps to it once.
let legendJump = false
// While set, ↓ reads on through a legend carried in the content and ↑ goes back to the selected row; the selection
// itself never moves.
let legendReading = false

// The one way out of legend reading, for every path (l, ↑, a click, a tab, d, a vanished selection, a new task);
// `reveal` brings the selected row back into view, except where a fresh task opens on its first screen.
function leaveLegend(reveal = true) {
  legendReading = false
  if (reveal) follow = true
}

function legendStep(dir: number): boolean {
  if (!legendReading || dir === 0 || !taskWindow) return false
  if (dir === -1) leaveLegend()
  else if (windowEnd(taskWindow.heights, top, taskWindow.avail) < taskWindow.heights.length) top += 1
  return true
}
let preferencesLoaded = false
let appearance: Appearance = DEFAULT_APPEARANCE
const refined = () => appearance.appearance === 'refined'
const forkView = () => !!focus.taskBoard || appearance.appearance === FORK_APPEARANCE
const warned = new Set<string>()
let doneOpen = false
let timelineOpen = false
let taskSel: string | null = null
let todoSel: string | null = null
let todoCompletedOpen = false
const todoFolded = new Set<string>()
const todoShowAll = new Set<string>()
let detailOffset = 0
let detailIdentity: string | null = null
let detailNavigation = false
let commanderVisible = false
type MotionEvent = { kind: EventKind; tick: number }
const events = new Map<string, MotionEvent>()
const seenEvents = new Set<string>()
let previousCards: Map<string, TaskCard> | null = null
let previousSessions: Set<string> | null = null

async function loadPreferences($: EngineInterface) {
  const home = await $.env.get('WORKTREE_CONSOLE_HOME') || `${await $.env.get('HOME')}/.config/worktree-console`
  const warnings: string[] = []
  let text = '{}'
  try { text = await $.fs.read(`${home}/config.json`) } catch {}
  appearance = loadAppearance(text, warnings)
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
const TASK_STATUS = { waiting: '等待回應', permission: '等待授權', blocked: '卡住', anomaly: 'session 異常，需手動排程', busy: '工作中', idle: '閒置', offline: '未連', unknown: '不明', review: '待驗收', done: '任務完成' } as const
const taskStatus = (state: TaskState) => TASK_STATUS[state]
const taskCards = () => focus.taskBoard?.sections.flatMap(section => section.key === 'done' && !doneOpen ? [] : section.cards) ?? []
// An item card states its own status; its section may belong to a more urgent member of its tree.
const cardState = (card: TaskCard): TaskState => card.state ?? focus.taskBoard?.sections.find(section => section.cards.includes(card))?.key ?? 'unknown'
// `still` is a glyph that never animates on its own (a todo item); it still blinks once on arrival.
const iconFor = (status: IconStatus, key: string, still?: StatusGlyph) => {
  const base = still ?? statusIcon(status, 0, { animated: false })
  const arrival = events.get(key)
  if (focus.motion !== false && arrival?.kind === 'arrival' && key === eventKey && arrival.tick <= 12) return eventIcon('arrival', arrival.tick, base)
  return still ?? statusIcon(status, animationTick, { primary: key === primaryKey(), animated: focus.motion !== false })
}
// A waiting item shares the session's ◊ motion; every other item keeps its static todo glyph.
const cardIcon = (card: TaskCard, section: TaskState) => {
  const own = card.state ?? section
  return iconFor(taskStatus(own), card.key, card.status && own !== 'waiting' ? todoIcon(card.status) : undefined)
}
const eventFor = (key: string) => {
  const event = events.get(key)
  if (!event || event.kind === 'arrival') return null
  return eventIcon(event.kind, focus.motion !== false && key === eventKey ? event.tick : 4)
}
let commanderSending = false
let commanderFailure: string | null = null
let commanderToastVersion = ''
let commanderOutcome: string | null = null
let commanderFailureVersion = ''
const commanderVersion = (c?: Commander) => JSON.stringify([c?.lastAction, c?.handoff])

function commanderLine(c: Commander): string {
  if (commanderSending || c.lastAction?.ok === null) return '送出中…'
  if (commanderFailure) return `! 失敗：${commanderFailure}`
  if (c.lastAction?.kind === 'handoff') {
    if (c.handoff?.state === 'confirmed') return `✓ handoff 已確認：${c.handoff.path}`
    if (c.handoff?.state === 'failed') return '! handoff 未寫出'
    if (c.handoff?.state === 'uncertain') return `? handoff 結果不明：${c.handoff.path}`
    if (c.handoff?.state === 'writing') return `${eventIcon('writing', focus.motion !== false ? animationTick : 0).glyph} handoff 撰寫中`
  }
  if (c.lastAction?.ok === false) return `! 失敗：${c.lastAction.reason}`
  if (c.lastAction?.kind === 'ping') return `› 已送出 Ping ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.lastAction?.kind === 'handoff') return `› 已送出 handoff ${new Date(c.lastAction.at).toTimeString().slice(0, 5)}`
  if (c.handoffBlocked === '這輪結束後可操作') return c.handoffBlocked
  return c.pingBlocked || (c.pingUntil ? `快取 ${c.pingUntil} 到期` : '快取到期時間不明')
}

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

const taskColor = (state: TaskState) => statusIcon(taskStatus(state), 0, { animated: false }).color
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
  permissionVisible = visible.some(key => byKey(key)?.status === '等待授權' || focus.taskBoard?.sections.some(section => section.key === 'permission' && section.cards.some(card => card.key === key)))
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
  const working = focus.active && (forkView() ? focus.motion !== false && (writing || eventVisible || permissionVisible || primaryVisible) : refined() && appearance.motion && visible.some(key => ['等待授權', '等待回應'].includes(byKey(key)?.status ?? '')))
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
      const card = session ? null : focus.taskBoard?.sections.flatMap(section => section.cards).find(card => card.key === primary)
      const status = session?.status ?? (card ? taskStatus(cardState(card)) : '不明')
      const icon = primaryVisible ? iconFor(status, primary) : null
      const event = eventKey && events.get(eventKey)
      const permission = permissionVisible ? statusIcon('等待授權', animationTick).color : ''
      return `${icon?.glyph}:${icon?.color}:${permission}:${event ? `${eventIcon(event.kind, event.tick).glyph}:${event.tick >= (event.kind === 'arrival' ? 12 : 4)}` : ''}:${commanderVisible && focus.commander?.handoff?.state === 'writing' ? eventIcon('writing', animationTick).glyph : ''}`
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
  const currentCard = taskCards().find(card => card.key === focus.current)
  if (currentCard && ['waiting', 'permission'].includes(cardState(currentCard))) return currentCard.key
  for (const item of focus.queue ?? []) if (['等待回應', '等待授權'].includes(byKey(item.key)?.status ?? '')) return item.key
  return focus.taskBoard?.sections.flatMap(section => section.cards).find(card => ['waiting', 'permission'].includes(cardState(card)))?.key ?? null
}

const starsIn = (node: TodoNode): number => node.stars + node.children.reduce((n, child) => n + starsIn(child), 0)
// Every level judges a child by its whole subtree: a finished subtree folds into 已完成 unless it still carries ✶; past four,
// every child whose subtree needs Morgan stays and order fills to three.
function shownChildren(owner: TodoNode) {
  const open = owner.children.filter(child => !FINISHED.has(child.tone) || starsIn(child) || todoCompletedOpen)
  if (open.length <= 4 || todoShowAll.has(owner.id)) return { children: open, hidden: 0 }
  const keep = new Set(open.filter(child => ATTENTION.has(child.tone) || starsIn(child)))
  for (const child of open) if (keep.size < 3) keep.add(child)
  const children = open.filter(child => keep.has(child))
  return { children, hidden: open.length - children.length }
}
const holdsTerminal = (node: TodoNode): boolean => FINISHED.has(node.status) || node.children.some(holdsTerminal)
// The 待辦 tab's selectable rows in screen order: group toggles, each level's 還有 N 項, 已完成, then 時間線.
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
  live.forEach(selectable)
  if (terminal) keys.push('todo:completed')
  if (terminal && todoCompletedOpen) done.forEach(selectable)
  const timeline = focus.taskBoard?.timeline ?? []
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

// Compact rows have no borders or gaps; only the chosen card contributes expanded detail.
function blockRows(rows: Session[], i: number, first: number, cols: number): number {
  const r = rows[i]!
  const rule = tab !== 'pending' && (i === first || r.repo !== rows[i - 1]!.repo) ? (i === first ? 1 : 2) : 0
  if (!forkView()) return CARD_ROWS + rule
  const inner = Math.max(1, cols - 2)
  const detail = !dense && r.key === chosenOf(rows) ? detailRows(r).reduce((n, text) => n + lineCount(text, inner), 0) + (r.archived ? 2 : 1) : 0
  const card = (dense || !r.question ? 1 : 2) + detail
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

// Must match stopId in mods/focus-show: names one stop so /focus-show can tell it is still on the band when it finally runs.
const stopId = (key: string) => [...key].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261).toString(36)

// Prints one question's full report through the focus-show mod, never through the model. A stop counts as printed only when
// /focus-show answered with its report; anything else is sent again on the next poll, with a toast after 3 misses in a row.
async function show($: EngineInterface, tag: string, key: string | null = null) {
  const s = sessions().find(x => x.tag === tag)
  if (!s || !focus.home) return
  await $.fs.write(`${focus.home}/show/${encodeURIComponent(tag)}.md`, s.report)
  const id = key && stopId(key)
  if (id) await $.fs.write(`${focus.home}/show/${encodeURIComponent(tag)}@${id}.md`, s.report)
  const res = await $.command.run({ command: 'focus-show', args: id ? `${tag} ${id}` : tag }).catch(() => null)
  if (!key) {
    if (!res) $.ui.toast('印不出題目：需要另外安裝 focus-show')
    return
  }
  if (res?.text === s.report) {
    misses.delete(key)
    await run($, ['focus-shown', key]).catch(() => {})
    return
  }
  if (res?.text) return
  const i = sent.indexOf(key)
  if (i >= 0) sent.splice(i, 1)
  const n = (misses.get(key) ?? 0) + 1
  misses.set(key, n)
  if (n !== MISS_TOAST) return
  const installed = res || (await $.command.list().catch(() => [])).some(c => c.name === 'focus-show')
  $.ui.toast(installed ? `[${tag}] 題目沒印出，按 9 查看問題` : '印不出題目：需要另外安裝 focus-show')
}

// A poll repeats an announce until `focus-shown` lands, which can wait on the console's turn; a press always prints.
async function announce($: EngineInterface, next: Focus, pressed: boolean) {
  const key = next.announceKey ?? null
  if (!next.announce || (key && !pressed && sent.includes(key))) return
  if (key && !sent.includes(key)) {
    sent.push(key)
    if (sent.length > SENT_MAX) sent.shift()
  }
  void show($, next.announce, key)
}

async function apply($: EngineInterface, next: Focus, pressed = false) {
  // Only the console reads config.json, so another tab never toasts about it.
  if (next.active && !focus.active) await loadPreferences($)
  if (next.active) {
    const live = [next.current, ...(next.queue ?? []).map(q => q.key)].filter((k): k is string => !!k)
    for (const q of next.queue ?? []) {
      const s = next.sessions?.find(x => x.key === q.key)
      if (known && s && !known.has(q.key)) $.ui.toast(`${s.tag} 進排隊：${truncateColumns(s.question.replace(/\s+/g, ' '), TOAST_MAX)}`)
    }
    known = new Set(live)
    // A stop that left the band before /focus-show ran was not printed; the console announces it again once it is back.
    for (let i = sent.length - 1; i >= 0; i--) if (sent[i] !== next.current) sent.splice(i, 1)
    for (const k of misses.keys()) if (k !== next.current) misses.delete(k)
  }
  if (commanderFailure && next.commander && commanderVersion(next.commander) !== commanderFailureVersion) commanderFailure = null
  const sameBoard = (focus.taskBoard?.key ?? 'global') === (next.taskBoard?.key ?? 'global')
  // The window keeps its block offset across a poll while rows inserted above push the selection down, out of the list.
  // A selection that was inside the window stays there; one the wheel scrolled out of view is left where it was.
  if (sameBoard && selectionInWindow()) follow = true
  if (!sameBoard) {
    previousSessions = null
    previousCards = null
    events.clear()
    taskSel = null
    doneOpen = false
    timelineOpen = false
    todoSel = null
    todoCompletedOpen = false
    todoFolded.clear()
    todoShowAll.clear()
    top = 0
    leaveLegend(false)
  }
  const nextSessions = new Set(next.sessions?.map(s => s.sessionId ?? s.key) ?? [])
  const nextCards = new Map(next.taskBoard?.sections.flatMap(section => section.cards.map(card => [next.taskBoard?.revision !== undefined ? card.key : card.line ? `line:${card.line}` : card.sessionId ? `session:${card.sessionId}` : card.key, { ...card, state: section.key }] as const)) ?? [])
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
  if (next.active) await announce($, next, pressed)
  $.ui.invalidate('ui.render')
}

async function poll($: EngineInterface) {
  let next: Focus = { active: false }
  try {
    next = JSON.parse((await run($, ['focus', ...(sessionId ? ['--session', sessionId] : [])])).stdout)
  } catch {
    // A command that failed says nothing about the console; only an answer of {active:false} may blank a bound task panel.
    if (focus.taskBoard) return
  }
  await apply($, next)
}

async function act($: EngineInterface, args: string[]) {
  try {
    await apply($, JSON.parse((await run($, args)).stdout), true)
  } catch {}
}

function showTab(t: Tab) {
  tab = t
  detailNavigation = false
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

async function openPane($: EngineInterface) {
  showTab(focus.taskBoard ? 'task' : 'pending')
  startRepin()
  // Asked within the press itself, so the engine seats the pane at any width; an open after an await counts as unasked.
  const opened = $.ui.open({ id: PANE, title: PANE_TITLE, focus: true })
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
  detailNavigation = false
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
  else void show($, s.tag, s.key === focus.current ? s.key : null)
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

// The worktree-console focus band: polls `console.mjs focus`, draws the question on screen, the queue, the side pane and the counts.
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    bandKey = null
    paneKeys = []
    visibleTasks = []
    paneOpen = false
    commanderVisible = false
    commanderOutcome = null
    preferencesLoaded = false
    doneOpen = false
    timelineOpen = false
    taskSel = null
    todoSel = null
    todoCompletedOpen = false
    todoFolded.clear()
    todoShowAll.clear()
    detailOffset = 0
    detailIdentity = null
    held = null
    detailNavigation = false
    previousCards = null
    previousSessions = null
    events.clear()
    seenEvents.clear()
    animation?.cancel()
    animation = null
    animationTick = 0
    if ((await $.env.get('ORCA_TERMINAL_HANDLE')) || (await $.env.get('HERDR_ENV')) === '1') {
      sessionId = await $.session.id().catch(() => '')
      void poll($)
      $.clock.every(POLL_MS, () => {
        tick += 1
        if (focus.active || tick % IDLE_EVERY === 0) void poll($)
      })
    }
    return next(e)
  })

  // The engine walks ↑↓ one Button back or forth through the pane, keeping its place by index: a step from where it held is one card up or down.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (detailNavigation) {
      const key = tab === 'task' ? taskSel : sel
      const actions = ring.filter(item => item === 'detail-prev' || item === 'detail-next' || item === `show:${key}` || item === `unarchive:${key}`)
      const to = ring.indexOf(e.element ?? '')
      const from = held ?? -1
      const direction = to === (from - 1 + ring.length) % ring.length ? -1 : 1
      const index = actions.indexOf(heldKey() ?? '')
      const target = e.origin.kind === 'person'
        ? actions[(index + direction + actions.length) % actions.length]
        : e.element
      if (!target) return { deny: true }
      const res = await next({ ...e, element: target })
      if (!res.deny) {
        held = ring.indexOf(target)
        // The task window brings the focused action into view, however far below the card it sits.
        if (tab === 'task') {
          follow = true
          $.ui.invalidate('ui.render')
        }
      }
      return res
    }
    if (tab === 'todo') {
      // ↑↓ walk the 待辦 rows and stop at both ends; leaving the list goes on to the commander buttons.
      const keys = todoLayout().keys
      const n = ring.length
      const to = ring.indexOf(e.element ?? '')
      const from = held ?? -1
      const dir = e.origin.kind !== 'person' || to < 0 || from < 0 ? 0 : to === (from + 1) % n ? 1 : to === (from - 1 + n) % n ? -1 : 0
      const i = keys.indexOf(todoSel ?? '')
      if (i >= 0 && keys.includes(heldKey() ?? '') && (legendStep(dir) || trailingStep(dir, i === keys.length - 1))) {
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
    // On the 工作線 list the selected card's 查看／取消封存 stops belong to the card, not to the controls below it:
    // ↑↓ pass over them, and only past the last card do they go on to the commander buttons.
    const cardAction = tab === 'task' && /^(show|unarchive):/.test(e.element ?? '')
    const inList = !!m || cardAction
    // Focus still on the selected card (its name or its actions), wherever the ring would send it next.
    const onCard = tab === 'task' && dir !== 0 && (heldKey() === `name:${chosen}` || /^(show|unarchive):/.test(heldKey() ?? ''))
    // A selected card taller than the window is read row by row before ↑↓ leave it, and the last card also reads
    // what trails it, before any move on to the commander buttons.
    const span = onCard && taskWindow?.span ? taskWindow.span : null
    const legendMove = onCard && legendStep(dir)
    const reading = !legendMove && span && taskWindow && (dir === 1 ? windowEnd(taskWindow.heights, top, taskWindow.avail) <= span[1] : top > span[0])
    if (reading) top += dir
    if (legendMove || reading || onCard && trailingStep(dir, i === rows.length - 1)) {
      $.ui.invalidate('ui.render')
      const stay = `name:${chosen}`
      const res = await next({ ...e, element: stay })
      if (!res.deny) held = ring.indexOf(stay)
      return res
    }
    if (cardAction && focus.commander && dir === 1 && i === rows.length - 1) {
      // Read through: the card's own actions are not the way out of the list.
      const onward = ring.slice(to).find(item => !/^(show|unarchive):/.test(item))
      const res = await next({ ...e, element: onward })
      if (!res.deny) held = onward ? ring.indexOf(onward) : null
      return res
    }
    const repinning = !!m && e.origin.kind !== 'person' && repin && i >= 0
    const target = repinning ? rows[i] : dir !== 0 && i >= 0 && !(focus.commander && !inList) && !/^(commander:|density$|legend$|detail-mode$)/.test(heldKey() ?? '') ? rows[Math.max(0, Math.min(rows.length - 1, i + dir))] : rows.find(r => r.key === m?.[2])
    if (!target) {
      const res = await next(e)
      if (!res.deny) held = to < 0 ? null : to
      return res
    }
    if (tab === 'task') taskSel = target.key
    else sel = target.key
    follow = true
    // The selected card's actions sit right after its name, so a move shifts the ring under the index the engine keeps.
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
      // The render clamps to the end of its own window, whose height can change as the legend follows what scrolls in.
      top = Math.max(0, Math.min(heights.length - 1, top + Math.sign(e.by) * (page ? Math.max(1, windowEnd(heights, top, avail) - top) : 1)))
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
      if (detailNavigation && e.origin.kind === 'person') {
        detailNavigation = false
        const key = tab === 'task' ? taskSel : sel
        $.ui.invalidate('ui.render')
        if (key) await $.ui.focus({ requestId: PANE, key: `name:${key}` }).catch(() => {})
        return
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
    // v 操作 is offered only while the selection has something to act on: a session to show or unarchive, or dense
    // detail pages to turn. When a poll or a new selection takes the last one away, the mode ends by itself.
    const taskChoice = tab === 'task' ? taskCards().find(card => card.key === taskSel) : undefined
    const actionable = tab === 'todo' ? false
      : tab !== 'task' ? !!byKey(chosen)
      : !!taskChoice && (!!byKey(taskChoice.key) || dense && taskDetailRows(null, taskChoice, cardState(taskChoice)).flatMap(value => wrapCells(value, Math.max(1, cols - 2))).length > Math.max(1, denseHeight - 3))
    if (detailNavigation && !actionable) {
      detailNavigation = false
      const back = tab === 'task' ? taskSel : chosen
      if (back) {
        held = ring.indexOf(`name:${back}`)
        void Promise.resolve().then(() => $.ui.focus({ requestId: PANE, key: `name:${back}` })).catch(() => {})
      }
    }
    const meanings = new Map<string, string>()
    const remember = (glyph: string, meaning: string) => {
      // Explain only present animation families, without animating the legend itself.
      // A session that waits on Morgan (等你) is the one that may alternate; a waiting todo item stays a plain ◊.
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
    const denseRows = taskPanel ? (tab === 'task' && dense && taskCards().length ? denseHeight : 0) : dense && byKey(chosen) ? denseHeight : 0
    // Below 80 cells the strip takes two rows; when that would leave the window fewer than 3, it keeps only its buttons.
    const stripCollapsed = !!focus.commander && cols < 80 && taskPanel && bodyRows - TASK_CHROME - 1 - 2 - (detailNavigation ? 1 : 0) - denseRows < 3
    const stripRows = !focus.commander ? 0 : cols >= 80 || stripCollapsed ? 1 : 2
    const baseAvail = Math.max(0, bodyRows - CHROME - 1 - stripRows - (detailNavigation ? 1 : 0) - denseRows)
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
    if (sessionTab) {
      follow = false
      syncAnimation($, true)
    }
    const commanderKeys = focus.commander && !commanderSending ? ['commander:pin', ...(!focus.commander.pingBlocked ? ['commander:ping'] : []), ...(!focus.commander.handoffBlocked && (!focus.commander.handoff || ['confirmed', 'failed'].includes(focus.commander.handoff.state)) ? ['commander:handoff'] : [])] : []
    ring = [...TABS.map(x => `tab:${x.id}`), ...rows.flatMap((r, i) => [
      ...(numberOf(tab, i) ? [`num:${r.key}`] : []), `name:${r.key}`,
      ...(!dense && r.key === chosen && i >= top && i < end ? [`show:${r.key}`, ...(r.archived ? [`unarchive:${r.key}`] : [])] : []),
    ]), ...(dense && chosen ? [`show:${chosen}`, ...(byKey(chosen)?.archived ? [`unarchive:${chosen}`] : [])] : []), ...commanderKeys, 'density', 'legend', ...(actionable ? ['detail-mode'] : [])]
    if (sessionTab) pinMovedSelection()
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
    const ruleTail = (room: number, mark: RuleMark) => {
      const forms = !mark.show ? [] : mark.n ? [[`${mark.arrow} `, `${mark.n}`, ' 項'], [mark.arrow, `${mark.n}`, '']] : [[mark.arrow, '', '']]
      const form = forms.find(parts => parts.reduce((n, part) => n + width(part), 0) + 1 <= room)
      const used = form ? form.reduce((n, part) => n + width(part), 0) + 1 : 0
      // Siblings of the rule's own row, not a fragment: the host stacks a fragment's children in a column.
      return [
        <Text key="rule-fill" color={BOARD_THEME.text3}>{'─'.repeat(Math.max(0, room - used)) + (form ? ' ' : '')}</Text>,
        form && <Text key="rule-arrow" color={BOARD_THEME.text3}>{form[0]}</Text>,
        form?.[1] && <Text key="rule-count" color={BOARD_THEME.text1} bold>{form[1]}</Text>,
        form?.[2] && <Text key="rule-unit" color={BOARD_THEME.text3}>{form[2]}</Text>,
      ]
    }
    const taskTabs = (above: RuleMark) => {
      const labels = TASK_TABS.map(item => item.id === 'todo' ? `${item.label} ${todoLayout().live.length}` : item.label)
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
              <Button key={`tab:${item.id}`} label={labels[i]!} plain dimColor={!shown} onPress={() => pickTaskTab(item.id)} />
              <Text color={BOARD_THEME.ornament}>{` ${gem} ${wall}`}</Text>
            </Box>
          })}
        </Box>
        <Box key="tab-rule" flexDirection="row" height={1} flexShrink={0}>
          <Text color={BOARD_THEME.text3}>{'─'.repeat(left)}</Text>
          <Text color={BOARD_THEME.ornament}>{`┘${' '.repeat(span - 2)}└`}</Text>
          {ruleTail(Math.max(0, cols - left - span), above)}
        </Box>
        <Box key="tab-keys" height={0} overflow="hidden" flexShrink={0}>
          {TASK_TABS.map(item => <Button key={`tab-key:${item.id}`} hotkey={item.key} label="" plain onPress={() => pickTaskTab(item.id)} />)}
        </Box>
      </Box>
    }
    const toggle = async (kind: 'dense' | 'legend') => {
      if (kind === 'dense') dense = !dense
      else {
        legendOpen = !legendOpen
        legendJump = legendOpen
      }
      leaveLegend()
      await $.store.set('panel-v2', { dense, legendOpen, used: true })
      $.ui.invalidate('ui.render')
    }
    const densityLabel = dense ? '一般' : '密集'
    const modeLabel = detailNavigation ? '回清單' : '操作'
    const controlButtons = [
      <Button key="density" hotkey="d" label={densityLabel} plain onPress={() => toggle('dense')} />,
      <Button key="legend" hotkey="l" label="圖例" plain onPress={() => toggle('legend')} />,
      actionable && <Button key="detail-mode" hotkey="v" label={modeLabel} plain onPress={async () => {
        detailNavigation = !detailNavigation
        $.ui.invalidate('ui.render')
        const key = tab === 'task' ? taskSel : chosen
        const target = detailNavigation ? ring.find(item => item === 'detail-next' || item === 'detail-prev' || item === `show:${key}`) : key ? `name:${key}` : null
        if (target) await $.ui.focus({ requestId: PANE, key: target }).catch(() => {})
      }} />,
    ]
    const controls = <Box key="panel-controls" height={1} flexDirection="row" columnGap={2} flexShrink={0}>{controlButtons}</Box>
    // On the task tabs the controls sit on the window's bottom rule, so the rule and the keys share one row.
    const controlsRule = (below: RuleMark) => {
      const controlsWidth = [densityLabel, '圖例', ...(actionable ? [modeLabel] : [])].reduce((n, label) => n + width(`x: ${label}`), 0) + 2 * (actionable ? 2 : 1)
      return <Box key="panel-controls" height={1} width={cols} flexDirection="row" flexShrink={0}>
        <Box key="panel-buttons" flexDirection="row" columnGap={2} flexShrink={0}>{controlButtons}</Box>
        <Text color={BOARD_THEME.text3}> </Text>
        {ruleTail(Math.max(0, cols - controlsWidth - 1), below)}
      </Box>
    }
    const actionHint = detailNavigation && <Box key="action-hint" height={1} flexShrink={0}>
      <Text color={BOARD_THEME.text3} wrap="truncate-end">{cols >= 80
        ? '↑↓ 選操作 · Enter 執行 · v／Esc 回清單（關閉先回清單，再按關閉）'
        : width('↑↓·Enter · v 回清單 · 關閉按兩次') <= cols
          ? '↑↓·Enter · v 回清單 · 關閉按兩次'
          : 'v 回清單 · 關閉按兩次'}</Text>
    </Box>
    const commanderStrip = () => {
      const c = focus.commander
      if (!c) return null
      const cap = cols >= 46 && !stripCollapsed ? 1 : 0
      const buttonsWidth = cap ? 42 : 31
      const button = (key: string, label: string, disabled: boolean, args: string[]) => (
        <Box key={`commander-box:${key}`} width={width(label) + 2 + cap * 2} height={1} flexDirection="row" flexShrink={0}>
          {disabled ? <Text color={BOARD_THEME.text3}>{`${' '.repeat(cap)} ${label} ${' '.repeat(cap)}`}</Text> : <>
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
      if (!stripCollapsed && raw.startsWith('! 失敗：') && width(raw) > room) {
        const version = `${commanderVersion(c)}:${commanderFailure}`
        if (version !== commanderToastVersion) {
          commanderToastVersion = version
          $.ui.toast(raw.slice(2))
        }
      }
      // A collapsed strip has no room to say what happened, so each outcome goes through a toast instead.
      const outcome = `${commanderVersion(c)}:${commanderSending}:${commanderFailure}`
      if (stripCollapsed && commanderOutcome !== null && commanderOutcome !== outcome && (commanderSending || commanderFailure || c.lastAction)) $.ui.toast(raw.replace(/^! /, ''))
      commanderOutcome = outcome
      return <Box key="commander-strip" flexDirection="column" height={stripRows} flexShrink={0}>
        <Box key="commander-controls" flexDirection={cols >= 80 ? 'row' : 'column'} height={stripRows} flexShrink={0}>
          {!stripCollapsed && <Box key="commander-left" flexDirection="row" width={cols >= 80 ? cols - buttonsWidth : cols} height={1} flexShrink={0}>
            <Text color={BOARD_THEME.self}>{label + '  '}</Text>
            <Box key="commander-status" width={room} height={1} flexShrink={0}><Text color={color} wrap="truncate-end">{line}</Text></Box>
          </Box>}
          <Box key="commander-buttons" width={buttonsWidth} height={1} flexDirection="row" columnGap={1} flexShrink={0}>
            {button('pin', `Pin${cap ? ' 保溫' : ''}：${c.pin ? '開' : '關'}`, commanderSending, ['commander-pin', c.pin ? 'off' : 'on'])}
            {button('ping', 'Ping', commanderSending || !!c.pingBlocked, ['commander-ping'])}
            {button('handoff', '留下 handoff', commanderSending || !!c.handoffBlocked || (!!c.handoff && !['confirmed', 'failed'].includes(c.handoff.state)), ['commander-handoff'])}
          </Box>
        </Box>
      </Box>
    }
    // A motion family already says what it means (「◊⋄ 交替＝目前要回答」), so only plain glyphs take the state word.
    const legendLines = () => [
      ...[...meanings].map(([glyph, meaning]) => ({ key: `legend:${glyph}`, text: glyph.includes('＝') ? glyph : `${glyph} ${meaning}` })),
      ...(focus.commander ? ['Pin 保溫：持續保溫，不保證擋住自動交棒', 'Ping：只送一次，快取到期時間往後延'].map((text, i) => ({ key: `commander-help:${i}`, text })) : []),
    ]
    // A short task pane carries the legend at the end of its scrolled content instead of under it.
    let legendInline = false
    const legend = () => legendOpen && !legendInline && <Box key="legend-body" flexDirection="column" flexShrink={0}>
      {legendLines().map(line => <Text key={line.key} color={BOARD_THEME.text3} wrap="truncate-end">{cut(line.text, cols)}</Text>)}
    </Box>
    const badges = ({ star, done, event, time, stale }: { star?: number; done: boolean; event: StatusGlyph | null; time: string; stale: string }) => <Box flexDirection="row" flexShrink={0}>
      {!!star && <Text color={BOARD_THEME.star}>{` ${STAR}${star}`}</Text>}
      {done && <Text color={BOARD_THEME.text3}> ✓</Text>}
      {event && <Text color={event.color}>{` ${event.glyph}`}</Text>}
      {!!time && <Text color={BOARD_THEME.text3}>{` ${time}`}</Text>}
      {!!stale && <Text color={BOARD_THEME.blocked}>{` ${stale}`}</Text>}
    </Box>
    const details = (s: Session | null, card?: TaskCard) => {
      const key = card?.key ?? s!.key
      if (detailIdentity !== key) {
        detailIdentity = key
        detailOffset = 0
      }
      const lines = (card ? taskDetailRows(s, card, cardState(card)) : detailRows(s)).flatMap(value => wrapCells(value, Math.max(1, cols - 2)))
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
      const text = (key: string, value: string, color: string = BOARD_THEME.text1, bold = false, backgroundColor?: string) => (
        <Box key={key} height={1} width={cols} flexShrink={0}>
          <Text color={color} bold={bold} backgroundColor={backgroundColor} wrap="truncate-end">{cut(value.replace(/[\r\n\t]/g, ' '), cols)}</Text>
        </Box>
      )
      // Counts read bold against quiet words: 「待決 · 2」「2/3 項」「已完成 5 項」.
      const count = (key: string, value: number | string) => <Text key={key} color={BOARD_THEME.text1} bold>{String(value)}</Text>
      const quiet = (key: string, value: string) => <Text key={key} color={BOARD_THEME.text3}>{value}</Text>
      const cards = taskCards()
      const selected = tab === 'task' ? cards.find(card => card.key === taskSel) : undefined
      // The tabs stay on top and the action rows at the bottom on both placements; only the window between them scrolls.
      const viewportRows = Math.max(0, bodyRows - stripRows - (detailNavigation ? 1 : 0) - denseRows)
      // A block is drawn whole or, outside the window, only as its buttons, zero rows tall, so the ring keeps its order.
      // `seen` names its glyphs in the legend and claims animation only while it is in view.
      // `extent` counts the blocks after this one that belong to its selection; `counted` rows are the groups and items the rules count.
      type Block = { rows: number; draw: () => unknown; select?: string; buttons?: { key: string; press: () => void }[]; seen?: () => void; extent?: number; counted?: boolean }
      const blocks: Block[] = []
      const shell = (chosenKey: string | null, span?: [number, number]) => {
        const room = Math.max(0, viewportRows - TASK_CHROME - 1)
        // The whole tab's glyphs decide whether the legend still leaves 4 content rows under it; if not, its lines
        // join the end of the content and scroll with it.
        meanings.clear()
        visibleTasks = []
        for (const block of blocks) block.seen?.()
        const legendStart = blocks.length
        legendInline = legendOpen && room - legendLines().length < 4
        if (legendInline) for (const line of legendLines()) blocks.push({ rows: 1, draw: () => <Box key={`${line.key}:row`} height={1} flexShrink={0}><Text color={BOARD_THEME.text3} wrap="truncate-end">{cut(line.text, cols)}</Text></Box> })
        const heights = blocks.map(block => block.rows)
        let from = 0
        let to = blocks.length
        let windowRows = 0
        const target = chosenKey === null ? -1 : blocks.findIndex(block => block.select === chosenKey)
        const lastSelectable = blocks.reduce((last, block, i) => block.select === undefined ? last : i, -1)
        if (legendInline && legendJump) {
          top = legendStart
          follow = false
          legendReading = true
        }
        if (!legendInline) leaveLegend(false)
        legendJump = false
        const requested = top
        // Reserve the legend's rows under the window as the session tabs do; never shrink after drawing.
        for (let reserved = 0; reserved <= room; reserved++) {
          const avail = room - reserved
          top = requested
          if (follow && target >= 0) {
            const selectables = blocks.flatMap((block, i) => block.select === undefined ? [] : [i])
            const extent = blocks[target]!.extent ?? 0
            revealBlock(heights, avail, { start: target, extent, next: selectables.find(i => i > target + extent) ?? -1, first: target === selectables[0], last: target === lastSelectable })
          }
          top = Math.max(0, Math.min(top, lastBlockTop(heights, avail)))
          from = top
          to = windowEnd(heights, top, avail)
          meanings.clear()
          visibleTasks = []
          for (const block of blocks.slice(from, to)) block.seen?.()
          windowRows = avail
          taskWindow = { heights, avail, span, target }
          const legendRows = legendOpen && !legendInline ? legendLines().length : 0
          if (legendRows <= reserved) break
        }
        follow = false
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
        return <Box flexDirection="column" backgroundColor={BOARD_THEME.S0} height={dock ? bodyRows : undefined}>
          <Box key="task-content" flexDirection="column" height={dock ? viewportRows : undefined} flexShrink={0} overflow="hidden">
            {taskTabs({ arrow: '↑', n: outside(blocks.slice(0, from)), show: from > 0 })}
            <Box key="task-window" flexDirection="column" height={windowRows} flexShrink={0} overflow="hidden">
              {offWindow('task-above', blocks.slice(0, from))}
              {blocks.slice(from, to).map(block => block.draw())}
              {offWindow('task-below', blocks.slice(to))}
            </Box>
            {controlsRule({ arrow: '↓', n: outside(blocks.slice(to)), show: to < blocks.length })}
            {legend()}
          </Box>
          {dense && selected && details(byKey(selected.key), selected)}
          {commanderStrip()}
          {actionHint}
        </Box>
      }
      if (tab === 'todo') {
        const layout = todoLayout()
        if (!layout.keys.includes(todoSel ?? '')) {
          const gone = todoSel
          todoSel = layout.keys[0] ?? null
          if (gone !== null) leaveLegend()
        }
        const add = (element: unknown, glyphs: [string, string][] = [], pick?: { key: string; press: () => void }, counted = false) => blocks.push({
          rows: 1,
          draw: () => element,
          seen: () => { for (const [glyph, meaning] of glyphs) remember(glyph, meaning) },
          ...(pick ? { select: pick.key, buttons: [pick] } : {}),
          counted,
        })
        const mark = (chosen: boolean) => <Text key="marker" color={BOARD_THEME.self}>{chosen ? '▌' : ' '}</Text>
        const leaves = (node: TodoNode): TodoNode[] => node.children.length ? node.children.flatMap(leaves) : [node]
        const open = layout.todos.flatMap(leaves).filter(node => !FINISHED.has(node.status))
        const order = ['waiting', 'blocked', 'review', 'doing', 'queued', 'parked', 'unset']
        const parts = order.map(status => [status, open.filter(node => (node.status === 'todo' ? 'queued' : node.status) === status).length] as const).filter(([, n]) => n)
        const stars = layout.todos.reduce((n, node) => n + starsIn(node), 0)
        // The summary is always one row: words drop until it fits — the quiet states first, then 待驗收, 未核對, 受阻 and
        // 待回答 last — keeping every glyph and count; the row clips as a last resort.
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
        // At full width the unread count sits at the right edge, so nothing chains a dangling 「·」 before it.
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
        const fullTone = (tone: string) => tone === 'parked' || FINISHED.has(tone) || tone === 'queued' || tone === 'todo' || tone === 'unset' ? BOARD_THEME.button : todoIcon(tone).color
        const titleColor = (status: string, quietGroup: boolean) => quietGroup || ['parked', 'unset'].includes(status) || FINISHED.has(status) ? BOARD_THEME.text3 : status === 'queued' || status === 'todo' ? BOARD_THEME.text2 : BOARD_THEME.text1
        const select = (key: string, act: () => void) => () => {
          todoSel = key
          leaveLegend()
          act()
          $.ui.invalidate('ui.render')
        }
        // `owner` is the node whose children are listed at this depth; `group` is the top-level tree that colours the rails.
        // `prefix` starts with the marker column, which only a selectable row fills.
        function children(group: TodoNode, owner: TodoNode, prefix: { text: string; color: string }[], depth: number, quietGroup: boolean) {
          const { children: nodes, hidden } = shownChildren(owner)
          nodes.forEach((child, j) => {
            const last = j === nodes.length - 1 && !hidden
            const icon = todoIcon(child.status)
            const lead = [...prefix, { text: last ? '╰─ ' : '├─ ', color: railTone(group.tone, depth) }]
            const leadWidth = lead.reduce((n, part) => n + width(part.text), 0)
            const star = child.stars ? ` ${STAR}${child.stars > 1 ? child.stars : ''}` : ''
            const note = child.status === 'cancelled' ? '  已取消' : ''
            const title = cut(child.title + (child.ambiguous ? ' (?)' : ''), Math.max(1, cols - leadWidth - 2 - width(star) - width(note)))
            const dependency = child.blockers.length ? `前置 ${child.blockers.join(' · ')}` : ''
            const room = cols - leadWidth - 2 - width(title) - width(star) - width(note) - 2
            const inline = cols > 36 && dependency && room >= 8 ? cut(dependency, room) : ''
            add(<Box key={`todo-child:${child.id}`} flexDirection="row" height={1} width={cols} flexShrink={0}>
              {lead.map((part, i) => <Text key={`rail:${i}`} color={part.color}>{part.text}</Text>)}
              <Text color={icon.color}>{`${icon.glyph} `}</Text>
              <Text color={titleColor(child.status, quietGroup)}>{title}</Text>
              {!!star && <Text color={BOARD_THEME.star}>{star}</Text>}
              {!!note && quiet('note', note)}
              {!!inline && quiet('dependency', `  ${inline}`)}
            </Box>, [[icon.glyph, TODO_LABEL[child.status] ?? child.status], ...(star ? [[STAR, '未核對報告'] as [string, string]] : [])], undefined, true)
            const below = [...prefix, { text: last ? '   ' : '│  ', color: railTone(group.tone, depth) }]
            if (dependency && cols <= 36) add(<Box key={`todo-dependency:${child.id}`} flexDirection="row" height={1} width={cols} flexShrink={0}>
              {below.map((part, i) => <Text key={`rail:${i}`} color={part.color}>{part.text}</Text>)}
              {quiet('dependency', cut(`  ${dependency}`, Math.max(0, cols - below.reduce((n, part) => n + width(part.text), 0))))}
            </Box>)
            if (child.children.length) children(group, child, below, depth + 1, quietGroup)
          })
          if (hidden) {
            const key = `todo:more:${owner.id}`
            const press = select(key, () => todoShowAll.add(owner.id))
            add(<Box key={`todo-more-row:${owner.id}`} flexDirection="row" height={1} width={cols} backgroundColor={todoSel === key ? BOARD_THEME.SEL : undefined} flexShrink={0}>
              {prefix.map((part, i) => i ? <Text key={`rail:${i}`} color={part.color}>{part.text}</Text> : mark(todoSel === key))}
              <Text color={railTone(group.tone, depth)}>╰─ </Text>
              <Button key={key} label="還有" plain dimColor autoFocus={todoSel === key ? true : undefined} onPress={press} />
              <Text> </Text>
              {count('n', hidden)}
              {quiet('unit', ' 項')}
            </Box>, [], { key, press })
          }
        }
        function group(node: TodoNode, quietGroup: boolean) {
          const key = `todo:${node.id}`
          const chosen = todoSel === key
          const glyphState = node.children.length ? node.tone : node.status
          const icon = todoIcon(glyphState)
          const folded = todoFolded.has(node.id)
          const star = folded ? starsIn(node) : node.stars
          const starText = star ? ` ${STAR}${star}` : ''
          const time = elapsed(node.at, model.now)
          const progress = node.progress ? `${node.progress.done}/${node.progress.total}` : ''
          const unit = cols >= 60 ? 5 : 0
          const progressSlot = progress ? Math.max(unit ? 8 : 5, width(progress) + unit) : 0
          const timeSlot = time || progress ? 6 : 0
          const cluster = progressSlot + timeSlot
          const toggle = node.children.length ? 2 : 0
          const title = cut(node.title + (node.ambiguous ? ' (?)' : ''), Math.max(1, cols - 3 - toggle - width(starText) - cluster - 1))
          const spacer = Math.max(1, cols - 3 - width(title) - toggle - width(starText) - cluster)
          const press = select(key, () => { if (todoFolded.has(node.id)) todoFolded.delete(node.id); else todoFolded.add(node.id) })
          const first = blocks.length
          add(<Box key={`todo-row:${node.id}`} flexDirection="row" height={1} width={cols} backgroundColor={chosen ? BOARD_THEME.SEL : BOARD_THEME.S1} flexShrink={0}>
            {mark(chosen)}
            <Text color={icon.color}>{`${icon.glyph} `}</Text>
            <Text color={quietGroup ? BOARD_THEME.text3 : BOARD_THEME.text1} bold={!quietGroup}>{title}</Text>
            {!!toggle && <Text> </Text>}
            {!!toggle && <Button key={key} label={folded ? '▸' : '▾'} plain dimColor autoFocus={chosen ? true : undefined} onPress={press} />}
            {!!starText && <Text color={BOARD_THEME.star}>{starText}</Text>}
            <Text>{' '.repeat(spacer)}</Text>
            {!!progress && <Text>{' '.repeat(progressSlot - width(progress) - unit)}</Text>}
            {!!progress && count('progress', progress)}
            {!!progress && !!unit && quiet('unit', ' 項  ')}
            {!!timeSlot && quiet('time', ' '.repeat(Math.max(0, timeSlot - width(time))) + time)}
          </Box>, [[icon.glyph, TODO_LABEL[glyphState] ?? glyphState], ...(starText ? [[STAR, '未核對報告'] as [string, string]] : [])], toggle ? { key, press } : undefined, true)
          if (!folded && node.children.length) children(node, node, [{ text: ' ', color: BOARD_THEME.button }], 0, quietGroup || node.tone === 'parked')
          blocks[first]!.extent = blocks.length - 1 - first
        }
        layout.live.forEach(node => group(node, false))
        if (layout.terminal) {
          const pressCompleted = select('todo:completed', () => { todoCompletedOpen = !todoCompletedOpen })
          add(<Box key="todo-completed-gap" height={1} flexShrink={0} />)
          add(<Box key="todo-completed" flexDirection="row" height={1} width={cols} backgroundColor={todoSel === 'todo:completed' ? BOARD_THEME.SEL : undefined} flexShrink={0}>
            {mark(todoSel === 'todo:completed')}
            <Button key="todo:completed" label="已完成" plain dimColor autoFocus={todoSel === 'todo:completed' ? true : undefined} onPress={pressCompleted} />
            <Text> </Text>
            {count('n', layout.completed)}
            {quiet('unit', ` 項 ${todoCompletedOpen ? '▾' : '▸'}`)}
          </Box>, [], { key: 'todo:completed', press: pressCompleted })
          if (todoCompletedOpen) layout.done.forEach(node => group(node, true))
        }
        const timeline = model.timeline ?? []
        if (timeline.length) {
          const pressTimeline = select('task-timeline', () => { timelineOpen = !timelineOpen })
          add(<Box key="task-timeline-row" flexDirection="row" height={1} width={cols} backgroundColor={todoSel === 'task-timeline' ? BOARD_THEME.SEL : undefined} flexShrink={0}>
            {mark(todoSel === 'task-timeline')}
            <Button key="task-timeline" label="時間線" plain dimColor autoFocus={todoSel === 'task-timeline' ? true : undefined} onPress={pressTimeline} />
            {quiet('sep', ' · ')}
            {count('n', timeline.length)}
            {quiet('arrow', ` ${timelineOpen ? '▾' : '▸'}`)}
          </Box>, [], { key: 'task-timeline', press: pressTimeline })
          if (timelineOpen) {
            for (const event of timeline.slice(-TIMELINE_MAX)) {
              const key = `event:${event.id}`
              const pick = { key, press: select(key, () => {}) }
              add(<Box key={`task-event:${event.id}`} flexDirection="row" height={1} width={cols} backgroundColor={todoSel === key ? BOARD_THEME.SEL : undefined} flexShrink={0}>
                {mark(todoSel === key)}
                <Button key={key} label="" plain autoFocus={todoSel === key ? true : undefined} onPress={pick.press} />
                <Text color={BOARD_THEME.text3} wrap="truncate-end">{cut(`${event.occurredAt} r${event.revision} ${event.command ?? '更新'}${event.result?.id ? `（${event.result.id}）` : ''}`, cols - 1)}</Text>
              </Box>, [], pick)
            }
            if (timeline.length > TIMELINE_MAX) add(text('task-timeline-older', `較早 ${timeline.length - TIMELINE_MAX} 筆未顯示`, BOARD_THEME.text3))
          }
        }
        ring = [...TASK_TABS.map(item => `tab:${item.id}`), ...layout.keys, 'density', 'legend', ...commanderKeys]
        pinMovedSelection()
        return shell(todoSel)
      }
      const age = Math.max(0, Math.floor((model.freshness?.observedAgoMs ?? 0) / 60000))
      const clockLabel = model.freshness?.stale ? '' : '更新 '
      const clock = model.freshness?.stale ? `~ 資料 ${age} 分前` : new Date(model.now).toTimeString().slice(0, 5)
      const title = cut(model.name, Math.max(0, cols - width(clockLabel + clock) - 1))
      const boardAge = model.freshness?.boardAgoMs
      const note = boardAge != null && boardAge >= 3600000 ? `（看板 ${elapsed(model.now - boardAge, model.now)} 前改）` : ''
      const earlyProblems = model.revision !== undefined
      // The shared view appends two rows (identity, next action) per run alert.
      const sourceProblems = model.problems.length - 2 * (model.runAlerts?.length ?? 0)
      const problemState = (i: number): TaskState => i >= sourceProblems && model.runAlerts?.[Math.floor((i - sourceProblems) / 2)]?.status === 'unknown' ? 'unknown' : 'anomaly'
      const put = (rows: number, draw: () => unknown, extra: Omit<Block, 'rows' | 'draw'> = {}) => blocks.push({ rows, draw, ...extra })
      let selectedSpan: [number, number] | undefined
      put(1, () => <Box key="task-header" flexDirection="row" height={1} width={cols} flexShrink={0}>
        <Text color={BOARD_THEME.text1}>{title + ' '.repeat(Math.max(1, cols - width(title) - width(clockLabel + clock)))}</Text>
        {!!clockLabel && quiet('clock-label', clockLabel)}
        <Text color={BOARD_THEME.text1}>{clock}</Text>
      </Box>, { seen: () => { if (model.freshness?.stale) remember('~', '資料過期') } })
      put(1, () => text('task-workers', `本任務：總指揮＋${model.workers} 個 worker${note}`))
      if (earlyProblems) model.problems.forEach((problem, i) => {
        const state = problemState(i)
        put(1, () => text(`task-problem:${i}`, problem, taskColor(state)), { seen: () => remember(statusIcon(taskStatus(state), 0, { animated: false }).glyph, state === 'unknown' ? '執行狀態未確認' : '執行異常／資料問題') })
      })
      const pendingCount = String(model.pending.length)
      // The 待決 frame is its two borders around at most three questions.
      if (model.pending.length) put(2 + Math.min(3, model.pending.length), () => <Box key="task-pending-frame" flexDirection="column" flexShrink={0}>
        <Box key="task-pending" flexDirection="row" height={1} width={cols} flexShrink={0}>
          {quiet('corner', '╭ ')}
          <Text color={BOARD_THEME.ornament}>⋄</Text>
          {quiet('label', ' 待決 · ')}
          {count('n', pendingCount)}
          {quiet('rule', ` ${'─'.repeat(Math.max(0, cols - width(`╭ ⋄ 待決 · ${pendingCount} `) - 1))}╮`)}
        </Box>
        {model.pending.slice(0, 3).map((question, i) => {
          const value = cut(`${i + 1} ${question.replace(/[\r\n\t]/g, ' ')}`, Math.max(0, cols - 4))
          return <Box key={`task-question-row:${i}`} flexDirection="row" height={1} width={cols} flexShrink={0}>
            {quiet('edge', '│ ')}
            <Box key={`task-question:${i}`} width={Math.max(0, cols - 4)} height={1} flexShrink={0}><Text color={BOARD_THEME.text1}>{value}</Text></Box>
            {quiet('edge-end', ' │')}
          </Box>
        })}
        {text('task-pending-end', `╰${'─'.repeat(Math.max(0, cols - 2))}╯`, BOARD_THEME.text3)}
      </Box>)
      if (model.unacked > 0) put(1, () => text('task-unacked', `${STAR} ${model.unacked} 份回報未核對`, BOARD_THEME.star, true), { seen: () => remember(STAR, '未核對報告') })
      if (model.orphanReports.length > 0) put(1, () => text('task-orphans', `未歸線報告 ${model.orphanReports.length}`))
      model.orphanReports.slice(0, 2).forEach((report, i) => put(1, () => text(`task-report:${i}`, `   ${report}`, BOARD_THEME.text2)))
      if (model.notice) put(1, () => text('task-notice', `? 歸屬不明：${model.notice}`, BOARD_THEME.error), { seen: () => remember('?', '歸屬不明／資料問題') })
      if (!earlyProblems) model.problems.forEach((problem, i) => put(1, () => text(`task-problem:${i}`, problem, BOARD_THEME.error), { seen: () => remember('?', '歸屬不明／資料問題') }))
      const toggleDone = () => { doneOpen = !doneOpen; $.ui.invalidate('ui.render') }
      const pickTaskCard = (key: string) => () => { taskSel = key; leaveLegend(); $.ui.invalidate('ui.render') }
      const sectionHeader = (section: TaskBoard['sections'][number]) => section.key === 'done'
        ? <Box key="task-label:done" flexDirection="row" height={1} width={cols} flexShrink={0}>
          <Button key="done-toggle" label={section.label} plain dimColor onPress={toggleDone} />
          <Text> </Text>
          {count('n', section.cards.length)}
          {quiet('unit', ` 項 ${doneOpen ? '▾' : '▸'}`)}
          {!!section.stars && <Text color={BOARD_THEME.star}>{` ${STAR}${section.stars}`}</Text>}
        </Box>
        : <Box key={`task-label:${section.key}`} flexDirection="row" height={1} width={cols} flexShrink={0}>
          <Text color={BOARD_THEME.ornament}>⋄</Text>
          {quiet('label', ` ${section.key === 'waiting' ? '待回答' : section.label} `)}
          <Text color={BOARD_THEME.button}>{'╌'.repeat(Math.max(0, cols - width(section.key === 'waiting' ? '待回答' : section.label) - 4))}</Text>
        </Box>
      // A group is a full-width band with a bold title and an item a plain row, the same on both tabs. A Button cannot be bold, so an
      // unselected group draws its title as bold Text beside an empty Button that keeps the ring; the selected one is the focused Button; the right slots
      // (「n/m」 5 cells, or 「n/m 項  」 8 from 60 cells, then the time in 6) line up down the list.
      const detailTone = (own: TaskState) => own === 'anomaly' ? BOARD_THEME.error : own === 'permission' || own === 'blocked' ? BOARD_THEME.blocked : BOARD_THEME.text2
      const taskCard = (section: TaskBoard['sections'][number], card: TaskCard, i: number) => {
        const own = card.state ?? section.key
        const icon = cardIcon(card, section.key)
        const event = eventFor(card.key)
        const chosen = taskSel === card.key
        const rails = card.rails ?? ''
        const band = !rails
        const progress = card.progress ? `${card.progress.done}/${card.progress.total}` : ''
        const review = card.progress?.review ? ` ${TODO_GLYPHS.review}${card.progress.review}` : ''
        const time = elapsed(card.at, model.now)
        const stale = model.freshness?.stale ? `~${age}分前` : ''
        const lineDone = !card.status && card.lineState === 'done' && own !== 'done'
        const marks = `${card.star ? ` ${STAR}${card.star}` : ''}${lineDone ? ' ✓' : ''}${event ? ` ${event.glyph}` : ''}${stale ? ` ${stale}` : ''}`
        // Inside the 等待授權 section the header already says it; elsewhere the row names its state.
        const required = own === 'permission' && section.key !== 'permission' ? '等待授權' : own === 'anomaly' ? '異常' : ''
        const note = inlineNote(card)
        const line = cols >= 80 && card.line ? ` · ${card.line}` : ''
        const unit = cols >= 60 ? 5 : 0
        const progressSlot = progress ? Math.max(unit ? 8 : 5, width(progress) + unit) : 0
        const timeSlot = time || progress ? 6 : 0
        const cluster = progressSlot + timeSlot
        const fixed = 3 + width(rails) + width(review) + width(marks) + (required ? width(required) + 1 : 0) + (note ? width(note) + 2 : 0)
        const nameRoom = Math.max(1, Math.floor((cols - fixed - cluster - 1) * (dense ? 0.4 : 1)))
        const name = cut(card.name + (!dense ? line : ''), nameRoom)
        const detailSummary = reasonOf(card, own).replace(/[\r\n\t]/g, ' ')
        const summaryText = required ? detailSummary.replace(/^(等待授權|異常)：?\s*/, '') : detailSummary
        const tail = dense ? cut(`${summaryText ? ` ${summaryText}` : ''}${line}`, Math.max(0, cols - fixed - cluster - width(name) - 1)) : ''
        const spacer = Math.max(cluster ? 1 : 0, cols - fixed - width(name) - width(tail) - cluster)
        return (
          <Box key={`task-card:${section.key}:${i}`} flexDirection="column" flexShrink={0} backgroundColor={chosen ? BOARD_THEME.SEL : band ? BOARD_THEME.S1 : undefined}>
            <Box key={`task-row:${section.key}:${i}`} flexDirection="row" height={1} width={cols}>
              <Text color={chosen ? BOARD_THEME.self : icon.color}>{chosen ? '▌' : ' '}</Text>
              {!!rails && <Text color={BOARD_THEME.button}>{rails}</Text>}
              <Text color={icon.color}>{`${icon.glyph} `}</Text>
              {band && !chosen && <Text color={BOARD_THEME.text1} bold>{name}</Text>}
              <Button key={`name:${card.key}`} label={band && !chosen ? '' : name} plain autoFocus={chosen ? true : undefined} onPress={pickTaskCard(card.key)} />
              {!!note && quiet('note', `  ${note}`)}
              {!!review && <Text color={BOARD_THEME.self}>{review}</Text>}
              {!!required && <Text color={icon.labelColor}>{` ${required}`}</Text>}
              {badges({ star: card.star, done: lineDone, event, time: '', stale })}
              {!!tail && <Text color={BOARD_THEME.text2}>{tail}</Text>}
              {!!cluster && <Text>{' '.repeat(spacer)}</Text>}
              {!!progress && <Text>{' '.repeat(progressSlot - width(progress) - unit)}</Text>}
              {!!progress && count('progress', progress)}
              {!!progress && !!unit && quiet('unit', ' 項  ')}
              {!!timeSlot && quiet('time', ' '.repeat(Math.max(0, timeSlot - width(time))) + time)}
            </Box>
          </Box>
        )
      }
      for (const section of model.sections) {
        put(1, () => sectionHeader(section), section.key === 'done' ? { buttons: [{ key: 'done-toggle', press: toggleDone }] } : {})
        if (section.key === 'done' && !doneOpen) continue
        section.cards.forEach((card, i) => {
          const session = byKey(card.key)
          const first = blocks.length
          put(1, () => taskCard(section, card, i), {
            select: card.key,
            counted: true,
            buttons: [{ key: `name:${card.key}`, press: pickTaskCard(card.key) }],
            seen: () => {
              visibleTasks.push(card)
              const own = card.state ?? section.key
              const event = eventFor(card.key)
              // The legend names the resting glyph, not whichever blink frame is on screen.
              remember(card.status ? todoIcon(card.status).glyph : statusIcon(taskStatus(own), 0, { animated: false }).glyph, !card.status || card.key === primaryKey() && own === 'waiting' ? own === 'waiting' ? '等你' : section.label : TODO_LABEL[card.status] ?? card.status)
              if (card.star) remember(STAR, '未核對報告')
              if (!card.status && card.lineState === 'done') remember('✓', '工作線完成')
              if (event) remember(event.glyph, events.get(card.key)?.kind === 'arrival' ? '新到' : '剛完成')
            },
          })
          if (dense || taskSel !== card.key) return
          // The details sit under the selected row on its highlight, the trunk of its rails running on and the text
          // starting at the title column. They are one block per row, so a card taller than the window still scrolls into view row by row.
          const trunk = (card.rails ?? '').replace(/├─ /g, '│  ').replace(/╰─ /g, '   ')
          const indent = 3 + width(card.rails ?? '')
          const detailRow = (key: string, content: JSX.Element) => <Box key={key} flexDirection="row" height={1} width={cols} backgroundColor={BOARD_THEME.SEL} flexShrink={0}>
            <Text> </Text>
            {!!trunk && <Text color={BOARD_THEME.button}>{trunk}</Text>}
            <Text>{'  '}</Text>
            {content}
          </Box>
          // The rows carrying the card's own detail keep its warning colour (授權、卡住、異常).
          const own = card.state ?? section.key
          const ownTone = detailTone(own)
          const reason = reasonOf(card, own)
          // Empty facts stay out: no 「worktree：—」 or 「session：未連」, and a card with nothing to add keeps its title row only.
          const expandedRows = taskDetailRows(session, card, own)
          expandedRows.flatMap(value => wrapCells(value, Math.max(1, cols - indent)).map(line => ({ line, color: (value === reason || value === card.detail) ? ownTone : BOARD_THEME.text2 }))).forEach(({ line, color }, n) =>
            put(1, () => detailRow(`detail:${card.key}:${n}`, <Text color={color} wrap="truncate-end">{line}</Text>)))
          if (session) {
            const show = { key: `show:${session.key}`, press: () => void printCard($, session) }
            put(1, () => detailRow(`detail:${card.key}:show`, <Button key={show.key} label="查看問題" plain onPress={show.press} />), { select: show.key, buttons: [show] })
          }
          if (session?.archived) {
            const unarchive = { key: `unarchive:${session.key}`, press: () => void unarchiveCard($, session) }
            put(1, () => detailRow(`detail:${card.key}:unarchive`, <Button key={unarchive.key} label="取消封存" plain onPress={unarchive.press} />), { select: unarchive.key, buttons: [unarchive] })
          }
          blocks[first]!.extent = blocks.length - 1 - first
          selectedSpan = [first, blocks.length - 1]
        })
      }
      ring = [...TASK_TABS.map(item => `tab:${item.id}`), ...model.sections.flatMap(section => [
        ...(section.key === 'done' ? ['done-toggle'] : []),
        ...(section.key === 'done' && !doneOpen ? [] : section.cards.flatMap(card => [
          `name:${card.key}`, ...(!dense && card.key === taskSel && byKey(card.key) ? [`show:${card.key}`, ...(byKey(card.key)?.archived ? [`unarchive:${card.key}`] : [])] : []),
        ])),
      ]), 'density', 'legend', ...(actionable ? ['detail-mode'] : []), ...(dense && selected && byKey(selected.key) ? [`show:${selected.key}`, ...(byKey(selected.key)?.archived ? [`unarchive:${selected.key}`] : [])] : []), ...commanderKeys]
      pinMovedSelection()
      return shell(detailNavigation && /^(show|unarchive):/.test(heldKey() ?? '') ? heldKey() : taskSel, selectedSpan)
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
        {actionHint}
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
          {cur && <Box flexDirection="row" paddingLeft={2} height={budget.actions} flexShrink={0}>{rail}<Button key="show" hotkey="9" label="顯示問題" plain onPress={() => void show($, cur.tag, cur.key)} />{queue.length > 0 && <Box flexDirection="row"><Text color={theme.dim}> · </Text><Button key="later" hotkey="8" label="延後處理" plain onPress={() => act($, ['focus-later'])} /></Box>}</Box>}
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
          <Button key="show-tag" label={cur.tag} plain onPress={() => void show($, cur.tag, cur.key)} />
          <Text> </Text>
          <Text backgroundColor={STAGE_BG[cur.stage] ?? '#303030'} color={TAG_FG}>{` ${cur.stage} `}</Text>
        </Box> : <Text key="head" dimColor>{`等 ${focus.waiting?.tag ?? '—'} 回應中…`}</Text>}
        {cur && <Text key="question" wrap="wrap">{truncateColumns(cur.question, room)}</Text>}
        <Box key="keys" flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Button key="pane" hotkey="0" label="面板" plain onPress={() => void openPane($)} />
          {queue.map((q, i) => <Button key={`queue:${i}`} hotkey={String(i + 1)} label={`${q.tag}${q.isNew ? ' ✨' : ''}`} plain dimColor onPress={() => act($, ['focus-pick', q.key])} />)}
          {cur && queue.length > 0 && <Button key="later" hotkey="8" label="延後處理" plain onPress={() => act($, ['focus-later'])} />}
          {cur && <Button key="show" hotkey="9" label="顯示問題" plain onPress={() => void show($, cur.tag, cur.key)} />}
        </Box>
      </Box>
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
    const action = (key: string, hotkey: string, label: string, press: () => void, primary = false) => (
      <Box key={`action:${key}`} width={width(label) + 4} height={1} flexShrink={0} backgroundColor={primary ? BOARD_THEME.button : undefined}>
        <Button key={key} hotkey={hotkey} label={label} plain color={primary ? BOARD_THEME.text1 : BOARD_THEME.text2} onPress={press} />
      </Box>
    )
    return (
      <Box key="band-base" flexDirection="column" backgroundColor={BOARD_THEME.S0} paddingX={padded ? 1 : 0} paddingY={padded ? 1 : 0} width={cols}>
        <Box key="band-card" flexDirection="column" borderStyle={bordered ? 'round' : undefined}
          borderColor={cur?.status === '等待回應' ? BOARD_THEME.waiting : cur?.status === '等待授權' ? BOARD_THEME.blocked : cur?.status === 'session 異常，需手動排程' ? BOARD_THEME.error : BOARD_THEME.SEL}
          backgroundColor={BOARD_THEME.S1} paddingX={1}>
          {cur ? (
            <Box key="head" flexDirection="row" height={1}>
              <Text key="band-glyph" color={icon!.color}>{icon!.glyph}</Text>
              <Text color={icon!.labelColor}>{` ${statusLabel}  `}</Text>
              <Button key="show-tag" label={cut(cur.tag, Math.max(1, inner - width(`${icon!.glyph} ${statusLabel}  `)))} plain color={BOARD_THEME.text1} onPress={() => void show($, cur.tag, cur.key)} />
            </Box>
          ) : <Text key="head" color={BOARD_THEME.text3} wrap="truncate-end">{cut(`等 ${focus.waiting?.tag ?? '—'} 回應中…`, inner)}</Text>}
          {cur && <Box key="question" height={1}><Text color={BOARD_THEME.text1} wrap="truncate-end">{cut(cur.question.replace(/[\r\n\t]/g, ' '), inner)}</Text></Box>}
          <Box key="keys" flexDirection="row" height={1} columnGap={1}>
            {cur && action('show', '9', cols <= 36 ? '查看' : '查看問題', () => void show($, cur.tag, cur.key), true)}
            {cur && action('later', '8', '延後', () => void act($, ['focus-later']))}
            {action('pane', '0', '面板', () => void openPane($))}
          </Box>
          {showQueue && <Box key="queue" flexDirection="row" height={1}>
            {newCount > 0 && <Text color={BOARD_THEME.waiting}>{prefix}</Text>}
            {cols < 80 ? <Text color={BOARD_THEME.text3}>{cut(`其他待處理 ${queued.length} 個 · 0 面板`, inner - width(prefix))}</Text> : <>
              <Text color={BOARD_THEME.text3}>其他 </Text>
              {chips.map(({ q, i, label }) => <Button key={`queue:${i}`} hotkey={String(i + 1)} label={label} plain dimColor onPress={() => act($, ['focus-pick', q.key])} />)}
              {queued.length > chips.length && <Text color={BOARD_THEME.text3}>{` ＋${queued.length - chips.length}`}</Text>}
            </>}
          </Box>}
          {cols >= 80 && <Box key="queue-hotkeys" height={0} overflow="hidden" flexShrink={0}>
            {queue.filter((_, i) => !chips.some(chip => chip.i === i) || !showQueue).map(q => {
              const i = queue.indexOf(q)
              return <Button key={`queue-hidden:${i}`} hotkey={String(i + 1)} label="" plain onPress={() => act($, ['focus-pick', q.key])} />
            })}
          </Box>}
        </Box>
      </Box>
    )
  })
}

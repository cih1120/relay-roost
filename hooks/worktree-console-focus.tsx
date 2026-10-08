import type { EngineInterface, Register, Timer } from 'claude-code'
import { BOARD_THEME } from './board-theme.ts'
import { statusIcon, eventIcon, type EventKind, type Status, type IconStatus, type StatusGlyph } from './status-icon.ts'
import { displayWidth as width, graphemes } from '../skills/worktree-console/scripts/display-width.mjs'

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
type TaskCard = { key: string; name: string; line: string | null; detail: string; star: number; at: number | null; attemptId?: string; lineState?: string; sessionState?: string; reportPath?: string | null; reportAt?: number | null; sessionId?: string | null; worktree?: string; activityAt?: number | null }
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
  unreadable?: string | null
  sessions?: Session[]
  taskBoard?: TaskBoard
  commander?: Commander
  scopeReason?: string
}

type Tab = 'task' | 'pending' | 'all' | 'hidden' | 'idle'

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

const TABS: { id: Tab; key: string; label: string; pick: (s: Session) => boolean }[] = [
  { id: 'pending', key: 'q', label: '待回覆', pick: s => s.pending },
  { id: 'all', key: 'w', label: '全部', pick: s => !s.archived && s.status !== '閒置' },
  { id: 'hidden', key: 'e', label: '封存', pick: s => s.archived },
  { id: 'idle', key: 'r', label: '閒置', pick: s => s.status === '閒置' },
]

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

let focus: Focus = { active: false }
let tab: Tab = 'pending'
let sel: string | null = null
let top = 0
let follow = true
let frame: { cols: number; avail: number; listAvail?: number } | null = null
let ring: string[] = []
let held: string | null = null
let known: Set<string> | null = null
let tick = 0
let sessionId = ''
const sent: string[] = []
const misses = new Map<string, number>()
let animationTick = 0
let animation: Timer | null = null
let animatedPrimary: string | null = null
let paneKeys: string[] = []
let bandKey: string | null = null
let visibleTasks: TaskCard[] = []
let paneOpen = false
let eventKey: string | null = null
let eventVisible = false
let permissionVisible = false
let primaryVisible = false
let dense = false
let legendOpen = true
let preferencesLoaded = false
let doneOpen = false
let timelineOpen = false
let taskSel: string | null = null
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
  if (preferencesLoaded) return
  preferencesLoaded = true
  const value = await $.store.get('panel-v2')
  const saved = value && typeof value === 'object' ? value : {}
  dense = 'dense' in saved && saved.dense === true
  legendOpen = 'used' in saved && saved.used === true ? 'legendOpen' in saved && saved.legendOpen === true : true
}
const TASK_STATUS = { waiting: '等待回應', permission: '等待授權', blocked: '卡住', anomaly: 'session 異常，需手動排程', busy: '工作中', idle: '閒置', offline: '未連', unknown: '不明', review: '待驗收', done: '任務完成' } as const
const taskStatus = (state: TaskState) => TASK_STATUS[state]
const taskCards = () => focus.taskBoard?.sections.flatMap(section => section.key === 'done' && !doneOpen ? [] : section.cards) ?? []
const cardState = (card: TaskCard): TaskState => focus.taskBoard?.sections.find(section => section.cards.includes(card))?.key ?? 'unknown'
const iconFor = (status: IconStatus, key: string) => {
  const base = statusIcon(status, 0, { animated: false })
  const arrival = events.get(key)
  if (focus.motion !== false && arrival?.kind === 'arrival' && key === eventKey && arrival.tick <= 12) return eventIcon('arrival', arrival.tick, base)
  return statusIcon(status, animationTick, { primary: key === primaryKey(), animated: focus.motion !== false })
}
const eventFor = (key: string) => {
  const event = events.get(key)
  if (!event || event.kind === 'arrival') return null
  return eventIcon(event.kind, focus.motion !== false && key === eventKey ? event.tick : 4)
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
  const working = focus.active && focus.motion !== false && (writing || eventVisible || permissionVisible || primaryVisible)
  if (!working) {
    animation?.cancel()
    animation = null
    animationTick = 0
  } else if (!animation) {
    const signature = () => {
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
  return focus.taskBoard?.sections.find(section => section.key === 'waiting' || section.key === 'permission')?.cards[0]?.key ?? null
}

// 待回覆 always follows the band: the question on screen first, then the queue in order.
function rowsOf(t: Tab): Session[] {
  if (t === 'task') return []
  if (t !== 'pending') return sessions().filter(TABS.find(x => x.id === t)!.pick)
  return [byKey(focus.current), ...queueOf()].filter((s): s is Session => !!s)
}

const optionsText = (s: Session) => s.options.map((o, j) => `${LETTERS[j]}. ${o}`).join('　')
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
  const inner = Math.max(1, cols - 2)
  const task = focus.taskBoard?.sections.flatMap(section => section.cards).find(card => card.key === r.key)
  const detail = !dense && r.key === chosenOf(rows) ? detailRows(r, task).reduce((n, text) => n + lineCount(text, inner), 0) + (r.archived ? 2 : 1) : 0
  const card = (dense || !r.question ? 1 : 2) + detail
  const rule = tab !== 'pending' && (i === first || r.repo !== rows[i - 1]!.repo) ? (i === first ? 1 : 2) : 0
  return card + rule
}
const detailRows = (s: Session | null, card?: TaskCard) => (s ? [
  s.question || s.summary, card?.detail && card.detail !== s.question && card.detail !== s.summary ? card.detail : '', s.options.length ? optionsText(s) : '', `階段：${s.stage}`,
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
  if (next.active) {
    const live = [next.current, ...(next.queue ?? []).map(q => q.key)].filter((k): k is string => !!k)
    for (const q of next.queue ?? []) {
      const s = next.sessions?.find(x => x.key === q.key)
      if (known && s && !known.has(q.key)) $.ui.toast(`${s.tag} 進排隊：${cut(s.question.replace(/\s+/g, ' '), TOAST_MAX)}`)
    }
    known = new Set(live)
    // A stop that left the band before /focus-show ran was not printed; the console announces it again once it is back.
    for (let i = sent.length - 1; i >= 0; i--) if (sent[i] !== next.current) sent.splice(i, 1)
    for (const k of misses.keys()) if (k !== next.current) misses.delete(k)
  }
  if (commanderFailure && next.commander && commanderVersion(next.commander) !== commanderFailureVersion) commanderFailure = null
  if ((focus.taskBoard?.key ?? 'global') !== (next.taskBoard?.key ?? 'global')) {
    previousSessions = null
    previousCards = null
    events.clear()
    taskSel = null
    doneOpen = false
    timelineOpen = false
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
  if (!next.taskBoard && tab === 'task') showTab('pending')
  await loadPreferences($)
  syncAnimation($, false)
  if (next.active) await announce($, next, pressed)
  $.ui.invalidate('ui.render')
}

async function poll($: EngineInterface) {
  let next: Focus = { active: false }
  try {
    next = JSON.parse((await run($, ['focus', ...(sessionId ? ['--session', sessionId] : [])])).stdout)
  } catch {}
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
  sel = t === 'pending' ? (focus.current ?? null) : (rowsOf(t)[0]?.key ?? null)
  if (t === 'task' && !taskCards().some(card => card.key === taskSel)) taskSel = taskCards()[0]?.key ?? null
  const chosen = t === 'task' ? taskSel : sel
  held = chosen ? `name:${chosen}` : null
  top = 0
  follow = true
}

const focusSel = ($: EngineInterface) => sel && void $.ui.focus({ requestId: PANE, key: `name:${sel}` }).catch(() => {})

async function openPane($: EngineInterface, t: Tab = focus.taskBoard ? 'task' : 'pending') {
  showTab(t)
  await $.store.set('panel-v2', { dense, legendOpen, used: true })
  return $.ui.open({ id: PANE, title: PANE_TITLE, focus: true, closeOnEscape: true })
}

// Selecting a card only opens detail. Sending or showing is an explicit detail action.
async function pickCard($: EngineInterface, s: Session) {
  sel = s.key
  detailNavigation = false
  follow = true
  $.ui.invalidate('ui.render')
  void $.ui.focus({ requestId: PANE, key: `name:${s.key}` }).catch(() => {})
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
  return `執行中 ${count('執行中')}  回覆完畢 ${count('回覆完畢')}`
}

// The worktree-console focus band: polls `console.mjs focus`, draws the question on screen, the queue, the side pane and the counts.
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    bandKey = null
    paneKeys = []
    visibleTasks = []
    paneOpen = false
    commanderVisible = false
    preferencesLoaded = false
    doneOpen = false
    timelineOpen = false
    taskSel = null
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

  on('prompt.submit', async ($, e, next) => {
    if (!focus.active || e.text.trim() !== '狀態') return next(e)
    const opened = await openPane($, 'all')
    if (!opened.isPlaced) return next(e)
    if (focus.unreadable) $.ui.toast(focus.unreadable)
    return { drop: '狀態已開在側邊面板' }
  })

  // Keep focus by stable element identity while selecting expands or moves detail buttons.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (detailNavigation) {
      const key = tab === 'task' ? taskSel : sel
      const actions = ring.filter(item => item === 'detail-prev' || item === 'detail-next' || item === `show:${key}` || item === `unarchive:${key}`)
      const to = ring.indexOf(e.element ?? '')
      const from = ring.indexOf(held ?? '')
      const direction = to === (from - 1 + ring.length) % ring.length ? -1 : 1
      const index = actions.indexOf(held ?? '')
      const target = e.origin.kind === 'person'
        ? actions[(index + direction + actions.length) % actions.length]
        : e.element
      if (!target) return { deny: true }
      const res = await next({ ...e, element: target })
      if (!res.deny) held = target
      return res
    }
    const m = /^(num|name):(.+)$/.exec(e.element ?? '')
    const rows = tab === 'task' ? taskCards() : rowsOf(tab)
    const chosen = tab === 'task' ? taskSel : chosenOf(rowsOf(tab))
    const n = ring.length
    const to = ring.indexOf(e.element ?? '')
    const previous = held ? ring.indexOf(held) : -1
    const from = previous >= 0 ? previous : null
    const dir =
      e.origin.kind !== 'person' || to < 0 ? 0 : from === null ? (to === 0 ? 1 : to === n - 1 ? -1 : 0) : to === (from + 1) % n ? 1 : to === (from - 1 + n) % n ? -1 : 0
    const i = rows.findIndex(r => r.key === chosen)
    const target = dir !== 0 && i >= 0 && !(focus.commander && !m) && !held?.startsWith('commander:') ? rows[Math.max(0, Math.min(rows.length - 1, i + dir))] : rows.find(r => r.key === m?.[2])
    if (!target) {
      const res = await next(e)
      if (!res.deny) held = to < 0 ? null : e.element ?? null
      return res
    }
    if (tab === 'task') taskSel = target.key
    else {
      sel = target.key
      follow = true
    }
    $.ui.invalidate('ui.render')
    const want = `name:${target.key}`
    const res = await next({ ...e, element: want })
    if (!res.deny) held = want
    return res
  })

  // The pane keeps its own window over the cards, the keys line riding after the last one: the wheel moves a card, a page key a screenful.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (!focus.active || !frame || tab === 'task') return next(e)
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
    if (!focus.active) {
      paneOpen = false
      paneKeys = []
      visibleTasks = []
      commanderVisible = false
      syncAnimation($)
      return <Text color={BOARD_THEME.text3}>中控台沒有在專注模式</Text>
    }
    const cols = e.props.bodyColumns
    const dock = e.props.placement === 'dock'
    paneOpen = true
    visibleTasks = []
    commanderVisible = !!focus.commander
    const rows = rowsOf(tab)
    const chosen = chosenOf(rows)
    const denseHeight = Math.min(8, Math.max(4, Math.floor(e.props.scroll.bodyRows / 3)))
    const meanings = new Map<string, string>()
    const remember = (glyph: string, meaning: string) => {
      // Explain only present animation families, without animating the legend itself.
      if (meaning === '執行中') meaning = '工作中'
      if (meaning === '等你') meaning = '待回答'
      const symbol = meaning === '工作中' ? '✳'
        : meaning === '新到' ? '◆ ◇ → 狀態圖標'
        : glyph === '◇' || glyph === '◆' ? meaning === '等待授權' ? '◆ 明暗＝目前要授權' : '◆ 閃爍＝目前要回答'
        : meaning === '剛完成' ? '◜ ◝ ◞ ◟ → ✓'
        : meaning === 'handoff 撰寫中' ? '⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏' : glyph
      const prior = meanings.get(symbol)
      meanings.set(symbol, prior && prior !== meaning && !prior.includes(meaning) ? `${prior}／${meaning}` : prior ?? meaning)
    }
    const stripRows = focus.commander ? 1 + (cols >= 80 ? 1 : 2) : 0
    const baseAvail = Math.max(0, e.props.scroll.bodyRows - CHROME - 1 - stripRows - (detailNavigation ? 1 : 0) - (dense && byKey(chosen) ? denseHeight : 0))
    frame = dock && tab !== 'task' ? { cols, avail: baseAvail } : null
    if (chosen !== sel) (sel = chosen), (follow = true)
    const requestedTop = top
    let showFooter = false
    let end = rows.length
    // Reserve visible legend families before determining the tail window; never shrink after drawing.
    for (let reserved = 0; reserved <= baseAvail; reserved++) {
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
        const task = focus.taskBoard?.sections.flatMap(section => section.cards).find(card => card.key === r.key)
        remember(statusIcon(r.status, 0, { animated: false }).glyph, r.status === '等待回應' ? '等你' : r.status)
        if (task?.star) remember('★', '未核對報告')
        if (task?.lineState === 'done') remember('✓', '工作線完成')
        const event = events.get(r.key)
        if (event) remember(eventIcon(event.kind, 0).glyph, event.kind === 'arrival' ? '新到' : '剛完成')
        return [r.key]
      })
      const legendRows = legendOpen ? meanings.size + (focus.commander ? 3 : 0) : 0
      if (!frame || legendRows <= reserved) break
    }
    follow = false
    if (tab !== 'task') syncAnimation($, true)
    const commanderKeys = focus.commander && !commanderSending ? ['commander:pin', ...(!focus.commander.pingBlocked ? ['commander:ping'] : []), ...(!focus.commander.handoffBlocked && (!focus.commander.handoff || ['confirmed', 'failed'].includes(focus.commander.handoff.state)) ? ['commander:handoff'] : [])] : []
    ring = [...(focus.taskBoard ? ['tab:task'] : []), ...TABS.map(x => `tab:${x.id}`), ...rows.flatMap((r, i) => [
      ...(numberOf(tab, i) ? [`num:${r.key}`] : []), `name:${r.key}`,
      ...(!dense && r.key === chosen && i >= top && i < end ? [`show:${r.key}`, ...(r.archived ? [`unarchive:${r.key}`] : [])] : []),
    ]), ...(dense && chosen ? [`show:${chosen}`, ...(byKey(chosen)?.archived ? [`unarchive:${chosen}`] : [])] : []), ...commanderKeys, 'density', 'legend', 'detail-mode']
    // Five tabs with two-digit counts need 38 cells; the narrow pane drops the space before each count.
    const compactTabs = !!focus.taskBoard && cols < 46
    const tabs = (
      <Box key="tabs" flexDirection="row" columnGap={focus.taskBoard ? 1 : 2} marginBottom={1}>
        {focus.taskBoard && <Button key="tab:task" hotkey="t" label="任務" plain dimColor={tab !== 'task'} onPress={() => { showTab('task'); $.ui.invalidate('ui.render') }} />}
        {TABS.map(x => (
          <Button
            key={`tab:${x.id}`}
            hotkey={x.key}
            label={compactTabs ? `${x.label}${rowsOf(x.id).length}` : `${x.label} ${rowsOf(x.id).length}`}
            plain
            dimColor={x.id !== tab}
            onPress={() => {
              showTab(x.id)
              $.ui.invalidate('ui.render')
              focusSel($)
            }}
          />
        ))}
      </Box>
    )
    const toggle = async (kind: 'dense' | 'legend') => {
      if (kind === 'dense') dense = !dense
      else legendOpen = !legendOpen
      follow = true
      await $.store.set('panel-v2', { dense, legendOpen, used: true })
      $.ui.invalidate('ui.render')
    }
    const controls = <Box key="panel-controls" height={1} flexDirection="row" columnGap={2} flexShrink={0}>
      <Button key="density" hotkey="d" label={dense ? '一般' : '密集'} plain onPress={() => toggle('dense')} />
      <Button key="legend" hotkey="l" label="圖例" plain onPress={() => toggle('legend')} />
      <Button key="detail-mode" hotkey="v" label={detailNavigation ? '回清單' : '操作'} plain onPress={async () => {
        detailNavigation = !detailNavigation
        $.ui.invalidate('ui.render')
        const key = tab === 'task' ? taskSel : chosen
        const target = detailNavigation ? ring.find(item => item === 'detail-next' || item === 'detail-prev' || item === `show:${key}`) : key ? `name:${key}` : null
        if (target) await $.ui.focus({ requestId: PANE, key: target }).catch(() => {})
      }} />
    </Box>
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
      const cap = cols >= 46 ? 1 : 0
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
      if (raw.startsWith('! 失敗：') && width(raw) > room) {
        const version = `${commanderVersion(c)}:${commanderFailure}`
        if (version !== commanderToastVersion) {
          commanderToastVersion = version
          $.ui.toast(raw.slice(2))
        }
      }
      return <Box key="commander-strip" flexDirection="column" height={stripRows} flexShrink={0}>
        <Box key="task-gap" height={1} flexShrink={0} />
        <Box key="commander-controls" flexDirection={cols >= 80 ? 'row' : 'column'} height={cols >= 80 ? 1 : 2} flexShrink={0}>
          <Box key="commander-left" flexDirection="row" width={cols >= 80 ? cols - buttonsWidth : cols} height={1} flexShrink={0}>
            <Text color={BOARD_THEME.self}>{label + '  '}</Text>
            <Box key="commander-status" width={room} height={1} flexShrink={0}><Text color={color} wrap="truncate-end">{line}</Text></Box>
          </Box>
          <Box key="commander-buttons" width={buttonsWidth} height={1} flexDirection="row" columnGap={1} flexShrink={0}>
            {button('pin', `Pin${cap ? ' 保溫' : ''}：${c.pin ? '開' : '關'}`, commanderSending, ['commander-pin', c.pin ? 'off' : 'on'])}
            {button('ping', 'Ping', commanderSending || !!c.pingBlocked, ['commander-ping'])}
            {button('handoff', '留下 handoff', commanderSending || !!c.handoffBlocked || (!!c.handoff && !['confirmed', 'failed'].includes(c.handoff.state)), ['commander-handoff'])}
          </Box>
        </Box>
      </Box>
    }
    const legend = () => legendOpen && <Box key="legend-body" flexDirection="column" flexShrink={0}>
      {[...meanings].map(([glyph, meaning]) => <Text key={`legend:${glyph}`} color={BOARD_THEME.text3} wrap="truncate-end">{cut(`${glyph} ${meaning}`, cols)}</Text>)}
      {focus.commander && ['Pin 保溫＝持續保溫，不保證擋住自動交棒', 'Ping＝只送一次，快取到期時間往後延', '本視窗的操作只影響本任務'].map((text, i) => <Text key={`commander-help:${i}`} color={BOARD_THEME.text3} wrap="truncate-end">{cut(text, cols)}</Text>)}
    </Box>
    const badges = ({ star, done, event, time, stale }: { star?: number; done: boolean; event: StatusGlyph | null; time: string; stale: string }) => <Box flexDirection="row" flexShrink={0}>
      {!!star && <Text color={BOARD_THEME.star}>{` ★${star}`}</Text>}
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
      const lines = detailRows(s, card).flatMap(value => wrapCells(value, Math.max(1, cols - 2)))
      const pageSize = Math.max(1, denseHeight - 3)
      const last = Math.max(0, Math.ceil(lines.length / pageSize) - 1) * pageSize
      detailOffset = Math.min(detailOffset, last)
      const paging = dense && lines.length > pageSize
      const navKeys = paging ? [...(detailOffset > 0 ? ['detail-prev'] : []), ...(detailOffset < last ? ['detail-next'] : [])] : []
      if (navKeys.length) {
        const actionIndex = ring.indexOf(`show:${key}`)
        ring.splice(actionIndex >= 0 ? actionIndex : ring.indexOf('density'), 0, ...navKeys)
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
    if (tab === 'task' && focus.taskBoard) {
      const model = focus.taskBoard
      const text = (key: string, value: string, color: string = BOARD_THEME.text1, bold = false, backgroundColor?: string) => (
        <Box key={key} height={1} width={cols} flexShrink={0}>
          <Text color={color} bold={bold} backgroundColor={backgroundColor} wrap="truncate-end">{cut(value.replace(/[\r\n\t]/g, ' '), cols)}</Text>
        </Box>
      )
      const age = Math.max(0, Math.floor((model.freshness?.observedAgoMs ?? 0) / 60000))
      const clock = model.freshness?.stale ? `~ 資料 ${age} 分前` : new Date(model.now).toTimeString().slice(0, 5)
      const title = cut(model.name, Math.max(0, cols - width(clock) - 1))
      const boardAge = model.freshness?.boardAgoMs
      const note = boardAge != null && boardAge >= 3600000 ? `（看板 ${elapsed(model.now - boardAge, model.now)} 前改）` : ''
      const cards = taskCards()
      if (!cards.some(card => card.key === taskSel)) taskSel = cards[0]?.key ?? null
      const first = e.props.scroll.offset
      const viewportRows = dock ? Math.max(0, e.props.scroll.bodyRows - 1 - stripRows - (detailNavigation ? 1 : 0) - (dense && cards.length ? denseHeight : 0)) : e.props.scroll.bodyRows
      const last = first + viewportRows
      const visibleRow = (at: number) => inViewport(at, viewportRows, first)
      const earlyProblems = model.revision !== undefined
      // The shared view appends two rows (identity, next action) per run alert.
      const sourceProblems = model.problems.length - 2 * (model.runAlerts?.length ?? 0)
      const problemState = (i: number): TaskState => i >= sourceProblems && model.runAlerts?.[Math.floor((i - sourceProblems) / 2)]?.status === 'unknown' ? 'unknown' : 'anomaly'
      let row = CHROME + 2 + (earlyProblems ? 1 : 0)
      if (earlyProblems) {
        model.problems.forEach((_, i) => {
          if (!visibleRow(row + i)) return
          const state = problemState(i)
          remember(statusIcon(taskStatus(state), 0, { animated: false }).glyph, state === 'unknown' ? '執行狀態未確認' : '執行異常／資料問題')
        })
        row += model.problems.length
      }
      row += model.pending.length ? 1 + Math.min(3, model.pending.length) : 0
      if (model.unacked && visibleRow(row)) remember('★', '未核對報告')
      row += model.unacked ? 1 : 0
      row += model.orphanReports.length ? 1 + Math.min(2, model.orphanReports.length) : 0
      if (model.notice && visibleRow(row)) remember('?', '歸屬不明／資料問題')
      row += model.notice ? 1 : 0
      if (!earlyProblems) {
        if (model.problems.some((_, i) => visibleRow(row + i))) remember('?', '歸屬不明／資料問題')
        row += model.problems.length
      }
      const visibleSections = new Set<TaskState>()
      for (const section of model.sections) {
        if (row >= first && row < last) visibleSections.add(section.key)
        row += 1
        if (section.key === 'done' && !doneOpen) continue
        for (const card of section.cards) {
          const size = dense || !card.detail ? 1 : 2
          if (visibleRow(row)) visibleTasks.push(card)
          row += size
          if (!dense && taskSel === card.key) {
            const session = byKey(card.key)
            row += detailRows(session, card).reduce((n, value) => n + lineCount(value, Math.max(1, cols - 2)), 0) + (session ? session.archived ? 2 : 1 : 0)
          }
        }
      }
      syncAnimation($, true)
      if (model.freshness?.stale && visibleRow(CHROME)) remember('~', '資料過期')
      const selected = cards.find(card => card.key === taskSel)
      ring = ['tab:task', ...TABS.map(item => `tab:${item.id}`), ...model.sections.flatMap(section => [
        ...(section.key === 'done' ? ['done-toggle'] : []),
        ...(section.key === 'done' && !doneOpen ? [] : section.cards.flatMap(card => [
          `name:${card.key}`, ...(!dense && card.key === taskSel && byKey(card.key) ? [`show:${card.key}`, ...(byKey(card.key)?.archived ? [`unarchive:${card.key}`] : [])] : []),
        ])),
      ]), ...(dense && selected && byKey(selected.key) ? [`show:${selected.key}`, ...(byKey(selected.key)?.archived ? [`unarchive:${selected.key}`] : [])] : []), ...commanderKeys, 'density', 'legend', 'detail-mode']
      if (model.timeline) ring.push('task-timeline')
      return (
        <Box flexDirection="column" backgroundColor={BOARD_THEME.S0} height={dock ? e.props.scroll.bodyRows : undefined}>
          <Box key="task-content" flexDirection="column" height={dock ? viewportRows : undefined} flexShrink={0} overflow="hidden">
          {tabs}
          {text('task-header', title + ' '.repeat(Math.max(1, cols - width(title) - width(clock))) + clock)}
          {text('task-workers', `本任務：總指揮＋${model.workers} 個 worker${note}`)}
          {model.revision !== undefined && text('task-revision', `revision ${model.revision}`)}
          {earlyProblems && model.problems.map((problem, i) => text(`task-problem:${i}`, problem, taskColor(problemState(i))))}
          {model.pending.length > 0 && text('task-pending', `待你決定 ${model.pending.length}`, BOARD_THEME.waiting, true)}
          {model.pending.slice(0, 3).map((question, i) => text(`task-question:${i}`, `${i + 1} ${question}`))}
          {model.unacked > 0 && text('task-unacked', `★ ${model.unacked} 份回報未核對`, BOARD_THEME.star, true)}
          {model.orphanReports.length > 0 && text('task-orphans', `未歸線報告 ${model.orphanReports.length}`)}
          {model.orphanReports.slice(0, 2).map((report, i) => text(`task-report:${i}`, `   ${report}`, BOARD_THEME.text2))}
          {model.notice && text('task-notice', `? 歸屬不明：${model.notice}`, BOARD_THEME.error)}
          {!earlyProblems && model.problems.map((problem, i) => text(`task-problem:${i}`, problem, BOARD_THEME.error))}
          {model.sections.map(section => {
            const sectionIcon = statusIcon(taskStatus(section.key), 0, { animated: false })
            if (visibleSections.has(section.key)) remember(sectionIcon.glyph, section.label)
            const label = `${section.key === 'done' ? doneOpen ? '▾ ' : '▸ ' : ''}${sectionIcon.glyph} ${section.key === 'waiting' ? '待回答' : section.label} ${section.cards.length}${section.key === 'done' && section.stars ? ` ★${section.stars}` : ''}`
            return (
              <Box key={`task-section:${section.key}`} flexDirection="column">
                <Box key={`task-label:${section.key}`} height={1} width={cols} backgroundColor={BOARD_THEME.S1} flexShrink={0}>
                  {section.key === 'done'
                    ? <Button key="done-toggle" label={cut(label, cols)} plain onPress={() => { doneOpen = !doneOpen; $.ui.invalidate('ui.render') }} />
                    : <Text color={sectionIcon.color} wrap="truncate-end">{cut(label, cols)}</Text>}
                </Box>
                {(section.key !== 'done' || doneOpen) && section.cards.map((card, i) => {
                  const state = section.key
                  const icon = iconFor(taskStatus(state), card.key)
                  const event = eventFor(card.key)
                  const visible = visibleTasks.includes(card)
                  if (visible) {
                    remember(icon.glyph, section.label)
                    if (card.star) remember('★', '未核對報告')
                    if (card.lineState === 'done') remember('✓', '工作線完成')
                    if (event) remember(event.glyph, events.get(card.key)?.kind === 'arrival' ? '新到' : '剛完成')
                  }
                  const selected = taskSel === card.key
                  const time = elapsed(card.at, model.now)
                  const stale = model.freshness?.stale ? `~${age}分前` : ''
                  const extra = `${card.star ? ` ★${card.star}` : ''}${card.lineState === 'done' && state !== 'done' ? ' ✓' : ''}${event ? ` ${event.glyph}` : ''}${time ? ` ${time}` : ''}${stale ? ` ${stale}` : ''}`
                  const required = state === 'permission' ? '等待授權' : state === 'anomaly' ? '異常' : ''
                  const line = cols >= 80 && card.line ? ` · ${card.line}` : ''
                  const nameRoom = Math.max(1, Math.floor((cols - 3 - width(extra) - (required ? width(required) + 1 : 0)) * (dense ? 0.4 : 1)))
                  const name = cut(card.name + (!dense ? line : ''), nameRoom)
                  const detailSummary = card.detail.replace(/[\r\n\t]/g, ' ')
                  const summaryText = required ? detailSummary.replace(/^(等待授權|異常)：?\s*/, '') : detailSummary
                  const summary = cut(summaryText, Math.max(0, cols - 4 - width(name) - width(extra) - (required ? width(required) + 1 : 0) - (dense ? width(line) : 0)))
                  const tail = dense ? cut(`${summary ? ` ${summary}` : ''}${line}`, Math.max(0, cols - 3 - width(name) - width(extra) - (required ? width(required) + 1 : 0))) : ''
                  return (
                    <Box key={`task-card:${section.key}:${i}`} flexDirection="column" backgroundColor={selected ? BOARD_THEME.SEL : BOARD_THEME.S1}>
                      <Box key={`task-row:${section.key}:${i}`} flexDirection="row" height={1} width={cols}>
                        <Text color={selected ? BOARD_THEME.self : icon.color}>{selected ? '▌' : ' '}</Text>
                        <Text color={icon.color}>{`${icon.glyph} `}</Text>
                        <Button key={`name:${card.key}`} label={name} plain autoFocus={selected ? true : undefined} onPress={() => { taskSel = card.key; $.ui.invalidate('ui.render') }} />
                        {!!required && <Text color={icon.labelColor}>{` ${required}`}</Text>}
                        {badges({ star: card.star, done: card.lineState === 'done' && state !== 'done', event, time, stale })}
                        {!!tail && <Text color={BOARD_THEME.text2}>{tail}</Text>}
                      </Box>
                      {!dense && card.detail && text(`task-detail:${section.key}:${i}`, `   ${card.detail}`, state === 'anomaly' ? BOARD_THEME.error : state === 'permission' || state === 'blocked' ? BOARD_THEME.blocked : BOARD_THEME.text2)}
                      {!dense && selected && details(byKey(card.key), card)}
                    </Box>
                  )
                })}
              </Box>
            )
          })}
          {model.timeline && <Button key="task-timeline" label={timelineOpen ? '▾ 時間線' : '▸ 時間線'} plain onPress={() => { timelineOpen = !timelineOpen; $.ui.invalidate('ui.render') }} />}
          {timelineOpen && model.timeline?.map(event => text(`task-event:${event.id}`, `${event.occurredAt} r${event.revision} ${event.command ?? '更新'}${event.result?.id ? `（${event.result.id}）` : ''}`))}
          {legend()}
          </Box>
          {dense && selected && details(byKey(selected.key), selected)}
          {commanderStrip()}
          {actionHint}
          {controls}
        </Box>
      )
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
      const task = focus.taskBoard?.sections.flatMap(section => section.cards).find(card => card.key === r.key)
      const required = r.status === '等待授權' ? '等待授權' : r.status === 'session 異常，需手動排程' ? '異常' : ''
      const time = r.at != null ? elapsed(r.at, focus.taskBoard?.now ?? Date.now()) : ''
      const stale = focus.taskBoard?.freshness?.stale ? `~${Math.max(0, Math.floor((focus.taskBoard.freshness.observedAgoMs ?? 0) / 60000))}分前` : ''
      const extra = `${task?.star ? ` ★${task.star}` : ''}${task?.lineState === 'done' ? ' ✓' : ''}${event ? ` ${event.glyph}` : ''}${time ? ` ${time}` : ''}${stale ? ` ${stale}` : ''}`
      if (visible && task?.star) remember('★', '未核對報告')
      if (visible && task?.lineState === 'done') remember('✓', '工作線完成')
      const inlineSummary = dense || !r.question
      const name = cut(r.tag, Math.max(1, inlineSummary ? Math.floor((inner - width(required) - width(extra) - (num ? 3 : 0)) * 0.4) : inner - width(required) - width(extra) - (num ? 4 : 1)))
      const line = cols >= 80 && task?.line ? ` · ${task.line}` : ''
      const question = `${required ? `${required}：` : ''}${r.question || r.summary}`.replace(/[\r\n\t]/g, ' ')
      const tailRoom = Math.max(0, inner - (num ? 3 : 0) - width(name) - width(extra) - (required ? width(required) + 1 : 0))
      const summary = cut((r.question || r.summary).replace(/[\r\n\t]/g, ' '), Math.max(0, tailRoom - width(line) - 1))
      const tail = cut(inlineSummary ? `${summary ? ` ${summary}` : ''}${line}` : line, tailRoom)
      return (
        <Box key={`card:${r.key}`} flexDirection="column" flexShrink={0} backgroundColor={isSel ? BOARD_THEME.SEL : BOARD_THEME.S1}>
          <Box key={`header:${r.key}`} flexDirection="row" height={1} width={cols}>
            <Text color={isSel ? BOARD_THEME.self : icon.color}>{isSel ? '▌' : ' '}</Text>
            <Text color={icon.color}>{`${icon.glyph} `}</Text>
            {num && <Button key={`num:${r.key}`} hotkey={num} label="" plain onPress={() => pickCard($, r)} />}
            <Button key={`name:${r.key}`} label={name} plain autoFocus={isSel ? true : undefined} onPress={() => pickCard($, r)} />
            {!!required && <Text color={icon.labelColor}>{` ${required}`}</Text>}
            {badges({ star: task?.star, done: task?.lineState === 'done', event, time, stale })}
            {!!tail && <Text color={BOARD_THEME.text2}>{tail}</Text>}
          </Box>
          {!dense && r.question && <Box key={`question:${r.key}`} height={1}><Text color={required ? icon.labelColor : BOARD_THEME.text2} wrap="truncate-end">{cut(`   ${question}`, cols)}</Text></Box>}
          {!dense && isSel && details(r, task)}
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
    if (!cur && queue.length === 0 && !focus.waiting) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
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

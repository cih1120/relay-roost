import { expect, mock, test } from 'claude-code/testing'
import type { Mounted, Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { BOARD_THEME, BOARD_PALETTES } from './board-theme.ts'
import { statusIcon, eventIcon, ANIMATION_FRAMES } from './status-icon.ts'
import { closeStep, inViewport, focusBandRows, POLL_MS } from './worktree-console-focus.tsx'
import { THEMES } from './console-theme.ts'
import { statusCell, columns } from './status-view.ts'
import { scenarios, cases, unknown, doneStars } from '../test/fixtures/generated/task-m3b-focus.mjs'

const PLUGIN = 'relay-roost'
const PANE = 'worktree-console-pending'
const HOME = '/tmp/wtc-home'
const legendOn = { dense: false, legendOpen: true, used: true }

type Card = {
  key: string
  tag: string
  repo: string
  status: string
  stage: string
  summary: string
  question: string
  options: string[]
  archived: boolean
  pending: boolean
  report: string
}

const card = (tag: string, extra: Partial<Card> = {}): Card => ({
  key: `${tag}@1`,
  tag,
  repo: 'agent-skills',
  status: '等待回應',
  stage: '實作中',
  summary: `feat/${tag}`,
  question: `${tag} 要怎麼做？`,
  options: [],
  archived: false,
  pending: true,
  report: `### 💬 ${tag} 等你回應\n\n> ${tag} 要怎麼做？`,
  ...extra,
})

const SESSIONS = [
  card('focusui', { stage: '規劃中', question: '展示 mod 的樣式要套在哪裡？', options: ['只套面板', '橫條也改清單', '都套'] }),
  card('logging', { question: '照建議在真實中控台驗過了嗎？', options: ['我去中控台用一次', '先跳過'] }),
  card('tune', { repo: 'proj-agents-configuration', status: '執行中', pending: false, question: '/goal 本次任務…' }),
  card('PROJ-6668', { repo: 'proj-v2-frontend', question: '你要 A、A＋另開後端票做 B，還是其他做法？', options: ['這張票只在卡片…', '卡片直接顯示狀…', '前端自己去撈分…'], summary: '[FE] 專案檢視介面調整建議' }),
  card('upgrade#2', { repo: 'proj-v2-frontend', status: '回覆完畢', question: '頁面目前是私人的。' }),
  card('PROJ-6650', { repo: 'proj-v2-frontend', status: '回覆完畢', stage: '已推送', pending: false, archived: true }),
  card('chart', { repo: 'hours-dashboard', status: '閒置', stage: '已推送', pending: false, question: '（閒置）' }),
  card('perm', { repo: 'hours-dashboard', status: '等待授權', question: 'Bash rm -rf build' }),
]

const STATUS_TEXT = '# 📍 狀況｜魔改版收尾｜03-14 10:00\n現在最需要你：回答 2 題、驗收 5 項（最久 3 天）、看一眼 4 項'
const STATS = '等待回應 3 | 等待授權 1 | 回覆完畢 1 | 執行中 1 | 封存 1 | 閒置 1'
const keyOf = (tag: string) => `${tag}@1`

type World = { focus: any; served?: any; sequence: string[]; submits?: string[]; showFails?: boolean; vanishesOnPick?: string; lost?: number; dropped?: string[]; calls: string[][]; toasts: string[]; shown: string[]; writes: Record<string, string>; opened: any[]; hints: (string | undefined)[]; focused: string[]; gate?: Promise<void>; lateReply?: Promise<void>; failAct?: boolean; failFocus?: boolean; files?: Record<string, string>; renamed?: string[] }
type AppearanceConfig = { appearance?: string; theme?: string; motion?: boolean | string }
const appearanceConfig = new WeakMap<World, AppearanceConfig | string>()

const focusOf = (current: string, queue: string[], extra: object = {}) => ({
  active: true,
  home: HOME,
  current: keyOf(current),
  waiting: null,
  queue: queue.map(t => ({ key: keyOf(t), isNew: false })),
  stats: STATS,
  sessions: SESSIONS,
  ...extra,
})

const pending = () => focusOf('perm', ['focusui', 'logging', 'PROJ-6668', 'upgrade#2'])

// Answers `node console.mjs <sub>` from the world: focus-pick puts that key on the band, focus-later sends the current one to the back, unarchive clears that tag's archived flag.
function fakeConsole(on: On, world: World) {
  on('process.run', async (_$, e) => {
    const args = e.argv.slice(2)
    world.calls.push([...args])
    world.sequence.push(`process:${args.join(' ')}`)
    if (args[0] === 'focus' && world.gate) await world.gate
    if (args[0] === 'focus' && world.failFocus) throw new Error('console.mjs focus timed out')
    if (args[0] === 'focus' && world.lateReply) {
      const stdout = JSON.stringify(world.focus)
      await world.lateReply
      return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (args[0] === 'focus-later' && world.failAct) throw new Error('console.mjs focus-later timed out')
    const f = world.focus
    if (args[0] === 'focus-pick' && f.active) {
      const keys = [f.current, ...f.queue.map((q: any) => q.key)]
      world.focus = { ...f, current: args[1], queue: keys.filter(k => k !== args[1]).map(key => ({ key, isNew: false })) }
      if (world.vanishesOnPick) world.focus.sessions = f.sessions.filter((s: Card) => s.tag !== world.vanishesOnPick)
    } else if (args[0] === 'focus-later' && f.active) {
      const [next, ...rest] = f.queue
      world.focus = { ...f, current: next.key, queue: [...rest, { key: f.current, isNew: false }] }
    } else if (args[0] === 'unarchive') {
      world.focus = { ...f, sessions: f.sessions.map((s: Card) => (s.tag === args[1] ? { ...s, archived: false } : s)) }
      return { value: { exitCode: 0, stdout: `[${args[1]}] 已取消封存\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    } else if (args[0] === 'task' && args[1] === 'status') {
      return { value: { exitCode: 0, stdout: `${STATUS_TEXT}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    } else if (args[0] === 'owner') {
      const away = args[1] === 'away'
      world.focus = { ...f, presence: { away, since: away ? '2026-11-29T01:00:00.000Z' : null, noHandoff: false } }
      return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true, ...world.focus.presence }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    } else if (args[0]?.startsWith('commander-') && f.commander) {
      if (f.commander.failCommand) throw new Error('操作結果遺失')
      world.focus.commander = { ...f.commander, ...(args[0] === 'commander-pin' ? { pin: args[1] === 'on' } : {}), lastAction: { kind: args[0].slice(10), at: 6000000, ok: true, reason: null, ...(args[0] === 'commander-say' ? { say: args[2] } : {}) } }
      return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true, ...world.focus.commander }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const stdout = JSON.stringify(world.focus)
    if (args[0] === 'focus') world.served = world.focus
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

const band = (columns = 160, maxRows = 20) => ({
  plugin: PLUGIN,
  component: 'AbovePrompt' as const,
  props: { hasSurvey: false, isWorking: false, maxRows, bodyColumns: columns, scroll: { offset: 0, bodyRows: maxRows - 1 }, view: {} },
  viewport: { columns, rows: 40, isFullscreen: true },
})

const pane = (bodyColumns = 70, bodyRows = 200) => ({
  plugin: PLUGIN,
  component: 'Pane' as const,
  requestId: PANE,
  props: { title: '中控台', isFocused: true, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows }, view: {} } as any,
})

const hint = { plugin: PLUGIN, component: 'PromptHint' as const, props: { isDraft: false, isWorking: false, hint: 'auto mode on' } }

async function start($: any, on: On, world: World, env: Record<string, string> = { ORCA_TERMINAL_HANDLE: 'term_self' }) {
  mock.env(on, env)
  on('store.get', async (_$, e) => ({ value: world.writes[`plugin:${e.key}`] ? JSON.parse(world.writes[`plugin:${e.key}`]!) : e.key === 'panel-v2' ? world.focus.panelPreferences : undefined }))
  on('store.set', async (_$, e) => {
    world.writes[`plugin:${e.key}`] = JSON.stringify(e.value)
    return { value: undefined }
  })
  const clock = mock.clock(on, { now: 1_000 })
  on('fs.read', async (_$, e) => {
    if (world.files?.[e.path] !== undefined) return { value: world.files[e.path] }
    if (world.files && e.path.includes('/renames/')) throw new Error('ENOENT')
    const config = appearanceConfig.get(world)
    if (config === undefined) throw new Error('沒有外觀設定')
    return { value: typeof config === 'string' ? config : JSON.stringify(config) }
  })
  fakeConsole(on, world)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('ui.toast', async (_$, e) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.focus', { plugin: '*' }, async (_$, e) => {
    world.focused.push((e as any).element ?? (e as any).key)
    return {}
  })
  on('ui.open', async (_$, e) => {
    world.opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.close', async () => ({ value: undefined }))
  on('session.id', async () => ({ value: 'console-session' }))
  on('fs.remove', async (_$, e) => {
    if (world.files) delete world.files[e.path]
    return { value: undefined }
  })
  on('fs.write', async (_$, e) => {
    world.writes[e.path] = e.text
    return { value: undefined }
  })
  // Answers /focus-show as the focus-show mod does, with the saved report; `lost` drops that many as a busy console did, answering nothing.
  on('command.run', async (_$, e) => {
    if (e.command === 'rename') { world.renamed?.push(e.args); return { text: '' } }
    if (world.showFails) throw new Error('no focus-show')
    if (e.command !== 'focus-show') return { text: '' }
    if (world.lost) {
      world.lost -= 1
      world.dropped = [...(world.dropped ?? []), e.args]
      return {}
    }
    world.shown.push(e.args)
    world.sequence.push(`show:${e.args}`)
    const [tag] = e.args.split(' ')
    return { text: world.writes[`${HOME}/show/${encodeURIComponent(tag)}.md`] ?? `[${tag}] 沒有可印的題目` }
  })
  on('ui.render', async ($, e) => {
    if (e.component === 'PromptHint') world.hints.push((e.props as any).tail)
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('prompt.submit', async (_$, e) => {
    world.submits?.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  await clock.settle()
  return clock
}

async function openPane($: any) {
  const b = await $.ui.mount({ ...band(), surface: 'terminal' })
  await b.press({ key: 'pane' })
  await b.unmount()
}

const world = (focus: object): World => ({ focus, sequence: [], calls: [], toasts: [], shown: [], writes: {}, opened: [], hints: [], focused: [] })
const cardTags = async (ui: Mounted) => (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('name:')).map(b => b.key!.slice(5).replace(/@1$/, ''))
const arrowTo = ($: any, tag: string) => $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element: `name:${keyOf(tag)}`, origin: { kind: 'person' } } as any)
const texts = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((x: any) => x.text)
const labels = async (ui: any) => (await ui.findAll({ type: 'Button' })).map((b: any) => `${b.props.hotkey ? `${b.props.hotkey}: ` : ''}${b.props.label}`)
const statusOf = async (ui: Mounted, key?: string) => {
  const text = key ? (await ui.find({ key: `card:${key}` }))?.text : (await ui.findAll({ type: 'Text' })).map(x => x.text).join('')
  return text?.match(/[·✢✳◊⋄⊛⍚➞◦✗!](?: (?:等待授權|session 異常，需手動排程))?/)?.[0]
}

test('專注帶在 36、46、80 格保留身分問題操作，窄版移除佇列熱鍵', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...band(cols), surface: 'terminal' })
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.filter(b => ['0', '8', '9'].includes(b.props.hotkey!)).map(b => b.props.hotkey)).toEqual(['9', '8', '0'])
    expect(buttons.filter(b => /^[1-7]$/.test(b.props.hotkey ?? '')).length).toBe(cols < 80 ? 0 : 4)
    const actionText = (await ui.find({ key: 'keys' }))?.text
    expect(actionText).toContain('看問題 9')
    expect(actionText).toContain('先放後面 8')
    expect(actionText).toContain('開面板 0')
    expect(actionText).not.toContain('\n')
    await ui.press({ key: buttons.find(button => button.props.hotkey === '9')!.key })
    expect(w.shown.at(-1)).toContain('perm')
    await ui.press({ key: buttons.find(button => button.props.hotkey === '0')!.key })
    expect(w.opened.at(-1)).toMatchObject({ id: PANE })
    await ui.press({ key: buttons.find(button => button.props.hotkey === '8')!.key })
    expect(w.calls).toContainEqual(['focus-later'])
    w.focus = pending()
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: 'band-card' }))?.props.borderStyle).toBe('round')
    expect((await texts(ui)).join('')).not.toContain('✨')
    expect((await texts(ui)).join('')).not.toContain('實作中')
    expect((await ui.find({ key: 'question' }))?.text).toBe('Bash rm -rf build')
    expect((await ui.find({ key: 'show' }))?.props).toMatchObject({ label: '看問題 9' })
    expect((await ui.find({ key: 'show' }))?.props.hotkey).toBeUndefined()
    await ui.unmount()
  }
})

test('寬版佇列截短名稱保留編號後綴，放不下以剩餘數量提示', async ($, on) => {
  const queued = Array.from({ length: 7 }, (_, i) => card(`非常長的中文工作線名稱與英文-backend#${i + 1}`))
  const w = world(focusOf('perm', queued.map(s => s.tag), { sessions: [...SESSIONS, ...queued] }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  const buttons = (await ui.findAll({ type: 'Button' })).filter(b => b.key.startsWith('queue:'))
  expect(buttons.length).toBeLessThan(queued.length)
  for (const [i, button] of buttons.entries()) {
    expect(button.props.label.endsWith(`#${i + 1}`)).toBe(true)
    expect(button.props.hotkey).toBeUndefined()
  }
  const hotkeys = (await ui.findAll({ type: 'Button' })).filter(b => /^[1-7]$/.test(b.props.hotkey ?? '')).map(b => b.props.hotkey)
  expect(hotkeys).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  expect((await ui.find({ key: 'queue' }))?.text).toContain(`＋${queued.length - buttons.length}`)
  await ui.unmount()
})

test('帶的長問題只佔一列，低高度依序移除佇列底板框線', async ($, on) => {
  const w = world({ ...pending(), sessions: SESSIONS.map(s => s.tag === 'perm' ? { ...s, question: '這是一題很長的問題，'.repeat(30) } : s) })
  await start($, on, w)
  for (const rows of [8, 5, 3]) {
    const ui = await $.ui.mount({ ...band(36, rows), surface: 'terminal' })
    const question = await ui.find({ key: 'question' })
    expect(question?.text.endsWith('…')).toBe(true)
    expect((await ui.find({ type: 'Text', text: '這是一題' }))?.props.wrap).toBe('truncate-end')
    expect(await ui.find({ key: 'keys' })).toBeDefined()
    expect(!!await ui.find({ key: 'queue' })).toBe(rows === 8)
    expect((await ui.find({ key: 'band-card' }))?.props.borderStyle).toBe(rows === 3 ? undefined : 'round')
    await ui.unmount()
  }
})

test('寬版低高度隱藏佇列仍可按數字選取', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(80, 7), surface: 'terminal' })
  expect(await ui.find({ key: 'queue' })).toBeUndefined()
  expect((await ui.find({ key: 'queue-hidden:1' }))?.props.hotkey).toBe('2')
  await ui.press({ key: 'queue-hidden:1' })
  expect(w.calls).toContainEqual(['focus-pick', keyOf('logging')])
  await ui.unmount()
})

test('首要待回答每 900 毫秒換形，其他固定且沒有可見動畫就停止', async ($, on) => {
  const cards = [card('首要'), card('其他')]
  const w = world(focusOf('首要', ['其他'], { sessions: cards }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations++; return next(e) })
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  expect(await statusOf(ui, cards[0]!.key)).toBe('◊')
  expect(await statusOf(ui, cards[1]!.key)).toBe('◊')
  const polls = w.calls.length
  const initial = invalidations
  await clock.advance(900)
  expect(await statusOf(ui, cards[0]!.key)).toBe('⋄')
  expect(await statusOf(ui, cards[1]!.key)).toBe('◊')
  await clock.advance(900)
  expect(await statusOf(ui, cards[0]!.key)).toBe('◊')
  expect(w.calls.length).toBe(polls)
  expect(invalidations).toBe(initial + 2)
  await ui.press({ key: 'tab:idle' })
  const stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  await ui.press({ key: 'tab:pending' })
  expect(await statusOf(ui, cards[0]!.key)).toBe('◊')
  await ui.unmount()
})

test('待回答換形與待授權呼吸分開，工作與警示靜止且所有圖標一格', async () => {
  for (let tick = 0; tick < 24; tick++) {
    for (const status of ['執行中', '工作中', '等待回應', '等待授權', '卡住', 'session 異常，需手動排程'] as const) {
      const icon = statusIcon(status, tick, { primary: true })
      expect(cardWidth(icon.glyph)).toBe(1)
      if (status === '等待回應') {
        expect(icon.glyph).toBe(tick % 12 < 6 ? '◊' : '⋄')
        expect(icon.color).toBe(BOARD_THEME.waiting)
      } else if (status === '等待授權') {
        expect(icon.glyph).toBe('⊛')
        expect(icon.color).toBe(tick % 12 < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3)
        expect(icon.labelColor).toBe(BOARD_THEME.blocked)
      } else expect(icon.glyph).toBe(status === '執行中' || status === '工作中' ? '✳' : '!')
      expect(statusIcon(status, tick, { primary: false })).toEqual(status === '等待授權' ? icon : statusIcon(status, 0, { animated: false }))
      expect(statusIcon(status, tick, { primary: true, animated: false })).toEqual(statusIcon(status, 0, { animated: false }))
    }
  }
  expect(statusIcon('未知' as Parameters<typeof statusIcon>[0], 0, {}).glyph).toBe('?')
})

test('band keys: 1–5 switch to that question and 8 (延後處理) sends it behind the queue, neither prints; 9 (顯示問題) and the nickname print the one on screen, 0 opens the pane with the keyboard', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  await ui.press({ key: 'queue:2' })
  expect(w.calls.at(-1)).toEqual(['focus-pick', keyOf('PROJ-6668')])
  await ui.press({ key: 'later' })
  expect(w.calls.at(-1)).toEqual(['focus-later'])
  expect(w.shown).toEqual([])
  await ui.press({ key: 'queue:3' })
  expect((await ui.find({ key: 'show-tag' }))?.props.label).toBe('PROJ-6668')
  expect((await ui.find({ key: 'show' }))?.props).toMatchObject({ label: '看問題 9' })
  await ui.press({ key: 'show' })
  await ui.press({ key: 'show-tag' })
  expect(w.shown).toEqual(Array(2).fill('PROJ-6668'))
  expect(w.writes[`${HOME}/show/PROJ-6668.md`]).toBe(SESSIONS.find(s => s.tag === 'PROJ-6668')!.report)
  await ui.press({ key: 'pane' })
  expect(w.opened.at(-1)).toMatchObject({ id: PANE, focus: true })
  await ui.unmount()
})

test('新問題保留目前問題，以新到數量提示且只通知一次', async ($, on) => {
  const w = world(focusOf('perm', ['focusui']))
  const clock = await start($, on, w)
  expect(w.toasts).toEqual([])
  w.focus = { ...focusOf('perm', ['focusui', 'logging']), stats: STATS.replace('等待回應 3', '等待回應 4') }
  w.focus.queue[1].isNew = true
  await clock.advance(POLL_MS)
  expect(w.toasts).toEqual(['logging 進排隊：照建議在真實中控台驗過了嗎？'])
  expect(w.shown).toEqual([])
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect((await ui.find({ key: 'show-tag' }))?.props.label).toBe('perm')
  expect((await ui.find({ key: 'queue:1' }))?.props.label).toBe('logging')
  expect((await texts(ui)).join('')).toContain('新 1')
  await ui.unmount()
  await clock.advance(POLL_MS)
  expect(w.toasts).toHaveLength(1)
})

test('輪詢換題、1–5 切題、8 延後都不送 /focus-show', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  w.focus = focusOf('focusui', ['perm', 'logging', 'PROJ-6668', 'upgrade#2'])
  await clock.advance(POLL_MS)
  w.focus = focusOf('logging', ['perm', 'focusui', 'PROJ-6668', 'upgrade#2'])
  await clock.advance(POLL_MS)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  await ui.press({ key: 'queue:2' })
  await ui.press({ key: 'later' })
  await clock.advance(POLL_MS)
  expect(w.calls.filter(c => c[0] === 'focus-pick' || c[0] === 'focus-later')).toHaveLength(2)
  expect(w.shown).toEqual([])
  expect(w.dropped).toBeUndefined()
  expect(Object.keys(w.writes).filter(k => k.startsWith(`${HOME}/show/`))).toEqual([])
  await ui.unmount()
})

test('按 9 送出的指令參數只有代號', async ($, on) => {
  const w = world(focusOf('perm', ['focusui']))
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  await ui.press({ key: 'show' })
  await ui.press({ key: 'show-tag' })
  expect(w.shown).toEqual(['perm', 'perm'])
  expect(Object.keys(w.writes).filter(k => k.startsWith(`${HOME}/show/`))).toEqual([`${HOME}/show/perm.md`])
  expect(w.writes[`${HOME}/show/perm.md`]).toBe(SESSIONS.find(s => s.tag === 'perm')!.report)
  expect(w.calls.some(c => c[0] === 'focus-shown')).toBe(false)
  await ui.unmount()
})

test('按 9 而沒印出：跳一次『<代號> 的題目沒印出，按 9 重印』，不自動重送', async ($, on) => {
  const w = { ...world(focusOf('perm', ['focusui'])), lost: 1 }
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  await ui.press({ key: 'show' })
  expect(w.dropped).toEqual(['perm'])
  expect(w.toasts).toEqual(['perm 的題目沒印出，按 9 重印'])
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(w.dropped).toEqual(['perm'])
  expect(w.shown).toEqual([])
  expect(w.toasts).toEqual(['perm 的題目沒印出，按 9 重印'])
  await ui.press({ key: 'show' })
  expect(w.shown).toEqual(['perm'])
  expect(w.toasts).toHaveLength(1)
  await ui.unmount()
})

test('按 9 時 task home 未設定：跳一次提示，不送指令', async ($, on) => {
  const w = world(focusOf('perm', ['focusui']))
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  w.focus = { ...w.focus, home: '' }
  await clock.advance(POLL_MS)
  await ui.press({ key: 'show' })
  expect(w.toasts).toEqual(['perm 的題目沒印出，按 9 重印'])
  expect(w.shown).toEqual([])
  expect(w.dropped).toBeUndefined()
  await ui.unmount()
})

test('按 9 時 session 已消失而 task home 仍有效：同樣只跳一次提示，不送指令', async ($, on) => {
  const w = { ...world(pending()), vanishesOnPick: 'logging' }
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  await ui.press({ key: `name:${keyOf('logging')}` })
  w.toasts.length = 0
  await ui.press({ key: `show:${keyOf('logging')}` })
  expect(w.focus.sessions.some((s: Card) => s.tag === 'logging')).toBe(false)
  expect(w.focus.home).toBeTruthy()
  expect(w.toasts).toEqual(['logging 的題目沒印出，按 9 重印'])
  expect(w.shown).toEqual([])
  expect(w.dropped).toBeUndefined()
  await ui.unmount()
})

test('按 9 而 focus-show 沒裝：只跳一次安裝提示，不重送', async ($, on) => {
  const w = { ...world(focusOf('perm', [])), showFails: true }
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  await ui.press({ key: 'show' })
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(w.toasts).toEqual(['印不出題目：需要另外安裝 focus-show'])
  await ui.unmount()
})

test('面板卡片的查看問題對不在橫條上的待回覆題：先切題再印', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  await ui.press({ key: `name:${keyOf('logging')}` })
  w.sequence.length = 0
  await ui.press({ key: `show:${keyOf('logging')}` })
  expect(w.focus.current).toBe(keyOf('logging'))
  expect(w.sequence.filter(item => item.startsWith('process:focus-pick') || item.startsWith('show:'))).toEqual([`process:focus-pick ${keyOf('logging')}`, 'show:logging'])
  expect(w.shown).toEqual(['logging'])
  await ui.unmount()
})

test('the console\'s prompt hint ends with 「執行中 N  回覆完畢 M」 after auto mode on: archived not counted, zeros written, kept fresh by the poll', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  for (const surface of ['terminal', 'desktop'] as const) {
    const h = await $.ui.mount({ ...hint, surface })
    expect(w.hints.at(-1)).toBe('執行中 1  回覆完畢 1')
    await h.unmount()
  }
  w.focus = { ...pending(), sessions: SESSIONS.map(s => (s.tag === 'logging' ? { ...s, status: '執行中', pending: false } : s)) }
  await clock.advance(POLL_MS)
  const h = await $.ui.mount({ ...hint, surface: 'terminal' })
  expect(w.hints.at(-1)).toBe('執行中 2  回覆完畢 1')
  await h.unmount()
  w.focus = nothing()
  await clock.advance(POLL_MS)
  const zero = await $.ui.mount({ ...hint, surface: 'terminal' })
  expect(w.hints.at(-1)).toBe('執行中 0  回覆完畢 0')
  await zero.unmount()
})

test('pane tabs: 待回覆 q, 全部 w, 封存 e, 閒置 r with counts; the open tab is lit, the rest dim; each filters as the design says', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  const tabs = await Promise.all(['tab:pending', 'tab:all', 'tab:hidden', 'tab:idle'].map(key => ui.find({ key })))
  expect(tabs.map((t: any) => t?.props)).toMatchObject([
    { hotkey: 'q', label: '待回覆 5', dimColor: false },
    { hotkey: 'w', label: '全部 6', dimColor: true },
    { hotkey: 'e', label: '封存 1', dimColor: true },
    { hotkey: 'r', label: '閒置 1', dimColor: true },
  ])
  expect(await cardTags(ui)).toEqual(['perm', 'focusui', 'logging', 'PROJ-6668', 'upgrade#2'])
  expect((await texts(ui)).some((t: string) => t.startsWith('──'))).toBe(false)
  await ui.press({ key: 'tab:all' })
  expect((await ui.find({ key: 'tab:all' }))?.props.dimColor).toBe(false)
  expect((await ui.find({ key: 'tab:pending' }))?.props.dimColor).toBe(true)
  expect(await cardTags(ui)).toEqual(['focusui', 'logging', 'tune', 'PROJ-6668', 'upgrade#2', 'perm'])
  await ui.press({ key: 'tab:hidden' })
  expect((await ui.find({ key: `card:${keyOf('PROJ-6650')}` }))?.text).toContain('PROJ-6650')
  await ui.press({ key: 'tab:idle' })
  expect(await cardTags(ui)).toEqual(['chart'])
  await ui.unmount()
})

test('pane groups by repo outside 待回覆: `── <repo> ── 共 N 個` counts every session of that repo, a blank line only between repos', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(60), surface: 'terminal' })
  await ui.press({ key: 'tab:all' })
  const rules = (await texts(ui)).filter((t: string) => t.startsWith('──'))
  expect(rules.map((t: string) => [t.split(' ')[1], t.split(' ').slice(-3).join(' ')])).toEqual([
    ['agent-skills', '共 2 個'],
    ['proj-agents-configuration', '共 1 個'],
    ['proj-v2-frontend', '共 3 個'],
    ['hours-dashboard', '共 2 個'],
  ])
  expect((await ui.find({ key: 'repo:agent-skills' }))?.props.marginTop).toBe(0)
  expect((await ui.find({ key: 'repo:proj-v2-frontend' }))?.props.marginTop).toBe(1)
  await ui.unmount()
})




test('the pane follows the band while it is open: a switch, a defer or a new question on the band reorders 待回覆 at once', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  const b = await $.ui.mount({ ...band(), surface: 'terminal' })
  await b.press({ key: 'queue:1' })
  expect(await cardTags(ui)).toEqual(['logging', 'perm', 'focusui', 'PROJ-6668', 'upgrade#2'])
  await b.press({ key: 'later' })
  expect(await cardTags(ui)).toEqual(['perm', 'focusui', 'PROJ-6668', 'upgrade#2', 'logging'])
  w.focus = focusOf('upgrade#2', ['perm', 'focusui'])
  await clock.advance(POLL_MS)
  expect(await cardTags(ui)).toEqual(['upgrade#2', 'perm', 'focusui'])
  const nums = (await ui.findAll({ type: 'Button' })).filter((x: any) => x.key.startsWith('num:'))
  expect(nums.map((x: any) => x.props.hotkey)).toEqual(['1', '2'])
  await b.unmount()
  await ui.unmount()
})



test('「狀態」 typed with mods goes on to the conversation as typed and opens nothing; the pane opens only from 0', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  for (const text of ['狀態', '  狀態 ', '待回覆']) {
    const res = await $.prompt.submit({ text, wait: false, origin: { kind: 'user' } } as any)
    expect(res.drop).toBeUndefined()
    expect(res.text).toBe(text)
  }
  expect(w.opened).toEqual([])
  await openPane($)
  expect(w.opened.at(-1)).toMatchObject({ id: PANE, focus: true })
})

test('「狀態」 without mods goes on to the conversation untouched', async ($, on) => {
  const w = world({ active: false })
  await start($, on, w)
  const res = await $.prompt.submit({ text: '狀態', wait: false, origin: { kind: 'user' } } as any)
  expect(res.drop).toBeUndefined()
  expect(w.opened).toEqual([])
})


test('outside Orca, or in a session that is not the console, nothing is drawn', async ($, on) => {
  const w = world({ active: false })
  await start($, on, w, {})
  expect(w.calls).toEqual([])
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect(await ui.find({ key: 'pane' })).toBeUndefined()
  await ui.unmount()
  const h = await $.ui.mount({ ...hint, surface: 'terminal' })
  expect(w.hints.at(-1)).toBeUndefined()
  await h.unmount()
})

const EMPTY = '目前沒有符合條件的 session'
const nothing = () => ({ active: true, home: HOME, current: null, waiting: { tag: 'perm', seconds: 3 }, queue: [], stats: STATS, sessions: [] })
const cells = (t: string) => [...t].reduce((n, c) => n + (c.codePointAt(0)! > 0x2e80 ? 2 : 1), 0)

test('empty pane: every tab says 目前沒有符合條件的 session, never a bare 目前沒有', async ($, on) => {
  const w = world(nothing())
  await start($, on, w)
  await openPane($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...pane(), surface })
    for (const key of ['tab:pending', 'tab:all', 'tab:hidden', 'tab:idle']) {
      await ui.press({ key })
      expect(await cardTags(ui)).toEqual([])
      const words = (await texts(ui)).map((t: string) => t.trim())
      expect(words).toContain(EMPTY)
      expect(words).not.toContain('目前沒有')
    }
    await ui.unmount()
  }
})

test('empty pane: a round frame as wide as the pane, a blank line above and below grey text, 5 rows tall', async ($, on) => {
  const w = world(nothing())
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 144]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    const box = await ui.find({ key: 'empty' })
    expect(box?.props).toMatchObject({ borderStyle: 'round', width: cols, paddingY: 1 })
    const text = await ui.find({ type: 'Text', text: EMPTY })
    expect(cells(text!.text)).toBeLessThanOrEqual(cols - 2)
    expect(2 + 2 * box!.props.paddingY + 1).toBe(5)
    await ui.unmount()
  }
})

test('empty pane: the text sits in the middle of the frame at 80 and 144 columns, the two sides at most one column apart', async ($, on) => {
  const w = world(nothing())
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 144]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    const line = (await ui.find({ type: 'Text', text: EMPTY }))!.text
    const left = line.length - line.trimStart().length
    const right = cols - 2 - cells(line)
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1)
    await ui.unmount()
  }
})


// A selected 工作線 card's expanded details, one keyed row each.
// The rows' text without the marker, trunk and glyph columns they start with.
const detailLines = async (ui: Mounted, key: string) => (await ui.findAll({ type: 'Box' })).filter(box => box.key?.startsWith(`detail:${key}:`)).map(box => box.text.replace(/^[ │]+/, ''))
const cardWidth = (t: string) => [...t].reduce((n, c) => n + ('▌◇◆○◌★…↪✓·✢✳✶!?∘◜◝◞◟⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⌖›+~'.includes(c) ? 1 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/u.test(c) ? 2 : 1), 0)

test('band 8 with text in the prompt: the text goes on as typed and nothing is deferred', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  for (const text of ['8', '8 號那題先 commit']) {
    const res = await $.prompt.submit({ text, wait: false, origin: { kind: 'user' } } as any)
    expect(res.text).toBe(text)
  }
  expect(w.calls.filter(c => c[0] === 'focus-later')).toEqual([])
  await ui.unmount()
})

test('band: 8 only ever defers; nothing goes into the prompt box', async ($, on) => {
  const w = world(pending())
  const fills: unknown[] = []
  on('prompt.fill', async (_$, e) => {
    fills.push(e)
    return { isFilled: true, text: '', cursor: 0 } as any
  })
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect(await ui.find({ key: 'prefill' })).toBeUndefined()
  expect((await ui.findAll({ type: 'Button' })).filter((b: any) => b.props.hotkey === '8').map((b: any) => b.key)).toEqual(['hotkey:later'])
  await ui.press({ key: 'later' })
  expect(fills).toEqual([])
  expect(w.calls.at(-1)).toEqual(['focus-later'])
  await ui.unmount()
})


const queued = (n: number) => Array.from({ length: n }, (_, i) => card(`q${i}`))
const chosenTag = async (ui: Mounted) => (await ui.findAll({ type: 'Box' })).find(box => box.key?.startsWith('card:') && (box.props.backgroundColor === BOARD_THEME.SEL || box.props.borderStyle === 'double'))?.key?.slice(5).replace(/@1$/, '')
// No terminal layout geometry in the kit: use the renderer's viewport predicate and mounted row heights.
const drawnTags = async (ui: Mounted) => {
  const boxes = await ui.findAll({ type: 'Box' })
  const container = boxes.find(b => b.key === 'cards')
  let row = 0
  const tags: string[] = []
  for (const box of boxes) {
    if (box.key?.startsWith('repo:')) row += 1 + (box.props.marginTop ?? 0)
    if (!box.key?.startsWith('card:')) continue
    const key = box.key.slice(5)
    if (container?.props.height === undefined || inViewport(row, container.props.height)) tags.push(key.replace(/@1$/, ''))
    const detail = boxes.find(b => b.key === `detail:${key}`)
    row += 1 + (boxes.some(b => b.key === `question:${key}`) ? 1 : 0)
    if (detail && detail.props.height === undefined) {
      const detailLines = (await ui.findAll({ type: 'Text' })).filter(node => node.key?.startsWith('detail-text:')).length
      row += detailLines + 1 + ((await ui.find({ key: `unarchive:${key}` })) ? 1 : 0)
    }
  }
  return tags
}
// ↑↓ as the engine moves them: one Button back or forth from the place it keeps. The pin the pane asks from a clock
// callback, a frame after a tab switch or a move, does not land in the kit, so it is stood in for here; the terminal
// tests cover the pin itself.
function arrows($: any, ui: any, w: World) {
  return async (dir: 1 | -1) => {
    const keys = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key) as string[]
    const pinned = `name:${keyOf(await chosenTag(ui))}`
    await $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element: pinned, origin: { kind: 'plugin', name: PLUGIN } } as any)
    const n = keys.length
    await $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element: keys[(keys.indexOf(pinned) + dir + n) % n], origin: { kind: 'person' } } as any)
  }
}

test('寬版第六與第七佇列都有數字鍵並選取正確項目', async ($, on) => {
  const many = queued(7)
  const w = world({ ...focusOf('perm', many.map(c => c.tag)), sessions: [...SESSIONS, ...many] })
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  for (const i of [5, 6]) {
    const button = (await ui.findAll({ type: 'Button' })).find(b => b.props.hotkey === String(i + 1))!
    expect(button).toBeDefined()
    const target = w.focus.queue[i].key
    await ui.press({ key: button.key })
    expect(w.calls).toContainEqual(['focus-pick', target])
  }
  await ui.unmount()
})



test('↑↓ in the pane move the chosen frame one card on every tab, and stop on the first and last card', async ($, on) => {
  const extra = [card('arch2', { archived: true, pending: false, status: '回覆完畢' }), card('idle2', { status: '閒置', pending: false })]
  const w = world({ ...pending(), sessions: [...SESSIONS, ...extra] })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  const arrow = arrows($, ui, w)
  for (const key of ['tab:pending', 'tab:all', 'tab:hidden', 'tab:idle']) {
    await ui.press({ key })
    const tags = (await drawnTags(ui)) as string[]
    expect(tags.length).toBeGreaterThan(1)
    expect(await chosenTag(ui)).toBe(tags[0])
    await arrow(-1)
    expect(await chosenTag(ui)).toBe(tags[0])
    for (const t of tags.slice(1)) {
      await arrow(1)
      expect(await chosenTag(ui)).toBe(t)
      expect(w.focused.at(-1)).toBe(`name:${keyOf(t)}`)
    }
    await arrow(1)
    expect(await chosenTag(ui)).toBe(tags.at(-1))
    for (const t of tags.slice(0, -1).reverse()) {
      await arrow(-1)
      expect(await chosenTag(ui)).toBe(t)
    }
    await arrow(-1)
    expect(await chosenTag(ui)).toBe(tags[0])
  }
  expect(w.calls.filter(c => c[0] === 'focus-pick')).toEqual([])
  await ui.unmount()
})

test('tabs switch with q/w/e/r (no ←→: the engine binds no left or right in a pane): 待回覆 chooses the question on screen, the others their first card, and ↓ then moves from there', async ($, on) => {
  const w = world({ ...pending(), sessions: [...SESSIONS, card('idle2', { status: '閒置', pending: false })] })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  const arrow = arrows($, ui, w)
  await arrow(1)
  await arrow(1)
  expect(await chosenTag(ui)).toBe('logging')
  await ui.press({ key: 'tab:all' })
  expect(await chosenTag(ui)).toBe('focusui')
  await arrow(1)
  expect(await chosenTag(ui)).toBe('logging')
  await ui.press({ key: 'tab:idle' })
  expect(await chosenTag(ui)).toBe('chart')
  await arrow(1)
  expect(await chosenTag(ui)).toBe('idle2')
  await ui.press({ key: 'tab:pending' })
  expect(await chosenTag(ui)).toBe('perm')
  await arrow(1)
  expect(await chosenTag(ui)).toBe('focusui')
  expect(w.calls.filter(c => c[0] === 'focus-pick')).toEqual([])
  expect((await ui.findAll({ type: 'Button' })).filter((b: any) => b.key.startsWith('tab:')).map((b: any) => b.props.hotkey)).toEqual(['q', 'w', 'e', 'r'])
  await ui.unmount()
})







// 待辦 tree data as the task view sends it: tone is each tree's most urgent unfinished status.
const node = (id: string, status: string, extra: object = {}) => ({ id, title: id, status, tone: status, stars: 0, progress: null, at: null, blockers: [], children: [], ...extra })
const todos = () => [
  node('fork panel v2', 'queued', { tone: 'waiting', progress: { done: 2, total: 3 }, at: 5820000, children: [node('密集卡', 'done'), node('動畫字彙', 'done'), node('Ghostty 實機檢查', 'waiting')] }),
  node('task-state M1', 'queued', { tone: 'doing', progress: { done: 1, total: 3 }, at: 5820000, children: [node('store 交易', 'done', { stars: 1 }), node('完成傳播', 'doing'), node('整合檢查', 'queued', { blockers: ['完成傳播'] })] }),
  node('M2 在途與交接', 'queued', { progress: { done: 0, total: 5 }, children: ['單次交接 claim', 'durable runner', '交接回寫', 'Herdr 收線', '回歸測試'].map(id => node(id, 'queued')) }),
  node('M0 格式與驗證器', 'done', { tone: 'done', progress: { done: 2, total: 2 }, children: [node('schema', 'done'), node('validator', 'done')] }),
]

const taskBoard = () => ({
  name: '結帳任務',
  pending: ['選擇提示方式', '確認欄位', '核對結果', '第四題不顯示'],
  workers: 4,
  unacked: 2,
  orphanReports: ['lines/extra/report.md'],
  current: '總指揮',
  now: 6000000,
  freshness: { stale: false, observedAgoMs: 0, boardAgoMs: 7200000 },
  notice: '只看本任務',
  problems: ['表格欄位錯誤'],
  sections: [
    ['waiting', '◆', '等你'], ['blocked', '!', '卡住'], ['busy', '●', '工作中'],
    ['idle', '○', '閒置'], ['offline', '◌', '未連'], ['done', '✓', '完成／已交接'],
  ].map(([key, symbol, label]) => ({ key, symbol, label, cards: [{ key: `line:${key}`, name: `${label}工作線`, line: key, detail: '下一步確認需求', star: 1, at: 5940000 }] })),
})




const commander = (extra: object = {}) => ({
  pin: false, pingUntil: '15:01', pingBlocked: null, handoffBlocked: null, sayBlocked: null, recommend: null, handoff: null, lastAction: null, ...extra,
})

test('總指揮列的按鈕沒有 Pin／Ping，圖例也沒有它們的說明', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander(), panelPreferences: legendOn }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.findAll({ type: 'Button' })).filter(node => node.key.startsWith('commander:')).map(node => node.key)).toEqual(['commander:handoff', 'commander:say-status', 'commander:say-continue', 'commander:say-align', 'commander:say-tidy'])
  expect((await ui.find({ key: 'commander:handoff' }))?.props.label).toBe('寫交接文件')
  await hotkey(ui, 'l')
  const screen = (await texts(ui)).join('\n')
  expect(screen).not.toContain('Pin')
  expect(screen).not.toContain('Ping')
  await hotkey(ui, 'l')
  await ui.press({ key: 'commander:handoff' })
  expect(w.calls.filter(args => args[0]?.startsWith('commander-')).map(args => args[0])).toEqual(['commander-handoff'])
  delete w.focus.commander
  await ui.unmount()
})

test('總指揮列有狀況與繼續，照推薦只在有建議時出現，三顆都走總指揮指令', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander() }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const keys = async () => (await ui.findAll({ type: 'Button' })).filter(node => node.key.startsWith('commander:')).map(node => node.key)
  expect(await keys()).toEqual(['commander:handoff', 'commander:say-status', 'commander:say-continue', 'commander:say-align', 'commander:say-tidy'])
  expect((await ui.find({ key: 'commander:say-status' }))!.props.label).toBe('狀況')
  expect((await ui.find({ key: 'commander:say-continue' }))!.props.label).toBe('繼續')
  await ui.press({ key: 'commander:say-status' })
  await ui.press({ key: 'commander:say-continue' })
  expect(w.calls.filter(args => args[0] === 'commander-say')).toEqual([['commander-say', '--text', 'status'], ['commander-say', '--text', 'continue']])
  expect(w.calls.some(args => args[0] === 'commander-recommend')).toBe(false)
  w.focus.commander = commander({ recommend: { id: 'q-deploy', answer: '現在部署' } })
  await clock.advance(POLL_MS)
  expect(await keys()).toEqual(['commander:handoff', 'commander:say-status', 'commander:say-continue', 'commander:recommend', 'commander:say-align', 'commander:say-tidy'])
  expect((await ui.find({ key: 'commander:recommend' }))!.props.label).toBe('照推薦')
  await ui.press({ key: 'commander:recommend' })
  expect(w.calls.filter(args => args[0] === 'commander-recommend')).toEqual([['commander-recommend', '--id', 'q-deploy']])
  expect((await ui.find({ key: 'commander-status' }))!.text).toContain('已照推薦回答')
  w.focus.commander = commander({ sayBlocked: '這輪結束後可操作', handoffBlocked: '這輪結束後可操作', recommend: { id: 'q-deploy', answer: '現在部署' } })
  await clock.advance(POLL_MS)
  expect(await keys()).toEqual(['commander:recommend'])
  await ui.unmount()
})

test('離座／回座：任務面板的鍵列顯示目前狀態，一顆切換全部任務；回座時也對總指揮說「回座」', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander() }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const keyRow = async () => (await ui.find({ key: 'task-keys-1' }))!.text
  expect(await keyRow()).toBe('d 密集 · l 圖例 · 離座')
  await ui.press({ key: 'presence' })
  expect(w.calls.filter(args => args[0] === 'owner')).toEqual([['owner', 'away', '--json']])
  expect(w.calls.some(args => args[0] === 'commander-say')).toBe(false)
  expect(await keyRow()).toMatch(/^d 密集 · l 圖例 · 離座中（自 \d\d:\d\d） 回座$/)
  await clock.advance(POLL_MS)
  expect(await keyRow()).toMatch(/回座$/)
  await ui.press({ key: 'presence' })
  expect(w.calls.filter(args => args[0] === 'owner' || args[0] === 'commander-say')).toEqual([['owner', 'away', '--json'], ['owner', 'back', '--json'], ['commander-say', '--text', 'back']])
  expect(await keyRow()).toBe('d 密集 · l 圖例 · 離座')
  expect((await ui.find({ key: 'commander-status' }))!.text).toContain('已送出「回座」')
  await ui.unmount()
})

test('離座／回座：session 分頁的控制列也有按鈕；總指揮還在這輪時回座只切開關、提示之後按狀況', async ($, on) => {
  const w = world(focusOf('perm', [], { commander: commander({ sayBlocked: '這輪結束後可操作' }), presence: { away: true, since: '2026-11-29T01:00:00.000Z', noHandoff: false } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.find({ key: 'presence' }))!.props.label).toBe('回座')
  expect((await ui.find({ key: 'panel-controls' }))!.text).toMatch(/離座中（自 \d\d:\d\d）\s*回座/)
  await ui.press({ key: 'presence' })
  expect(w.calls.filter(args => args[0] === 'owner' || args[0] === 'commander-say')).toEqual([['owner', 'back', '--json']])
  expect(w.toasts.at(-1)).toContain('之後按「狀況」')
  expect((await ui.find({ key: 'presence' }))!.props.label).toBe('離座')
  await ui.unmount()
})

test('總指揮列沒有「開下一任」：寬版只有寫交接文件、狀況、繼續；額度接力自動開的下一任仍寫在狀態列', async ($, on) => {
  const at = Date.now()
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander({ nextBlocked: '下一任開啟中', next: { state: 'opening', at, handoff: '/notes/handoff-rolling.md', auto: 'limit' }, lastAction: { kind: 'next', at, ok: true, reason: null, auto: 'limit' } }) }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(120), surface: 'terminal' })
  expect(await ui.find({ key: 'commander:next' })).toBeFalsy()
  expect((await ui.find({ key: 'commander-buttons' }))!.text).not.toContain('開下一任')
  expect(await ui.find({ key: 'commander:handoff' })).toBeTruthy()
  expect(await ui.find({ key: 'commander:say-status' })).toBeTruthy()
  const status = async () => (await ui.find({ key: 'commander-status' }))!.text
  expect(await status()).toContain('下一任開啟中（讀 handoff-rolling.md）')
  w.focus.commander = commander({ next: { state: 'opened', at, pane: 'w1:p9', name: '任務｜總指揮 v9', auto: 'limit' }, lastAction: { kind: 'next', at, ok: true, reason: null, auto: 'limit' } })
  await clock.advance(POLL_MS)
  expect(await status()).toContain('✓ 額度重置後自動開下一任 任務｜總指揮 v9（w1:p9）')
  w.focus.commander = commander({ next: { state: 'failed', at, reason: '開新分頁：no-pane', auto: 'limit' }, lastAction: { kind: 'next', at, ok: true, reason: null, auto: 'limit' } })
  await clock.advance(POLL_MS)
  expect(await status()).toContain('! 開下一任失敗：開新分頁：no-pane')
  expect(await ui.find({ key: 'commander:next' })).toBeFalsy()
  await ui.unmount()
  const narrow = await $.ui.mount({ ...pane(36), surface: 'terminal' })
  const cutStatus = async () => (await narrow.find({ key: 'commander-status' }))!.text
  // A cut failure reason is also shown whole, once, as a toast.
  await clock.advance(POLL_MS)
  expect(w.toasts.filter(text => text.includes('開下一任失敗'))).toEqual(['開下一任失敗：開新分頁：no-pane'])
  // A handoff written earlier keeps its path in the payload; another action's cut status must not end in that file's name.
  w.focus.commander = commander({ handoff: { state: 'confirmed', path: '/notes/handoff-v1.md', sentAt: at }, next: { state: 'opened', at, pane: 'w1:p9', name: '任務｜總指揮 v9', auto: 'limit' }, lastAction: { kind: 'next', at, ok: true, reason: null, auto: 'limit' } })
  await clock.advance(POLL_MS)
  expect(await cutStatus()).toMatch(/^✓ 額度重置後.*…$/)
  await narrow.unmount()
})

test('5 小時額度緊時控制列多一行提示，沒有就不顯示', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander(), quota: '5 小時額度已用 91%：暫停開新 worker' }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(await rowText(ui, 'task-keys-1')).toContain('5 小時額度已用 91%：暫停開新 worker')
  delete (w.focus as { quota?: string }).quota
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-keys-1')).not.toContain('5 小時額度')
  await ui.unmount()
})

test('總指揮四顆按鈕在 36、46、80 欄不超寬，照推薦出現時其他按鈕不移位', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander() }))
  const clock = await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    w.focus.commander = commander()
    await clock.advance(POLL_MS)
    const before = await ui.find({ key: 'commander-buttons' })
    const widths = async () => Promise.all(['handoff', 'say-status', 'say-continue'].map(async key => (await ui.find({ key: `commander-box:${key}` }))!.props.width))
    const first = await widths()
    expect(cardWidth(before!.text)).toBeLessThanOrEqual(cols)
    w.focus.commander = commander({ recommend: { id: 'q', answer: '甲' } })
    await clock.advance(POLL_MS)
    expect(await widths()).toEqual(first)
    expect((await ui.find({ key: 'commander-buttons' }))!.props.width).toBe(before!.props.width)
    expect(cardWidth((await ui.find({ key: 'commander-buttons' }))!.text)).toBeLessThanOrEqual(cols)
    expect((await ui.find({ key: 'commander:recommend' }))).toBeDefined()
    for (const node of await ui.findAll({ type: 'Text' })) expect(cardWidth(node.text)).toBeLessThanOrEqual(cols)
    await ui.unmount()
  }
})

test('任務面板的總指揮列下面多一列「整理文件」「清舊線」，按下對總指揮說那句話，總指揮還在這輪時不能按', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander() }))
  const clock = await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80, 120]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    w.focus.commander = commander()
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: 'commander:say-align' }))!.props.label).toBe('整理文件')
    expect((await ui.find({ key: 'commander:say-tidy' }))!.props.label).toBe('清舊線')
    const upkeep = (await ui.find({ key: 'commander-upkeep' }))!
    expect(upkeep.text.replace(/[▐▌ ]/g, '')).toBe('整理文件清舊線')
    expect(cardWidth(upkeep.text)).toBeLessThanOrEqual(cols)
    expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe(cols >= 80 ? 2 : 3)
    expect((await ui.find({ key: 'commander-buttons' }))!.text).not.toContain('整理文件')
    for (const node of await ui.findAll({ type: 'Text' })) expect(cardWidth(node.text)).toBeLessThanOrEqual(cols)
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await ui.press({ key: 'commander:say-align' })
  expect((await ui.find({ key: 'commander-status' }))!.text).toContain('已送出「整理文件」')
  await ui.press({ key: 'commander:say-tidy' })
  expect((await ui.find({ key: 'commander-status' }))!.text).toContain('已送出「清舊線」')
  expect(w.calls.filter(args => args[0] === 'commander-say')).toEqual([['commander-say', '--text', 'align'], ['commander-say', '--text', 'tidy']])
  w.focus.commander = commander({ sayBlocked: '這輪結束後可操作' })
  await clock.advance(POLL_MS)
  expect(await ui.find({ key: 'commander:say-align' })).toBeUndefined()
  expect(await ui.find({ key: 'commander:say-tidy' })).toBeUndefined()
  expect((await ui.find({ key: 'commander-upkeep' }))!.text.replace(/[▐▌ ]/g, '')).toBe('整理文件清舊線')
  await ui.unmount()
})

test('worker 有任務看板也沒有總指揮按鈕', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard() }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect((await ui.findAll({ type: 'Button' })).filter(node => node.key.startsWith('commander:'))).toEqual([])
  await ui.unmount()
})

test('總指揮實心按鈕在 36、46、80 格同寬占位，窄版移除半格且無快捷鍵', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander({ handoffBlocked: '這輪結束後可操作' }) }))
  const clock = await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    expect(await ui.find({ key: 'commander:handoff' })).toBeUndefined()
    const handoff = await ui.find({ key: 'commander-box:handoff' })
    expect(handoff?.props.width).toBe(cols < 46 ? 10 : 12)
    expect(handoff?.text).toBe(cols < 46 ? '寫交接文件' : '▐寫交接文件▌')
    expect(handoff?.props.backgroundColor).toBeUndefined()
    for (const node of await ui.findAll({ type: 'Text' })) expect(cardWidth(node.text)).toBeLessThanOrEqual(cols)
    const row = await ui.find({ key: 'commander-buttons' })
    expect(cardWidth(row!.text)).toBeLessThanOrEqual(cols)
    w.focus.commander = commander({ lastAction: { kind: 'handoff', at: 1, ok: true, reason: null } })
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: 'commander-box:handoff' }))?.props.width).toBe(handoff?.props.width)
    expect((await ui.find({ key: 'commander:handoff' }))?.props.hotkey).toBeUndefined()
    expect((await ui.find({ key: 'commander:handoff' }))?.props.label).toBe('寫交接文件')
    expect((await ui.find({ key: 'commander-buttons' }))?.props.width).toBe(cols < 46 ? 27 : 35)
    expect((await ui.find({ key: 'commander-buttons' }))?.text.includes('▐')).toBe(cols >= 46)
    expect((await ui.find({ key: 'commander-fill:handoff' }))?.props.backgroundColor).toBe(BOARD_THEME.button)
    w.focus.commander = commander({ handoffBlocked: '這輪結束後可操作' })
    await clock.advance(POLL_MS)
    await ui.unmount()
  }
})


test('session 異常卡片顯示固定警示符號，不讓面板與橫條出錯', async ($, on) => {
  const cards = [card('異常', { status: 'session 異常，需手動排程' })]
  const w = world(focusOf('異常', [], { sessions: cards }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  const head = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect((await texts(head)).join('')).toContain('! session 異常，需手動排程')
  expect((await ui.find({ key: `header:${cards[0]!.key}` }))?.text).toContain('! ')
  expect((await ui.find({ key: `header:${cards[0]!.key}` }))?.text).toContain('異常')
  expect((await ui.find({ key: `question:${cards[0]!.key}` }))?.props).toMatchObject({ height: 1 })
  await head.unmount()
  await ui.unmount()
})

test('任務範圍無法確認時，空面板說明原因而不是顯示沒有 session', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], scopeReason: '任務範圍：registry 無法讀取；不顯示其他 session。' }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  await ui.press({ key: 'tab:hidden' })
  const texts = (await ui.findAll({ type: 'Text' })).map((n: any) => n.text).join('\n')
  expect(texts).toContain('registry 無法讀取')
  expect(texts).not.toContain('目前沒有符合條件的 session')
  await ui.unmount()
})

test('綁定任務只有工作線與待辦兩分頁：選中分頁以牆與 ⋄ 圍住，未選分頁保留同寬，切換不移動標籤', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...taskBoard(), todos: todos() } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    expect((await ui.findAll({ type: 'Button' })).filter(node => /^tab:/.test(node.key ?? '')).map(node => node.key)).toEqual(['tab:task', 'tab:todo'])
    const row = async () => (await ui.find({ key: 'tabs' }))!.text
    const rule = async () => (await ui.find({ key: 'tab-rule' }))!.text
    const lines = await row()
    expect(lines).toContain('│ ⋄ 工作線 ⋄ │')
    expect(lines).not.toMatch(/⋄ 待辦/)
    // ┘ and └ sit under the selected tab's walls, so the tab opens onto the panel below.
    expect(cardWidth(lines.slice(0, lines.indexOf('│')))).toBe(cardWidth((await rule()).slice(0, (await rule()).indexOf('┘'))))
    await hotkey(ui, 'g')
    const switched = await row()
    expect(switched).toContain('│ ⋄ 待辦 3 ⋄ │')
    expect(switched).not.toMatch(/⋄ 工作線/)
    for (const label of ['工作線', '待辦 3']) expect(cardWidth(switched.slice(0, switched.indexOf(label)))).toBe(cardWidth(lines.slice(0, lines.indexOf(label))))
    expect(cardWidth(switched.slice(0, switched.lastIndexOf('│')))).toBe(cardWidth((await rule()).slice(0, (await rule()).indexOf('└'))))
    for (const text of [lines, switched, await rule()]) expect(cardWidth(text)).toBeLessThanOrEqual(cols)
    // The selected tab's label is bold fg text beside an empty button; the other is a quiet button.
    const labelText = (await ui.findAll({ type: 'Text' })).find(node => node.text === '待辦 3')!
    expect(labelText.props.bold).toBe(true)
    expect(labelText.props.color).toBe(BOARD_THEME.text1)
    expect((await ui.find({ key: 'tab:task' }))!.props.dimColor).toBe(true)
    await hotkey(ui, 't')
    await ui.unmount()
  }
})

test('待辦分頁 30 格標題在 36／46／80 欄放不下就換行，所有文字列不超寬', async ($, on) => {
  const long = '中'.repeat(15)
  const board = { ...taskBoard(), todos: [node('group-long', 'queued', { title: long, tone: 'doing', progress: { done: 0, total: 1 }, children: [node('leaf-long', 'doing', { title: long })] })] }
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board }))
  await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'g')
    const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
    expect(texts.some(text => text.includes('中'))).toBe(true)
    for (const text of texts) expect(cardWidth(text)).toBeLessThanOrEqual(cols)
    expect(texts.join('')).not.toContain('…')
    expect(texts.join('').match(/中/g)).toHaveLength(30)
    await hotkey(ui, 't')
    await ui.unmount()
  }
})

test('新權威 handoff 確認清除按鈕舊失敗', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander({ failCommand: true }) }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await ui.press({ key: 'commander:handoff' })
  expect((await ui.find({ key: 'commander-status' }))?.text).toContain('失敗：讀不到操作結果')
  w.focus.commander = commander({ lastAction: { kind: 'handoff', at: 2000, ok: false, reason: '結果不明' }, handoff: { state: 'confirmed', path: `/${'task-dir/'.repeat(8)}handoff-v1.md`, sentAt: 2000 } })
  await clock.advance(POLL_MS)
  const confirmed = (await ui.find({ key: 'commander-status' }))!.text
  expect(confirmed).toContain('✓ handoff')
  expect(confirmed.endsWith('…/handoff-v1.md')).toBe(true)
  expect(confirmed).not.toContain('失敗')
  expect(await ui.find({ key: 'commander:handoff' })).toBeDefined()
  await ui.unmount()
  // So narrow that the words before the path are cut too: still one ellipsis.
  const narrow = await $.ui.mount({ ...pane(36), surface: 'terminal' })
  const squeezed = (await narrow.find({ key: 'commander-status' }))!.text
  expect(squeezed.endsWith('/handoff-v1.md')).toBe(true)
  expect(squeezed).not.toContain('……')
  await narrow.unmount()
})

test('精簡卡一般兩列、無問題一列，只有選中展開且選取不投遞', async ($, on) => {
  const items = [card('首項', { options: ['保留', '調整'] }), card('很長的中文名稱與 English'.repeat(4)), card('無問題', { question: '' })]
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    const headers = await ui.findAll({ type: 'Box' })
    for (const item of items) {
      expect(cardWidth((await ui.find({ key: `header:${item.key}` }))!.text)).toBeLessThanOrEqual(cols)
      expect((await ui.find({ key: `card:${item.key}` }))?.props.borderStyle).toBeUndefined()
    }
    expect((await ui.find({ key: `question:${items[1]!.key}` }))?.props.height).toBe(1)
    expect(await ui.find({ key: `question:${items[2]!.key}` })).toBeUndefined()
    expect(headers.filter(node => node.key?.startsWith('detail:'))).toHaveLength(1)
    expect((await ui.find({ key: `detail:${items[0]!.key}` }))?.text).toContain('a. 保留')
    const before = w.calls.length
    await ui.press({ key: `name:${items[1]!.key}` })
    expect(w.calls.length).toBe(before)
    expect(w.shown).toEqual([])
    expect(await ui.find({ key: `detail:${items[0]!.key}` })).toBeUndefined()
    expect((await ui.find({ key: `card:${items[1]!.key}` }))?.props.backgroundColor).toBe(BOARD_THEME.SEL)
    await ui.press({ key: `name:${items[0]!.key}` })
    await ui.unmount()
  }
})

test('密集清單一列且選取不改列表高度，偏好存在 plugin 而非任務', async ($, on) => {
  const items = [card('甲'), card('乙', { options: ['完整選項'] })]
  const w = world(focusOf('甲', ['乙'], { sessions: items }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(36), surface: 'terminal' })
  expect((await ui.find({ key: 'density' }))?.props.hotkey).toBe('d')
  await ui.press({ key: 'density' })
  for (const item of items) {
    expect(await ui.find({ key: `question:${item.key}` })).toBeUndefined()
    expect((await ui.find({ key: `card:${item.key}` }))?.children).toHaveLength(1)
  }
  await ui.press({ key: `name:${items[1]!.key}` })
  expect((await ui.find({ key: `card:${items[1]!.key}` }))?.children).toHaveLength(1)
  expect((await ui.find({ key: `detail:${items[1]!.key}` }))?.text).toContain('完整選項')
  expect(JSON.parse(w.writes['plugin:panel-v2']!)).toMatchObject({ dense: true, used: true })
  expect(Object.keys(w.writes).some(key => key.includes('/.console/'))).toBe(false)
  await ui.press({ key: 'tab:all' })
  await clock.advance(POLL_MS)
  expect((await ui.find({ key: 'density' }))?.props.label).toBe('一般')
  await ui.unmount()
})


test('圖例預設收合，按 l 才展開、只列目前狀態族且靜態，收合與密度可從 plugin 保存載入', async ($, on) => {
  const w = world(focusOf('忙', [], { sessions: [card('忙', { status: '執行中' })] }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  const legendButtons = (await ui.findAll({ type: 'Button' })).filter(button => button.props.hotkey === 'l')
  expect(legendButtons.map(button => button.key)).toEqual(['legend'])
  expect(await ui.find({ key: 'legend-body' })).toBeUndefined()
  await ui.press({ key: legendButtons[0]!.key })
  expect(JSON.parse(w.writes['plugin:panel-v2']!)).toMatchObject({ legendOpen: true, used: true })
  const initial = (await ui.find({ key: 'legend-body' }))!.text
  expect(initial).toContain('工作中')
  expect(initial).not.toContain('等待授權')
  await clock.advance(900)
  expect((await ui.find({ key: 'legend-body' }))?.text).toBe(initial)
  await ui.press({ key: legendButtons[0]!.key })
  expect(await ui.find({ key: 'legend-body' })).toBeUndefined()
  expect(JSON.parse(w.writes['plugin:panel-v2']!)).toMatchObject({ legendOpen: false, used: true })
  await ui.press({ key: 'tab:all' })
  expect(await ui.find({ key: 'legend-body' })).toBeUndefined()
  await ui.unmount()
})

test('已保存的密集與圖例收合跨 session 載入，不再次自動展開', async ($, on) => {
  const w = world(focusOf('甲', [], { sessions: [card('甲')], panelPreferences: { dense: true, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect((await ui.find({ key: 'density' }))?.props.label).toBe('一般')
  expect(await ui.find({ key: 'legend-body' })).toBeUndefined()
  expect(await ui.find({ key: `question:${keyOf('甲')}` })).toBeUndefined()
  await ui.unmount()
})

test('所有動畫影格一格，事件一次後停格，授權錯誤未連不冒充完成', async () => {
  for (const frames of Object.values(ANIMATION_FRAMES)) for (const glyph of frames) expect(cardWidth(glyph)).toBe(1)
  expect(eventIcon('arrival', 12).glyph).toBe('◊')
  expect(eventIcon('completion', 4).glyph).toBe('✓')
  expect(statusIcon('工作中', 1, { animated: true }).glyph).toBe('✳')
  expect(statusIcon('等待授權', 1).glyph).toBe('⊛')
  expect(statusIcon('未連', 1).glyph).toBe('◌')
  expect(statusIcon('閒置', 1).glyph).toBe('-')
})




test('新到首次載入不播、可見新項播一次，失去名額與切頁不補播', async ($, on) => {
  const initial = { ...card('舊項', { status: '回覆完畢' }), at: 100 }
  const w = world(focusOf('舊項', [], { sessions: [initial] }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect((await ui.find({ key: `header:${initial.key}` }))?.text).not.toContain('+')
  const newItem = { ...card('新項'), at: 200 }
  w.focus.sessions = [initial, newItem]
  w.focus.queue = [{ key: newItem.key, isNew: true }]
  await clock.advance(POLL_MS)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).toContain('◊')
  await clock.advance(300)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).toContain('⋄')
  await clock.advance(1500)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).toContain('◊')
  await ui.press({ key: 'tab:idle' })
  await ui.press({ key: 'tab:pending' })
  await clock.advance(POLL_MS)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).not.toContain('+')
  await ui.unmount()
})


test('密集共用詳情固定高度，長問題與 options 能翻頁讀完整，選取另一筆回首段且不投遞', async ($, on) => {
  const question = '第一段：保留目前配色？\n第二段：調整背景對比？\n第三段：操作列如何擺放？\n第四段：需要試用窄版？\n第五段：等待 Morgan 決定。'
  const items = [card('長問題', { question, options: ['保留現況', '降低背景對比'] }), card('短問題', { question: '是否核可？' })]
  const w = world(focusOf('長問題', ['短問題'], { sessions: items }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(36, 30), surface: 'terminal' })
  await ui.press({ key: 'density' })
  const height = (await ui.find({ key: `detail:${items[0]!.key}` }))!.props.height
  const before = (await ui.find({ key: 'cards' }))!.props
  let read = ''
  for (;;) {
    read += (await ui.find({ key: 'detail-body' }))!.text
    if (!await ui.find({ key: 'detail-next' })) break
    await ui.press({ key: 'detail-next' })
    expect((await ui.find({ key: `detail:${items[0]!.key}` }))!.props.height).toBe(height)
  }
  for (const part of question.split('\n')) expect(read).toContain(part)
  expect(read).toContain('a. 保留現況')
  expect(read).toContain('b. 降低背景對比')
  await ui.press({ key: `name:${items[1]!.key}` })
  expect((await ui.find({ key: `detail:${items[1]!.key}` }))!.props.height).toBe(height)
  expect((await ui.find({ key: 'cards' }))!.props).toEqual(before)
  expect((await ui.find({ key: 'detail-body' }))!.text).toContain('是否核可？')
  expect(await ui.find({ key: 'detail-prev' })).toBeUndefined()
  expect(w.calls.filter(call => call[0] !== 'focus')).toEqual([])
  await ui.unmount()
})


// The SDK exposes ring moves and Button presses, not the terminal key dispatcher.
const personFocus = ($: Engine, element: string) => $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element, origin: { kind: 'person' } })
async function hotkey(ui: Pick<Mounted, 'findAll' | 'press'>, key: string) {
  const button = (await ui.findAll({ type: 'Button' })).find(node => node.props.hotkey === key)
  expect(button).toBeDefined()
  await ui.press({ key: button!.key })
}
async function ringMove($: Engine, ui: Mounted, w: World, by = 1) {
  const keys = (await ui.findAll({ type: 'Button' })).map(node => node.key!)
  const index = keys.indexOf(w.focused.at(-1))
  // A page turn can remove the focused paging button; the host then starts at a ring boundary.
  await personFocus($, index < 0 ? keys[by === 1 ? 0 : keys.length - 1]! : keys[(index + by + keys.length) % keys.length]!)
}
async function ringReach($: Engine, ui: Mounted, w: World, key: string) {
  for (let i = 0; i < 100 && w.focused.at(-1) !== key; i++) await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe(key)
}
const enterFocused = async (ui: Mounted, w: World) => ui.press({ key: w.focused.at(-1)! })

test('清單方向鍵不投遞，選中卡的詳情直接有上下段、查看與取消封存', async ($, on) => {
  const items = [card('甲', { pending: false, archived: true, question: '第一段\n第二段\n第三段\n第四段\n第五段\n第六段', options: ['核可', '暫停'] }), card('乙', { pending: false, archived: true })]
  const w = world(focusOf('甲', [], { sessions: items, panelPreferences: { dense: true, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(36, 24), surface: 'terminal' })
  await hotkey(ui, 'e')
  await personFocus($, `name:${items[0]!.key}`)
  await ringMove($, ui, w)
  expect(await chosenTag(ui)).toBe('乙')
  await ringMove($, ui, w, -1)
  expect(await chosenTag(ui)).toBe('甲')
  expect(await ui.find({ key: 'detail-mode' })).toBeUndefined()
  expect((await ui.find({ key: `show:${items[0]!.key}` }))!.props.label).toBe('查看問題')
  expect((await ui.find({ key: `unarchive:${items[0]!.key}` }))!.props.label).toBe('取消封存')
  expect(w.shown).toEqual([])
  await ui.press({ key: 'detail-next' })
  expect((await ui.find({ key: 'detail-pages' }))!.text).toContain('2/')
  await ui.press({ key: 'detail-prev' })
  expect((await ui.find({ key: 'detail-body' }))!.text).toContain('第一段')
  await ui.press({ key: `show:${items[0]!.key}` })
  expect(w.shown).toEqual(['甲'])
  await ui.press({ key: `unarchive:${items[0]!.key}` })
  expect(w.calls.slice(-2)).toEqual([['unarchive', '甲'], ['focus', '--session', 'console-session']])
  expect((await ui.find({ key: 'tab:hidden' }))!.props.label).toBe('封存 1')
  expect((await ui.find({ key: 'tab:all' }))!.props.label).toBe('全部 1')
  await hotkey(ui, 'w')
  expect(await chosenTag(ui)).toBe('甲')
  expect(await ui.find({ key: `unarchive:${items[0]!.key}` })).toBeUndefined()
  await ui.unmount()
})

test('非待回覆明確查看不切帶，待回覆查看先切帶；pane 與 band 佇列編號指同一 session', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const head = await $.ui.mount({ ...band(80), surface: 'terminal' })
  for (const [i, item] of w.focus.queue.entries()) {
    const paneButton = (await ui.findAll({ type: 'Button' })).find(node => node.props.hotkey === String(i + 1))!
    const bandButton = (await head.findAll({ type: 'Button' })).find(node => node.props.hotkey === String(i + 1))!
    expect(paneButton.key).toBe(`num:${item.key}`)
    expect(bandButton.key).toBe(`queue-hidden:${i}`)
    await ui.press({ key: paneButton.key })
    expect(await chosenTag(ui)).toBe(item.key.replace(/@1$/, ''))
    expect(w.focus.current).toBe(keyOf('perm'))
  }
  await hotkey(ui, 'w')
  await ui.press({ key: `name:${keyOf('tune')}` })
  await ui.press({ key: `show:${keyOf('tune')}` })
  expect(w.shown).toEqual(['tune'])
  expect(w.calls.filter(call => call[0] === 'focus-pick')).toEqual([])
  await hotkey(ui, 'q')
  await ui.press({ key: `name:${keyOf('logging')}` })
  w.sequence.length = 0
  await ui.press({ key: `show:${keyOf('logging')}` })
  expect(w.calls).toContainEqual(['focus-pick', keyOf('logging')])
  expect(w.focus.current).toBe(keyOf('logging'))
  expect(w.shown.at(-1)).toBe('logging')
  expect(w.sequence.filter(item => item.startsWith('process:focus-pick') || item.startsWith('show:'))).toEqual([`process:focus-pick ${keyOf('logging')}`, 'show:logging'])
  await head.unmount()
  await ui.unmount()
})

test('超過十筆可方向鍵抵達第十一筆並揭露，捲出數字仍註冊；wheel 與 Page 保持窗口和邊界', async ($, on) => {
  const items = queued(14).map(item => ({ ...item, question: '', summary: '正在處理' }))
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items, panelPreferences: { dense: true, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 15), surface: 'terminal' })
  await personFocus($, `name:${items[0]!.key}`)
  for (const item of items.slice(1)) {
    await ringMove($, ui, w)
    expect(await chosenTag(ui)).toBe(item.tag)
    expect(await drawnTags(ui)).toContain(item.tag)
  }
  expect(w.focused.at(-1)).toBe(`name:${items[13]!.key}`)
  await ringMove($, ui, w)
  expect(await chosenTag(ui)).toBe(items[13]!.tag)
  const before = await drawnTags(ui)
  await hotkey(ui, '1')
  expect(await chosenTag(ui)).toBe(items[1]!.tag)
  expect(await drawnTags(ui)).toContain(items[1]!.tag)
  expect(before).not.toContain(items[1]!.tag)
  const scroll = (by: number, pointer: boolean) => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by, pointer, bodyRows: 15, origin: { kind: 'person' } })
  await scroll(-100, false)
  expect((await drawnTags(ui))[0]).toBe(items[0]!.tag)
  const firstPage = await drawnTags(ui)
  expect(firstPage).toHaveLength(7)
  await scroll(1, true)
  expect((await drawnTags(ui))[0]).toBe(items[1]!.tag)
  await scroll(15, false)
  expect((await drawnTags(ui))[0]).toBe(items[8]!.tag)
  await scroll(100, false)
  const lastPage = await drawnTags(ui)
  expect(lastPage.at(-1)).toBe(items[13]!.tag)
  await scroll(100, false)
  expect(await drawnTags(ui)).toEqual(lastPage)
  await scroll(-100, false)
  await scroll(-100, false)
  await scroll(-100, false)
  expect((await drawnTags(ui))[0]).toBe(items[0]!.tag)
  expect(w.shown).toEqual([])
  await ui.unmount()
})



test('一般無問題列與詳情保留最後動態，36／46／80 欄所有狀態影格不超寬', async ($, on) => {
  const statuses = ['執行中', '等待回應', '等待授權', '回覆完畢', '閒置', 'session 異常，需手動排程']
  const items = statuses.map((status, i) => ({ ...card(`中文很長的工作名稱 English ${i}`.repeat(4), { status, question: '', summary: '調整 API contract 與窄版操作', pending: true }), at: 5820000 }))
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  const clock = await start($, on, w)
  await openPane($)
  const hiddenBand = await $.ui.mount({ ...band(80), props: { ...band(80).props, hasSurvey: true }, surface: 'terminal' })
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'q')
    const staticRows = items.slice(2).map(item => `header:${item.key}`)
    const initial = await Promise.all(staticRows.map(async key => (await ui.find({ key }))!.text))
    const frames: string[] = []
    for (let step = 0; step < 6; step++) {
      frames.push((await ui.find({ key: `header:${items[0]!.key}` }))!.text.match(/[·✢✳✶]/)![0])
      for (const item of items) {
        const header = (await ui.find({ key: `header:${item.key}` }))!.text
        expect(cardWidth(header)).toBeLessThanOrEqual(cols)
        expect(header).toContain('調整')
        expect(await ui.find({ key: `question:${item.key}` })).toBeUndefined()
      }
      expect((await ui.find({ key: `header:${items[2]!.key}` }))!.text).toContain('等待授權')
      expect((await ui.find({ key: `header:${items[5]!.key}` }))!.text).toContain('異常')
      await clock.advance(150)
    }
    expect(frames).toEqual(['✳', '✳', '✳', '✳', '✳', '✳'])
    expect(await Promise.all(staticRows.map(async key => (await ui.find({ key }))!.text))).toEqual(initial)
    expect((await ui.find({ key: `detail:${items[0]!.key}` }))!.text).toContain('調整 API contract 與窄版操作')
    await ui.unmount()
  }
  await hiddenBand.unmount()
})

test('一般 session 工作列捲動與切頁仍靜止，窄版封存授權仍可操作', async ($, on) => {
  const busy = card('忙', { status: '執行中', pending: true, question: '' })
  const items = [busy, ...queued(12).map(item => ({ ...item, status: '回覆完畢', question: '' })), card('封存授權很長名稱'.repeat(4), { archived: true, status: '等待授權', pending: false })]
  const w = world(focusOf('忙', items.slice(1, 13).map(item => item.tag), { sessions: items, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const hiddenBand = await $.ui.mount({ ...band(80), props: { ...band(80).props, hasSurvey: true }, surface: 'terminal' })
  const ui = await $.ui.mount({ ...pane(36, 15), surface: 'terminal' })
  await clock.advance(150)
  expect(await statusOf(ui, busy.key)).toBe('✳')
  const scroll = (by: number) => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by, pointer: true, bodyRows: 15, origin: { kind: 'person' } })
  await scroll(1)
  expect(await drawnTags(ui)).not.toContain('忙')
  let stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  await scroll(-1)
  await clock.advance(150)
  expect(await statusOf(ui, busy.key)).toBe('✳')
  await hotkey(ui, 'e')
  expect((await ui.find({ key: `header:${items[13]!.key}` }))!.text).toContain('等待授權')
  stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  await ui.press({ key: `unarchive:${items[13]!.key}` })
  expect(w.calls).toContainEqual(['unarchive', items[13]!.tag])
  await hotkey(ui, 'q')
  await clock.advance(150)
  expect(await statusOf(ui, busy.key)).toBe('✳')
  await ui.unmount()
  await hiddenBand.unmount()
})


test('總指揮狀態依送出中、失敗、成功、忙碌、過期、期限排序', async ($, on) => {
  const cases = [
    [commander({ lastAction: { kind: 'ping', at: 2000, ok: null, reason: '舊失敗' }, pingBlocked: 'Ping 已過期', handoffBlocked: '這輪結束後可操作' }), '送出中…'],
    [commander({ lastAction: { kind: 'ping', at: 2000, ok: false, reason: '投遞拒絕' }, pingBlocked: 'Ping 已過期', handoffBlocked: '這輪結束後可操作' }), '失敗：投遞拒絕'],
    [commander({ lastAction: { kind: 'ping', at: 2000, ok: true, reason: null }, pingBlocked: 'Ping 已過期', handoffBlocked: '這輪結束後可操作' }), '已送出 Ping'],
    [commander({ pingBlocked: 'Ping 已過期', handoffBlocked: '這輪結束後可操作' }), '這輪結束後可操作'],
    [commander({ pingBlocked: 'Ping 已過期', handoffBlocked: null, pingUntil: '15:30' }), 'Ping 已過期'],
    [commander({ pingBlocked: null, handoffBlocked: null, pingUntil: '15:30' }), '快取 15:30 到期'],
  ] as const
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: cases[0]![0] }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  for (const [state, expected] of cases) {
    w.focus.commander = state
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: 'commander-status' }))!.text).toContain(expected)
  }
  await ui.unmount()
})

test('密集尾頁保留 footer，重繪不改變窗口', async ($, on) => {
  const items = queued(14).map(item => ({ ...item, question: '', summary: '正在處理' }))
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items, panelPreferences: { dense: true, legendOpen: false, used: true } }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 15), surface: 'terminal' })
  await personFocus($, `name:${items[13]!.key}`)
  expect((await ui.find({ key: 'footer' }))!.text).toContain('qwer')
  const window = await drawnTags(ui)
  expect(window).toEqual(items.slice(9).map(item => item.tag))
  const footer = (await ui.find({ key: 'footer' }))!.text
  for (let i = 0; i < 4; i++) {
    const summary = `尾頁重繪 ${i + 1}`
    w.focus.sessions = w.focus.sessions.map((item: Card) => item.key === items[13]!.key ? { ...item, summary } : item)
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: `detail:${items[13]!.key}` }))!.text).toContain(summary)
    expect(await drawnTags(ui)).toEqual(window)
    expect((await ui.find({ key: 'footer' }))!.text).toBe(footer)
  }
  await ui.unmount()
})

test('密集圖例以可見的工作、已回覆與異常三列配置，裁切工作不佔動畫且無可見工作停鐘', async ($, on) => {
  const status = (i: number) => i === 0 ? '回覆完畢' : i === 1 ? 'session 異常，需手動排程' : '執行中'
  const items = queued(14).map((item, i) => ({ ...item, question: '', summary: '正在處理', status: status(i), activityAt: i === 4 ? 999 : i }))
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items, panelPreferences: { dense: true, legendOpen: true, used: true } }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 15), surface: 'terminal' })
  await hotkey(ui, 'q')
  expect((await ui.find({ key: 'cards' }))!.props.height).toBe(4)
  expect(await drawnTags(ui)).toEqual(items.slice(0, 4).map(item => item.tag))
  expect((await ui.find({ key: 'legend-body' }))!.text).toContain('回覆完畢')
  expect((await ui.find({ key: 'legend-body' }))!.text).toContain('異常')
  expect(await ui.find({ key: `card:${items[4]!.key}` })).toBeUndefined()
  const stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  for (const item of items.slice(2, 4)) expect(await statusOf(ui, item.key)).toBe('✳')
  await hotkey(ui, 'l')
  expect(await drawnTags(ui)).toContain(items[4]!.tag)
  await clock.advance(150)
  expect(await statusOf(ui, items[4]!.key)).toBe('✳')
  await hotkey(ui, 'l')
  const clippedAgain = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(clippedAgain)
  await personFocus($, `name:${items[13]!.key}`)
  expect(await drawnTags(ui)).toContain(items[13]!.tag)
  expect((await ui.find({ key: 'footer' }))!.text).toContain('qwer')
  const tail = await drawnTags(ui)
  const footer = (await ui.find({ key: 'footer' }))!.text
  for (let i = 0; i < 3; i++) {
    const summary = `混合圖例尾頁重繪 ${i + 1}`
    w.focus.sessions = w.focus.sessions.map((item: Card) => item.key === items[13]!.key ? { ...item, summary } : item)
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: `detail:${items[13]!.key}` }))!.text).toContain(summary)
    expect(await drawnTags(ui)).toEqual(tail)
    expect((await ui.find({ key: 'footer' }))!.text).toBe(footer)
  }
  await ui.unmount()
})

test('方向鍵捲入另兩個狀態圖例後，最終容量仍揭露第七筆並顯示其詳情', async ($, on) => {
  const status = (i: number) => i === 5 ? '回覆完畢' : i === 6 ? 'session 異常，需手動排程' : '執行中'
  const items = queued(14).map((item, i) => ({ ...item, question: '', summary: `第${i + 1}筆詳情`, status: status(i) }))
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items, panelPreferences: { dense: true, legendOpen: true, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 15), surface: 'terminal' })
  await hotkey(ui, 'q')
  await personFocus($, `name:${items[0]!.key}`)
  for (const item of items.slice(1, 7)) {
    await ringMove($, ui, w)
    expect(await chosenTag(ui)).toBe(item.tag)
    expect(await drawnTags(ui)).toContain(item.tag)
    expect((await ui.find({ key: `detail:${item.key}` }))!.text).toContain(item.summary)
  }
  expect((await ui.find({ key: 'legend-body' }))!.text).toContain('回覆完畢')
  expect((await ui.find({ key: 'legend-body' }))!.text).toContain('異常')
  await ui.unmount()
})

test('只有工作或異常可見不開動畫，motion false 停止首要授權', async ($, on) => {
  const items = [card('工作', { status: '執行中' }), card('異常', { status: 'session 異常，需手動排程' })]
  const w = world(focusOf('工作', ['異常'], { sessions: items }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations++; return next(e) })
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const idle = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(idle)
  expect(await statusOf(ui, items[0]!.key)).toBe('✳')
  expect(await statusOf(ui, items[1]!.key)).toBe('!')
  w.focus = focusOf('授權', [], { sessions: [card('授權', { status: '等待授權' })] })
  await clock.advance(POLL_MS - 1800)
  const active = invalidations
  await clock.advance(1200)
  expect(invalidations).toBe(active + 1)
  w.focus.motion = false
  await clock.advance(POLL_MS - 1200)
  const stopped = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(stopped)
  expect((await ui.find({ key: `header:${keyOf('授權')}` }))!.text).toContain('⊛')
  await ui.unmount()
})

test('魔改版：config.json 的 motion false 停止全部動畫，授權也不呼吸', async ($, on) => {
  const w = world(focusOf('授權', [], { sessions: [card('授權', { status: '等待授權' })] }))
  const config: AppearanceConfig = { motion: false }
  appearanceConfig.set(w, config)
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations++; return next(e) })
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await clock.advance(1000)
  const stopped = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(stopped)
  await clock.advance(POLL_MS)
  const afterPoll = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(afterPoll)
  expect((await ui.find({ key: `header:${keyOf('授權')}` }))!.text).toContain('⊛')
  await ui.unmount()
})

test('首要授權圖標呼吸而詞不變，帶與卡同拍且每週期只重繪兩次', async ($, on) => {
  const permission = card('授權', { status: '等待授權' })
  const otherPermission = card('其他授權', { status: '等待授權' })
  const w = world(focusOf('授權', ['回答', '其他授權'], { sessions: [permission, card('回答'), otherPermission], panelPreferences: legendOn }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations++; return next(e) })
  const clock = await start($, on, w)
  const head = await $.ui.mount({ ...band(80), surface: 'terminal' })
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const initial = invalidations
  for (let tick = 1; tick <= 12; tick++) {
    await clock.advance(150)
    const color = tick % 12 < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3
    expect((await head.find({ type: 'Text', text: '⊛' }))!.props.color).toBe(color)
    for (const item of [permission, otherPermission]) {
      const row = (await ui.findAll({ type: 'Box' })).find(node => node.key === `header:${item.key}`)!
      expect(row.children.filter(node => node.type === 'Text')[1]!.props.color).toBe(color)
      expect(row.children.filter(node => node.type === 'Text')[2]!.props.color).toBe(BOARD_THEME.blocked)
    }
    expect(await statusOf(ui, keyOf('回答'))).toBe('◊')
  }
  expect(invalidations).toBe(initial + 2)
  expect((await ui.find({ key: 'legend-body' }))!.text).toContain('⊛ 明暗＝待授權')
  w.focus.current = keyOf('回答')
  w.focus.queue = [permission, otherPermission].map(item => ({ key: item.key, isNew: false }))
  await clock.advance(POLL_MS - 1800)
  for (let tick = 1; tick <= 12; tick++) {
    // The poll now lands on the animation's own beat and restarts it, so the first beat is already drawn when the poll returns.
    await clock.advance(tick === 1 ? 0 : 150)
    expect(await statusOf(ui, keyOf('回答'))).toBe(tick % 12 < 6 ? '◊' : '⋄')
    for (const item of [permission, otherPermission]) {
      const row = (await ui.findAll({ type: 'Box' })).find(node => node.key === `header:${item.key}`)!
      expect(row.children.filter(node => node.type === 'Text')[1]!.props.color).toBe(tick % 12 < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3)
      expect(row.children.filter(node => node.type === 'Text')[2]!.props.color).toBe(BOARD_THEME.blocked)
    }
  }
  await ui.unmount()
  await head.unmount()
})


test('兩則新到只閃第一則，授權新到結束後從亮拍開始呼吸', async ($, on) => {
  const initial = { ...card('舊工作', { status: '執行中' }), at: 100 }
  const w = world(focusOf('舊工作', [], { sessions: [initial] }))
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const first = { ...card('新授權', { status: '等待授權' }), at: 200 }
  const second = { ...card('新回答'), at: 300 }
  w.focus = focusOf('新授權', ['新回答', '舊工作'], { sessions: [initial, first, second] })
  await clock.advance(POLL_MS)
  for (let frame = 0; frame < 6; frame++) {
    expect(await statusOf(ui, first.key)).toBe(frame % 2 ? '·' : '⊛')
    expect(await statusOf(ui, second.key)).toBe('◊')
    await clock.advance(300)
  }
  expect(await statusOf(ui, first.key)).toBe('⊛')
  expect((await ui.find({ type: 'Text', text: '⊛ ' }))!.props.color).toBe(BOARD_THEME.blocked)
  await clock.advance(1200)
  expect((await ui.find({ type: 'Text', text: '⊛ ' }))!.props.color).toBe(BOARD_THEME.text3)
  expect(await statusOf(ui, second.key)).toBe('◊')
  await ui.press({ key: 'tab:idle' })
  await ui.press({ key: 'tab:pending' })
  expect(await statusOf(ui, second.key)).toBe('◊')
  await ui.unmount()
})

test('固定操作列每個分頁可見，清單捲到底不移動，80 與 79 欄分行', async ($, on) => {
  const items = queued(30)
  const w = world(focusOf(items[0]!.tag, items.slice(1).map(item => item.tag), { sessions: items, commander: commander(), panelPreferences: { dense: true, legendOpen: false, used: true } }))
  const clock = await start($, on, w)
  await openPane($)
  for (const cols of [80, 79]) {
    const ui = await $.ui.mount({ ...pane(cols, 30), surface: 'terminal' })
    for (const tab of ['pending', 'all', 'hidden', 'idle', 'task', 'todo']) {
      // The task tabs replace the session tabs once a task is bound.
      if (tab === 'task') {
        w.focus.taskBoard = { ...taskBoard(), todos: todos() }
        await clock.advance(POLL_MS)
      }
      await ui.press({ key: `tab:${tab}` })
      expect((await ui.find({ key: 'commander-controls' }))!.props.flexDirection).toBe(cols === 80 ? 'row' : 'column')
      // The task tabs add the 整理文件／清舊線 row.
      expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe((cols === 80 ? 1 : 2) + (tab === 'task' || tab === 'todo' ? 1 : 0))
      expect((await ui.find({ key: 'task-content' }))?.text).not.toContain('本視窗')
      expect(await ui.find({ key: 'task-current' })).toBeUndefined()
      expect((await ui.find({ key: 'commander:handoff' }))!.props.label).toBe('寫交接文件')
    }
    delete w.focus.taskBoard
    await clock.advance(POLL_MS)
    await ui.press({ key: 'tab:pending' })
    const height = (await ui.find({ key: 'commander-strip' }))!.props.height
    await personFocus($, `name:${items[29]!.key}`)
    expect(await drawnTags(ui)).toContain(items[29]!.tag)
    expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe(height)
    expect((await ui.find({ key: 'commander-left' }))!.props.width).toBe(cols === 80 ? 37 : 79)
    await ui.unmount()
  }
})

test('總指揮無 p h 快捷鍵，ring Enter 和點擊可操作且停用不入輪替', async ($, on) => {
  const w = world(focusOf('perm', [], { commander: commander() }))
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  for (const key of ['p', 'h']) {
    const target = (await ui.findAll({ type: 'Button' })).find(button => button.props.hotkey === key)
    expect(target).toBeUndefined()
  }
  expect(w.calls.filter(call => call[0]?.startsWith('commander-'))).toEqual([])
  await personFocus($, `name:${keyOf('perm')}`)
  await ringReach($, ui, w, 'commander:handoff')
  await enterFocused(ui, w)
  expect(w.calls.filter(call => call[0] === 'commander-handoff')).toEqual([['commander-handoff']])
  w.focus.commander = commander({ handoffBlocked: '這輪結束後可操作' })
  await clock.advance(POLL_MS)
  expect(await ui.find({ key: 'commander:handoff' })).toBeUndefined()
  await ui.unmount()
})


test('本視窗十一種狀態固定按鈕位置，路徑留檔名且截斷失敗只通知一次', async ($, on) => {
  const action = (kind: string, ok: boolean | null, reason: string | null = null) => ({ kind, at: 6000000, ok, reason })
  const handoff = (state: string) => commander({ lastAction: action('handoff', true), handoff: { state, path: `/${'很長的任務目錄/'.repeat(6)}handoff-v8.md`, sentAt: 100 } })
  const reason = '來源身分無法核實，拒絕投遞且不自動重送，請先確認這個總指揮分頁仍綁在同一個任務上再重新操作'
  const states = [
    [commander(), '快取 15:01 到期'],
    [commander({ lastAction: action('ping', null) }), '送出中…'],
    [commander({ lastAction: action('ping', true) }), '› 已送出 Ping'],
    [handoff('sent'), '› 已送出 handoff'],
    [handoff('writing'), 'handoff 撰寫中'],
    [handoff('confirmed'), '…/handoff-v8.md'],
    [handoff('failed'), '! handoff 未寫出'],
    [handoff('uncertain'), '…/handoff-v8.md'],
    [commander({ lastAction: action('ping', false, reason) }), '! 失敗：'],
    [commander({ pingBlocked: '這輪結束後可操作', handoffBlocked: '這輪結束後可操作' }), '這輪結束後可操作'],
    [commander({ pingBlocked: 'Ping 被擋：目前會話忙碌' }), 'Ping 被擋：目前會話忙碌'],
    [commander({ pingBlocked: '快取已過期' }), '快取已過期'],
    [commander({ pingUntil: null, pingBlocked: '快取到期時間不明' }), '快取到期時間不明'],
  ] as const
  const w = world(focusOf('perm', [], { commander: states[0]![0] }))
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  for (const [state, expected] of states) {
    w.focus.commander = state
    await clock.advance(POLL_MS)
    expect((await ui.find({ key: 'commander-status' }))!.text).toContain(expected)
    expect(cardWidth((await ui.find({ key: 'commander-status' }))!.text)).toBeLessThanOrEqual(27)
    expect((await ui.find({ key: 'commander-left' }))!.props.width).toBe(37)
    expect((await ui.find({ key: 'commander-box:handoff' }))!.props.width).toBe(14)
    await ui.press({ key: 'legend' })
    await ui.press({ key: 'legend' })
  }
  expect(w.toasts.filter(text => text === `失敗：${reason}`)).toEqual([`失敗：${reason}`])
  await ui.unmount()
})

// A task without queued questions still exposes the panel through the band's 0.
async function openTaskPane($: Engine, columns: number, rows: number) {
  await openPane($)
  const ui = await $.ui.mount({ ...pane(columns, rows), surface: 'terminal' })
  await ui.press({ key: 'tab:task' })
  return ui
}





const todoBoard = (extra: object = {}) => ({ ...taskBoard(), todos: todos(), ...extra })
// The Text elements drawn inside one keyed row, each with its own shown text, so bold and colour can be read per run.
const boldParts = async (ui: Mounted, key: string) => {
  const row = await ui.find({ key })
  const shown = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(shown).join('')
  return row!.children.flatMap(function texts(node: any): any[] { return typeof node === 'string' ? [] : node.type === 'Text' ? [{ ...node, text: shown(node) }] : (node.children ?? []).flatMap(texts) })
}

test('待辦分頁：摘要數字粗、詞淡，80 欄未核對數靠右且不留「·」，較窄只寫需要處理的詞', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard() }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'g')
    const summary = (await ui.find({ key: 'todo-summary' }))!.text
    expect(cardWidth(summary)).toBeLessThanOrEqual(cols)
    if (cols === 80) {
      expect(summary).toMatch(/^◊ 1 待回答 · ➞ 1 進行 · ◦ 6 待辦 {2,}✶ 1 未核對$/)
      expect(cardWidth(summary)).toBe(80)
    } else expect(summary).toBe(cols === 46 ? '◊ 1 待回答 · ➞ 1 · ◦ 6 · ✶ 1 未核對' : '◊ 1 · ➞ 1 · ◦ 6 · ✶ 1')
    const parts = await boldParts(ui, 'todo-summary')
    expect(parts.filter(node => node.props?.bold).map(node => node.text)).toEqual(['1', '1', '6', '1'])
    for (const word of parts.filter(node => /待回答|未核對/.test(node.text))) expect(word.props?.color).toBe(BOARD_THEME.text3)
    await ui.unmount()
  }
})






// The kit has no terminal layout, so rows come from mounted heights: a fixed height counts as given, a column adds its
// children, a row takes its tallest; Text and Button are one row.
const rowsOfNode = (node: any): number => {
  if (typeof node === 'string') return 1
  if (typeof node.props?.height === 'number') return node.props.height
  if (node.type !== 'Box') return 1
  const children = (node.children ?? []).map(rowsOfNode)
  const own = node.props?.flexDirection === 'row' ? Math.max(0, ...children) : children.reduce((n: number, rows: number) => n + rows, 0)
  return own + (node.props?.marginTop ?? 0) + (node.props?.marginBottom ?? 0)
}
// A mounted child carries its key in props; the node `find` returns carries it on itself.
const keyOfNode = (node: any) => node.key ?? node.props?.key
// Rows between the top of `node` and the keyed Box inside it, or null when it is not drawn there.
function rowOf(node: any, key: string): number | null {
  if (keyOfNode(node) === key) return 0
  if (typeof node === 'string' || node.type !== 'Box') return null
  const column = node.props?.flexDirection !== 'row'
  let at = 0
  for (const child of node.children ?? []) {
    const inner = rowOf(child, key)
    if (inner !== null) return (column ? at : 0) + (typeof child === 'string' ? 0 : child.props?.marginTop ?? 0) + inner
    if (column) at += rowsOfNode(child)
  }
  return null
}
// Whether the keyed row lies inside the task content's fixed height, so the terminal shows it instead of clipping it.
async function shownInContent(ui: Mounted, key: string) {
  const content = (await ui.find({ key: 'task-content' }))!
  const at = rowOf(content, key)
  return at !== null && at + rowsOfNode((await ui.find({ key }))!) <= content.props.height
}
const taskPane = (cols: number, rows: number, placement: 'dock' | 'inline' = 'dock') => ({ ...pane(cols, rows), props: { ...pane(cols, rows).props, placement } })










// Rows between the top of `node` and the first Text drawing `text`, or null when no Text inside draws it.
function rowOfText(node: any, text: string): number | null {
  if (typeof node === 'string') return null
  const drawn = (part: any): string => typeof part === 'string' ? part : (part.children ?? []).map(drawn).join('')
  if (node.type === 'Text' || node.type === 'Button') return (node.type === 'Button' ? node.props?.label ?? '' : drawn(node)).includes(text) ? 0 : null
  const column = node.props?.flexDirection !== 'row'
  let at = 0
  for (const child of node.children ?? []) {
    const inner = rowOfText(child, text)
    if (inner !== null) return (column ? at : 0) + (typeof child === 'string' ? 0 : child.props?.marginTop ?? 0) + inner
    if (column) at += rowsOfNode(child)
  }
  return null
}
const textInContent = async (ui: Mounted, text: string) => {
  const content = (await ui.find({ key: 'task-content' }))!
  const at = rowOfText(content, text)
  return at !== null && at < content.props.height
}





// The shot fixture's mix: a ⍚ item and a parked group make the 46-cell summary too long for every word.
const reviewTodos = () => [
  ...todos().slice(0, 2),
  node('M2 在途與交接', 'queued', { children: [node('交接回寫', 'queued'), node('Herdr 收線', 'queued'), node('回歸測試', 'queued'), node('驗收交接', 'review')] }),
  node('retro', 'parked', { children: [node('工作流複盤', 'parked')] }),
]

test('待辦摘要永遠一列：放不下時依序拿掉待驗收、未核對、待回答等字，保留符號與數字', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...todoBoard(), todos: reviewTodos() } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 76, 46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'g')
    const summary = (await ui.find({ key: 'todo-summary' }))!
    expect(summary.props.height).toBe(1)
    expect(cardWidth(summary.text)).toBeLessThanOrEqual(cols)
    for (const glyph of ['◊ 1', '⍚ 1', '➞ 1', '◦ 4', '= 1', '✶ 1']) expect(summary.text).toContain(glyph)
    if (cols === 46) expect(summary.text).toBe('◊ 1 待回答 · ⍚ 1 · ➞ 1 · ◦ 4 · = 1 · ✶ 1')
    await ui.unmount()
  }
})

// Whether the keyed row lies inside the scrolled window's height (an inline pane's content has no fixed height).
async function shownInWindow(ui: Mounted, key: string) {
  const area = (await ui.find({ key: 'task-window' }))!
  const at = rowOf(area, key)
  return at !== null && at + rowsOfNode((await ui.find({ key }))!) <= area.props.height
}


test('全部完成只剩未核對時，待辦摘要連「沒有未完成項目」一起算寬度，80 與 46 欄都一列', async ($, on) => {
  const done = [node('M0', 'done', { tone: 'done', children: [node('schema', 'done', { stars: 2 }), node('validator', 'done')] })]
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...todoBoard(), todos: done } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'g')
    const summary = (await ui.find({ key: 'todo-summary' }))!.text
    expect(summary).toMatch(/^沒有未完成項目.*✶ 2/)
    expect(cardWidth(summary)).toBeLessThanOrEqual(cols)
    if (cols >= 80) expect(cardWidth(summary)).toBe(cols)
    await ui.unmount()
  }
})






test('refined：46 欄以上階段是標頭右側灰色小標，更窄移到底列最前；未開工與無階段不顯示', async ($, on) => {
  const name = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const cards = [card('短名', { repo: 'acme-storefront' }), card(name), card('無進度', { stage: '—' }), card('沒開工', { stage: '未開工' })]
  const w = world({ ...focusOf('短名', [name, '無進度', '沒開工']), sessions: cards })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 60, 59, 46, 45, 39, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    const header = cols >= 46
    const stage = await ui.find({ key: `stage:${cards[0]!.key}` })
    expect(stage?.text).toBe(header ? '實作中' : undefined)
    if (header) expect((await ui.find({ type: 'Text', text: '實作中' }))?.props.color).toBe('gray')
    expect(await ui.find({ key: `stage:${cards[2]!.key}` })).toBeUndefined()
    expect(await ui.find({ key: `stage:${cards[3]!.key}` })).toBeUndefined()
    expect((await ui.find({ key: `card:${cards[3]!.key}` }))!.text).not.toContain('未開工')
    for (const c of cards) {
      expect((await ui.find({ key: `card:${c.key}` }))!.text).not.toContain('階段')
      expect((await ui.find({ key: `summary:${c.key}` }))!.text).not.toContain('實作中')
    }
    const corner = (await ui.find({ key: `corner:${cards[0]!.key}` }))!.text
    if (header) expect(corner).toBe('acme-storefront')
    else if (cols === 36) expect(corner).toBe('實作中')
    else expect(corner).toMatch(/^實作中 · acme/)
    expect((await ui.find({ key: `corner:${cards[2]!.key}` }))!.text).not.toContain('·')
    await ui.unmount()
  }
})

// The mount kit exposes the drawn tree, not terminal cells. Lay out the card's
// text/box subset so a vertically stacked corner or wrapped hotkey is observable.
type CardDrawn = { type: string; props?: { key?: string; hotkey?: string; label?: string; width?: number; height?: number; overflow?: string; borderStyle?: string; paddingX?: number; flexDirection?: string; marginTop?: number }; children?: (CardDrawn | string)[] }
const drawnText = (node: CardDrawn | string): string => typeof node === 'string' ? node : node.type === 'Button'
  ? `${node.props?.hotkey ? `${node.props.hotkey}: ` : ''}${node.props?.label ?? ''}`
  : (node.children ?? []).map(drawnText).join('')
const cardLines = (node: CardDrawn | string, width: number): string[] => {
  if (typeof node === 'string' || node.type !== 'Box') {
    const text = drawnText(node)
    const lines = ['']
    for (const char of text) {
      if (char === '\n') lines.push('')
      else {
        if (cardWidth(lines[lines.length - 1]!) + cardWidth(char) > width) lines.push('')
        lines[lines.length - 1] += char
      }
    }
    return lines
  }
  const props = node.props ?? {}
  const children = node.children ?? []
  const border = props.borderStyle ? 1 : 0
  const room = (props.width ?? width) - 2 * (border + (props.paddingX ?? 0))
  let lines: string[]
  if (props.flexDirection === 'row') {
    const parts = children.map(child => {
      const natural = Math.max(1, ...cardLines(child, room).map(cardWidth))
      return cardLines(child, typeof child === 'string' ? natural : child.props?.width ?? natural)
    })
    lines = Array.from({ length: Math.max(1, ...parts.map(part => part.length)) }, (_, row) => parts.map(part => {
      const size = Math.max(...part.map(cardWidth))
      return (part[row] ?? '') + ' '.repeat(Math.max(0, size - cardWidth(part[row] ?? '')))
    }).join(''))
  } else lines = children.flatMap(child => cardLines(child, room))
  return [...Array(props.marginTop ?? 0).fill(''), ...Array(border).fill(''), ...lines, ...Array(border).fill('')]
}
const mountedCards = async (ui: { drawn(): Promise<CardDrawn> }): Promise<CardDrawn[]> => {
  const root = await ui.drawn()
  const cards = root.children!.find((node): node is CardDrawn => typeof node !== 'string' && node.props?.key === 'cards')!
  return cards.children!.filter((node): node is CardDrawn => typeof node !== 'string' && !!node.props?.key?.startsWith('card:'))
}

// The colour a terminal paints a run with: the innermost Text holding exactly that text, coloured by itself or its nearest coloured ancestor.
type Painted = { type: string; props?: { color?: string; bold?: boolean }; children?: (Painted | string)[] }
const plain = (node: Painted | string): string => typeof node === 'string' ? node : (node.children ?? []).map(plain).join('')
function paintOf(root: Painted, text: string): { color?: string; bold?: boolean } | undefined {
  let found: { color?: string; bold?: boolean } | undefined
  const walk = (node: Painted | string, color: string | undefined, bold: boolean | undefined) => {
    if (typeof node === 'string') return
    const c = node.type === 'Text' ? (node.props?.color ?? color) : color
    const b = node.type === 'Text' ? (node.props?.bold ?? bold) : bold
    if (node.type === 'Text' && plain(node) === text) found = { color: c, bold: b }
    for (const child of node.children ?? []) walk(child, c, b)
  }
  walk(root, undefined, undefined)
  return found
}

test('refined neutral：底列摘要與 repo、問題同為 dim 灰，階段小標也是 dim 且不加粗', async ($, on) => {
  const c = card('甲', { repo: 'frontend', summary: '現場結帳埋點' })
  const w = world({ ...focusOf('甲', []), sessions: [c] })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(paintOf(await ui.drawn(), '現場結帳埋點')?.color).toBe('gray')
  const stage = await ui.find({ type: 'Text', text: '實作中' })
  expect(stage?.props.color).toBe('gray')
  expect(stage?.props.bold).toBeFalsy()
  await ui.unmount()
})

for (const cols of [36, 46, 70, 80]) {
  test(`refined：${cols} 欄 repo／階段／長摘要底列只佔一行`, async ($, on) => {
    const c = card('甲', { repo: 'frontend', summary: '現場結帳埋點-metrics-完整摘要' })
    const w = world({ ...focusOf('甲', []), sessions: [c] })
    appearanceConfig.set(w, { appearance: 'refined', motion: false })
    await start($, on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    const [drawn] = await mountedCards(ui)
    const lines = cardLines(drawn!.children!.at(-1)!, cols - 6).filter(line => line.trim())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(cols === 36 ? '實作中' : cols < 46 ? '實作中 · frontend' : 'frontend')
    if (cols >= 46) expect(lines[0]).not.toContain('實作中')
    expect(lines[0]).toContain('現場結帳埋點')
    expect(lines[0]).toContain('…')
    expect(cardWidth(lines[0]!)).toBeLessThanOrEqual(cols - 6)
    if (cols === 36) expect(lines[0]).not.toContain('frontend')
    await ui.unmount()
  })

  for (const options of [[], ['繼續', '停止']]) {
    test(`refined：${cols} 欄${options.length ? '有選項' : '無選項'}未選卡與選中卡等高、問題緊接標頭只佔一行、不顯示選項、編號後留一格`, async ($, on) => {
      const cards = ['甲', '乙'].map(tag => card(tag, { repo: 'frontend', status: '回覆完畢', question: '要繼續嗎？', options }))
      const w = world({ ...focusOf('甲', ['乙']), sessions: cards })
      appearanceConfig.set(w, { appearance: 'refined', motion: false })
      await start($, on, w)
      await openPane($)
      const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
      const [selected, other] = await mountedCards(ui)
      const a = cardLines(selected!, cols)
      const b = cardLines(other!, cols)
      expect(b).toHaveLength(a.length)
      expect(a).toHaveLength(5)
      expect(a[2]).toBe('要繼續嗎？')
      expect(b[2]).toBe('要繼續嗎？')
      expect(a.join('\n')).not.toContain('繼續 ·')
      expect(b[1]).toContain('1: ↩ 已回覆')
      expect(a[1]!.indexOf('↩')).toBe(b[1]!.indexOf('↩'))
      await arrowTo($, '乙')
      const swapped = await mountedCards(ui)
      expect(cardLines(swapped[0]!, cols)).toHaveLength(a.length)
      expect(cardLines(swapped[1]!, cols)).toHaveLength(b.length)
      await ui.unmount()
    })
  }
}

test('refined：只有焦點框的名稱加粗；摘要只有開頭的數字提亮，字中數字與狀態字都不加粗', async ($, on) => {
  const cards = [card('甲', { repo: 'frontend', summary: '1 未核對', status: '等待授權' }), card('乙', { repo: 'frontend', summary: '面板 v2 改版', status: '回覆完畢' }), card('丙', { summary: '123456789012345678901234 項', archived: true, pending: false })]
  const w = world({ ...focusOf('甲', ['乙']), sessions: cards })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const all = await ui.findAll({ type: 'Text' })
  const root = await ui.drawn()
  expect(all.some((x: any) => x.text === '1')).toBe(true)
  const lead = paintOf(root, '1')
  expect(lead).toBeDefined()
  expect(lead!.color).toBeUndefined()
  expect(lead!.bold).toBeFalsy()
  expect(paintOf(root, ' 未核對')?.color).toBe('gray')
  expect(all.some((x: any) => x.text === '2')).toBe(false)
  expect(paintOf(await ui.drawn(), '面板 v2 改版')?.color).toBe('gray')
  expect(all.filter((x: any) => x.props.bold)).toEqual([])
  await ui.press({ key: 'tab:all' })
  expect((await ui.findAll({ type: 'Text' })).filter((x: any) => x.props.bold)).toEqual([])
  expect(paintOf(await ui.drawn(), 'frontend')?.color).toBeUndefined()
  await ui.press({ key: 'tab:hidden' })
  expect((await ui.findAll({ type: 'Text' })).map((x: any) => x.text)).toContain('丙  ')
  expect((await ui.findAll({ type: 'Text' })).filter((x: any) => x.props.bold)).toEqual([])
  await ui.unmount()
  const narrow = await $.ui.mount({ ...pane(36), surface: 'terminal' })
  const cut = (await narrow.find({ key: `summary:${cards[2]!.key}` }))!.text
  expect(cut).toMatch(/^\d+…$/)
  expect(paintOf(await narrow.drawn(), cut)?.color).toBe('gray')
  await narrow.unmount()
  const focusBand = await $.ui.mount({ ...band(80), surface: 'terminal' })
  const bandTexts = await focusBand.findAll({ type: 'Text' })
  expect(bandTexts.filter((x: any) => x.props.bold).map((x: any) => x.text)).toEqual(['甲'])
  expect(await focusBand.find({ key: 'show-tag' })).toBeUndefined()
  await focusBand.press({ key: 'show' })
  expect(w.shown.at(-1)).toMatch(/^甲/)
  await focusBand.unmount()
})

test('refined：六種狀態與未知值保留正確圖標、文字及狀態色', async ($, on) => {
  const cases = [
    ['執行中', '✳ 工作中', 'green'], ['等待回應', '◆ 待回答', 'yellow'],
    ['等待授權', '◆ 待授權', 'magentaBright'], ['回覆完畢', '↩ 已回覆', 'cyanBright'],
    ['閒置', '- 閒置', 'gray'], ['session 異常，需手動排程', '! 異常', 'redBright'],
    ['未知狀態內容', '? 未知…', 'gray'],
  ] as const
  expect(new Set(cases.slice(0, 4).map(c => c[2])).size).toBe(4)
  expect(new Set(cases.slice(0, 6).filter(c => c[0] !== '閒置').map(c => c[2])).size).toBe(5)
  const cards = cases.map(([status], i) => card(`狀態${i}`, { status }))
  const w = world({ ...focusOf('狀態0', cards.slice(1).map(c => c.tag)), sessions: cards })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  for (const [status, text, color] of cases) {
    const row = await ui.find({ key: `status:${cards[cases.findIndex(c => c[0] === status)]!.key}` })
    expect(row?.text).toContain(text)
    expect((await ui.find({ type: 'Text', text: ` ${statusCell(status, 0).label}` }))?.props.color).toBe(color)
  }
  await ui.unmount()
})

test('refined：主題只換顏色，無效設定只提示一次且每次開面板重讀', async ($, on) => {
  const w = world(pending())
  const config: AppearanceConfig = { appearance: 'refined', theme: 'dracula', motion: false }
  appearanceConfig.set(w, config)
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.find({ key: `card:${keyOf('perm')}` }))?.props.borderColor).toBe('#8be9fd')
  expect((await ui.find({ key: `card:${keyOf('focusui')}` }))?.props.borderColor).toBe('#9aa1c2')
  const original = await cardTags(ui)
  for (const [name, accent, border] of [
    ['neutral', 'cyan', 'gray'], ['neutral-light', '#0f7c8c', '#868a92'],
    ['dracula', '#8be9fd', '#9aa1c2'], ['gruvbox', '#fbf1c7', '#928374'], ['light', '#1f7a73', '#7f8f90'],
  ]) {
    config.theme = name
    await openPane($)
    expect((await ui.find({ key: 'card:perm@1' }))?.props.borderColor).toBe(accent)
    expect((await ui.find({ key: 'card:focusui@1' }))?.props.borderColor).toBe(border)
    expect(await cardTags(ui)).toEqual(original)
  }
  config.theme = '不存在'
  await openPane($)
  expect((await ui.find({ key: `card:${keyOf('perm')}` }))?.props.borderColor).toBe('cyan')
  expect(await cardTags(ui)).toEqual(original)
  await openPane($)
  expect(w.toasts).toEqual(['config.json 的 theme 不認得：不存在，改用 neutral'])
  config.theme = '另一個不存在'
  await openPane($)
  expect(w.toasts).toEqual([
    'config.json 的 theme 不認得：不存在，改用 neutral',
    'config.json 的 theme 不認得：另一個不存在，改用 neutral',
  ])
  await ui.unmount()
})

for (const name of ['light', 'dracula'] as const) {
  test(`refined：${name} 空分頁提示用主題 dim 色`, async ($, on) => {
    const w = world(nothing())
    appearanceConfig.set(w, { appearance: 'refined', theme: name, motion: false })
    await start($, on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
    await ui.press({ key: 'tab:hidden' })
    const hint = (await ui.findAll({ type: 'Text' })).find((x: any) => x.text.trim() === EMPTY)
    expect(hint?.props.color).toBe(THEMES[name].dim)
    expect(hint?.props.dimColor).toBe(false)
    await ui.unmount()
  })
}

test('主題：每個主題的工作中、待回答、待授權、已回覆、異常各用不同顏色', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    const roles = [t.busy, t.waiting, t.blocked, t.answered, t.error]
    expect(roles.every(Boolean), name).toBe(true)
    expect(new Set(roles).size, name).toBe(5)
  }
})

for (const [name, blocked, dim, border] of [
  ['neutral', 'magentaBright', 'gray', 'gray'],
  ['neutral-light', '#a3267a', '#5f646d', '#868a92'],
  ['dracula', '#ffb86c', '#9aa1c2', '#9aa1c2'],
  ['gruvbox', '#fe8019', '#bdae93', '#928374'],
  ['light', '#a34f00', '#586e75', '#7f8f90'],
]) {
  test(`refined：${name} 授權圖標呼吸但文字維持授權色，待回覆文字與線條分色`, async ($, on) => {
    const w = world(focusOf('perm', ['focusui']))
    appearanceConfig.set(w, { appearance: 'refined', theme: name })
    const clock = await start($, on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
    const focusBand = await $.ui.mount({ ...band(80), surface: 'terminal' })
    for (const [elapsed, glyphColor] of [[0, blocked], [1_200, dim]] as const) {
      await clock.advance(elapsed)
      expect((await ui.find({ type: 'Text', text: '◆' }))?.props.color).toBe(glyphColor)
      expect((await ui.find({ type: 'Text', text: ' 待授權' }))?.props.color).toBe(blocked)
      expect((await focusBand.find({ type: 'Text', text: '◆' }))?.props.color).toBe(glyphColor)
      expect((await focusBand.find({ type: 'Text', text: ' 待授權' }))?.props.color).toBe(blocked)
    }
    expect((await focusBand.find({ type: 'Text', text: '── 待回覆 1/2 ' }))?.props.color).toBe(dim)
    expect((await focusBand.find({ type: 'Text', text: '─'.repeat(66) }))?.props.color).toBe(border)
    if (name === 'neutral') {
      expect((await texts(focusBand)).join('')).toContain(`── 待回覆 1/2 ${'─'.repeat(66)}`)
    }
    await focusBand.unmount()
    await ui.unmount()
  })
}

test('refined：只有工作中可見時不開動畫計時器', async ($, on) => {
  const cards = [card('a', { status: '執行中', pending: false }), card('b', { status: '執行中', pending: false })]
  const w = world({ ...focusOf('a', []), sessions: cards })
  appearanceConfig.set(w, { appearance: 'refined' })
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await ui.press({ key: 'tab:all' })
  const before = invalidations
  await clock.advance(1_800)
  expect(invalidations).toBe(before)
  for (const c of cards) expect((await ui.find({ key: `card:${c.key}` }))?.text).toContain('✳ 工作中')
  await ui.unmount()
})

test('refined：所有可見待授權同拍呼吸，文字不變暗，關閉 motion 停止', async ($, on) => {
  const w = world({ ...focusOf('perm', ['另一授權', 'focusui']), sessions: [...SESSIONS, card('另一授權', { status: '等待授權' })] })
  const config: AppearanceConfig = { appearance: 'refined' }
  appearanceConfig.set(w, config)
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const focusBand = await $.ui.mount({ ...band(80), surface: 'terminal' })
  const before = invalidations
  await clock.advance(1_050)
  expect(invalidations).toBe(before)
  await clock.advance(150)
  expect(invalidations).toBe(before + 1)
  for (const tag of ['perm', '另一授權']) expect((await ui.find({ key: `status:${keyOf(tag)}` }))?.text).toContain('◆ 待授權')
  expect((await ui.findAll({ type: 'Text', text: '◆' })).map(t => t.props.color)).toEqual(['gray', 'gray', 'yellow'])
  expect((await focusBand.find({ type: 'Text', text: '◆' }))?.props.color).toBe('gray')
  expect((await focusBand.find({ type: 'Text', text: ' 待授權' }))?.props.color).toBe('magentaBright')
  expect((await focusBand.find({ type: 'Text', text: '│ ' }))?.props.color).toBe('magentaBright')
  expect((await ui.find({ type: 'Text', text: ' 待授權' }))?.props.color).toBe('magentaBright')
  await clock.advance(600)
  expect(invalidations).toBe(before + 2)
  expect((await focusBand.find({ type: 'Text', text: '◆' }))?.props.color).toBe('magentaBright')
  config.motion = false
  await openPane($)
  const stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  expect((await ui.find({ key: 'status:perm@1' }))?.text).toContain('◆ 待授權')
  expect((await focusBand.find({ type: 'Text', text: '◆' }))?.props.color).toBe('magentaBright')
  await focusBand.unmount()
  await ui.unmount()
})

test('狀態圖標：所有待授權只改圖標亮度，待回答只有主要那題換實心空心', () => {
  for (let tick = 0; tick < 12; tick += 1) {
    for (const primary of [false, true]) {
      for (const animated of [false, true]) {
        expect(statusCell('執行中', tick, { primary, animated }).glyph).toBe('✳')
        expect(statusCell('session 異常，需手動排程', tick, { primary, animated }).glyph).toBe('!')
        const authorization = statusCell('等待授權', tick, { primary, animated })
        expect(authorization.glyph).toBe('◆')
        expect(authorization.glyphColor).toBe(animated && tick >= 8 ? 'dim' : 'blocked')
        expect(authorization.color).toBe('blocked')
        const question = statusCell('等待回應', tick, { primary, animated })
        expect(question.glyph).toBe(primary && animated && tick >= 6 ? '◇' : '◆')
        expect(question.glyphColor).toBe('waiting')
      }
    }
  }
})

test('refined：主要待回答和非主要待授權共用時鐘，只在可見影格改變時更新', async ($, on) => {
  const w = world(focusOf('focusui', ['perm']))
  appearanceConfig.set(w, { appearance: 'refined' })
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  const before = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(before + 1)
  expect((await ui.find({ key: 'status:focusui@1' }))?.text).toContain('◇ 待回答')
  await clock.advance(300)
  expect(invalidations).toBe(before + 2)
  expect((await ui.find({ type: 'Text', text: '◆' }))?.props.color).toBe('gray')
  await clock.advance(600)
  expect(invalidations).toBe(before + 3)
  expect((await ui.find({ key: 'status:focusui@1' }))?.text).toContain('◆ 待回答')
  await ui.unmount()
})

test('refined：主要題目不可見時，可見待授權仍呼吸；classic 不動', async ($, on) => {
  const cards = [card('工作中', { status: '執行中', pending: false }), card('perm', { status: '等待授權', pending: false })]
  const w = world({ ...focusOf('工作中', []), sessions: cards })
  const config: AppearanceConfig = { appearance: 'refined' }
  appearanceConfig.set(w, config)
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(36), surface: 'terminal' })
  await ui.press({ key: 'tab:all' })
  await clock.advance(1_200)
  expect((await ui.find({ type: 'Text', text: '◆' }))?.props.color).toBe('gray')
  expect((await ui.find({ type: 'Text', text: ' 待授權' }))?.props.color).toBe('magentaBright')
  config.appearance = 'classic'
  config.theme = 'dracula'
  await openPane($)
  await ui.press({ key: 'tab:all' })
  await clock.advance(1_800)
  expect((await ui.find({ type: 'Text', text: ' 等待授權 ' }))?.props.backgroundColor).toBe('#3e2a2a')
  expect((await ui.find({ key: 'card:工作中@1' }))?.props.borderColor).toBe('cyanBright')
  expect((await ui.find({ key: 'card:perm@1' }))?.props.borderColor).toBe('#7a7a7a')
  expect((await ui.find({ type: 'Text', text: ' 等待授權 ' }))?.props.color).toBe('#c8c8c8')
  expect(await ui.find({ type: 'Text', text: '◆' })).toBeUndefined()
  await ui.unmount()
})

test('refined：焦點框待回覆分隔線、授權色左線、不重複階段，單題沒有延後', async ($, on) => {
  const w = world(focusOf('perm', ['focusui']))
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...band(46), surface: 'terminal' })
  expect((await texts(ui)).some((t: string) => t.includes('待回覆 1/2'))).toBe(true)
  expect((await ui.find({ type: 'Text', text: '│ ' }))?.props.color).toBe('magentaBright')
  expect((await texts(ui)).some((t: string) => t.includes('實作中'))).toBe(false)
  expect((await labels(ui)).some((t: string) => t.includes('1: focusui'))).toBe(true)
  w.focus = focusOf('perm', [])
  await clock.advance(POLL_MS)
  expect(await ui.find({ key: 'later' })).toBeUndefined()
  expect(await ui.find({ key: 'pane' })).toBeDefined()
  await ui.unmount()
})

test('refined：計數改用工作中與已回覆，選中問題不加粗', async ($, on) => {
  const w = world(pending())
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  const h = await $.ui.mount({ ...hint, surface: 'terminal' })
  expect(w.hints.at(-1)).toBe('工作中 1 · 已回覆 1')
  await h.unmount()
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: 'Bash rm -rf build' }))?.props.bold).toBeFalsy()
  await ui.unmount()
})

test('refined：編號與焦點框一致，選排隊卡後目前題不編號', async ($, on) => {
  const w = world(pending())
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(await ui.find({ key: 'num:perm@1' })).toBeUndefined()
  expect((await ui.find({ key: 'num:focusui@1' }))?.props.hotkey).toBe('1')
  await ui.press({ key: 'num:focusui@1' })
  expect(w.calls.some(c => c[0] === 'focus-pick' && c[1] === keyOf('focusui'))).toBe(true)
  expect(await ui.find({ key: 'num:focusui@1' })).toBeUndefined()
  expect((await ui.find({ key: 'num:perm@1' }))?.props.hotkey).toBe('1')
  await ui.unmount()
})

test('refined：上下選卡不切換問題，Enter 才顯示選中的題目', async ($, on) => {
  const w = world(pending())
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const arrow = arrows($, ui, w)
  await arrow(1)
  expect(await chosenTag(ui)).toBe('focusui')
  expect(w.calls.filter(c => c[0] === 'focus-pick')).toEqual([])
  await ui.press({ key: 'name:focusui@1' })
  expect(w.shown.at(-1)).toBe('focusui')
  await ui.unmount()
})

test('refined：四個分頁維持上游篩選與選中第一張卡', async ($, on) => {
  const w = world(pending())
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  for (const [key, tags] of [
    ['tab:all', ['focusui', 'logging', 'tune', 'PROJ-6668', 'upgrade#2', 'perm']],
    ['tab:hidden', ['PROJ-6650']], ['tab:idle', ['chart']],
    ['tab:pending', ['perm', 'focusui', 'logging', 'PROJ-6668', 'upgrade#2']],
  ] as const) {
    await ui.press({ key })
    expect(await drawnTags(ui)).toEqual([...tags])
    expect(await chosenTag(ui)).toBe(tags[0])
  }
  await ui.unmount()
})

test('refined：捲動移動卡片窗口，畫面外編號仍可選到整張卡', async ($, on) => {
  const many = queued(10)
  const w = world({ ...focusOf('perm', many.map(c => c.tag)), sessions: [...SESSIONS, ...many] })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80, 26), surface: 'terminal' })
  expect(await drawnTags(ui)).toEqual(['perm', 'q0', 'q1', 'q2'])
  await $.ui.scroll({ component: 'Pane', requestId: PANE, offset: 0, by: 1, bodyRows: 26, contentRows: 26, origin: { kind: 'person' } })
  expect(await drawnTags(ui)).toEqual(['q0', 'q1', 'q2', 'q3'])
  await ui.press({ key: 'num:q8@1' })
  expect(await chosenTag(ui)).toBe('q8')
  expect(await drawnTags(ui)).toContain('q8')
  await ui.unmount()
})

test('refined：主要待回答每 900ms 閃爍，其餘問題維持實心圖標', async ($, on) => {
  const w = world(focusOf('focusui', ['logging']))
  appearanceConfig.set(w, { appearance: 'refined' })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.find({ key: 'status:focusui@1' }))?.text).toContain('◆ 待回答')
  expect((await ui.find({ key: 'status:logging@1' }))?.text).toContain('◆ 待回答')
  await clock.advance(900)
  expect((await ui.find({ key: 'status:focusui@1' }))?.text).toContain('◇ 待回答')
  await clock.advance(900)
  expect((await ui.find({ key: 'status:focusui@1' }))?.text).toContain('◆ 待回答')
  await ui.unmount()
})

test('設定檔：appearance 明確決定外觀；沒有檔案、沒有這個欄位、只設其他欄位或值不認得時都是魔改版外觀', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  // The fork look fills the selected card; upstream frames it, and only refined draws the status cell.
  const look = async () => {
    const card = await ui.find({ key: 'card:perm@1' })
    if (Object.values(BOARD_PALETTES).some(palette => palette.SEL === card?.props.backgroundColor) && card?.props.borderStyle === undefined) return 'roost'
    if (card?.props.borderStyle !== 'double') return undefined
    return (await ui.find({ key: 'status:perm@1' })) ? 'refined' : 'classic'
  }
  expect(await look()).toBe('roost')
  for (const [config, expected] of [
    [{}, 'roost'],
    [{ theme: 'dracula' }, 'roost'],
    [{ motion: false }, 'roost'],
    [{ theme: 'gruvbox', motion: false, other: 1 }, 'roost'],
    [{ appearance: 'roost' }, 'roost'],
    [{ appearance: 'fork' }, 'roost'],
    [{ appearance: 'refined' }, 'refined'],
    [{ appearance: 'classic' }, 'classic'],
    [{ appearance: 'fork', theme: 'dracula' }, 'roost'],
  ] as const) {
    appearanceConfig.set(w, config)
    await openPane($)
    expect(await look()).toBe(expected)
  }
  expect(w.toasts).toEqual([])
  appearanceConfig.set(w, { appearance: '錯誤外觀' })
  await openPane($)
  await openPane($)
  expect(await look()).toBe('roost')
  expect(w.toasts).toEqual(['config.json 的 appearance 不認得：錯誤外觀，改用 roost'])
  appearanceConfig.delete(w)
  await openPane($)
  expect(await look()).toBe('roost')
  await ui.unmount()
})

test('設定檔：不是中控台的分頁不讀 config.json，設定錯了也不跳提示；成為中控台後才提示一次', async ($, on) => {
  const w = world({ active: false })
  appearanceConfig.set(w, { theme: '不存在' })
  const clock = await start($, on, w)
  await clock.advance(4 * POLL_MS)
  expect(w.toasts).toEqual([])
  w.focus = pending()
  await clock.advance(4 * POLL_MS)
  expect(w.toasts).toEqual(['config.json 的 theme 不認得：不存在，改用 neutral'])
})

test('設定檔：綁定任務的面板在外掛重新載入後還原，不必重開窗格就採用 config.json 的 theme', async ($, on) => {
  const w = world(panelFocus())
  const config: AppearanceConfig = { motion: false }
  appearanceConfig.set(w, config)
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80, 40), surface: 'terminal' })
  expect((await ui.find({ key: 'task-card:runs:0' }))?.props.backgroundColor).toBe(BOARD_PALETTES.dracula.SEL)
  config.theme = 'gruvbox'
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect((await ui.find({ key: 'task-card:runs:0' }))?.props.backgroundColor).toBe(BOARD_PALETTES.gruvbox.SEL)
  expect(w.toasts).toEqual([])
  await ui.unmount()
})

test('設定檔：config.json 不是有效的 JSON 時跳一次提示並用預設外觀，重開面板不再重複', async ($, on) => {
  const w = world(pending())
  appearanceConfig.set(w, '{ "theme": "dracula", ')
  await start($, on, w)
  await openPane($)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(w.toasts).toEqual(['config.json 不是有效的 JSON，外觀改用預設'])
  expect((await ui.find({ key: 'card:perm@1' }))?.props.backgroundColor).toBe(BOARD_THEME.SEL)
  await ui.unmount()
})

test('refined：未設定的 theme 與 motion 使用預設值；無效 appearance 與 motion 各提示一次，外觀退回魔改版', async ($, on) => {
  const w = world(pending())
  const config: AppearanceConfig = { appearance: 'refined' }
  appearanceConfig.set(w, config)
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.find({ key: 'card:perm@1' }))?.text).toContain('◆ 待授權')
  expect((await ui.find({ key: 'card:perm@1' }))?.props.borderColor).toBe('cyan')
  expect(w.toasts).toEqual([])
  config.appearance = '錯誤外觀'
  config.motion = '否'
  await openPane($)
  await openPane($)
  expect(w.toasts).toEqual([
    'config.json 的 appearance 不認得：錯誤外觀，改用 roost',
    'config.json 的 motion 不認得：否，改用 true',
  ])
  expect((await ui.find({ key: 'card:perm@1' }))?.props.backgroundColor).toBe(BOARD_THEME.SEL)
  await ui.unmount()
})

test('refined：超過五筆排隊仍顯示完整隱藏數', async ($, on) => {
  const many = queued(10)
  const w = world({ ...focusOf('perm', many.map(c => c.tag)), sessions: [...SESSIONS, ...many] })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...band(cols), surface: 'terminal' })
    expect((await texts(ui)).some((t: string) => t.includes(`＋${cols === 80 ? 5 : 9} · `))).toBe(true)
    expect((await labels(ui)).filter((t: string) => /^[1-5]:/.test(t))).toHaveLength(5)
    await ui.unmount()
  }
})

test('refined：窄版一般與封存卡完整標頭文字包含預算內名稱且不超寬', async ($, on) => {
  const cards = [card('abcdefghijklmnopqrst'), card('abcdefghijklmnopq'), card('ABCDEFGHIJ', { archived: true, pending: false }), card('ABCDEFG', { archived: true, pending: false })]
  const w = world({ ...focusOf(cards[0]!.tag, [cards[1]!.tag]), sessions: cards })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  for (const cols of [46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    for (const tab of ['tab:pending', 'tab:hidden']) {
      await ui.press({ key: tab })
      const target = cards[(tab === 'tab:hidden' ? 2 : 0) + (cols === 36 ? 1 : 0)]!
      await arrowTo($, target.tag)
      const root = await ui.drawn()
      type Drawn = { type: string; key?: string; props?: { key?: string; width?: number; hotkey?: string; label?: string }; children?: (Drawn | string)[] }
      const findCard = (node: Drawn | string): Drawn | undefined => {
        if (typeof node === 'string') return undefined
        if ((node.key ?? node.props?.key) === `card:${target.key}`) return node
        for (const child of node.children ?? []) {
          const found = findCard(child)
          if (found) return found
        }
      }
      const drawn = findCard(root)
      expect(drawn).toBeDefined()
      const row = drawn!.children![0]!
      const rowText = (node: Drawn | string): string => {
        if (typeof node === 'string') return node
        const text = node.type === 'Button' ? `${node.props?.hotkey ?? ''}${node.props?.label ?? ''}` : (node.children ?? []).map(rowText).join('')
        const cells = [...text].reduce((n, c) => n + (/[\u3000-\u9fff\uff00-\uffef]/u.test(c) ? 2 : 1), 0)
        return text + ' '.repeat(Math.max(0, (node.props?.width ?? cells) - cells))
      }
      const rendered = rowText(row)
      const name = target.tag
      expect(rendered.includes(name)).toBe(true)
      const cells = [...rendered].reduce((n, c) => n + (/[\u3000-\u9fff\uff00-\uffef]/u.test(c) ? 2 : 1), 0)
      expect(cells).toBeLessThanOrEqual(cols - 6)
    }
    await ui.unmount()
  }
})

const longBandQuestion = `第一行\n\n${'問'.repeat(500)}\n最後一行`
const longBandQueue = Array.from({ length: 5 }, (_, i) => ({ tag: `排隊名稱${i}abcdefghijk`, isNew: true }))

test('寬度：✨ 算 2 欄，排隊名稱後的 ✨ 照 2 欄預留', () => {
  expect(columns('✨')).toBe(2)
  expect(columns('a ✨')).toBe(4)
  const rows = focusBandRows({ cols: 80, maxRows: 20, question: '問題', queue: [{ tag: 'abc', isNew: true }], hiddenCount: 0 })
  expect(rows.queueLabels).toEqual(['abc ✨'])
  expect(rows.keyLines.flat().find(item => item.index === 2)?.width).toBe(columns('abc') + 3 + 7)
})

test('refined：80 與 46 欄先保留換行操作列，長多行問題只取得剩餘行數', () => {
  for (const cols of [80, 46]) {
    const rows = focusBandRows({ cols, maxRows: 10, question: longBandQuestion, queue: longBandQueue, hiddenCount: 2 })
    expect(rows.actions).toBe(1)
    expect(rows.keys).toBe(cols === 80 ? 3 : 2)
    expect(rows.question).toBe(cols === 80 ? 3 : 4)
    expect(rows.margin + rows.separator + rows.header + rows.actions + rows.keys + rows.question).toBeLessThanOrEqual(10)
    expect(rows.questionText.startsWith('第一行\n\n')).toBe(true)
    expect(rows.questionText.endsWith('…')).toBe(true)
    expect(rows.questionText.includes('最後一行')).toBe(false)
    const short = focusBandRows({ cols, maxRows: 10, question: '第一行\n\n最後一行', queue: longBandQueue, hiddenCount: 2 })
    expect(short.question).toBe(3)
    expect(short.questionText).toBe('第一行\n\n最後一行')
    const wrapped = focusBandRows({ cols, maxRows: 10, question: '問'.repeat(40), queue: longBandQueue, hiddenCount: 2 })
    expect(wrapped.question).toBe(2)
    expect(wrapped.questionText).toBe('問'.repeat(40))
  }
})

test('refined：長多行問題與五個長排隊名稱仍畫出操作與 0 面板', async ($, on) => {
  const many = [...longBandQueue.map(q => card(q.tag)), card('隱藏一'), card('隱藏二')]
  const w = world({ ...focusOf('perm', many.map(c => c.tag)), sessions: [card('perm', { question: longBandQuestion }), ...many] })
  w.focus.queue = many.map(c => ({ key: c.key, isNew: true }))
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...band(cols, 10), surface: 'terminal' })
    const drawn = await ui.drawn()
    const buttons: string[] = []
    type Drawn = { type: string; props: { hotkey?: string; label?: string }; children?: (Drawn | string)[] }
    const visit = (node: Drawn | string) => {
      if (typeof node === 'string') return
      if (node.type === 'Button') buttons.push(`${node.props.hotkey ?? ''}: ${node.props.label}`)
      for (const child of node.children ?? []) visit(child)
    }
    visit(drawn)
    expect(buttons).toContain('9: 顯示問題')
    expect(buttons).toContain('8: 延後處理')
    expect(buttons).toContain('0: 面板')
    expect(buttons).toContain(`1: ${longBandQueue[0]!.tag} ✨`)
    expect((await texts(ui)).includes(`＋${cols === 80 ? 2 : 6} · `)).toBe(true)
    expect((await texts(ui)).find((text: string) => text.startsWith('第一行'))?.endsWith('…')).toBe(true)
    await ui.unmount()
  }
})

const contrast = (a: string, b: string): number => {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map(i => {
      const value = parseInt(hex.slice(i, i + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722
  }
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

test('主題：命名配色有底色，中性不覆蓋，淺色次要文字與 Dracula 框線可辨識', () => {
  expect(Object.hasOwn(THEMES.neutral, 'bg')).toBe(false)
  for (const name of ['dracula', 'gruvbox', 'light', 'neutral-light'] as const) {
    expect(THEMES[name].bg).toMatch(/^#[0-9a-f]{6}$/)
  }
  for (const name of ['light', 'neutral-light'] as const) {
    const theme = THEMES[name]
    expect(contrast(theme.dim!, theme.bg!)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(theme.fg!, theme.bg!)).toBeGreaterThanOrEqual(4.5)
  }
  expect(contrast(THEMES.dracula.border!, THEMES.dracula.bg!)).toBeGreaterThanOrEqual(3)
})

test('主題：neutral-light、gruvbox、light 的邊框對底色至少 3:1', () => {
  for (const name of ['neutral-light', 'gruvbox', 'light'] as const) {
    const theme = THEMES[name]
    expect(contrast(theme.border!, theme.bg!), name).toBeGreaterThanOrEqual(3)
  }
})

test('主題：每個主題的選取框強調色不等於任何狀態色，gruvbox 的強調色也不等於次要文字色', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    for (const role of ['busy', 'waiting', 'blocked', 'answered', 'error'] as const) expect(t.accent, `${name} ${role}`).not.toBe(t[role])
  }
  expect(THEMES.gruvbox.accent).not.toBe(THEMES.gruvbox.muted)
})

test('面板：命名主題最外層帶底色，中性與 classic 不增加底色', async ($, on) => {
  const w = world(pending())
  const config: AppearanceConfig = { appearance: 'refined', theme: 'dracula', motion: false }
  appearanceConfig.set(w, config)
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  type Drawn = { type: string; props: { backgroundColor?: string }; children?: (Drawn | string)[] }
  const outer = (node: Drawn): Drawn => node.type === 'Box' ? node : outer(node.children!.find(child => typeof child !== 'string') as Drawn)
  for (const name of ['dracula', 'gruvbox', 'light', 'neutral-light', 'neutral'] as const) {
    config.theme = name
    await openPane($)
    const box = outer(await ui.drawn())
    expect(box.props.backgroundColor).toBe('bg' in THEMES[name] ? THEMES[name].bg : undefined)
    expect(Object.hasOwn(box.props, 'backgroundColor')).toBe(name !== 'neutral')
  }
  config.appearance = 'classic'
  config.theme = 'dracula'
  await openPane($)
  expect(Object.hasOwn(outer(await ui.drawn()).props, 'backgroundColor')).toBe(false)
  await ui.unmount()
})

// Groups with their items as the task view emits them: a band row, then the items with rails; the 待辦 tab gets the same tree.
function treeBoard(sizes: number[], extra: object = {}) {
  const at = 5820000
  const cards: any[] = []
  const nodes: any[] = []
  sizes.forEach((n, g) => {
    cards.push({ key: `t:g${g}`, name: `群組${g}`, line: null, detail: '完成剩餘有效子項', star: 0, at, rails: '', status: 'queued', state: 'idle', progress: { done: 0, total: n } })
    for (let i = 0; i < n; i++) cards.push({ key: `t:g${g}i${i}`, name: `項目${g}-${i}`, line: null, detail: i === 0 ? 'Sonnet 施工中，等回報' : '', star: 0, at, rails: i === n - 1 ? '╰─ ' : '├─ ', status: 'queued', state: 'idle' })
    nodes.push(node(`群組${g}`, 'queued', { progress: { done: 0, total: n }, at, children: Array.from({ length: n }, (_, i) => node(`項目${g}-${i}`, 'queued')) }))
  })
  return { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [{ key: 'idle', symbol: '◦', label: '待辦', stars: 0, cards }], todos: nodes, ...extra }
}
const cardKeys = (board: any) => board.sections.flatMap((section: any) => section.cards.map((c: any) => c.key))
const cardRow = (board: any, key: string) => `task-row:idle:${cardKeys(board).indexOf(key)}`
const backgrounds = async (ui: Mounted) => (await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.SEL && /^(task-card|detail):/.test(box.key ?? '')).map(box => box.key!)
const marks = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).filter(text => text.text === '▌')




// The window rows (blank ones included) and the two counts as drawn: cards the window shows, those above and below.
async function windowFacts(ui: Mounted, board: any) {
  const keys = cardKeys(board)
  const drawn = (await ui.findAll({ type: 'Box' })).map(box => box.key ?? '').filter(key => /^task-card:idle:\d+$/.test(key)).map(key => Number(key.split(':')[2]))
  const top = (await ui.find({ key: 'tab-rule' }))!.text
  const bottom = (await ui.find({ key: 'panel-controls' }))!.text
  return { height: (await ui.find({ key: 'task-window' }))!.props.height, drawn, above: drawn.length ? Math.min(...drawn) : 0, below: drawn.length ? keys.length - Math.max(...drawn) - 1 : keys.length, top, bottom }
}






// ---- Demo-aligned task panel (the approved worktree-console-preview 魔改版). ----
// A pure-data copy of the board the view model builds from the demo's sample task (test/fixtures/worktree-console/focus-terminal.mjs
// `demoBoard`); the plugin sandbox cannot import node builtins, so the shape is written out here.
const demoNow = 6_000_000
const minutesAgo = (n: number) => demoNow - n * 60_000
const demoPanel = (extra: object = {}) => ({
  name: 'acme-storefront｜魔改版收尾', pending: [], unacked: 1, orphanReports: [], workers: 3, current: '總指揮', now: demoNow,
  freshness: { stale: false, observedAgoMs: 0, boardAgoMs: null }, notice: '', problems: [], revision: 8, key: '/demo',
  todos: [
    node('fork panel v2', 'waiting', { tone: 'waiting', progress: { done: 2, total: 3 }, at: minutesAgo(3), children: [node('Ghostty 實機檢查', 'waiting')] }),
    node('task-state M1', 'doing', { tone: 'doing', progress: { done: 1, total: 3 }, at: minutesAgo(3), children: [node('store 交易', 'done', { stars: 1 }), node('完成傳播', 'doing'), node('整合檢查', 'queued', { blockers: ['完成傳播'] })] }),
    node('M2 在途與交接', 'queued', { progress: { done: 0, total: 5 }, children: ['單次交接 claim', 'durable runner', '交接回寫', 'Herdr 收線', '回歸測試'].map(id => node(id, 'queued')) }),
    node('retro · 10-08', 'parked', { tone: 'parked', progress: { done: 0, total: 1 }, at: minutesAgo(12), children: [node('工作流複盤', 'parked')] }),
    node('M0 格式與驗證器', 'done', { tone: 'done', progress: { done: 2, total: 2 }, children: [node('Herdr tidy', 'done'), node('Herdr keymap', 'done')] }),
  ],
  timelineRows: [{ id: 'e1', time: '13:10', text: 'Herdr tidy · 驗收通過' }, { id: 'e2', time: '13:25', text: 'store 交易 · 交付' }],
  buckets: {
    attention: [
      { key: 'panel', kind: 'waiting', group: 'glance', name: '要看一眼｜fork panel v2｜分頁開著選單', sessionId: null },
      { key: 'install', kind: 'permission', group: 'glance', name: '要看一眼｜Ghostty 安裝版更新｜分頁在等你授權', sessionId: null },
    ],
    runs: [
      { key: 'run:d3', name: '結果提交（D3）', state: 'running', detail: '完成傳播 · r-M1-03', at: minutesAgo(8) },
      { key: 'run:d2', name: '整合 smoke（D2）', state: 'interrupted', detail: 'host 中斷 · 待續跑', at: minutesAgo(12) },
      { key: 'run:d4', name: 'claim 核對（D4）', state: 'queued', detail: '待啟動', at: null },
    ],
  },
  ...extra,
})
const panelFocus = (extra: object = {}, board: object = {}) => focusOf('perm', [], { sessions: [card('perm')], taskBoard: demoPanel(board), commander: commander({ pingUntil: '16:50' }), motion: false, ...extra })
async function demoUi($: Engine, on: On, cols: number, rows: number, extra: object = {}, board: object = {}) {
  const w = world(panelFocus(extra, board))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(cols, rows), surface: 'terminal' })
  return { w, ui, clock }
}
const rowText = async (ui: Pick<Mounted, 'find'>, key: string) => (await ui.find({ key }))!.text.trimEnd()
const textNode = async (ui: Mounted, value: string, within?: string) => (await ui.findAll({ type: 'Text' })).find(node => node.text === value)!

const execution = {
  doing: [{ key: 'doing:mine', name: '訂單頁：確認欄位', state: 'doing', detail: '比對地址', at: null }],
  preview: ['訂單頁：姓名', '訂單頁：電話', '驗證：收件人'], total: 4, note: '分組清單，跨組先後未確認',
}

test('工作線確認的順序可見插單與原位置，未排工作不冒充下一步', async ($, on) => {
  const plan = { ...execution, planned: 2, preview: ['第 1 步 修復（新插入）', '第 2 步 匯出（原第 1 步）', '未排 配色'], note: '已排 2 項，未排 1 項', total: 3 }
  const { ui } = await demoUi($, on, 46, 40, {}, { execution: plan })
  const screen = await rowText(ui, 'task-window')
  expect(screen).toContain('已排 2 項，未排 1 項')
  expect(screen).not.toContain('非執行承諾')
  for (const item of plan.preview) expect(screen).toContain(item)
  await ui.unmount()
})

test('正本工作線顯示版本、等你處理、執行順序與分組預覽，按 g 到完整待辦', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40, {}, { execution, freshness: { stale: true, observedAgoMs: 17 * 60000 } })
  expect(await rowText(ui, 'task-header')).toMatch(/版本 8.*資料 17 分前/)
  const screen = await rowText(ui, 'task-window')
  expect(await rowText(ui, 'task-pending')).toMatch(/^╭ ⋄ 等你處理 · 2 ─+╮$/)
  expect(screen).not.toContain('要看一眼 2')
  expect(screen).toContain('執行順序')
  expect(screen).toContain('外派中')
  expect(screen).toContain('中斷')
  expect(screen).toContain('總指揮 訂單頁：確認欄位')
  expect(screen).toContain('比對地址')
  expect(screen).toContain('分組清單，跨組先後未確認')
  expect(screen).toContain('非執行承諾')
  for (const item of execution.preview) expect(screen).toContain(item)
  expect(screen).toContain('3/4')
  expect(screen).toContain('g 待辦看完整清單')
  await hotkey(ui, 'g')
  expect(await rowText(ui, 'tabs')).toContain('⋄ 待辦 4 ⋄')
  await ui.unmount()
})

test('窄視窗優先顯示等待處理的問題，Page 可看完每列與預覽，9 仍印完整待決', async ($, on) => {
  const attention = [
    ...Array.from({ length: 12 }, (_, i) => ({ key: `q:${i}`, kind: 'question', group: 'answer', name: `要回答｜第${i + 1}題` })),
    { key: 'accept', kind: 'accept', group: 'accept', name: '要驗收｜訂單頁' },
    { key: 'perm@1', kind: 'permission', group: 'glance', name: '要看一眼｜等你授權' },
  ]
  const { ui, w } = await demoUi($, on, 36, 19, {}, { execution, buckets: { attention, runs: [] } })
  expect(await rowText(ui, 'task-window')).toContain('要回答｜第1題')
  expect(cardWidth(await rowText(ui, 'task-pending'))).toBeLessThanOrEqual(36)
  const screens = [await rowText(ui, 'task-window')]
  for (let i = 0; i < 8 && !screens.at(-1)!.includes('完整清單'); i++) {
    await $.ui.scroll({ component: 'Pane', requestId: PANE, offset: 0, by: 19, bodyRows: 19, contentRows: 19, origin: { kind: 'person' } })
    screens.push(await rowText(ui, 'task-window'))
  }
  for (const row of attention) expect(screens.join('\n')).toContain(row.name)
  expect(screens.at(-1)).toContain('完整清單')
  expect(w.shown).toEqual([])
  await hotkey(ui, '9')
  const full = w.writes[`${HOME}/show/${encodeURIComponent('待決')}.md`]
  for (const row of attention) expect(full).toContain(row.name)
  await ui.unmount()
})

test('待決選取不投遞，9 查看所選授權，8 只能把目前的分頁移到隊尾', async ($, on) => {
  const attention = [
    { key: 'menu@1', kind: 'waiting', group: 'glance', name: '要看一眼｜分頁選單' },
    { key: 'perm@1', kind: 'permission', group: 'glance', name: '要看一眼｜等你授權' },
  ]
  const { ui, w } = await demoUi($, on, 46, 24,
    { sessions: [card('menu'), card('perm', { status: '等待授權' })], queue: [{ key: 'menu@1', isNew: false }] },
    { execution, buckets: { attention, runs: [] } })
  expect(await ui.find({ key: 'hotkey:later' })).toBeUndefined()
  await personFocus($, 'name:perm@1')
  expect(w.calls.filter(call => call[0] !== 'focus')).toEqual([])
  await hotkey(ui, '9')
  expect(w.shown).toEqual(['perm'])
  await hotkey(ui, '8')
  expect(w.calls).toContainEqual(['focus-later'])
  await ui.unmount()
})

test('等你處理列按 Enter 或點一下就印這一列的題目，和 9 相同；9 仍有效', async ($, on) => {
  const attention = [
    { key: 'menu@1', kind: 'waiting', group: 'glance', name: '要看一眼｜分頁選單' },
    { key: 'perm@1', kind: 'permission', group: 'glance', name: '要看一眼｜等你授權' },
    { key: 'question:q', kind: 'question', group: 'answer', name: '要選｜保留還是拿掉？', card: ['【要你決定】保留還是拿掉？'], sessionId: null },
  ]
  const { ui, w } = await demoUi($, on, 46, 40,
    { sessions: [card('menu'), card('perm', { status: '等待授權' })] },
    { execution, buckets: { attention, runs: [] } })
  await ui.press({ key: 'name:perm@1' })
  expect(w.shown).toEqual(['perm'])
  expect((await ui.find({ key: 'task-pending-row:1' }))!.props.backgroundColor).toBe(BOARD_THEME.SEL)
  await ui.press({ key: 'name:question:q' })
  expect(w.shown).toEqual(['perm', '待決'])
  await ui.press({ key: 'name:menu@1' })
  await hotkey(ui, '9')
  expect(w.shown).toEqual(['perm', '待決', 'menu', 'menu'])
  await ui.unmount()
})

test('工作線的驗收與看一眼只留兩件，有交期的不收；按 a 展開再收起，按鈕寫出按鍵', async ($, on) => {
  const accept = (id: string, extra = {}) => ({ key: `accept:${id}`, kind: 'accept', group: 'accept', name: `要驗收｜${id}`, card: [`【要你驗收】${id}`, '看：報告'], sessionId: null, ...extra })
  const attention = [
    { key: 'question:q', kind: 'question', group: 'answer', name: '要選｜可以開工嗎？', card: ['【要你決定】可以開工嗎？'], sessionId: null },
    accept('甲'), accept('乙'), accept('丙'), accept('丁', { urgent: true, card: ['【要你驗收】丁', '看：/a/b/lines/丁/report.md', '交期 2026-12-26 18:00', '等這件完成：戊'] }),
  ]
  const { ui } = await demoUi($, on, 60, 40, {}, { execution, buckets: { attention, runs: [] } })
  const screen = await rowText(ui, 'task-window')
  expect(screen).toMatch(/甲[\s\S]*乙[\s\S]*丁[\s\S]*\[a\] 還有 1 件要你看/)
  expect(screen).not.toContain('丙')
  expect((await ui.find({ key: 'pending-show' }))!.props.label).toBe('[9] 看問題')
  await ui.press({ key: 'name:accept:丁' })
  expect(await rowText(ui, 'task-window')).toMatch(/看：丁\/report\.md +│[\s\S]*交期 2026-12-26 18:00[\s\S]*等這件完成：戊/)
  await hotkey(ui, 'a')
  expect(await rowText(ui, 'task-window')).toMatch(/丙[\s\S]*\[a\] 收起/)
  await ui.press({ key: 'name:accept:丙' })
  await hotkey(ui, 'a')
  expect(await rowText(ui, 'task-window')).not.toContain('丙')
  expect((await ui.find({ key: 'task-pending-row:0' }))!.props.backgroundColor).toBe(BOARD_THEME.SEL)
  await ui.unmount()
})

for (const cols of [36, 40, 46]) for (const checkedAt of [0, demoNow]) test(`${cols} 欄：工作線與${checkedAt ? '四段清單' : '待辦樹'}的標題都不截斷，放不下就換行，任務名也是`, async ($, on) => {
  const long = (n: number) => `第${n}件購物車裡不能買的商品要用灰色字顯示`
  const node = (n: number, extra = {}) => ({ id: `n${n}`, title: long(n), status: 'queued', tone: 'queued', stars: 0, progress: null, at: null, blockers: [], children: [], ...extra })
  const row = (n: number, word: string) => ({ id: `r${n}`, name: long(n), full: long(n), status: 'queued', word, detail: '下一步', under: '大項名稱寫得很長很長很長', checked: true })
  const attention = [1, 2].map(n => ({ key: `accept:${n}`, kind: 'accept', group: 'accept', name: `要驗收｜${long(n)}｜補充說明`, card: [`【要你驗收】${long(n)}`, '大項：大項名稱'], sessionId: null }))
  const board = {
    name: '魔改版收尾與最終回顧加上面板文字一起看', buckets: { attention, runs: [{ key: 'run:1', name: long(3), state: 'running', detail: '', at: demoNow }] },
    execution: { ...execution, doing: [{ key: 'doing:1', name: long(4), under: '大項名稱', state: 'doing', detail: '', at: null }], preview: [long(5), long(6), long(7)], previewUnder: ['大項甲', '大項甲', '大項乙'] },
    todos: [node(8, { children: [node(9, { blockers: [long(10)] }), node(11)] })],
  }
  const whole = async (ui: Mounted, numbers: number[]) => {
    // A row's right side is drawn between the two halves of its title: drop it to read the title in one piece.
    const screen = (await ui.findAll({ type: 'Text' })).map(text => text.text).filter(text => !/^\s*(▾|剛剛|—|!51 CI 失敗|等 !52 未合併 · 5 項)\s*$/.test(text)).join('').replace(/[│\s]/g, '')
    expect(screen).not.toContain('…')
    for (const n of numbers) expect(screen).toContain(long(n))
    return screen
  }
  const sections = [{ key: 'doing', label: '我這邊推進', rows: [row(12, '!51 CI 失敗'), row(13, '等 !52 未合併 · 5 項')], lead: 2 }]
  const overview = checkedAt ? { checkedAt, stale: false, checked: 2, total: 2, sections } : null
  const { ui } = await demoUi($, on, cols, 64, {}, { ...board, overview })
  const work = await whole(ui, [1, 2, 3, 4, 5, 6, 7])
  expect(work.match(/大項甲/g)).toHaveLength(1)
  expect(work).not.toContain('大項乙')
  expect((await rowText(ui, 'task-header')).replace(/[▐▌\s]/g, '')).toContain('一起看')
  await hotkey(ui, 'g')
  const todo = await whole(ui, overview ? [12, 13] : [8, 9, 10, 11])
  if (overview) {
    // Only the open row says which group it is in.
    expect((await rowText(ui, 'overview-row:r12')).replace(/\s/g, '')).toContain('大項：大項名稱')
    expect(todo.match(/大項名稱/g)).toHaveLength(1)
  }
  await ui.unmount()
})

test('合併列的成員放不下時寫還有幾項', async ($, on) => {
  const members = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 件`)
  const row = { id: '開工', name: '可以開工嗎？', status: 'waiting', word: '30 項', full: '可以開工嗎？', detail: '', checked: true, members }
  const { ui } = await demoUi($, on, 46, 24, {}, { overview: { checkedAt: demoNow, stale: true, checked: 0, total: 0, sections: [{ key: 'you', label: '要你出手', rows: [row] }] } })
  await hotkey(ui, 'g')
  await ui.press({ key: 'overview:開工' })
  expect(await rowText(ui, 'overview-row:開工')).toMatch(/· 第 1 件[\s\S]*…還有 \d+ 項/)
  await ui.unmount()
})

test('點下面一列攤開後放不下時，畫面捲到看得到它；沒對過任何項目就不寫對過', async ($, on) => {
  const row = (id: string, members?: string[]) => ({ id, name: `${id}件事`, status: 'waiting', word: '', full: `${id}件事`, detail: '', checked: true, ...(members ? { members } : {}) })
  const rows = [...Array.from({ length: 9 }, (_, i) => row(`第${i}`)), row('最後', Array.from({ length: 10 }, (_, i) => `成員 ${i}`))]
  const { ui } = await demoUi($, on, 46, 26, {}, { overview: { checkedAt: demoNow, stale: false, checked: 0, total: 0, sections: [{ key: 'you', label: '要你出手', rows }] } })
  await hotkey(ui, 'g')
  expect(await ui.find({ key: 'overview-checked' })).toBeUndefined()
  await ui.press({ key: 'overview:最後' })
  expect(await rowText(ui, 'task-window')).toMatch(/最後件事[\s\S]*成員 9/)
  await ui.unmount()
})

test('工作線 46 欄：待決框、外派區段與卡片列照 demo 逐列相同', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  expect(await rowText(ui, 'task-header')).toBe(`▐✷ acme-storefront▌                 更新 ${new Date(demoNow).toTimeString().slice(0, 5)}`)
  expect(await rowText(ui, 'tabs')).toBe(' │ ⋄ 工作線 ⋄ │     待辦 4')
  expect(await rowText(ui, 'task-pending-row:0')).toBe('│◊ 要看一眼｜fork panel v2｜分頁開著選單│')
  expect(await rowText(ui, 'task-pending-row:1')).toBe('│⊛ 要看一眼｜Ghostty 安裝版更新｜分頁在等你…│')
  expect(await rowText(ui, 'task-pending')).toBe(`╭ ⋄ 待決 · 要看一眼 2 ${'─'.repeat(23)}╮`)
  expect(await rowText(ui, 'task-pending-end')).toBe(`╰ 看問題 9  ·  先放後面 8 ${'─'.repeat(19)}╯`)
  expect(await rowText(ui, 'task-label:外派')).toBe(`⋄ 外派 ${'╌'.repeat(38)}`)
  for (const label of ['進行中', '會話']) expect(await ui.find({ key: `task-label:${label}` })).toBeUndefined()
  expect(await rowText(ui, 'task-row:runs:0')).toBe(' ↠ 外派中 結果提交（D3）                 8 分')
  expect(await rowText(ui, 'task-detail:runs:0')).toBe('   完成傳播 · r-M1-03')
  expect(await rowText(ui, 'task-bar:runs:0')).toBe('   ·······⠒⠶⣿⣿⠶⠒·······')
  expect(await rowText(ui, 'task-row:runs:1')).toBe(' ⊘ 中斷　 整合 smoke（D2）              12 分')
  expect(await rowText(ui, 'task-detail:runs:1')).toBe('   host 中斷 · 待續跑')
  expect(await rowText(ui, 'task-row:runs:2')).toBe(' ▷ 排隊中 claim 核對（D4）                  —')
  await ui.unmount()
})

test('工作線 80 欄：外派進度條與時間在同一列的固定欄位', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40)
  expect(await rowText(ui, 'task-row:runs:0')).toBe(' ↠ 外派中 結果提交（D3）                     ·······⠒⠶⣿⣿⠶⠒·······          8 分')
  expect(await ui.find({ key: 'task-bar:runs:0' })).toBeUndefined()
  await ui.unmount()
})

test('顏色與粗細：狀態詞各依狀態上色、卡片底 S1／選中 SEL、使用中分頁與計數粗體、細節列 text2', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  const colorOf = async (value: string) => (await textNode(ui, value)).props.color
  expect(await colorOf('排隊中 ')).toBe(BOARD_THEME.text3)
  expect(await colorOf('外派中 ')).toBe(BOARD_THEME.busy)
  expect(await colorOf('中斷　 ')).toBe(BOARD_THEME.error)
  expect(await colorOf('◊ ')).toBe(BOARD_THEME.waiting)
  expect(await colorOf('⊛ ')).toBe(BOARD_THEME.blocked)
  const card = (await ui.find({ key: 'task-card:runs:0' }))!
  const other = (await ui.find({ key: 'task-card:runs:1' }))!
  expect(card.props.backgroundColor).toBe(BOARD_THEME.SEL)
  expect(other.props.backgroundColor).toBe(BOARD_THEME.card)
  expect((await textNode(ui, '完成傳播 · r-M1-03')).props.color).toBe(BOARD_THEME.text2)
  const label = await textNode(ui, '工作線')
  expect(label.props.bold).toBe(true)
  expect(label.props.color).toBe(BOARD_THEME.text1)
  expect((await ui.find({ key: 'tab:todo' }))!.props.dimColor).toBe(true)
  const counts = (await ui.findAll({ type: 'Text' })).filter(node => ['2'].includes(node.text))
  expect(counts.length).toBeGreaterThanOrEqual(1)
  expect(counts.every(node => node.props.bold === true)).toBe(true)
  expect((await textNode(ui, '更新 16:35'.replace('16:35', new Date(demoNow).toTimeString().slice(0, 5)))).props.color).toBe(BOARD_THEME.text3)
  await ui.unmount()
})

test('待決框：看問題 9 與先放後面 8 都在框的下緣', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  expect((await ui.find({ key: 'pending-show' }))!.props.label).toBe('看問題 9')
  expect((await ui.find({ key: 'pending-later' }))!.props.label).toBe('先放後面 8')
  await ui.unmount()
})

test('待決框：只剩一則任務狀態題時沒有 8，按 9 經 focus-show 印出完整題目卡，不經過模型', async ($, on) => {
  const card = ['【要你決定】修改結帳流程：舊版按鈕要先保留還是直接拿掉？', '現況：新版已在測試站、還有人用舊版', '要選：', '  a. 先保留按鈕（建議） — 可以切回', '  b. 直接拿掉 — 切不回去', '不回答的話：照建議做']
  const attention = [{ key: 'question:q', kind: 'question', group: 'answer', name: '要選｜修改結帳流程：舊版按鈕要先保留還是直接拿掉？｜建議 先保留按鈕', card, sessionId: null }]
  const { ui, w } = await demoUi($, on, 46, 40, {}, { buckets: { ...demoPanel().buckets, attention } })
  expect(await ui.find({ key: 'pending-later' })).toBeUndefined()
  await ui.press({ key: 'pending-show' })
  expect(w.shown).toEqual(['待決'])
  expect(w.writes[`${HOME}/show/${encodeURIComponent('待決')}.md`]).toBe(['## 要回答（1）', '', `1. ${card[0]}`, ...card.slice(1).map(line => `   ${line}`)].join('\n'))
  expect(w.toasts).toEqual([])
  await ui.unmount()
})

test('待決框：標頭依三組計數，要驗收列用 ⍚，列文字就是共用列格式', async ($, on) => {
  const attention = [
    { key: 'question:q', kind: 'question', group: 'answer', name: '要選｜修改結帳流程：保留還是拿掉？｜建議 保留', card: ['【要你決定】修改結帳流程：保留還是拿掉？'], sessionId: null },
    { key: 'accept:a', kind: 'accept', group: 'accept', name: '要驗收｜訂單明細頁｜2 項一起驗｜等了 3 天', card: ['【要你驗收】訂單明細頁'], sessionId: null },
    { key: 'glance:g', kind: 'glance', group: 'glance', name: '要看一眼｜帳戶：帳號權限｜等 使用者 登入', card: ['【要你看一眼】帳戶：帳號權限'], sessionId: null },
  ]
  const { ui } = await demoUi($, on, 80, 40, {}, { buckets: { ...demoPanel().buckets, attention } })
  expect(await rowText(ui, 'task-pending')).toMatch(/^╭ ⋄ 待決 · 要回答 1 · 要驗收 1 · 要看一眼 1 ─+╮$/)
  expect(await rowText(ui, 'task-pending-row:0')).toBe('│◊ 要選｜修改結帳流程：保留還是拿掉？｜建議 保留│')
  expect(await rowText(ui, 'task-pending-row:1')).toBe('│⍚ 要驗收｜訂單明細頁｜2 項一起驗｜等了 3 天│')
  expect(await rowText(ui, 'task-pending-row:2')).toBe('│◊ 要看一眼｜帳戶：帳號權限｜等 使用者 登入│')
  expect((await textNode(ui, '⍚ ')).props.color).toBe(BOARD_THEME.self)
  await ui.unmount()
})

test('空的外派區段仍印標題、沒有待決時不畫框；進行中與會話已不是區段', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40, {}, { buckets: { attention: [], runs: [] } })
  expect(await ui.find({ key: 'task-pending-frame' })).toBeUndefined()
  expect(await ui.find({ key: 'task-label:外派' })).toBeDefined()
  for (const label of ['進行中', '會話']) expect(await ui.find({ key: `task-label:${label}` })).toBeUndefined()
  expect((await ui.findAll({ type: 'Box' })).filter(box => /^task-card:/.test(box.key ?? ''))).toEqual([])
  await ui.unmount()
})

test('標頭徽章文字用配色的 pillText，鍵位列文字用 text3', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40)
  expect((await textNode(ui, '✷ acme-storefront')).props.color).toBe(BOARD_THEME.pillText)
  for (const label of ['d 密集', 'l 圖例']) expect((await textNode(ui, label)).props.color).toBe(BOARD_THEME.text3)
  await ui.unmount()
})

test('沒有 buckets 的狀態（舊 payload）也能畫，外派區段是空的', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40, {}, { buckets: undefined })
  expect(await ui.find({ key: 'task-label:外派' })).toBeDefined()
  expect(await ui.find({ key: 'task-pending-frame' })).toBeUndefined()
  await ui.unmount()
})

test('舊 payload 還帶著 lines 與 sessions：待決與外派照畫，兩份清單不畫、不影響選取，也不讓鍵盤走到它們', async ($, on) => {
  const old = { lines: [{ key: 'line:m1', name: '舊的工作線', state: 'working', detail: '細節', executor: 'Codex', at: minutesAgo(3), progress: { done: 1, total: 3 } }], sessions: [{ key: 'perm@1', name: '舊的會話', state: 'idle', detail: '', at: minutesAgo(3) }] }
  const { ui } = await demoUi($, on, 46, 40, {}, { buckets: { ...demoPanel().buckets, ...old } })
  const screen = (await texts(ui)).join('\n')
  for (const gone of ['舊的工作線', '舊的會話']) expect(screen).not.toContain(gone)
  for (const label of ['進行中', '會話']) expect(await ui.find({ key: `task-label:${label}` })).toBeUndefined()
  expect((await ui.findAll({ type: 'Button' })).map(node => node.key).filter(key => /^(name|show|unarchive):/.test(key ?? ''))).toEqual(['name:run:d3', 'name:run:d2', 'name:run:d4'])
  expect((await ui.findAll({ type: 'Box' })).filter(box => /^task-card:/.test(box.key ?? '')).map(box => box.key)).toEqual(['task-card:runs:0', 'task-card:runs:1', 'task-card:runs:2'])
  await ui.unmount()
})

test('固定列 46 欄：兩行本視窗與按鈕、兩行鍵位；沒有 worker 數列也沒有 ▌ 選取標記', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  expect(await rowText(ui, 'task-keys-1')).toBe('d 密集 · l 圖例 · 離座')
  expect(await rowText(ui, 'task-keys-2')).toBe('↑↓ 選列 · Enter 看問題 · Esc 關面板')
  expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe(3)
  expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(40 - 5 - (1 + 3 + 2))
  const all = (await texts(ui)).join('\n')
  expect(all).not.toContain('本任務：總指揮')
  expect((await texts(ui)).filter(value => value === '▌')).toHaveLength(6)
  await hotkey(ui, 'g')
  expect(await rowText(ui, 'task-keys-2')).toBe('↑↓ 選列 · Enter 開／合 · Esc 關面板 · t 工作線')
  await ui.unmount()
})

test('鍵位提示列只寫此處真的有作用的鍵，依重要度排、窄版先捨後面的', async ($, on) => {
  const { ui } = await demoUi($, on, 36, 40, {}, { execution })
  expect(await rowText(ui, 'task-keys-2')).toBe('↑↓ 選列 · Enter 看問題 · Esc 關面板')
  expect(await rowText(ui, 'task-pending')).toMatch(/^╭ ⋄ 等你處理 · \d+ ─+╮$/)
  await ui.unmount()
})

test('鍵位提示列：沒有等你處理的列就不寫 Enter 看問題', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40, {}, { buckets: { ...demoPanel().buckets, attention: [] } })
  expect(await rowText(ui, 'task-keys-2')).toBe('↑↓ 選列 · Esc 關面板 · g 待辦')
  await ui.unmount()
})

test('固定列 80 欄：本視窗與寫交接文件按鈕同一列，整理文件與清舊線在下一列', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40)
  expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe(2)
  expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(40 - 5 - (1 + 2 + 2))
  await ui.unmount()
})

test('視窗太窄：整個面板換成一行警示', async ($, on) => {
  const { ui } = await demoUi($, on, 30, 40)
  expect((await texts(ui)).join('')).toBe('視窗太窄（30 欄，最少 36）')
  expect((await textNode(ui, '視窗太窄（30 欄，最少 36）')).props.color).toBe(BOARD_THEME.blocked)
  await ui.unmount()
})

// Fixed rows (header, blank, tabs, rule, blank, ↓ row, strip, two key rows) plus a two-row card: 13 at 46 columns (three strip rows), 12 at 80 (two).
test('視窗高度：半高的 Herdr 分割（約 17 列）照常畫出完整版面並開窗', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 17)
  expect(await ui.find({ key: 'short-notice' })).toBeUndefined()
  expect(await rowText(ui, 'task-header')).toContain('更新')
  expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(17 - 5 - (1 + 3 + 2))
  expect(await rowText(ui, 'task-more')).toMatch(/↓ \d+$/)
  expect(await ui.find({ key: 'commander:handoff' })).toBeDefined()
  await ui.unmount()
})

for (const [cols, min] of [[46, 13], [80, 12]] as const) {
  test(`視窗高度：${cols} 欄剛好放得下固定列加一張卡的最小高度（${min} 列）照常畫`, async ($, on) => {
    const { ui } = await demoUi($, on, cols, min)
    expect(await ui.find({ key: 'short-notice' })).toBeUndefined()
    expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(2)
    await ui.unmount()
  })
}

test('視窗太矮：低於最小高度時保留分頁列與本視窗按鈕，分頁仍可切換', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 12)
  expect(await rowText(ui, 'short-notice')).toBe('視窗太矮：再多 1 列才顯示清單')
  expect(await rowText(ui, 'tabs')).toBe(' │ ⋄ 工作線 ⋄ │     待辦 4')
  expect(await ui.find({ key: 'commander:handoff' })).toBeDefined()
  expect(await ui.find({ key: 'commander:pin' })).toBeUndefined()
  expect(await ui.find({ key: 'task-window' })).toBeUndefined()
  await ui.press({ key: 'tab:todo' })
  expect(await rowText(ui, 'tabs')).toContain('│ ⋄ 待辦 4 ⋄ │')
  await ui.unmount()
})

test('捲動提示：窗外有內容時 ↓ N 落在下方留白行，不增加列；內容放得下時是空列', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 24, {}, { buckets: liveBuckets({ runs: manyRuns(6) }) })
  expect(await rowText(ui, 'task-more')).toMatch(/↓ \d+$/)
  expect(await rowText(ui, 'tab-rule')).not.toMatch(/↑/)
  expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(24 - 5 - (1 + 3 + 2))
  await ui.unmount()
})

test('捲動提示：捲過頂端後 ↑ N 在分頁線右端', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 24, {}, { buckets: liveBuckets({ runs: manyRuns(6) }) })
  await personFocus($, 'name:run:m5')
  expect(await rowText(ui, 'tab-rule')).toMatch(/↑ \d+$/)
  await ui.unmount()
})

test('捲動提示：內容放得下時下方留白行是空的', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  expect(await rowText(ui, 'task-more')).toBe('')
  await ui.unmount()
})

test('圖例 l：整頁換成十三個符號兩欄加說明行（只列這兩個分頁畫得出的），l 再按回到面板', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  expect((await texts(ui)).join('\n')).not.toContain('Pin 保溫＝')
  await hotkey(ui, 'l')
  expect(await rowText(ui, 'legend-row:0')).toBe('◊ 待回答                ⊛ 待授權')
  expect(await rowText(ui, 'legend-row:5')).toBe(`◦ 待辦${' '.repeat(18)}✶ 未核對`)
  expect(await rowText(ui, 'legend-row:6')).toBe('! 異常／受阻')
  expect(await ui.find({ key: 'legend-row:7' })).toBeUndefined()
  const screen = (await texts(ui)).join('\n')
  for (const line of ['⋄ 標記＝區段／目前分頁', '本視窗的操作只影響本任務', '3 分前＝最後動靜']) expect(screen).toContain(line)
  for (const gone of ['✳', '工作中', '閒置', '已回覆']) expect(screen).not.toContain(gone)
  expect(await ui.find({ key: 'task-header' })).toBeUndefined()
  expect((await textNode(ui, '◊')).props.color).toBe(BOARD_THEME.waiting)
  expect((await textNode(ui, '⍚')).props.color).toBe(BOARD_THEME.self)
  await hotkey(ui, 'l')
  expect(await ui.find({ key: 'task-header' })).toBeDefined()
  await ui.unmount()
})

test('圖例 36 欄：十三個符號各占一列', async ($, on) => {
  const { ui } = await demoUi($, on, 36, 40)
  await hotkey(ui, 'l')
  expect((await ui.findAll({ type: 'Box' })).filter(box => /^legend-row:/.test(box.key ?? ''))).toHaveLength(13)
  await ui.unmount()
})

test('密集 d：每張卡一列，細節列拿掉、進度條貼左；外派中的進度條 busy 色', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  await hotkey(ui, 'd')
  expect(await ui.find({ key: 'task-detail:runs:0' })).toBeUndefined()
  const row = await rowText(ui, 'task-row:runs:0')
  expect(row).toMatch(/^↠ 外派中 結果提交（D3） +8 分$/)
  expect(cardWidth(row)).toBe(46)
  expect(await rowText(ui, 'task-bar:runs:0')).toBe('  ·······⠒⠶⣿⣿⠶⠒·······')
  const fills = (await ui.findAll({ type: 'Text' })).filter(node => node.text === '⠒⠶⣿⣿⠶⠒')
  expect(fills[0]!.props.color).toBe(BOARD_THEME.busy)
  await ui.unmount()
})

test('待辦 46 欄：樹線、粗體群組名、進度條在下一列、時間「分前」、沒有 ▌ 與色帶；時間線一列一筆「HH:MM 名稱 · 動作」', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  await hotkey(ui, 'g')
  expect(await rowText(ui, 'tabs')).toBe('     工作線     │ ⋄ 待辦 4 ⋄ │')
  expect(await rowText(ui, 'todo-row:fork panel v2')).toBe('├─ ◊ fork panel v2 ▾                   3 分前│ ⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠶⠒····· 2/3 項')
  expect(await rowText(ui, 'todo-child:Ghostty 實機檢查')).toBe('│  ╰─ ◊ Ghostty 實機檢查')
  expect(await rowText(ui, 'todo-row:M2 在途與交接')).toBe('├─ ◦ M2 在途與交接 ▾                        —│ ···················· 0/5 項')
  expect(await rowText(ui, 'todo-child:durable runner')).toBe('│  ├─ ◦ durable runner')
  expect(await rowText(ui, 'todo-row:retro · 10-08')).toMatch(/^╰─ = retro · 10-08 ▾ +12 分前\s*···················· 0\/1 項$/)
  expect((await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.S1)).toEqual([])
  expect((await textNode(ui, 'fork panel v2')).props.bold).toBe(true)
  await ui.press({ key: 'task-timeline' })
  expect(await rowText(ui, 'task-event:e1')).toBe('13:10 Herdr tidy · 驗收通過')
  expect(await rowText(ui, 'task-event:e2')).toBe('13:25 store 交易 · 交付')
  await ui.unmount()
})

test('待辦 80 欄：進度條與 n/m 項在群組列同一列，時間 8 格靠右', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40)
  await hotkey(ui, 'g')
  expect(await rowText(ui, 'todo-row:task-state M1')).toBe('├─ ➞ task-state M1 ▾                      ⣿⣿⣿⣿⣿⣿⣿⠶⠒··········· 1/3 項    3 分前')
  expect(await rowText(ui, 'todo-row:M2 在途與交接')).toBe('├─ ◦ M2 在途與交接 ▾                      ···················· 0/5 項         —')
  await ui.unmount()
})

test('動畫：待決框首要的待回答 ◊／⋄ 交替、待授權 ⊛ 明暗呼吸、外派中的進度條滑動；motion false 全部靜止', async ($, on) => {
  const { ui, clock } = await demoUi($, on, 46, 40, { motion: true, current: null, sessions: [], queue: [] })
  const glyphs = async () => (await ui.findAll({ type: 'Text' })).filter(node => /^[◊⋄] $/.test(node.text)).map(node => node.text)
  const permission = async () => (await ui.findAll({ type: 'Text' })).find(node => node.text === '⊛ ')!.props.color
  const bar = async () => (await ui.find({ key: 'task-bar:runs:0' }))!.text
  expect(await glyphs()).toEqual(['◊ '])
  expect(await permission()).toBe(BOARD_THEME.blocked)
  const first = await bar()
  await clock.advance(150)
  expect(await bar()).not.toBe(first)
  await clock.advance(900 - 150)
  expect(await glyphs()).toEqual(['⋄ '])
  await clock.advance(600)
  expect(await permission()).toBe(BOARD_THEME.text3)
  await ui.unmount()
})

test('動畫：motion false 時待回答、待授權與外派進度條都停在第一格', async ($, on) => {
  const { ui, clock } = await demoUi($, on, 46, 40, { current: null, sessions: [], queue: [] })
  const first = (await ui.find({ key: 'task-bar:runs:0' }))!.text
  await clock.advance(3000)
  expect((await ui.find({ key: 'task-bar:runs:0' }))!.text).toBe(first)
  expect((await ui.findAll({ type: 'Text' })).filter(node => /^[◊⋄] $/.test(node.text)).map(node => node.text)).toEqual(['◊ '])
  expect((await ui.findAll({ type: 'Text' })).find(node => node.text === '⊛ ')!.props.color).toBe(BOARD_THEME.blocked)
  await ui.unmount()
})

// ---- 異常的分頁列、分頁停了多久、沒有外派 ----
const anomalyRow = (key: string, extra: object = {}) => ({ key, kind: 'anomaly', group: 'glance', name: '要看一眼｜壞掉的分頁｜讀不到分頁在做什麼', sessionId: null, ...extra })
const questionRow = { key: 'question:q', kind: 'question', group: 'answer', name: '要選｜修改結帳流程：保留還是拿掉？｜建議 保留', card: ['【要你決定】修改結帳流程：保留還是拿掉？'], sessionId: null }
const broken = (extra: object = {}) => ({ ...card('壞掉', { status: 'session 異常，需手動排程', pending: false, report: '### 壞掉的報告' }), ...extra })

test('異常的分頁列是靜止的紅色 !，不搶首要動畫：第一個真問題照常 ◊／⋄ 交替，就算 focus 正指著異常的 session', async ($, on) => {
  const stuck = broken()
  const focus = liveFocus('壞掉', [card('perm'), stuck], { attention: [anomalyRow(stuck.key), questionRow] }, { motion: true })
  const { ui, clock } = await liveUi($, on, focus)
  expect(await rowText(ui, 'task-pending-row:0')).toBe('│! 要看一眼｜壞掉的分頁｜讀不到分頁在做什麼│')
  expect((await ui.findAll({ type: 'Text' })).find(node => node.text === '! ')!.props.color).toBe(BOARD_THEME.error)
  expect(await glyphsOf(ui)).toEqual(['◊ '])
  await clock.advance(900)
  expect(await glyphsOf(ui)).toEqual(['⋄ '])
  expect((await ui.findAll({ type: 'Text' })).filter(node => node.text === '! ')).toHaveLength(1)
  await ui.unmount()
})

test('只有異常的分頁列時不開動畫計時器，也不吃新到的名額', async ($, on) => {
  const stuck = { ...broken(), at: 100 }
  const w = world(liveFocus('壞掉', [stuck], { attention: [anomalyRow(stuck.key)] }, { motion: true }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations++; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 40), surface: 'terminal' })
  const idle = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(idle)
  w.focus = { ...w.focus, sessions: [stuck, { ...broken({ key: '另一個@1', tag: '另一個' }), at: 200 }], taskBoard: demoPanel({ buckets: liveBuckets({ attention: [anomalyRow(stuck.key), anomalyRow('另一個@1')] }) }) }
  await clock.advance(POLL_MS - 1800)
  const afterPoll = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(afterPoll)
  await ui.unmount()
})

for (const [title, row, shown, toast] of [
  ['先用鍵對 session', anomalyRow('壞掉@1'), ['壞掉'], []],
  ['鍵對不上時用 sessionId 對', anomalyRow('不在清單裡@1', { sessionId: 'sid-9' }), ['壞掉'], []],
  ['兩個都對不上就只跳提示，不去看別的 session', anomalyRow('失聯@1', { sessionId: null }), [], ['找不到「要看一眼｜壞掉的分頁｜讀不到分頁在做什麼」的 session，沒有動作']],
] as const) {
  test(`看問題 9：異常列排第一時當 session 列處理，${title}`, async ($, on) => {
    const focus = liveFocus('perm', [card('perm'), broken({ sessionId: 'sid-9' })], { attention: [row] })
    const { w, ui } = await liveUi($, on, focus)
    await ui.press({ key: 'pending-show' })
    expect(w.shown).toEqual(shown)
    expect(w.toasts).toEqual(toast)
    expect(w.calls.filter(call => call[0] !== 'focus')).toEqual([])
    await ui.unmount()
  })
}

test('先放後面 8：異常列排第一時和其他 session 列一樣有 8，按下送 focus-later', async ($, on) => {
  const stuck = broken()
  const { w, ui } = await liveUi($, on, liveFocus('perm', [card('perm'), stuck], { attention: [anomalyRow(stuck.key)] }))
  expect((await ui.find({ key: 'pending-later' }))!.props.label).toBe('先放後面 8')
  await hotkey(ui, '8')
  expect(w.calls).toContainEqual(['focus-later'])
  await ui.unmount()
})

test('異常列不是第一列（前面有題目）時沒有 8，9 印出整份待決', async ($, on) => {
  const stuck = broken()
  const { w, ui } = await liveUi($, on, liveFocus('perm', [card('perm'), stuck], { attention: [questionRow, anomalyRow(stuck.key)] }))
  expect(await ui.find({ key: 'pending-later' })).toBeUndefined()
  await ui.press({ key: 'pending-show' })
  expect(w.shown).toEqual(['待決'])
  await ui.unmount()
})

test('分頁停了：外派中的詳情列先寫「分頁停了 30 分」再接原本的詳情，一分鐘內寫「分頁剛停」；字樣仍是外派中', async ($, on) => {
  const runs = [
    { key: 'run:a', name: '改文件', state: 'running', detail: '完成傳播', at: minutesAgo(90), stoppedAt: minutesAgo(30) },
    { key: 'run:b', name: '寫測試', state: 'running', detail: '補空狀態', at: minutesAgo(10), stoppedAt: demoNow - 20_000 },
    { key: 'run:c', name: '跑 smoke', state: 'running', detail: '整合檢查', at: minutesAgo(5) },
    { key: 'run:d', name: '補文件', state: 'running', detail: '', at: minutesAgo(5), stoppedAt: minutesAgo(2) },
  ]
  const { ui } = await demoUi($, on, 46, 40, {}, { buckets: { attention: [], runs } })
  expect(await rowText(ui, 'task-row:runs:0')).toMatch(/^ ↠ 外派中 改文件 +1 小時$/)
  expect(await rowText(ui, 'task-detail:runs:0')).toBe('   分頁停了 30 分｜完成傳播')
  expect(await rowText(ui, 'task-detail:runs:1')).toBe('   分頁剛停｜補空狀態')
  expect(await rowText(ui, 'task-detail:runs:2')).toBe('   整合檢查')
  expect(await rowText(ui, 'task-detail:runs:3')).toBe('   分頁停了 2 分')
  expect((await ui.findAll({ type: 'Text' })).filter(node => node.text === '外派中 ')).toHaveLength(4)
  const tone = (await textNode(ui, '分頁停了 30 分｜完成傳播')).props.color
  expect(tone).toBe(BOARD_THEME.text2)
  await ui.unmount()
})

test('分頁停了：密集模式把「 · 停了 N 分」接在名稱後面，長名稱的後半換到下一行，36／46／80 欄都放得下', async ($, on) => {
  const long = '很長的外派名稱'.repeat(5)
  const runs = [
    { key: 'run:a', name: '改文件', state: 'running', detail: '完成傳播', at: minutesAgo(90), stoppedAt: minutesAgo(30) },
    { key: 'run:b', name: long, state: 'running', detail: '', at: minutesAgo(10), stoppedAt: minutesAgo(23 * 60) },
    { key: 'run:c', name: long, state: 'running', detail: '', at: minutesAgo(10), stoppedAt: demoNow - 20_000 },
    { key: 'run:d', name: long, state: 'running', detail: '', at: minutesAgo(10) },
  ]
  const first = await demoUi($, on, 46, 40, {}, { buckets: { attention: [], runs } })
  await hotkey(first.ui, 'd')
  await first.ui.unmount()
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols, 40), surface: 'terminal' })
    const rows = await Promise.all([0, 1, 2, 3].map(i => rowText(ui, `task-row:runs:${i}`)))
    // The stop text keeps its place on the first line; what is left of the name goes on below it.
    const whole = async (i: number, stop: RegExp) => (await rowText(ui, `task-card:runs:${i}`)).replace(stop, '').replace(/\s/g, '')
    expect(rows[0]).toContain('改文件 · 停了 30 分')
    expect(rows[1]).toContain(' · 停了 23 小時')
    expect(rows[1]).toMatch(/很長[^ …]* · 停了 23 小時/)
    expect(await whole(1, / · 停了 23 小時( 10 分)?[\s·⠀-⣿]*(10 分)?/)).toContain(long)
    expect(rows[2]).toContain(' · 剛停')
    expect(rows[2]).toMatch(/很長[^ …]* · 剛停/)
    expect(await whole(2, / · 剛停[\s·⠀-⣿]*(10 分)?/)).toContain(long)
    expect(rows[3]).not.toContain('停')
    for (const row of rows) expect(cardWidth(row)).toBe(cols)
    expect(await ui.find({ key: 'task-detail:runs:0' })).toBeUndefined()
    await ui.unmount()
  }
})

test('分頁停了：選中的外派詳情有好幾行時，第一列仍從「分頁停了 N 分」開頭，46 欄每列寬度都對', async ($, on) => {
  const long = '等 使用者 驗收外派的分頁報告，拿掉過期的截圖再重跑對照，最後把 API client 的合併整理好，補上缺漏的測試與文件，再請人看一次。'
  const runs = [
    { key: 'run:a', name: '改文件', state: 'running', detail: long, at: minutesAgo(90), stoppedAt: minutesAgo(30) },
    { key: 'run:b', name: '跑 smoke', state: 'running', detail: '', at: minutesAgo(5) },
  ]
  const { ui } = await demoUi($, on, 46, 40, {}, { buckets: { attention: [], runs } })
  const detailRows = async () => {
    const rows: string[] = []
    for (let i = 0; ; i++) {
      const row = await ui.find({ key: i ? `task-detail:runs:0:${i}` : 'task-detail:runs:0' })
      if (!row) return rows
      rows.push(row.text)
    }
  }
  const rows = await detailRows()
  expect(rows.length).toBeGreaterThan(1)
  expect(rows[0]).toMatch(/^   分頁停了 30 分｜/)
  expect(rows.join('').replace(/\s/g, '')).toBe(`分頁停了30分｜${long}`.replace(/\s/g, ''))
  for (const row of rows) expect(cardWidth(row)).toBe(46)
  await ui.unmount()
})

test('分頁停了的進度條停在第一格，也不讓動畫計時器繼續跑；沒停的外派照常滑動', async ($, on) => {
  const stopped = { key: 'run:a', name: '改文件', state: 'running', detail: '', at: minutesAgo(90), stoppedAt: minutesAgo(30) }
  const live = { key: 'run:b', name: '跑 smoke', state: 'running', detail: '', at: minutesAgo(5) }
  const focusOf2 = (runs: object[]) => panelFocus({ motion: true, current: null, sessions: [], queue: [] }, { buckets: { attention: [], runs } })
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations++; return next(e) })
  const w = world(focusOf2([stopped]))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 40), surface: 'terminal' })
  const first = (await ui.find({ key: 'task-bar:runs:0' }))!.text
  const idle = invalidations
  await clock.advance(3000)
  expect(invalidations).toBe(idle)
  expect((await ui.find({ key: 'task-bar:runs:0' }))!.text).toBe(first)
  w.focus = focusOf2([stopped, live])
  await clock.advance(POLL_MS)
  const before = (await ui.find({ key: 'task-bar:runs:1' }))!.text
  await clock.advance(300)
  expect((await ui.find({ key: 'task-bar:runs:1' }))!.text).not.toBe(before)
  expect((await ui.find({ key: 'task-bar:runs:0' }))!.text).toBe(first)
  await ui.unmount()
})

test('沒有外派時：d／l 熱鍵、分頁切換照常，ring 只剩分頁、待決框與控制列，沒有任何卡片按鈕；有待決時 9 照常印出', async ($, on) => {
  const { w, ui } = await demoUi($, on, 46, 40, {}, { buckets: { attention: [questionRow], runs: [] } })
  const keys = async () => (await ui.findAll({ type: 'Button' })).map(node => node.key!).filter(key => !key.startsWith('hotkey:') && !key.startsWith('tab-key:'))
  const ring = await keys()
  expect(ring.filter(key => /^(name|show|unarchive):/.test(key))).toEqual([])
  expect(ring.slice(0, 3)).toEqual(['tab:task', 'tab:todo', 'pending-show'])
  expect(ring).toContain('commander:handoff')
  expect(ring.slice(-3)).toEqual(['density', 'legend', 'presence'])
  await hotkey(ui, 'd')
  expect(JSON.parse(w.writes['plugin:panel-v2']!).dense).toBe(true)
  await hotkey(ui, 'l')
  expect(await ui.find({ key: 'legend-back' })).toBeDefined()
  await hotkey(ui, 'l')
  await hotkey(ui, 'g')
  expect(await rowText(ui, 'tabs')).toContain('│ ⋄ 待辦 4 ⋄ │')
  await hotkey(ui, 't')
  expect(await rowText(ui, 'tabs')).toContain('│ ⋄ 工作線 ⋄ │')
  await hotkey(ui, '9')
  expect(w.shown).toEqual(['待決'])
  await ui.unmount()
})

// The session tabs (no bound task) draw exactly what they drew at 4ea46f0; PINNED was captured from that commit.
const SESSION_TAB_ROWS: Record<string, string[]> = {
  "46:q": [
    "▌",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "Bash rm -rf build",
    "階段：實作中",
    "repo：hours-dashboard",
    "worktree：—",
    "session：perm@1",
    " ",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "qwer 分頁　↑↓ 選取"
  ],
  "46:w": [
    "── agent-skills ────────────────────── 共 2 個",
    "▌",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    "展示 mod 的樣式要套在哪裡？",
    "a. 只套面板　b. 橫條也改清單　c. 都套",
    "階段：規劃中",
    "repo：agent-skills",
    "worktree：—",
    "session：focusui@1",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    "── proj-agents-configuration ───────── 共 1 個",
    " ",
    "✳ ",
    "   /goal 本次任務…",
    "── proj-v2-frontend ────────────────── 共 3 個",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "── hours-dashboard ─────────────────── 共 2 個",
    " ",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "qwer 分頁　↑↓ 選取"
  ],
  "46:e": [
    "── proj-v2-frontend ────────────────── 共 3 個",
    "▌",
    "↩ ",
    "   PROJ-6650 要怎麼做？",
    "PROJ-6650 要怎麼做？",
    "階段：已推送",
    "repo：proj-v2-frontend",
    "worktree：—",
    "session：PROJ-6650@1",
    "qwer 分頁　↑↓ 選取"
  ],
  "46:r": [
    "── hours-dashboard ─────────────────── 共 2 個",
    "▌",
    "- ",
    "   （閒置）",
    "（閒置）",
    "階段：已推送",
    "repo：hours-dashboard",
    "worktree：—",
    "session：chart@1",
    "qwer 分頁　↑↓ 選取"
  ],
  "80:q": [
    "▌",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "Bash rm -rf build",
    "階段：實作中",
    "repo：hours-dashboard",
    "worktree：—",
    "session：perm@1",
    " ",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "qwer 分頁　↑↓ 選取"
  ],
  "80:w": [
    "── agent-skills ──────────────────────────────────────────────────────── 共 2 個",
    "▌",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    "展示 mod 的樣式要套在哪裡？",
    "a. 只套面板　b. 橫條也改清單　c. 都套",
    "階段：規劃中",
    "repo：agent-skills",
    "worktree：—",
    "session：focusui@1",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    "── proj-agents-configuration ─────────────────────────────────────────── 共 1 個",
    " ",
    "✳ ",
    "   /goal 本次任務…",
    "── proj-v2-frontend ──────────────────────────────────────────────────── 共 3 個",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "── hours-dashboard ───────────────────────────────────────────────────── 共 2 個",
    " ",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "qwer 分頁　↑↓ 選取"
  ],
  "80:e": [
    "── proj-v2-frontend ──────────────────────────────────────────────────── 共 3 個",
    "▌",
    "↩ ",
    "   PROJ-6650 要怎麼做？",
    "PROJ-6650 要怎麼做？",
    "階段：已推送",
    "repo：proj-v2-frontend",
    "worktree：—",
    "session：PROJ-6650@1",
    "qwer 分頁　↑↓ 選取"
  ],
  "80:r": [
    "── hours-dashboard ───────────────────────────────────────────────────── 共 2 個",
    "▌",
    "- ",
    "   （閒置）",
    "（閒置）",
    "階段：已推送",
    "repo：hours-dashboard",
    "worktree：—",
    "session：chart@1",
    "qwer 分頁　↑↓ 選取"
  ]
}
test('未綁任務的 session 分頁：四個分頁在 46 與 80 欄的文字列與 4ea46f0 完全相同', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  const seen: Record<string, string[]> = {}
  for (const cols of [46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols, 40), surface: 'terminal' })
    for (const key of ['q', 'w', 'e', 'r']) {
      await hotkey(ui, key)
      seen[`${cols}:${key}`] = await texts(ui)
    }
    await ui.unmount()
  }
  expect(seen).toEqual(SESSION_TAB_ROWS)
})

// ---- Review fixes. Live payloads key every session `paneKey@…`, and the buckets carry those same keys (console.mjs rekeys them). ----
const liveBuckets = (extra: object = {}) => ({ attention: [], runs: [], ...extra })
const liveFocus = (current: string | null, sessions: any[], buckets: object, extra: object = {}) =>
  focusOf(current ?? 'perm', [], { current: current ? keyOf(current) : null, sessions, taskBoard: demoPanel({ buckets: liveBuckets(buckets) }), commander: commander({ pingUntil: '16:50' }), motion: false, ...extra })
async function liveUi($: Engine, on: On, focus: object, cols = 46, rows = 40) {
  const w = world(focus)
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(cols, rows), surface: 'terminal' })
  return { w, ui, clock }
}
const glyphsOf = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).filter(node => /^[◊⋄] $/.test(node.text)).map(node => node.text)

test('live 鍵（paneKey@…）：待決框首要的待回答 ◊／⋄ 交替', async ($, on) => {
  const focus = liveFocus('panel', [card('panel'), card('install', { status: '等待授權' })], {
    attention: [{ key: 'panel@1', kind: 'waiting', name: 'fork panel v2', sessionId: null }, { key: 'install@1', kind: 'permission', name: 'Ghostty 安裝', sessionId: null }],
  }, { motion: true })
  const { ui, clock } = await liveUi($, on, focus)
  expect(await glyphsOf(ui)).toEqual(['◊ '])
  await clock.advance(900)
  expect(await glyphsOf(ui)).toEqual(['⋄ '])
  await ui.unmount()
})

test('live 鍵：異常的 session 是待決框裡的「要看一眼」列，鍵與 focus 的 session 鍵相同，不再有卡片、查看問題與取消封存按鈕', async ($, on) => {
  const anomaly = card('anom', { status: 'session 異常，需手動排程' })
  const focus = liveFocus('perm', [card('perm'), anomaly], { attention: [{ key: anomaly.key, kind: 'anomaly', group: 'glance', name: '要看一眼｜anom｜讀不到分頁在做什麼', sessionId: null }] })
  const { ui } = await liveUi($, on, focus)
  expect(await rowText(ui, 'task-pending-row:0')).toBe('│! 要看一眼｜anom｜讀不到分頁在做什麼│')
  expect((await ui.findAll({ type: 'Button' })).filter(node => /^(name|show|unarchive):/.test(node.key ?? ''))).toEqual([])
  await ui.unmount()
})

test('live 鍵：新到的 session（開著選單）在待決列上閃一次，之後回到原圖標；任務切換不算新到', async ($, on) => {
  const menu = (c: any) => ({ ...c, at: c.at })
  const first = menu({ ...card('舊', { status: '等待回應' }), at: 100 })
  const arrived = menu({ ...card('新', { status: '等待回應' }), at: 200 })
  const late = menu({ ...card('遲', { status: '等待回應' }), at: 300 })
  const row = (index: number) => `task-pending-row:${index}`
  const rowsOf = (...cards: any[]) => cards.map(c => ({ key: c.key, kind: 'waiting', group: 'glance', name: `要看一眼｜${c.tag}｜分頁開著選單`, sessionId: null }))
  const focus = liveFocus('舊', [first], { attention: rowsOf(first) }, { motion: true })
  const { w, ui, clock } = await liveUi($, on, focus)
  w.focus = { ...w.focus, sessions: [first, arrived], taskBoard: demoPanel({ buckets: liveBuckets({ attention: rowsOf(first, arrived) }) }) }
  await clock.advance(POLL_MS)
  const resting = (await rowText(ui, row(1)))
  expect(resting.startsWith('│◊ ')).toBe(true)
  await clock.advance(300)
  expect(await rowText(ui, row(1))).toBe(resting.replace('◊', '⋄'))
  await clock.advance(1800)
  expect(await rowText(ui, row(1))).toBe(resting)
  // The same console binding another task is a first load, not an arrival.
  w.focus = { ...w.focus, taskBoard: demoPanel({ key: '/other', buckets: liveBuckets({ attention: rowsOf(first, arrived, late) }) }), sessions: [first, arrived, late] }
  await clock.advance(POLL_MS)
  await clock.advance(300)
  expect(await rowText(ui, row(2))).toBe(`│◊ 要看一眼｜遲｜分頁開著選單│`)
  await ui.unmount()
})

// The payload carries `commander` for unbound consoles too; the strip then draws 寫交接文件, 狀況 and 繼續 (no 照推薦 without a recommendation).
const SESSION_TAB_ROWS_WITH_COMMANDER: Record<string, string[]> = {
  "plain:46:q": [
    "▌",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "Bash rm -rf build",
    "階段：實作中",
    "repo：hours-dashboard",
    "worktree：—",
    "session：perm@1",
    " ",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "qwer 分頁　↑↓ 選取",
    "本視窗  ",
    "快取 15:01 到期",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "plain:46:w": [
    "── agent-skills ────────────────────── 共 2 個",
    "▌",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    "展示 mod 的樣式要套在哪裡？",
    "a. 只套面板　b. 橫條也改清單　c. 都套",
    "階段：規劃中",
    "repo：agent-skills",
    "worktree：—",
    "session：focusui@1",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    "── proj-agents-configuration ───────── 共 1 個",
    " ",
    "✳ ",
    "   /goal 本次任務…",
    "── proj-v2-frontend ────────────────── 共 3 個",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "── hours-dashboard ─────────────────── 共 2 個",
    " ",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "qwer 分頁　↑↓ 選取",
    "本視窗  ",
    "快取 15:01 到期",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "plain:80:q": [
    "▌",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "Bash rm -rf build",
    "階段：實作中",
    "repo：hours-dashboard",
    "worktree：—",
    "session：perm@1",
    " ",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "qwer 分頁　↑↓ 選取",
    "本視窗  ",
    "快取 15:01 到期",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "plain:80:w": [
    "── agent-skills ──────────────────────────────────────────────────────── 共 2 個",
    "▌",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    "展示 mod 的樣式要套在哪裡？",
    "a. 只套面板　b. 橫條也改清單　c. 都套",
    "階段：規劃中",
    "repo：agent-skills",
    "worktree：—",
    "session：focusui@1",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    "── proj-agents-configuration ─────────────────────────────────────────── 共 1 個",
    " ",
    "✳ ",
    "   /goal 本次任務…",
    "── proj-v2-frontend ──────────────────────────────────────────────────── 共 3 個",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "── hours-dashboard ───────────────────────────────────────────────────── 共 2 個",
    " ",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "qwer 分頁　↑↓ 選取",
    "本視窗  ",
    "快取 15:01 到期",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "blocked:46:q": [
    "▌",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "Bash rm -rf build",
    "階段：實作中",
    "repo：hours-dashboard",
    "worktree：—",
    "session：perm@1",
    " ",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "qwer 分頁　↑↓ 選取",
    "本視窗 ⌖  ",
    "冷卻中",
    "  寫交接文件  ",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "blocked:46:w": [
    "── agent-skills ────────────────────── 共 2 個",
    "▌",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    "展示 mod 的樣式要套在哪裡？",
    "a. 只套面板　b. 橫條也改清單　c. 都套",
    "階段：規劃中",
    "repo：agent-skills",
    "worktree：—",
    "session：focusui@1",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    "── proj-agents-configuration ───────── 共 1 個",
    " ",
    "✳ ",
    "   /goal 本次任務…",
    "── proj-v2-frontend ────────────────── 共 3 個",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "── hours-dashboard ─────────────────── 共 2 個",
    " ",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "qwer 分頁　↑↓ 選取",
    "本視窗 ⌖  ",
    "冷卻中",
    "  寫交接文件  ",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "blocked:80:q": [
    "▌",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "Bash rm -rf build",
    "階段：實作中",
    "repo：hours-dashboard",
    "worktree：—",
    "session：perm@1",
    " ",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "qwer 分頁　↑↓ 選取",
    "本視窗 ⌖  ",
    "冷卻中",
    "  寫交接文件  ",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ],
  "blocked:80:w": [
    "── agent-skills ──────────────────────────────────────────────────────── 共 2 個",
    "▌",
    "◊ ",
    "   展示 mod 的樣式要套在哪裡？",
    "展示 mod 的樣式要套在哪裡？",
    "a. 只套面板　b. 橫條也改清單　c. 都套",
    "階段：規劃中",
    "repo：agent-skills",
    "worktree：—",
    "session：focusui@1",
    " ",
    "◊ ",
    "   照建議在真實中控台驗過了嗎？",
    "── proj-agents-configuration ─────────────────────────────────────────── 共 1 個",
    " ",
    "✳ ",
    "   /goal 本次任務…",
    "── proj-v2-frontend ──────────────────────────────────────────────────── 共 3 個",
    " ",
    "◊ ",
    "   你要 A、A＋另開後端票做 B，還是其他做法？",
    " ",
    "↩ ",
    "   頁面目前是私人的。",
    "── hours-dashboard ───────────────────────────────────────────────────── 共 2 個",
    " ",
    "⊛ ",
    " 等待授權",
    "   等待授權：Bash rm -rf build",
    "qwer 分頁　↑↓ 選取",
    "本視窗 ⌖  ",
    "冷卻中",
    "  寫交接文件  ",
    "▐",
    " ",
    " ",
    "▌",
    "▐",
    " ",
    " ",
    "▌"
  ]
}
const commanderVariants: Record<string, object> = {
  plain: { pin: false, pingUntil: '15:01', pingBlocked: null, handoffBlocked: null, handoff: null, lastAction: null },
  blocked: { pin: true, pingUntil: '15:01', pingBlocked: '冷卻中', handoffBlocked: '已有 handoff', handoff: null, lastAction: null },
}
for (const variant of Object.keys(commanderVariants)) {
  test(`未綁任務的 session 分頁帶著 commander（${variant}）：總指揮列帶寫交接文件、狀況與繼續三顆按鈕`, async ($, on) => {
    const w = world({ ...pending(), commander: commanderVariants[variant] })
    await start($, on, w)
    await openPane($)
    const seen: Record<string, string[]> = {}
    for (const cols of [46, 80]) {
      const ui = await $.ui.mount({ ...pane(cols, 40), surface: 'terminal' })
      for (const key of ['q', 'w']) {
        await hotkey(ui, key)
        seen[`${variant}:${cols}:${key}`] = await texts(ui)
      }
      await ui.unmount()
    }
    expect(seen).toEqual(Object.fromEntries(Object.entries(SESSION_TAB_ROWS_WITH_COMMANDER).filter(([key]) => key.startsWith(`${variant}:`))))
  })
}

// The test engine cannot raise `ui.close`, so the order Esc walks (legend, action page, then the pane) is pinned on its decision.
test('Esc／關閉：人按的關閉先退出圖例（回 {value: undefined} 拒絕關閉），第二下才真的關；程式關閉一律直接關', () => {
  expect(closeStep({ legend: true, person: true })).toEqual({ step: 'legend', refusal: true })
  expect(closeStep({ legend: false, person: true })).toEqual({ step: 'close', refusal: false })
  expect(closeStep({ legend: true, person: false })).toEqual({ step: 'close', refusal: false })
})

test('重開窗格：上次留在圖例頁，再開同一個任務時回到面板', async ($, on) => {
  const { w, ui } = await demoUi($, on, 46, 40)
  await hotkey(ui, 'l')
  expect(await ui.find({ key: 'legend-back' })).toBeDefined()
  await openPane($)
  expect(await ui.find({ key: 'legend-back' })).toBeUndefined()
  expect(await rowText(ui, 'tabs')).toContain('工作線')
  expect(w.opened.at(-1)).toMatchObject({ id: PANE, closeOnEscape: true })
  await ui.unmount()
})

test('看問題 9：待決列沒有 session id 時只跳提示，不去看別的 session', async ($, on) => {
  const focus = liveFocus('perm', [card('perm')], { attention: [{ key: 'ghost@1', kind: 'waiting', name: '失聯的會話', sessionId: null }] })
  const { w, ui } = await liveUi($, on, focus)
  await ui.press({ key: 'pending-show' })
  expect(w.toasts).toContain('找不到「失聯的會話」的 session，沒有動作')
  expect(w.shown).toEqual([])
  expect(w.calls.filter(call => call[0] !== 'focus')).toEqual([])
  await ui.unmount()
})

test('缺少時間的卡片寫「—」，不印 NaN', async ($, on) => {
  const runs = [{ key: 'run:n', name: '沒開始', state: 'running', detail: '' }, { key: 'run:q', name: '還沒排', state: 'queued', detail: '', at: null }]
  const focus = liveFocus('perm', [card('perm')], { runs })
  const { ui } = await liveUi($, on, focus)
  const rows = [await rowText(ui, 'task-row:runs:0'), await rowText(ui, 'task-row:runs:1')]
  for (const row of rows) { expect(row).not.toContain('NaN'); expect(row.endsWith('—')).toBe(true) }
  await ui.unmount()
})

// ---- Coverage the demo-aligned rewrite dropped, restored for code that still exists. ----
test('資料過期：標頭右側寫「~ 資料 N 分前」取代更新時間；來源問題與範圍提示各占一列', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40, {}, { freshness: { stale: true, observedAgoMs: 17 * 60000, boardAgoMs: null }, problems: ['表格欄位錯誤'], notice: '只看本任務' })
  expect(await rowText(ui, 'task-header')).toMatch(/^▐✷ acme-storefront▌ +~ 資料 17 分前$/)
  expect(await rowText(ui, 'task-header')).not.toContain('更新')
  expect(await rowText(ui, 'task-problem:0')).toBe('表格欄位錯誤')
  expect((await textNode(ui, '表格欄位錯誤')).props.color).toBe(BOARD_THEME.error)
  expect(await rowText(ui, 'task-notice')).toBe('? 歸屬不明：只看本任務')
  await ui.unmount()
})

test('未確認的外派：問題列只列來源問題，執行狀態由外派區帶身分與下一步，不重複成問題列', async ($, on) => {
  const runs = [{ key: 'run:unk', name: '結果提交（D3）', state: 'lost', detail: '看外派分頁還在不在', at: minutesAgo(8) }]
  const { ui } = await demoUi($, on, 46, 40, {}, {
    runAlerts: [{ status: 'unknown' }], problems: ['表格欄位錯誤', '? 外派查不到 unk 結果提交', '下一步：看外派分頁還在不在'],
    buckets: { attention: [], runs },
  })
  expect(await rowText(ui, 'task-problem:0')).toBe('表格欄位錯誤')
  expect(await ui.find({ key: 'task-problem:1' })).toBeUndefined()
  expect(await rowText(ui, 'task-row:runs:0')).toContain('? 查不到 結果提交（D3）')
  expect(await rowText(ui, 'task-detail:runs:0')).toBe('   看外派分頁還在不在')
  await ui.unmount()
})

test('選中的卡片把下一步全文換行畫出（最多四列），沒選中的仍是一列截斷', async ($, on) => {
  const long = '等使用者 驗收 lines/checkout-redesign/report-2.md 的購物車段落，確認總價與運費分開顯示、手機版也放得下，之後再接付款頁（!42）'
  const runs = [{ key: 'run:a', name: '購物車第二版', state: 'interrupted', detail: long, at: minutesAgo(5) },
    { key: 'run:b', name: '測試治理', state: 'queued', detail: long, at: null }]
  const { ui } = await demoUi($, on, 46, 40, {}, { buckets: { attention: [], runs } })
  expect(await rowText(ui, 'task-detail:runs:1')).toMatch(/…$/)
  expect(await ui.find({ key: 'task-detail:runs:1:1' })).toBeUndefined()
  await ui.press({ key: 'name:run:b' })
  const rows = [await rowText(ui, 'task-detail:runs:1'), await rowText(ui, 'task-detail:runs:1:1'), await rowText(ui, 'task-detail:runs:1:2')]
  expect(rows.join('').replace(/\s/g, '')).toBe(long.replace(/\s/g, ''))
  expect(await rowText(ui, 'task-detail:runs:0')).toMatch(/…$/)
  expect(await ui.find({ key: 'task-detail:runs:0:1' })).toBeUndefined()
  await ui.unmount()
})

test('待辦分頁選中大項：寫併入前一輪幾項，總指揮面板給整輪驗收／單份驗收與退回，按下走總指揮指令', async ($, on) => {
  const leaf = (id: string, title: string, status = 'review') => ({ id, title, status, tone: status, stars: 0, progress: null, at: null, blockers: [], children: [] })
  const todos = [
    { ...leaf('round', '原型第三十八版', 'review'), progress: { done: 0, total: 2 }, at: minutesAgo(5), accept: ['r1', 'r2'], merged: 14, children: [leaf('a', '甲'), leaf('b', '乙')] },
    { ...leaf('one', '小修', 'review'), progress: { done: 0, total: 1 }, at: minutesAgo(5), accept: ['r9'], merged: 0, children: [leaf('c', '丙')] },
  ]
  const { w, ui } = await demoUi($, on, 80, 40, {}, { todos })
  await hotkey(ui, 'g')
  await ui.press({ key: 'todo:round' })
  await ui.press({ key: 'todo:round' })
  expect(await rowText(ui, 'todo-actions:round')).toContain('併入前一輪 14 項（未驗收）')
  expect((await ui.find({ key: 'accept:round' }))!.props.label).toBe('整輪驗收 2 項')
  await ui.press({ key: 'accept:round' })
  expect(w.calls.filter(args => args[0] === 'commander-accept')).toEqual([['commander-accept', '--round', 'round', '--expect', 'r1,r2']])
  await ui.press({ key: 'todo:one' })
  await ui.press({ key: 'todo:one' })
  expect(await ui.find({ key: 'todo-actions:round' })).toBeUndefined()
  expect((await ui.find({ key: 'accept:one' }))!.props.label).toBe('驗收')
  await ui.press({ key: 'return:one' })
  expect(w.calls.filter(args => args[0] === 'commander-return')).toEqual([['commander-return', '--id', 'r9']])
  delete w.focus.commander
  await ui.unmount()
})

test('沒有總指揮的面板不給驗收按鈕', async ($, on) => {
  const todos = [{ id: 'round', title: '原型第三十八版', status: 'review', tone: 'review', stars: 0, progress: { done: 0, total: 1 }, at: null, blockers: [], accept: ['r1'], merged: 0,
    children: [{ id: 'a', title: '甲', status: 'review', tone: 'review', stars: 0, progress: null, at: null, blockers: [], children: [] }] }]
  const { ui } = await demoUi($, on, 80, 40, { commander: undefined }, { todos })
  await hotkey(ui, 'g')
  await ui.press({ key: 'todo:round' })
  expect(await ui.find({ key: 'accept:round' })).toBeUndefined()
  await ui.unmount()
})

test('待辦分頁：↑↓ 依畫面順序走群組、還有、已完成與時間線，展開時間線後走到最後一筆，再往下離開清單', async ($, on) => {
  const { w, ui } = await demoUi($, on, 80, 40)
  await hotkey(ui, 'g')
  const order = ['todo:fork panel v2', 'todo:task-state M1', 'todo:M2 在途與交接', 'todo:more:M2 在途與交接', 'todo:retro · 10-08', 'todo:completed', 'task-timeline']
  await personFocus($, order[0]!)
  for (const key of order.slice(1)) {
    await ringMove($, ui, w)
    expect(w.focused.at(-1)).toBe(key)
  }
  await ui.press({ key: 'task-timeline' })
  for (const key of ['event:e1', 'event:e2']) {
    await ringMove($, ui, w)
    expect(w.focused.at(-1)).toBe(key)
  }
  expect((await ui.findAll({ type: 'Box' })).find(node => node.props.backgroundColor === BOARD_THEME.SEL && node.key === 'task-event:e2')).toBeDefined()
  // Past the last timeline entry the ring leaves the list for the controls; it does not wrap onto the first group.
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('commander:handoff')
  await ringMove($, ui, w, -1)
  expect(w.focused.at(-1)).toBe('event:e2')
  await ui.unmount()
})

const subtree = () => [
  node('big', 'queued', { tone: 'waiting', progress: { done: 2, total: 6 }, children: [
    node('c0', 'waiting'), node('c1', 'done', { tone: 'done', stars: 1 }), node('c2', 'queued'), node('c3', 'queued'), node('c4', 'queued'), node('c5', 'done', { tone: 'done' }),
  ] }),
  node('shipped', 'done', { tone: 'done', progress: { done: 1, total: 1 }, children: [node('s1', 'done', { tone: 'done', stars: 1 })] }),
]

test('待辦分頁：還有 N 項按整棵子樹判斷，需要處理與帶 ✶ 的先留下；完成的子樹收進已完成並帶著 ✶', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40, {}, { todos: subtree() })
  await hotkey(ui, 'g')
  expect(await ui.find({ key: 'todo-child:c0' })).toBeDefined()
  expect(await ui.find({ key: 'todo-child:c1' })).toBeDefined()
  expect(await ui.find({ key: 'todo-child:c2' })).toBeDefined()
  expect(await ui.find({ key: 'todo-child:c3' })).toBeUndefined()
  expect(await ui.find({ key: 'todo-child:c5' })).toBeUndefined()
  expect(await rowText(ui, 'todo-more-row:big')).toMatch(/╰─ 還有 2 項$/)
  await ui.press({ key: 'todo:more:big' })
  expect(await ui.find({ key: 'todo-child:c4' })).toBeDefined()
  expect(await ui.find({ key: 'todo-more-row:big' })).toBeUndefined()
  expect(await rowText(ui, 'todo-completed')).toBe('已完成 3 項 ▸')
  expect(await ui.find({ key: 'todo-row:shipped' })).toBeUndefined()
  await ui.press({ key: 'todo:completed' })
  expect(await rowText(ui, 'todo-completed')).toBe('已完成 3 項 ▾')
  expect(await rowText(ui, 'todo-row:shipped')).toContain('shipped')
  expect(await rowText(ui, 'todo-child:s1')).toBe('   ╰─ ✓ s1 ✶')
  await ui.unmount()
})

for (const cols of [46, 80]) for (const count of [3, 12]) test(`待辦分頁：已完成列在 ${cols} 欄、${count} 項時，展開與收合的內容寬度都剛好是欄數`, async ($, on) => {
  const shipped = Array.from({ length: count }, (_, i) => node(`s${i}`, 'done', { tone: 'done', progress: { done: 1, total: 1 } }))
  const { ui } = await demoUi($, on, cols, 40, {}, { todos: shipped })
  await hotkey(ui, 'g')
  for (const state of ['▸', '▾']) {
    const row = (await ui.find({ key: 'todo-completed' }))!.text
    expect(row.trimEnd()).toBe(`已完成 ${count} 項 ${state}`)
    expect(cardWidth(row), state).toBe(cols)
    await ui.press({ key: 'todo:completed' })
  }
  await ui.unmount()
})

for (const [done, total] of [[10, 10], [12, 34]]) {
  test(`80 欄：待辦群組列進度 ${done}/${total} 完整顯示，時間欄靠右留在欄數內`, async ($, on) => {
    const todos = [node('g', 'doing', { tone: 'doing', progress: { done, total }, at: minutesAgo(3) }), node('ref', 'doing', { tone: 'doing', progress: { done: 1, total: 3 }, at: minutesAgo(3) })]
    const { ui } = await demoUi($, on, 80, 40, {}, { todos })
    await hotkey(ui, 'g')
    const row = (await ui.find({ key: 'todo-row:g' }))!.text
    const reference = (await ui.find({ key: 'todo-row:ref' }))!.text
    expect(row.trimEnd()).toMatch(new RegExp(`${done}/${total} 項 {4}3 分前$`))
    expect(cardWidth(row)).toBe(cardWidth(reference))
    expect(cardWidth(row)).toBeLessThanOrEqual(80)
    await ui.unmount()
  })
}

const withKeys = (cols: number, isFocused: boolean) => ({ ...pane(cols, 40), props: { ...pane(cols, 40).props, isFocused } })
const litBoxes = async (ui: Mounted) => (await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.SEL).map(box => box.key!)

test('工作線分頁：提示字元有鍵盤時選中的卡沒有 SEL 底色，窗格拿回鍵盤時同一張卡的 SEL 回來', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40)
  await ui.unmount()
  const away = await $.ui.mount({ ...withKeys(80, false), surface: 'terminal' })
  expect(await litBoxes(away)).toEqual([])
  expect((await away.find({ key: 'task-card:runs:0' }))?.props.backgroundColor).toBe(BOARD_THEME.card)
  await away.unmount()
  const back = await $.ui.mount({ ...withKeys(80, true), surface: 'terminal' })
  expect(await litBoxes(back)).toEqual(['task-card:runs:0'])
  await back.unmount()
})

test('待辦分頁：提示字元有鍵盤時選中的列沒有 SEL 底色，窗格拿回鍵盤時同一列的 SEL 回來', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 40)
  await hotkey(ui, 'g')
  const lit = await litBoxes(ui)
  expect(lit).toHaveLength(1)
  await ui.unmount()
  const away = await $.ui.mount({ ...withKeys(80, false), surface: 'terminal' })
  expect(await litBoxes(away)).toEqual([])
  await away.unmount()
  const back = await $.ui.mount({ ...withKeys(80, true), surface: 'terminal' })
  expect(await litBoxes(back)).toEqual(lit)
  await back.unmount()
})

const manyRuns = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `run:m${i}`, name: `外派${i}`, state: 'running', detail: `細節${i}`, at: minutesAgo(3) }))
const drawnRuns = async (ui: Mounted) => (await ui.findAll({ type: 'Box' })).map(box => box.key ?? '').filter(key => /^task-card:runs:\d+$/.test(key)).map(key => Number(key.split(':')[2]))
const selectedCards = async (ui: Mounted) => (await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.SEL && /^task-card:/.test(box.key ?? '')).map(box => box.key!)

test('滾輪與 Page：任務面板的窗口滾輪移一個區塊、Page 移一頁，停在兩端，不改選取、不投遞', async ($, on) => {
  const { w, ui } = await demoUi($, on, 46, 24, {}, { buckets: liveBuckets({ runs: manyRuns(10) }) })
  const scroll = (by: number, pointer: boolean) => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by, pointer, bodyRows: 24, origin: { kind: 'person' } })
  const firstOf = async () => (await drawnRuns(ui))[0]!
  const shown = (await drawnRuns(ui)).length
  expect(await firstOf()).toBe(0)
  expect(shown).toBeGreaterThan(1)
  expect(shown).toBeLessThan(10)
  const selected = await selectedCards(ui)
  // The first step takes the 外派 heading off the top, the second the first card.
  await scroll(1, true)
  expect(await firstOf()).toBe(0)
  await scroll(1, true)
  expect(await firstOf()).toBe(1)
  expect(await rowText(ui, 'tab-rule')).toMatch(/↑ \d+$/)
  const beforePage = await firstOf()
  await scroll(24, false)
  expect(await firstOf()).toBeGreaterThan(beforePage + 1)
  await scroll(100, false)
  await scroll(100, false)
  const last = await drawnRuns(ui)
  expect(last.at(-1)).toBe(9)
  await scroll(100, false)
  expect(await drawnRuns(ui)).toEqual(last)
  expect(await rowText(ui, 'task-more')).toBe('')
  for (let i = 0; i < 6; i++) await scroll(-100, false)
  expect(await firstOf()).toBe(0)
  expect(await rowText(ui, 'tab-rule')).not.toMatch(/↑/)
  expect(await selectedCards(ui)).toEqual(selected)
  expect(w.calls.filter(call => call[0] !== 'focus')).toEqual([])
  await ui.unmount()
})

test('輪詢拿掉選取的列後，選取交給第一張卡', async ($, on) => {
  const { w, ui, clock } = await demoUi($, on, 46, 40)
  await ui.press({ key: 'name:run:d2' })
  expect(await selectedCards(ui)).toEqual(['task-card:runs:1'])
  w.focus = { ...w.focus, taskBoard: demoPanel({ buckets: { ...demoPanel().buckets, runs: demoPanel().buckets.runs.slice(0, 1) } }) }
  await clock.advance(POLL_MS)
  expect(await selectedCards(ui)).toEqual(['task-card:runs:0'])
  await ui.unmount()
})

test('同一個 session 換 stop 身分（paneKey@新值）不冒充新到', async ($, on) => {
  const was = { ...card('工作', { status: '等待回應' }), sessionId: 'stable-session', at: 100 }
  const rows = (c: any) => [{ key: c.key, kind: 'waiting', group: 'glance', name: '要看一眼｜工作｜分頁開著選單', sessionId: 'stable-session' }]
  const { w, ui, clock } = await liveUi($, on, liveFocus('工作', [was], { attention: rows(was) }, { motion: true }))
  const rest = await rowText(ui, 'task-pending-row:0')
  const now = { ...was, key: '工作@2', at: 200 }
  w.focus = { ...w.focus, current: now.key, sessions: [now], taskBoard: demoPanel({ buckets: liveBuckets({ attention: rows(now) }) }) }
  await clock.advance(POLL_MS)
  await clock.advance(300)
  expect(await rowText(ui, 'task-pending-row:0')).toBe(rest)
  await ui.unmount()
})

test('總指揮按鈕的元素結構：未綁任務沿用 4ea46f0 的裸片段（沒有 commander-chip 外框），任務面板才有外框', async ($, on) => {
  const w = world({ ...pending(), commander: commanderVariants.blocked })
  await start($, on, w)
  await openPane($)
  const unbound = await $.ui.mount({ ...pane(46, 40), surface: 'terminal' })
  expect(await unbound.find({ key: 'commander-box:handoff' })).toBeDefined()
  expect(await unbound.find({ key: 'commander-chip:handoff' })).toBeUndefined()
  expect(await unbound.find({ key: 'commander-box:ping' })).toBeUndefined()
  await unbound.unmount()
})

test('總指揮按鈕的元素結構：任務面板保留 commander-chip 外框', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40)
  expect(await ui.find({ key: 'commander-chip:handoff' })).toBeDefined()
  expect(await ui.find({ key: 'commander-chip:pin' })).toBeUndefined()
  await ui.unmount()
})

const focusSpawns = (w: World) => w.calls.filter(c => c[0] === 'focus').length

test('a slow poll is not overlapped by the next tick', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  const before = focusSpawns(w)
  let release!: () => void
  w.gate = new Promise<void>(resolve => (release = resolve))
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(focusSpawns(w) - before).toBe(1)
  release()
  await clock.settle()
})

test('the next tick after a slow poll resolves polls again', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  const before = focusSpawns(w)
  let release!: () => void
  w.gate = new Promise<void>(resolve => (release = resolve))
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(focusSpawns(w) - before).toBe(1)
  release()
  await clock.settle()
  w.gate = undefined
  await clock.advance(POLL_MS)
  expect(focusSpawns(w) - before).toBe(2)
})

test('herdr 開的新 session（自動交棒的接手者）一啟動就輪詢並畫出專注帶，之後每 15 秒再輪詢', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w, { HERDR_ENV: '1' })
  expect(w.calls.filter(c => c[0] === 'focus')[0]).toEqual(['focus', '--session', 'console-session'])
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect(await ui.find({ key: 'pane' })).toBeDefined()
  await ui.unmount()
  const first = focusSpawns(w)
  await clock.advance(POLL_MS)
  expect(focusSpawns(w)).toBe(first + 1)
})

test('Rex 分頁裡的 session 一啟動就輪詢並畫出專注帶', async ($, on) => {
  const w = world(pending())
  await start($, on, w, { REX_BLOCK: 'block:0a1b2c3d-1111-4222-8333-444455556672' })
  expect(w.calls.filter(c => c[0] === 'focus')[0]).toEqual(['focus', '--session', 'console-session'])
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect(await ui.find({ key: 'pane' })).toBeDefined()
  await ui.unmount()
})

test('不在 herdr、Orca 或 Rex 的 session 不輪詢', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w, {})
  await clock.advance(POLL_MS * 4)
  expect(focusSpawns(w)).toBe(0)
})

test('active polls every 15 s and idle every 60 s', async ($, on) => {
  const active = world(pending())
  const clockA = await start($, on, active)
  const a0 = focusSpawns(active)
  await clockA.advance(14_999)
  expect(focusSpawns(active)).toBe(a0)
  await clockA.advance(1)
  expect(focusSpawns(active)).toBe(a0 + 1)
})

test('idle polls every 60 s', async ($, on) => {
  const idle = world({ active: false })
  const clock = await start($, on, idle)
  const i0 = focusSpawns(idle)
  // The tick counter outlives a session, so which tick lands on the idle beat is not fixed; one beat falls in any 60 s.
  await clock.advance(60_000)
  expect(focusSpawns(idle)).toBe(i0 + 1)
  await clock.advance(60_000)
  expect(focusSpawns(idle)).toBe(i0 + 2)
})

const STALE = /更新失敗，保留上次資料/
const panelHasCard = async (ui: Mounted) => !!(await ui.find({ key: `header:${keyOf('perm')}` }))

test('未綁任務：focus 輪詢失敗 1、2 次保留面板並提示資料過時，第 3 次才清空', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(await panelHasCard(ui)).toBe(true)
  expect((await ui.find({ key: 'panel-controls' }))!.text).not.toMatch(STALE)
  w.failFocus = true
  await clock.advance(POLL_MS)
  expect(await panelHasCard(ui)).toBe(true)
  expect((await ui.find({ key: 'panel-controls' }))!.text).toMatch(STALE)
  await clock.advance(POLL_MS)
  expect(await panelHasCard(ui)).toBe(true)
  expect((await ui.find({ key: 'panel-controls' }))!.text).toMatch(STALE)
  await clock.advance(POLL_MS)
  expect(await panelHasCard(ui)).toBe(false)
  expect(await ui.find({ text: '中控台沒有在專注模式' })).toBeDefined()
  await ui.unmount()
})

test('未綁任務：成功的輪詢讓失敗計數歸零，提示消失', async ($, on) => {
  const w = world(pending())
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  w.failFocus = true
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect((await ui.find({ key: 'panel-controls' }))!.text).toMatch(STALE)
  w.failFocus = false
  await clock.advance(POLL_MS)
  expect((await ui.find({ key: 'panel-controls' }))!.text).not.toMatch(STALE)
  w.failFocus = true
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(await panelHasCard(ui)).toBe(true)
  await ui.unmount()
})

test('綁定任務：focus 輪詢失敗或逾時保留看板，標頭、控制列與專注帶都標出資料過期，成功後消失', async ($, on) => {
  const { w, ui, clock } = await demoUi($, on, 46, 40)
  const header = await rowText(ui, 'task-header')
  w.failFocus = true
  await clock.advance(POLL_MS)
  expect((await ui.find({ key: 'task-keys' }))!.text).toMatch(/l 圖例 · 離座 · 更新失敗/)
  expect(await rowText(ui, 'task-header')).toMatch(/更新失敗$/)
  for (let i = 0; i < 4; i++) await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toMatch(/^▐✷ acme-storefront▌ +~ 資料 1 分前$/)
  expect((await ui.find({ key: 'task-keys' }))!.text).toMatch(/~ 資料 1 分前/)
  const strip = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect((await strip.find({ key: 'keys' }))?.text).toMatch(/開面板 0 *~ 資料 1 分前/)
  await strip.unmount()
  w.failFocus = false
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toBe(header)
  expect((await ui.find({ key: 'task-keys' }))!.text).not.toMatch(/更新失敗|資料 \d+ 分前/)
  await ui.unmount()
})

const SUMMARY = { answer: 2, accept: 5, oldest: '3 天', glance: 4, running: 3 }
test('綁定任務：專注帶只剩一行摘要，點一下印狀況；沒有看問題、先放後面與數字選題，開面板 0 留著', async ($, on) => {
  const w = world(panelFocus({ queue: [{ key: keyOf('logging'), isNew: true }], sessions: [card('perm'), card('logging')] }, { summary: SUMMARY }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect((await ui.find({ key: 'band-summary' }))!.props.label).toBe('🔴 回答 2 · 🟠 驗收 5（最久 3 天）· 🟡 看一眼 4 · ⚪ 在跑 3')
  expect(await rowText(ui, 'summary-row')).toMatch(/^ ?🔴 回答 2 · 🟠 驗收 5（最久 3 天）· 🟡 看一眼 4 · ⚪ 在跑 3 +開面板 0$/)
  const buttons = await ui.findAll({ type: 'Button' })
  expect(buttons.map(b => b.props.hotkey).filter(Boolean)).toEqual(['0'])
  expect(buttons.map(b => b.props.label).join(' ')).not.toMatch(/看問題|先放後面|perm|logging/)
  for (const key of ['head', 'question', 'keys', 'queue']) expect(await ui.find({ key })).toBeUndefined()
  await ui.press({ key: 'band-summary' })
  expect(w.calls).toContainEqual(['task', 'status', '--dir', '/demo'])
  expect(w.shown).toEqual(['狀況'])
  expect(w.writes[`${HOME}/show/${encodeURIComponent('狀況')}.md`]).toBe(STATUS_TEXT)
  expect(w.toasts).toEqual([])
  await ui.press({ key: 'hotkey:pane' })
  expect(w.opened.at(-1)).toMatchObject({ id: PANE })
  await ui.unmount()
})

test('綁定任務摘要：窄版先拿掉最久天數再截短，數字為 0 也照列；摘要列一列高', async ($, on) => {
  const w = world(panelFocus({}, { summary: { ...SUMMARY, answer: 0 } }))
  await start($, on, w)
  const narrow = await $.ui.mount({ ...band(46, 3), surface: 'terminal' })
  const label = (await narrow.find({ key: 'band-summary' }))!.props.label
  expect(label).not.toContain('最久')
  expect(label.startsWith('🔴 回答 0 · 🟠 驗收 5 · ')).toBe(true)
  expect(await rowText(narrow, 'summary-row')).toMatch(/開面板 0$/)
  expect((await narrow.find({ key: 'summary-row' }))!.text).not.toContain('\n')
  await narrow.unmount()
  const wide = await $.ui.mount({ ...band(120), surface: 'terminal' })
  expect((await wide.find({ key: 'band-summary' }))!.props.label).toBe('🔴 回答 0 · 🟠 驗收 5（最久 3 天）· 🟡 看一眼 4 · ⚪ 在跑 3')
  await wide.unmount()
})

test('綁定任務摘要：印不出狀況時一則提示、不重試', async ($, on) => {
  const w = world(panelFocus({}, { summary: SUMMARY }))
  w.showFails = true
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  await ui.press({ key: 'band-summary' })
  expect(w.toasts).toEqual(['印不出狀況：需要另外安裝 focus-show'])
  await ui.unmount()
})

test('選中最後一張卡後滾輪往上，輪詢不把窗口拉回底部；選取再移動才跟隨', async ($, on) => {
  const { w, ui, clock } = await demoUi($, on, 46, 24, {}, { buckets: liveBuckets({ runs: manyRuns(10) }) })
  const scroll = (by: number, pointer = true) => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by, pointer, bodyRows: 24, origin: { kind: 'person' } })
  await personFocus($, 'name:run:m9')
  expect(await selectedCards(ui)).toEqual(['task-card:runs:9'])
  const atBottom = await drawnRuns(ui)
  await scroll(-1)
  const scrolled = await drawnRuns(ui)
  expect(scrolled).not.toEqual(atBottom)
  expect(scrolled).toEqual(atBottom.map(n => n - 1))
  await clock.advance(POLL_MS)
  expect(await drawnRuns(ui)).toEqual(scrolled)
  await personFocus($, 'name:run:m8')
  await personFocus($, 'name:run:m9')
  expect(await drawnRuns(ui)).toEqual(atBottom)
  expect(w.calls.filter(call => call[0] !== 'focus')).toEqual([])
  await ui.unmount()
})

test('任務面板：第一列往上一步先到看得見的分頁，t／g 熱鍵不掛在 ↑ 路上', async ($, on) => {
  const { w, ui } = await demoUi($, on, 46, 40)
  const order = (await ui.findAll({ type: 'Button' })).map(node => node.key!)
  const firstRow = order.findIndex(key => key.startsWith('name:'))
  expect(order.slice(0, firstRow).filter(key => key.startsWith('tab-key:'))).toEqual([])
  await personFocus($, order[firstRow]!)
  await ringMove($, ui, w, -1)
  expect(w.focused.at(-1)).toBe(order[firstRow - 1])
  expect(w.focused.at(-1)).not.toMatch(/^tab-key:/)
  await hotkey(ui, 'g')
  expect((await ui.find({ key: 'tab:todo' }))).toBeDefined()
  expect(await ui.find({ text: '↑↓ 選列 · Enter 開／合 · Esc 關面板 · t 工作線' })).toBeDefined()
  await hotkey(ui, 't')
  expect(await ui.find({ text: '↑↓ 選列 · Enter 看問題 · Esc 關面板' })).toBeDefined()
  await ui.unmount()
})

const sessionWorld = (sessions: Card[], extra: object = {}) => world(focusOf(sessions[0]!.tag, [], { commander: commander(), sessions, ...extra }))
const shortNotice = async (ui: Mounted) => (await ui.find({ key: 'short-notice' }))?.text.trimEnd()

test('視窗太矮：有本視窗按鈕卻沒有任務資料夾時，session 清單放不下一張卡就只畫分頁、提示與按鈕', async ($, on) => {
  const w = sessionWorld([card('perm')])
  await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80, 5), surface: 'terminal' })
  expect(await rowText(ui, 'short-notice')).toBe('視窗太矮：再多 2 列才顯示清單')
  const keys = (await ui.findAll({ type: 'Button' })).map(node => node.key!)
  expect(keys.filter(key => /^(name|num|show):/.test(key))).toEqual([])
  expect(keys).toContain('commander:handoff')
  expect(keys).toContain('tab:pending')
  expect(await drawnTags(ui)).toEqual([])
  await ui.unmount()
  const roomy = await $.ui.mount({ ...pane(80, 13), surface: 'terminal' })
  expect(await roomy.find({ key: 'short-notice' })).toBeUndefined()
  expect(await drawnTags(roomy)).toEqual(['perm'])
  await roomy.unmount()
})

test('視窗太矮：沒有本視窗按鈕的 session 清單 13 列仍看得到卡，沒有提示', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')] }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80, 13), surface: 'terminal' })
  expect(await ui.find({ key: 'short-notice' })).toBeUndefined()
  expect(await drawnTags(ui)).toEqual(['perm'])
  await ui.unmount()
})

test('視窗太矮：非待回覆分頁的第一塊要多算 repo 分隔列', async ($, on) => {
  const w = sessionWorld([card('perm')])
  await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80, 8), surface: 'terminal' })
  expect(await shortNotice(ui)).toBeUndefined()
  expect(await drawnTags(ui)).toEqual(['perm'])
  await hotkey(ui, 'w')
  expect(await shortNotice(ui)).toBe('視窗太矮：再多 1 列才顯示清單')
  expect(await drawnTags(ui)).toEqual([])
  await ui.unmount()
})

test('視窗太矮：第一列一行、選中那張兩行時，以選中那張算', async ($, on) => {
  const w = world(focusOf('甲', ['乙'], { commander: commander(), sessions: [card('甲', { question: '' }), card('乙')] }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80, 7), surface: 'terminal' })
  expect(await shortNotice(ui)).toBeUndefined()
  expect(await drawnTags(ui)).toContain('甲')
  await $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element: `name:${keyOf('乙')}`, origin: { kind: 'plugin', name: PLUGIN } } as any)
  expect(await shortNotice(ui)).toBe('視窗太矮：再多 1 列才顯示清單')
  expect(await drawnTags(ui)).toEqual([])
  await ui.unmount()
})

for (const [legendOpen, notice] of [[false, undefined], [true, '視窗太矮：再多 1 列才顯示清單']] as const) {
  test(`視窗太矮：10 列×80 欄圖例${legendOpen ? '打開' : '關閉'}時${notice ? '先扣掉圖例列，放不下一張卡就只畫提示' : '看得到一張卡'}`, async ($, on) => {
    const w = sessionWorld([card('perm')], { panelPreferences: { dense: false, legendOpen, used: true } })
    await start($, on, w)
    const ui = await $.ui.mount({ ...pane(80, 10), surface: 'terminal' })
    expect(await shortNotice(ui)).toBe(notice)
    expect(await drawnTags(ui)).toEqual(notice ? [] : ['perm'])
    await ui.unmount()
  })
}

test('視窗太矮：綁定任務 12 列×54 欄只畫提示，↓ 不改選取也不改 ring', async ($, on) => {
  const { ui, w } = await demoUi($, on, 54, 12)
  expect(await rowText(ui, 'short-notice')).toBe('視窗太矮：再多 1 列才顯示清單')
  expect(await ui.find({ key: 'task-window' })).toBeUndefined()
  const buttons = async () => (await ui.findAll({ type: 'Button' })).map(node => node.key!)
  const before = await buttons()
  expect(before.filter(key => key.startsWith('name:'))).toEqual([])
  await ringMove($, ui, w)
  expect(await buttons()).toEqual(before)
  expect(await rowText(ui, 'short-notice')).toBe('視窗太矮：再多 1 列才顯示清單')
  await ui.unmount()
})

test('視窗太矮：綁定任務 11 列×80 欄也是再多 1 列', async ($, on) => {
  const { ui } = await demoUi($, on, 80, 11)
  expect(await rowText(ui, 'short-notice')).toBe('視窗太矮：再多 1 列才顯示清單')
  await ui.unmount()
})

test('滾輪在頂端被夾住的空捲動不算使用者捲過，輪詢在選取上方加列後照常跟隨選取', async ($, on) => {
  const runs = manyRuns(10)
  const { w, ui, clock } = await demoUi($, on, 46, 24, {}, { buckets: liveBuckets({ runs }) })
  const scroll = (by: number) => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by, pointer: true, bodyRows: 24, origin: { kind: 'person' } })
  await personFocus($, 'name:run:m1')
  await clock.advance(200)
  await scroll(-1)
  const texts = async () => (await ui.findAll({ type: 'Text' })).map(node => node.text).join('|')
  expect(await texts()).toContain('外派1')
  const extra = Array.from({ length: 6 }, (_, i) => ({ ...runs[0]!, key: `run:new${i}`, name: `新${i}` }))
  w.focus = { ...w.focus, taskBoard: demoPanel({ buckets: liveBuckets({ runs: [runs[0]!, ...extra, ...runs.slice(1)] }) }) }
  await clock.advance(POLL_MS)
  expect(await texts()).toContain('外派1')
  await ui.unmount()
})

test('視窗太矮：提示放不下整句時用短句', async ($, on) => {
  const w = world(focusOf('perm', [], { commander: commander(), sessions: [card('perm')] }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...pane(24, 5), surface: 'terminal' })
  expect(await rowText(ui, 'short-notice')).toBe('太矮，少 2 列')
  await ui.unmount()
})

test('takeover 留下的改名請求：主 session 這輪結束時跑 /rename 一次並刪掉請求；子代理的回合不動', async ($, on) => {
  const w = world(pending())
  const file = `${HOME}/renames/console-session.json`
  w.files = { [file]: JSON.stringify({ title: '結帳｜總指揮 v9' }) }
  w.renamed = []
  on('turn.complete', async (_$, e) => ({ text: e.answer }))
  const clock = await start($, on, w, { ORCA_TERMINAL_HANDLE: 'term_self', WORKTREE_CONSOLE_HOME: HOME })
  await $.turn.complete({ answer: 'OK', durationMs: 1, isAborted: false, turnId: 'sub', reason: 'answer', agentId: 'a1' } as any)
  await clock.settle()
  expect(w.renamed).toEqual([])
  await $.turn.complete({ answer: 'OK', durationMs: 1, isAborted: false, turnId: 'main', reason: 'answer' })
  await clock.settle()
  expect(w.renamed).toEqual(['結帳｜總指揮 v9'])
  expect(w.files[file]).toBe(undefined)
  await $.turn.complete({ answer: 'OK', durationMs: 1, isAborted: false, turnId: 'again', reason: 'answer' })
  await clock.settle()
  expect(w.renamed).toEqual(['結帳｜總指揮 v9'])
})

test('待辦分頁有核對資料時畫四段清單，選中列展開全文', async ($, on) => {
  const row = (id: string, status: string, word: string) => ({ id, name: `${id}短名`, status, word, full: `${id} 的完整標題`, detail: `${id} 的下一步`, checked: true, ...(id === '提示' ? { members: ['第一件的標題', '第二件的標題'] } : {}) })
  const overview = { checkedAt: demoNow, stale: false, checked: 2, total: 2, sections: [
    { key: 'you', label: '要你出手', rows: [] },
    { key: 'ready', label: '可以動了', rows: [row('匯出', 'queued', '!49 已合併')] },
    { key: 'doing', label: '我這邊推進', rows: [row('提示', 'doing', '測試中')] },
    { key: 'wait', label: '在等', rows: [] },
  ] }
  const { ui } = await demoUi($, on, 46, 40, {}, { overview })
  await hotkey(ui, 'g')
  const screen = await rowText(ui, 'task-window')
  expect(screen).toMatch(/可以動了 · 1[\s\S]*我這邊推進 · 1[\s\S]*核對過/)
  expect(screen).not.toMatch(/要你出手|在等|沒有等你的事|第一件的標題/)
  expect(await rowText(ui, 'tabs')).toContain('⋄ 待辦 2 ⋄')
  expect(await ui.find({ key: 'todo-summary' })).toBeUndefined()
  await ui.press({ key: 'overview:提示' })
  expect(await rowText(ui, 'overview-row:提示')).toMatch(/提示 的完整標題｜提示 的下一步[\s\S]*· 第一件的標題[\s\S]*· 第二件的標題/)
  expect(await rowText(ui, 'overview-row:匯出')).not.toContain('匯出 的完整標題')
  await ui.unmount()
})

test('待辦分頁沒有核對資料時照舊畫待辦樹', async ($, on) => {
  const { ui } = await demoUi($, on, 46, 40, {}, { overview: null })
  await hotkey(ui, 'g')
  expect(await rowText(ui, 'todo-row:fork panel v2')).toContain('fork panel v2 ▾')
  expect(await rowText(ui, 'tabs')).toContain('⋄ 待辦 4 ⋄')
  expect(await rowText(ui, 'task-keys-2')).toContain('Enter 開／合')
  await ui.unmount()
})

test('同一任務不退版，換任務可以從較小版號開始', async ($, on) => {
  const { w, ui, clock } = await demoUi($, on, 46, 40, {}, { execution })
  w.focus = panelFocus({}, { execution, revision: 7 })
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toMatch(/版本 8.*更新失敗/)
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toMatch(/版本 7.*更新 /)
  w.focus = panelFocus({}, { execution, key: '/other', revision: 1 })
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toMatch(/版本 1.*更新 /)
  await ui.unmount()
})

test('同路徑正本消失不降級，換綁另一個無法讀取的任務時清掉舊畫面', async ($, on) => {
  const { w, ui, clock } = await demoUi($, on, 46, 40, {}, { execution })
  w.focus = panelFocus({}, { revision: undefined })
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toMatch(/版本 8.*更新失敗/)
  w.focus = { active: true, taskReadFailed: '/other', sessions: [], queue: [], scopeReason: '綁定的任務讀取失敗' }
  await clock.advance(POLL_MS)
  expect(await ui.find({ key: 'task-header' })).toBeUndefined()
  expect(await ui.find({ key: 'commander:handoff' })).toBeUndefined()
  await ui.unmount()
})

test('歸屬資料讀不到不等於解除綁定，保留上次任務並標更新失敗；真的解除綁定才撤下', async ($, on) => {
  const { w, ui, clock } = await demoUi($, on, 46, 40, {}, { execution })
  w.focus = { active: true, sessions: [], queue: [], scopeReason: '任務範圍：無法確認歸屬；不顯示其他 session。' }
  await clock.advance(POLL_MS)
  expect(await rowText(ui, 'task-header')).toMatch(/版本 8.*更新失敗/)
  w.focus = { active: true, sessions: [], queue: [] }
  await clock.advance(POLL_MS)
  expect(await ui.find({ key: 'task-header' })).toBeUndefined()
  await ui.unmount()
})

test('按 8 沒有成功要說出來，不能像是已經放到後面', async ($, on) => {
  const session = { ...card('perm', { status: '等待授權' } as any) }
  const w = world(focusOf('perm', ['logging'], { sessions: [session, card('logging')] }))
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(80), surface: 'terminal' })
  w.failAct = true
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(button => button.props.hotkey === '8')!.key })
  expect(w.toasts).toContain('操作沒有完成，請再按一次')
  await ui.unmount()
})

test('按 8 時有一個同版舊回應晚到，不把剛放到後面的題目放回來', async ($, on) => {
  const asking = (tag: string) => ({ key: keyOf(tag), kind: 'waiting', group: 'glance', name: `要看一眼｜${tag}｜分頁開著選單`, sessionId: null })
  const board = { execution, buckets: { attention: [asking('perm'), asking('logging')], runs: [] } }
  const w = world(focusOf('perm', ['logging'], { sessions: [card('perm'), card('logging')], taskBoard: demoPanel(board), commander: commander(), motion: false }))
  const clock = await start($, on, w)
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...pane(46, 40), surface: 'terminal' })
  let release!: () => void
  w.lateReply = new Promise<void>(resolve => (release = resolve))
  await clock.advance(POLL_MS)
  await hotkey(ui, '8')
  expect(w.focus.current).toBe(keyOf('logging'))
  const calls = focusSpawns(w)
  release()
  w.lateReply = undefined
  await clock.settle()
  expect(focusSpawns(w)).toBe(calls + 1)
  expect(w.focus.current).toBe(keyOf('logging'))
  expect(await ui.find({ key: 'hotkey:later' })).toBeUndefined()
  await ui.unmount()
})

test('有紀錄讀不懂時不寫「目前沒有」；只有外派提醒時照寫', async ($, on) => {
  const nothing = { execution: { ...execution, doing: [] }, buckets: { attention: [], runs: [] } }
  const { w, ui, clock } = await demoUi($, on, 46, 40, {}, { ...nothing, problems: ['交卷格式不正確'] })
  const screen = await rowText(ui, 'task-window')
  expect(screen).toContain('等你處理 · 尚未核實')
  expect(screen).toContain('執行狀態尚未核實')
  w.focus = panelFocus({}, { ...nothing, runAlerts: [{}], problems: ['? 外派查不到 r1', '下一步：查'] })
  await clock.advance(POLL_MS)
  const read = await rowText(ui, 'task-window')
  expect(read).toContain('等你處理 · 目前沒有')
  expect(read).toContain('目前沒有執行中的工作')
  await ui.unmount()
})

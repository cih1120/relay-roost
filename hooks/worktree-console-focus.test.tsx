import { expect, mock, test } from 'claude-code/testing'
import type { Mounted, Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { BOARD_THEME } from './board-theme.ts'
import { statusIcon, eventIcon, ANIMATION_FRAMES } from './status-icon.ts'
import { inViewport, focusBandRows } from './worktree-console-focus.tsx'
import { THEMES } from './console-theme.ts'
import { statusCell, columns } from './status-view.ts'
import { scenarios, cases, unknown, doneStars } from '../test/fixtures/generated/task-m3b-focus.mjs'

const PLUGIN = 'worktree-console'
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

const STATS = '等待回應 3 | 等待授權 1 | 回覆完畢 1 | 執行中 1 | 封存 1 | 閒置 1'
const keyOf = (tag: string) => `${tag}@1`
const stopId = (key: string) => [...key].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261).toString(36)

type World = { focus: any; served?: any; sequence: string[]; submits?: string[]; sticky?: boolean; showFails?: boolean; lost?: number; dropped?: string[]; calls: string[][]; toasts: string[]; shown: string[]; writes: Record<string, string>; opened: any[]; hints: (string | undefined)[]; focused: string[] }
type AppearanceConfig = { appearance?: string; theme?: string; motion?: boolean | string }
const appearanceConfig = new WeakMap<World, AppearanceConfig | string>()

const focusOf = (current: string, queue: string[], extra: object = {}) => ({
  active: true,
  home: HOME,
  current: keyOf(current),
  announce: null,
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
    const f = world.focus
    if (args[0] === 'focus-pick' && f.active) {
      const keys = [f.current, ...f.queue.map((q: any) => q.key)]
      world.focus = { ...f, current: args[1], queue: keys.filter(k => k !== args[1]).map(key => ({ key, isNew: false })), announce: f.sessions.find((s: Card) => s.key === args[1]).tag }
    } else if (args[0] === 'focus-later' && f.active) {
      const [next, ...rest] = f.queue
      world.focus = { ...f, current: next.key, queue: [...rest, { key: f.current, isNew: false }], announce: f.sessions.find((s: Card) => s.key === next.key).tag }
    } else if (args[0] === 'unarchive') {
      world.focus = { ...f, sessions: f.sessions.map((s: Card) => (s.tag === args[1] ? { ...s, archived: false } : s)) }
      return { value: { exitCode: 0, stdout: `[${args[1]}] 已取消封存\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    } else if (args[0]?.startsWith('commander-') && f.commander) {
      if (f.commander.failCommand) throw new Error('操作結果遺失')
      world.focus.commander = { ...f.commander, ...(args[0] === 'commander-pin' ? { pin: args[1] === 'on' } : {}), lastAction: { kind: args[0].slice(10), at: 6000000, ok: true, reason: null } }
      return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true, ...world.focus.commander }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const stdout = JSON.stringify(world.focus)
    if (args[0] === 'focus') world.served = world.focus
    if (args[0] === 'focus' && !world.sticky) world.focus = { ...world.focus, announce: null }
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
  on('fs.read', async () => {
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
  on('ui.focus', async (_$, e) => {
    world.focused.push((e as any).element ?? (e as any).key)
    return {}
  })
  on('ui.open', async (_$, e) => {
    world.opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.close', async () => ({ value: undefined }))
  on('session.id', async () => ({ value: 'console-session' }))
  on('fs.write', async (_$, e) => {
    world.writes[e.path] = e.text
    return { value: undefined }
  })
  // Answers /focus-show as the focus-show mod does, with the saved report; `lost` drops that many as a busy console did, answering nothing.
  on('command.run', async (_$, e) => {
    if (world.showFails) throw new Error('no focus-show')
    if (e.command !== 'focus-show') return { text: '' }
    if (world.lost) {
      world.lost -= 1
      world.dropped = [...(world.dropped ?? []), e.args]
      return {}
    }
    world.shown.push(e.args)
    world.sequence.push(`show:${e.args}`)
    const [tag, id] = e.args.split(' ')
    return { text: world.writes[`${HOME}/show/${encodeURIComponent(tag)}${id ? `@${id}` : ''}.md`] ?? `[${tag}] 沒有可印的題目` }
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
const cardTags = async (ui: Mounted) => (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('name:') && !b.key?.startsWith('name:line:')).map(b => b.key!.slice(5).replace(/@1$/, ''))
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
    expect(actionText).toContain(cols === 36 ? '查看' : '查看問題')
    expect(actionText).toContain('延後')
    expect(actionText).toContain('面板')
    expect(actionText).not.toContain('\n')
    await ui.press({ key: buttons.find(button => button.props.hotkey === '9')!.key })
    expect(w.shown.at(-1)).toContain('perm')
    await ui.press({ key: buttons.find(button => button.props.hotkey === '0')!.key })
    expect(w.opened.at(-1)).toMatchObject({ id: PANE })
    await ui.press({ key: buttons.find(button => button.props.hotkey === '8')!.key })
    expect(w.calls).toContainEqual(['focus-later'])
    w.focus = pending()
    await clock.advance(5000)
    expect((await ui.find({ key: 'band-card' }))?.props.borderStyle).toBe('round')
    expect((await texts(ui)).join('')).not.toContain('✨')
    expect((await texts(ui)).join('')).not.toContain('實作中')
    expect((await ui.find({ key: 'question' }))?.text).toBe('Bash rm -rf build')
    expect((await ui.find({ key: 'show' }))?.props.label).toBe(cols === 36 ? '查看' : '查看問題')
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
  for (const [i, button] of buttons.entries()) expect(button.props.label.endsWith(`#${i + 1}`)).toBe(true)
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

test('band keys: 1–5 switch to that question and print it, 8 (延後處理) sends it behind the queue and prints the next, 9 (顯示問題) and the nickname print the one on screen, 0 opens the pane with the keyboard', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  await ui.press({ key: 'queue:2' })
  expect(w.calls.at(-1)).toEqual(['focus-pick', keyOf('PROJ-6668')])
  expect(w.shown).toEqual(['PROJ-6668'])
  expect(w.writes[`${HOME}/show/PROJ-6668.md`]).toContain('### 💬 PROJ-6668 等你回應')
  await ui.press({ key: 'later' })
  expect(w.calls.at(-1)).toEqual(['focus-later'])
  expect(w.shown.at(-1)).toBe('perm')
  await ui.press({ key: 'queue:3' })
  expect((await ui.find({ key: 'show-tag' }))?.props.label).toBe('PROJ-6668')
  expect((await ui.find({ key: 'show' }))?.props).toMatchObject({ hotkey: '9', label: '查看問題' })
  await ui.press({ key: 'show' })
  await ui.press({ key: 'show-tag' })
  expect(w.shown.slice(-2)).toEqual(Array(2).fill(`PROJ-6668 ${stopId(keyOf('PROJ-6668'))}`))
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
  await clock.advance(5_000)
  expect(w.toasts).toEqual(['logging 進排隊：照建議在真實中控台驗過了嗎？'])
  expect(w.shown).toEqual([])
  const ui = await $.ui.mount({ ...band(), surface: 'terminal' })
  expect((await ui.find({ key: 'show-tag' }))?.props.label).toBe('perm')
  expect((await ui.find({ key: 'queue:1' }))?.props.label).toBe('logging')
  expect((await texts(ui)).join('')).toContain('新 1')
  await ui.unmount()
  await clock.advance(5_000)
  expect(w.toasts).toHaveLength(1)
})

test('the question on screen changing by itself is printed once through /focus-show, never through the model', async ($, on) => {
  const w = world({ ...focusOf('perm', ['focusui']), announce: 'perm' })
  const clock = await start($, on, w)
  expect(w.shown).toEqual(['perm'])
  await clock.advance(5_000)
  expect(w.shown).toEqual(['perm'])
  w.focus = { ...focusOf('focusui', []), announce: 'focusui' }
  await clock.advance(5_000)
  expect(w.shown).toEqual(['perm', 'focusui'])
  expect(w.writes[`${HOME}/show/focusui.md`]).toContain('### 💬 focusui 等你回應')
})

test('an announce is printed once though polls repeat it, then reported with focus-shown; the poll carries the session id', async ($, on) => {
  const w = { ...world({ ...focusOf('perm', ['focusui']), announce: 'perm', announceKey: keyOf('perm') }), sticky: true }
  const clock = await start($, on, w)
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(w.shown).toEqual([`perm ${stopId(keyOf('perm'))}`])
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([['focus-shown', keyOf('perm')]])
  const poll = w.calls.find(c => c[0] === 'focus')!
  expect(poll.slice(1)).toEqual(['--session', 'console-session'])
})

test('a stop that left the band and came back is announced again, so a print skipped while it was away is not lost', async ($, on) => {
  const w = { ...world({ ...focusOf('perm', ['focusui']), announce: 'perm', announceKey: keyOf('perm') }), sticky: true }
  const clock = await start($, on, w)
  w.focus = { ...focusOf('focusui', ['perm']), announce: 'focusui', announceKey: keyOf('focusui') }
  await clock.advance(5_000)
  w.focus = { ...focusOf('perm', ['focusui']), announce: 'perm', announceKey: keyOf('perm') }
  await clock.advance(5_000)
  await clock.advance(5_000)
  const id = stopId(keyOf('perm'))
  expect(w.shown).toEqual([`perm ${id}`, `focusui ${stopId(keyOf('focusui'))}`, `perm ${id}`])
})

test('an announced stop is printed with its id from a file of its own, and the plain 代號 file stays fresh for a hand-typed /focus-show', async ($, on) => {
  const w = world({ ...focusOf('perm', ['focusui']), announce: 'perm', announceKey: keyOf('perm') })
  await start($, on, w)
  const id = stopId(keyOf('perm'))
  expect(w.shown).toEqual([`perm ${id}`])
  expect(w.writes[`${HOME}/show/perm@${id}.md`]).toBe(SESSIONS.find(s => s.tag === 'perm')!.report)
  expect(w.writes[`${HOME}/show/perm.md`]).toBe(SESSIONS.find(s => s.tag === 'perm')!.report)
})

test('漏印重送: a /focus-show the console drops (it answers without the report) is not reported as shown and goes again on the next poll; printed once, then focus-shown once', async ($, on) => {
  const w = { ...world({ ...focusOf('perm', ['focusui']), announce: 'perm', announceKey: keyOf('perm') }), sticky: true, lost: 1 }
  const clock = await start($, on, w)
  const id = stopId(keyOf('perm'))
  expect(w.dropped).toEqual([`perm ${id}`])
  expect(w.shown).toEqual([])
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([])
  await clock.advance(5_000)
  expect(w.shown).toEqual([`perm ${id}`])
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([['focus-shown', keyOf('perm')]])
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(w.shown).toEqual([`perm ${id}`])
  expect(w.toasts).toEqual([])
})

test('漏印重送三次提示 9 查看問題，仍重送直到確認成功', async ($, on) => {
  const w = { ...world({ ...focusOf('perm', ['focusui']), announce: 'perm', announceKey: keyOf('perm') }), sticky: true, lost: 4 }
  const clock = await start($, on, w)
  const id = stopId(keyOf('perm'))
  await clock.advance(5_000)
  expect(w.toasts).toEqual([])
  await clock.advance(5_000)
  expect(w.toasts).toEqual(['[perm] 題目沒印出，按 9 查看問題'])
  await clock.advance(5_000)
  expect(w.toasts).toEqual(['[perm] 題目沒印出，按 9 查看問題'])
  expect(w.shown).toEqual([])
  await clock.advance(5_000)
  expect(w.dropped).toEqual(Array(4).fill(`perm ${id}`))
  expect(w.shown).toEqual([`perm ${id}`])
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([['focus-shown', keyOf('perm')]])
  await clock.advance(5_000)
  expect(w.shown).toEqual([`perm ${id}`])
})

test('漏印後可明確查看問題，確認已印後輪詢不再重送', async ($, on) => {
  const lone = { ...world({ ...focusOf('perm', []), announce: 'perm', announceKey: keyOf('perm') }), sticky: true, lost: 3 }
  const clock = await start($, on, lone)
  const id = stopId(keyOf('perm'))
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(lone.toasts).toEqual(['[perm] 題目沒印出，按 9 查看問題'])
  await openPane($)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  await ui.press({ key: `show:${keyOf('perm')}` })
  expect(lone.shown).toEqual([`perm ${id}`])
  expect(lone.calls.filter(c => c[0] === 'focus-shown')).toEqual([['focus-shown', keyOf('perm')]])
  await ui.unmount()
  lone.focus = { ...lone.focus, announce: null, announceKey: null }
  await clock.advance(5_000)
  expect(lone.shown).toEqual([`perm ${id}`])
})

test('漏印重送: a rejected /focus-show is never reported as shown; it is tried every poll and after 3 tries the toast says focus-show is missing', async ($, on) => {
  const w = { ...world({ ...focusOf('perm', []), announce: 'perm', announceKey: keyOf('perm') }), sticky: true, showFails: true }
  const clock = await start($, on, w)
  await clock.advance(5_000)
  expect(w.toasts).toEqual([])
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(w.toasts).toEqual(['印不出題目：需要另外安裝 focus-show'])
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([])
})

test('漏印重送: 回完答案後 60 秒內同一 session 又出題 while the console is still on its turn; /focus-show <代號> <編號> of the new stop is sent again and printed once', async ($, on) => {
  const first = focusOf('perm', ['focusui'])
  const w = { ...world({ ...first, announce: 'perm', announceKey: keyOf('perm') }), sticky: true }
  const clock = await start($, on, w)
  expect(w.shown).toEqual([`perm ${stopId(keyOf('perm'))}`])
  w.focus = { ...first, current: null, waiting: { tag: 'perm', seconds: 60 }, announce: null, announceKey: null }
  await clock.advance(5_000)
  const next = 'perm@2'
  const report = '### 🔐 perm 等你授權\n\n> Bash rm -rf dist'
  const sessions = SESSIONS.map(s => (s.tag === 'perm' ? { ...s, key: next, question: 'Bash rm -rf dist', report } : s))
  w.focus = { ...first, current: next, sessions, waiting: null, announce: 'perm', announceKey: next }
  w.lost = 1
  await clock.advance(5_000)
  expect(w.dropped).toEqual([`perm ${stopId(next)}`])
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([['focus-shown', keyOf('perm')]])
  await clock.advance(5_000)
  await clock.advance(5_000)
  expect(w.shown).toEqual([`perm ${stopId(keyOf('perm'))}`, `perm ${stopId(next)}`])
  expect(w.writes[`${HOME}/show/perm@${stopId(next)}.md`]).toBe(report)
  expect(w.calls.filter(c => c[0] === 'focus-shown')).toEqual([['focus-shown', keyOf('perm')], ['focus-shown', next]])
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
  await clock.advance(5_000)
  const h = await $.ui.mount({ ...hint, surface: 'terminal' })
  expect(w.hints.at(-1)).toBe('執行中 2  回覆完畢 1')
  await h.unmount()
  w.focus = nothing()
  await clock.advance(5_000)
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
  await clock.advance(5_000)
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
const nothing = () => ({ active: true, home: HOME, current: null, announce: null, waiting: { tag: 'perm', seconds: 3 }, queue: [], stats: STATS, sessions: [] })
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
  expect((await ui.findAll({ type: 'Button' })).filter((b: any) => b.props.hotkey === '8').map((b: any) => b.key)).toEqual(['later'])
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

test('帶上首要待回答換形時，其他等待與所有工作列保持固定', async ($, on) => {
  const w = world(focusOf('首要', [], { sessions: [card('首要')], taskBoard: taskBoard() }))
  const clock = await start($, on, w)
  const head = await $.ui.mount({ ...band(80), surface: 'terminal' })
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect(await statusOf(head)).toBe('◊')
  expect((await ui.find({ key: 'task-row:waiting:0' }))?.text).toContain('◊ ')
  await clock.advance(150)
  expect((await ui.find({ key: 'task-row:busy:0' }))?.text).toContain('✳ ')
  expect((await ui.find({ key: 'task-row:waiting:0' }))?.text).toContain('◊ ')
  await clock.advance(750)
  expect(await statusOf(head)).toBe('⋄')
  await ui.unmount()
  await head.unmount()
})


test('帶隱藏後任務分頁仍以目前 B 為首要，不改選第一列 A', async ($, on) => {
  const model = taskBoard()
  model.sections = [{ key: 'waiting', symbol: '◆', label: '等你', cards: [
    { key: keyOf('A'), name: 'A', line: 'A', detail: '', star: 0, at: null },
    { key: keyOf('B'), name: 'B', line: 'B', detail: '', star: 0, at: null },
  ] }]
  const w = world(focusOf('B', ['A'], { sessions: [card('A'), card('B')], taskBoard: model }))
  const clock = await start($, on, w)
  await openPane($)
  const head = await $.ui.mount({ ...band(80), props: { ...band(80).props, hasSurvey: true }, surface: 'terminal' })
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect((await ui.find({ key: 'task-row:waiting:0' }))?.text).toContain('◊ ')
  expect((await ui.find({ key: 'task-row:waiting:1' }))?.text).toContain('◊ ')
  await clock.advance(900)
  expect((await ui.find({ key: 'task-row:waiting:1' }))?.text).toContain('⋄ ')
  await ui.unmount()
  await head.unmount()
})

const commander = (extra: object = {}) => ({
  pin: false, pingUntil: '15:01', pingBlocked: null, handoffBlocked: null, handoff: null, lastAction: null, ...extra,
})

test('總指揮操作只執行本視窗指令，兩行說明只在打開的圖例', async ($, on) => {
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander(), panelPreferences: legendOn }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect((await ui.find({ key: 'commander:pin' }))?.props.label).toBe('Pin 保溫：關')
  expect((await ui.find({ key: 'commander:ping' }))?.props.label).toBe('Ping')
  expect((await ui.find({ key: 'commander:handoff' }))?.props.label).toBe('留下 handoff')
  expect((await ui.find({ key: 'legend-body' }))?.text).toContain('Pin 保溫：持續保溫，不保證擋住自動交棒')
  expect((await ui.find({ key: 'legend-body' }))?.text).toContain('Ping：只送一次，快取到期時間往後延')
  expect((await ui.find({ key: 'legend-body' }))?.text).not.toContain('本視窗的操作只影響本任務')
  await ui.press({ key: 'commander:pin' })
  expect(w.calls.some(args => args[0] === 'commander-pin' && args[1] === 'on')).toBe(true)
  expect((await ui.find({ key: 'commander:pin' }))?.props.label).toBe('Pin 保溫：開')
  await ui.press({ key: 'commander:ping' })
  await ui.press({ key: 'commander:handoff' })
  expect(w.calls.filter(args => args[0]?.startsWith('commander-')).map(args => args[0])).toEqual(['commander-pin', 'commander-ping', 'commander-handoff'])
  delete w.focus.commander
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
  const w = world(focusOf('perm', [], { taskBoard: taskBoard(), commander: commander({ pingBlocked: '這輪結束後可操作', handoffBlocked: '這輪結束後可操作' }) }))
  const clock = await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    expect(await ui.find({ key: 'commander:ping' })).toBeUndefined()
    expect(await ui.find({ key: 'commander:handoff' })).toBeUndefined()
    const ping = await ui.find({ key: 'commander-box:ping' })
    const handoff = await ui.find({ key: 'commander-box:handoff' })
    expect(ping?.props.width).toBe(cols < 46 ? 6 : 8)
    expect(handoff?.props.width).toBe(cols < 46 ? 14 : 16)
    expect(ping?.text).toBe(cols < 46 ? ' Ping ' : '  Ping  ')
    expect(handoff?.text).toBe(cols < 46 ? ' 留下 handoff ' : '  留下 handoff  ')
    expect(ping?.props.backgroundColor).toBeUndefined()
    expect(handoff?.props.backgroundColor).toBeUndefined()
    for (const node of await ui.findAll({ type: 'Text' })) expect(cardWidth(node.text)).toBeLessThanOrEqual(cols)
    const row = await ui.find({ key: 'commander-buttons' })
    expect(cardWidth(row!.text)).toBeLessThanOrEqual(cols)
    w.focus.commander = commander({ lastAction: { kind: 'pin', at: 1, ok: true, reason: null } })
    await clock.advance(5000)
    expect((await ui.find({ key: 'commander-box:ping' }))?.props.width).toBe(ping?.props.width)
    expect((await ui.find({ key: 'commander-box:handoff' }))?.props.width).toBe(handoff?.props.width)
    expect((await ui.find({ key: 'commander:ping' }))?.props.hotkey).toBeUndefined()
    expect((await ui.find({ key: 'commander:handoff' }))?.props.hotkey).toBeUndefined()
    expect((await ui.find({ key: 'commander:handoff' }))?.props.label).toBe('留下 handoff')
    expect((await ui.find({ key: 'commander-buttons' }))?.props.width).toBe(cols < 46 ? 31 : 42)
    expect((await ui.find({ key: 'commander-buttons' }))?.text.includes('▐')).toBe(cols >= 46)
    expect((await ui.find({ key: 'commander-fill:ping' }))?.props.backgroundColor).toBe(BOARD_THEME.button)
    w.focus.commander = commander({ pingBlocked: '這輪結束後可操作', handoffBlocked: '這輪結束後可操作' })
    await clock.advance(5000)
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
    expect((await ui.find({ key: 'tab:todo' }))!.props.dimColor).toBe(false)
    expect((await ui.find({ key: 'tab:task' }))!.props.dimColor).toBe(true)
    await hotkey(ui, 't')
    await ui.unmount()
  }
})

test('待辦分頁 30 格標題在 36／46／80 欄被截斷，所有文字列不超寬', async ($, on) => {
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
    if (cols < 80) expect(texts.some(text => text.includes('…'))).toBe(true)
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
  w.focus.commander = commander({ lastAction: { kind: 'handoff', at: 2000, ok: false, reason: '結果不明' }, handoff: { state: 'confirmed', path: '/task/handoff-v1.md', sentAt: 2000 } })
  await clock.advance(5000)
  const confirmed = (await ui.find({ key: 'commander-status' }))!.text
  expect(confirmed).toContain('✓ handoff')
  expect(confirmed.endsWith('…/handoff-v1.md')).toBe(true)
  expect(confirmed).not.toContain('失敗')
  expect(await ui.find({ key: 'commander:handoff' })).toBeDefined()
  await ui.unmount()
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
  await clock.advance(5000)
  expect((await ui.find({ key: 'density' }))?.props.label).toBe('一般')
  await ui.unmount()
})

test('任務列保留授權、線完成與過期，完成收合可展開並保留星數', async ($, on) => {
  const model = { ...taskBoard(), pending: [], notice: '', problems: [], orphanReports: [], freshness: { stale: true, observedAgoMs: 17 * 60000, boardAgoMs: null }, sections: [
    { key: 'permission', symbol: '!', label: '等待授權', cards: [{ key: 'line:permission', name: '執行命令', line: 'permission', detail: '等待授權：刪除建置檔', star: 1, at: 5940000, lineState: 'done', reportPath: 'lines/permission/report.md' }] },
    { key: 'done', symbol: '✓', label: '完成／已交接', stars: 1, cards: [{ key: 'line:done', name: '完成項目', line: 'done', detail: '', star: 1, at: null }] },
  ] }
  const w = world(focusOf('perm', [], { taskBoard: model }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    expect((await ui.find({ key: 'task-header' }))?.text).toContain('~ 資料 17 分前')
    // Inside the 等待授權 section the header says it; the row keeps glyph, marks and time.
    expect((await ui.find({ key: 'task-row:permission:0' }))?.text).toMatch(/⊛ 執行命令.*✶1.*✓.*1m/)
    expect((await ui.find({ key: 'task-row:permission:0' }))?.text).not.toContain('等待授權')
    expect((await detailLines(ui, 'line:permission')).join('\n')).toContain('lines/permission/report.md')
    expect((await ui.find({ key: 'task-label:done' }))?.text).toContain('✶1')
    expect(await ui.find({ key: 'task-card:done:0' })).toBeUndefined()
    await ui.press({ key: 'done-toggle' })
    expect((await ui.find({ key: 'task-card:done:0' }))?.text).toContain('完成項目')
    await ui.press({ key: 'done-toggle' })
    await ui.press({ key: 'density' })
    expect((await ui.find({ key: 'task-card:permission:0' }))?.children).toHaveLength(1)
    expect((await ui.find({ key: 'task-row:permission:0' }))?.text).not.toContain('等待授權')
    if (cols >= 80) expect((await ui.find({ key: 'task-row:permission:0' }))?.text).toContain('刪除建置檔')
    expect(cardWidth((await ui.find({ key: 'task-row:permission:0' }))!.text)).toBeLessThanOrEqual(cols)
    await ui.press({ key: 'density' })
    await ui.unmount()
  }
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

test('首要待回答與 handoff 可同時動，其他等待和所有工作靜止', async ($, on) => {
  const items = [card('首要'), card('其他'), { ...card('舊工作', { status: '執行中' }), activityAt: 100 }, { ...card('新工作', { status: '執行中' }), activityAt: 200 }]
  const model = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'waiting', symbol: '◆', label: '等你', cards: items.slice(0, 2).map(item => ({ key: item.key, name: item.tag, line: item.tag, detail: '', star: 0, at: null })) },
    { key: 'busy', symbol: '✳', label: '工作中', cards: items.slice(2).map(item => ({ key: item.key, name: item.tag, line: item.tag, detail: '', star: 0, at: null, activityAt: 'activityAt' in item ? item.activityAt : 0 })) },
  ] }
  const w = world(focusOf('首要', ['其他', '舊工作', '新工作'], { sessions: items, taskBoard: model, commander: commander({ lastAction: { kind: 'handoff', at: 100, ok: true }, handoff: { state: 'writing', path: '/task/handoff-v1.md', sentAt: 100 } }) }))
  const clock = await start($, on, w)
  await openPane($)
  const head = await $.ui.mount({ ...band(80), surface: 'terminal' })
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const polls = w.calls.length
  expect((await ui.find({ key: 'task-row:waiting:0' }))?.text).toContain('◊ ')
  expect((await ui.find({ key: 'task-row:busy:0' }))?.text).toContain('✳ ')
  expect((await ui.find({ key: 'task-row:busy:1' }))?.text).toContain('✳ ')
  expect((await ui.find({ key: 'commander-status' }))?.text).toContain('⠋ handoff 撰寫中')
  await clock.advance(150)
  expect((await ui.find({ key: 'task-row:busy:1' }))?.text).toContain('✳ ')
  expect((await ui.find({ key: 'task-row:busy:0' }))?.text).toContain('✳ ')
  expect((await ui.find({ key: 'commander-status' }))?.text).toContain('⠙')
  await clock.advance(750)
  expect(await statusOf(head)).toBe('⋄')
  expect((await ui.find({ key: 'task-row:waiting:1' }))?.text).toContain('◊ ')
  expect(w.calls.length).toBe(polls)
  await ui.unmount()
  await head.unmount()
})

test('完成事件只在明確報告轉完成播一次，poll 與切頁不重播', async ($, on) => {
  const model = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'idle', symbol: '○', label: '閒置', cards: [{ key: 'line:idle', name: '已回覆', line: 'idle', detail: '', star: 0, at: null, lineState: 'busy', reportAt: 100 }] },
  ] }
  const w = world(focusOf('perm', [], { sessions: [card('perm', { status: '等待授權' })], taskBoard: model }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect((await ui.find({ key: 'task-row:idle:0' }))?.text).not.toMatch(/[◜◝◞◟]/)
  model.sections[0]!.cards[0]!.lineState = 'done'
  model.sections[0]!.cards[0]!.reportAt = 200
  await clock.advance(5000)
  expect((await ui.find({ key: 'task-row:idle:0' }))?.text).toContain('◜')
  await clock.advance(150)
  expect((await ui.find({ key: 'task-row:idle:0' }))?.text).toContain('◝')
  await clock.advance(450)
  expect((await ui.find({ key: 'task-row:idle:0' }))?.text).not.toMatch(/[◜◝◞◟]/)
  await ui.press({ key: 'tab:todo' })
  await ui.press({ key: 'tab:task' })
  await clock.advance(5000)
  expect((await ui.find({ key: 'task-row:idle:0' }))?.text).not.toMatch(/[◜◝◞◟]/)
  await ui.unmount()
})

test('80／46／36 欄一般與密集任務列保留星數時間與卡點，列表不超寬', async ($, on) => {
  const model = { ...taskBoard(), pending: [], notice: '', problems: [], unacked: 2, orphanReports: [], sections: [
    { key: 'waiting', symbol: '◆', label: '等你', cards: [{ key: 'line:wait', name: '配色試用', line: 'wtc-m1', detail: '是否保留目前配色，還是降低背景對比？', star: 1, at: 5280000 }] },
    { key: 'busy', symbol: '✳', label: '工作中', cards: [{ key: 'line:busy', name: '提示列改版中文與 English'.repeat(3), line: 'band-redesign', detail: '調整窄版操作列，保留查看／延後／面板', star: 1, at: 5820000 }] },
    { key: 'permission', symbol: '!', label: '等待授權', cards: [{ key: 'line:permission', name: '範圍檢查', line: 'scope-check', detail: '等待授權：執行命令', star: 0, at: 5520000 }] },
    { key: 'done', symbol: '✓', label: '完成／已交接', cards: [{ key: 'line:done', name: '完成項', line: 'done', detail: '', star: 1, at: null }] },
  ] }
  const w = world(focusOf('perm', [], { sessions: [card('perm', { status: '等待授權' })], taskBoard: model }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    for (const density of [false, true]) {
      if (density) await ui.press({ key: 'density' })
      for (const section of model.sections) {
        if (section.key === 'done') continue
        const row = (await ui.find({ key: `task-row:${section.key}:0` }))!.text
        expect(cardWidth(row)).toBeLessThanOrEqual(cols)
        if (section.key !== 'permission') expect(row).toContain('✶1')
        expect(row).toMatch(section.key === 'waiting' ? /12m/ : section.key === 'busy' ? /3m/ : /範圍檢查.*8m/)
        if (section.key === 'permission') expect(row).not.toContain('等待授權')
        const detail = await ui.find({ key: `task-detail:${section.key}:0` })
        if (density) expect(detail).toBeUndefined()
        else if (detail) {
          expect(cardWidth(detail.text)).toBeLessThanOrEqual(cols)
        }
      }
      // Dense keeps the shared detail box under the list; normal lists the selected card's details as rows under it.
      const lines = density ? [(await ui.find({ key: 'detail-body' }))!.text] : await detailLines(ui, 'line:wait')
      expect(lines.join('')).toContain(model.sections[0]!.cards[0]!.detail)
      if (!density) for (const value of lines) expect(cardWidth(`  ${value}`)).toBeLessThanOrEqual(cols)
      if (density) for (const node of (await ui.find({ key: 'detail-body' }))!.children) {
        if (typeof node !== 'object' || node === null || !('children' in node) || !Array.isArray(node.children)) continue
        for (const value of node.children) if (typeof value === 'string') expect(cardWidth(`  ${value}`)).toBeLessThanOrEqual(cols)
      }
      if (density) await ui.press({ key: 'density' })
    }
    await ui.unmount()
  }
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
  await clock.advance(5000)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).toContain('◊')
  await clock.advance(300)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).toContain('⋄')
  await clock.advance(1500)
  expect((await ui.find({ key: `header:${newItem.key}` }))?.text).toContain('◊')
  await ui.press({ key: 'tab:idle' })
  await ui.press({ key: 'tab:pending' })
  await clock.advance(5000)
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

test('切換實體任務首次載入不冒充新到；同 session 換 stop 身分也不冒充新到', async ($, on) => {
  const item = { ...card('工作', { status: '回覆完畢' }), sessionId: 'stable-session', at: 100 }
  const model = { ...taskBoard(), key: '/task-a', pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'idle', symbol: '○', label: '閒置', cards: [{ key: item.key, sessionId: item.sessionId, name: item.tag, detail: '', star: 0, at: 100 }] },
  ] }
  const w = world(focusOf('工作', [], { sessions: [item], taskBoard: model }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  w.focus.taskBoard = { ...model, key: '/task-b' }
  await clock.advance(5000)
  expect((await ui.find({ key: 'task-row:idle:0' }))!.text).not.toMatch(/[+∘]/)
  w.focus.taskBoard!.sections[0]!.cards[0] = { ...w.focus.taskBoard!.sections[0]!.cards[0]!, key: '工作@2', at: 200 }
  w.focus.sessions = [{ ...item, key: '工作@2', at: 200 }]
  w.focus.current = '工作@2'
  await clock.advance(5000)
  expect((await ui.find({ key: 'task-row:idle:0' }))!.text).not.toMatch(/[+∘·]/)
  w.focus.taskBoard = undefined
  w.focus.sessions = [{ ...item, key: '工作@2', at: 200 }]
  w.focus.current = '工作@2'
  await clock.advance(5000)
  await ui.press({ key: 'tab:all' })
  w.focus.sessions = [{ ...item, key: '工作@3', at: 300 }]
  await clock.advance(5000)
  expect((await ui.find({ key: 'header:工作@3' }))!.text).not.toMatch(/[+∘]/)
  await ui.unmount()
})

// The SDK exposes ring moves and Button presses, not the terminal key dispatcher.
const personFocus = ($: Engine, element: string) => $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element, origin: { kind: 'person' } })
async function hotkey(ui: Mounted, key: string) {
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

test('清單方向鍵不投遞，v 進出操作後 ring 可翻上下段、查看與取消封存', async ($, on) => {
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
  expect(w.shown).toEqual([])
  await hotkey(ui, 'v')
  expect((await ui.find({ key: 'detail-mode' }))!.props.label).toBe('回清單')
  const allowed = [`show:${items[0]!.key}`, `unarchive:${items[0]!.key}`, 'detail-next']
  for (const direction of [1, -1]) for (let i = 0; i < 9; i++) {
    await ringMove($, ui, w, direction)
    expect(allowed).toContain(w.focused.at(-1))
    expect(await chosenTag(ui)).toBe('甲')
  }
  await ringReach($, ui, w, 'detail-next')
  await enterFocused(ui, w)
  expect((await ui.find({ key: 'detail-pages' }))!.text).toContain('2/')
  await ringReach($, ui, w, 'detail-prev')
  await enterFocused(ui, w)
  expect((await ui.find({ key: 'detail-body' }))!.text).toContain('第一段')
  await ringReach($, ui, w, `show:${items[0]!.key}`)
  await enterFocused(ui, w)
  expect(w.shown).toEqual([`甲 ${stopId(items[0]!.key)}`])
  await hotkey(ui, 'v')
  expect((await ui.find({ key: 'detail-mode' }))!.props.label).toBe('操作')
  await personFocus($, `name:${items[0]!.key}`)
  await hotkey(ui, 'v')
  await ringReach($, ui, w, `unarchive:${items[0]!.key}`)
  await enterFocused(ui, w)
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
    expect(bandButton.key).toBe(`queue:${i}`)
    await ui.press({ key: paneButton.key })
    expect(await chosenTag(ui)).toBe(item.key.replace(/@1$/, ''))
    expect(w.focus.current).toBe(keyOf('perm'))
  }
  await hotkey(ui, 'w')
  await ui.press({ key: `name:${keyOf('tune')}` })
  await hotkey(ui, 'v')
  await personFocus($, `name:${keyOf('tune')}`)
  await ringReach($, ui, w, `show:${keyOf('tune')}`)
  await enterFocused(ui, w)
  expect(w.shown).toEqual(['tune'])
  expect(w.calls.filter(call => call[0] === 'focus-pick')).toEqual([])
  await hotkey(ui, 'q')
  await ui.press({ key: `name:${keyOf('logging')}` })
  await hotkey(ui, 'v')
  await personFocus($, `name:${keyOf('logging')}`)
  await ringReach($, ui, w, `show:${keyOf('logging')}`)
  w.sequence.length = 0
  await enterFocused(ui, w)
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

test('任務 viewport 扣除詳情操作列，窗外授權不畫、不佔動畫，捲入才呼吸', async ($, on) => {
  const model = { ...taskBoard(), pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
    { key: 'idle', symbol: '○', label: '閒置', cards: Array.from({ length: 5 }, (_, i) => ({ key: `line:idle${i}`, name: `靜態${i}`, line: `idle${i}`, detail: '', star: 0, at: null })) },
    { key: 'permission', symbol: '◆', label: '等待授權', cards: [{ key: 'line:permission', name: '被裁授權', line: 'permission', detail: '', star: 0, at: null }] },
  ] }
  const w = world(focusOf('不存在', [], { taskBoard: model, sessions: [], waiting: { tag: '總指揮', seconds: 60 }, panelPreferences: { dense: true, legendOpen: false, used: true } }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  // A docked tree is exactly the body, so the wheel reaches the panel's own window, never the host's.
  const wheelToEnd = () => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by: 1, pointer: true, bodyRows: 14, origin: { kind: 'person' } } as any)
  const view = pane(46, 14)
  const ui = await $.ui.mount({ ...view, surface: 'terminal' })
  expect((await ui.find({ key: 'task-content' }))!.props.height).toBe(10)
  expect((await ui.find({ key: 'detail:line:idle0' }))!.props.height).toBe(4)
  expect((await ui.find({ key: 'panel-controls' }))!.props.height).toBe(1)
  expect(await ui.find({ key: 'task-row:permission:0' })).toBeUndefined()
  const stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  for (let i = 0; i < 10; i++) await wheelToEnd()
  await clock.advance(1200)
  expect((await ui.find({ key: 'task-row:permission:0' }))!.text).toContain('⊛ ')
  expect((await ui.find({ key: 'panel-controls' }))!.props.height).toBe(1)
  await hotkey(ui, 'd')
  await ui.unmount()
  view.props.scroll.bodyRows = 12
  const normal = await $.ui.mount({ ...view, surface: 'terminal' })
  expect((await normal.find({ key: 'task-content' }))!.props.height).toBe(12)
  const normalStopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(normalStopped)
  for (let i = 0; i < 10; i++) await wheelToEnd()
  await clock.advance(1200)
  expect((await normal.find({ key: 'task-row:permission:0' }))!.text).toContain('⊛ ')
  await normal.unmount()
})

test('同次 poll 線完成且 worker 離線仍播完成，不播新到', async ($, on) => {
  const item = { ...card('工作', { status: '執行中', pending: false }), sessionId: 'worker-id', at: 100 }
  const model = { ...taskBoard(), key: '/physical/task', pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
    { key: 'busy', symbol: '✳', label: '工作中', cards: [{ key: item.key, sessionId: item.sessionId, name: '施工', line: 'code', detail: '', star: 0, at: 100, lineState: 'busy', reportAt: 100 }] },
    { key: 'done', symbol: '✓', label: '完成／已交接', cards: [] },
  ] }
  const w = world(focusOf('工作', [], { sessions: [item], taskBoard: model, panelPreferences: legendOn }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  await ui.press({ key: 'done-toggle' })
  w.focus.sessions = []
  w.focus.current = null
  w.focus.taskBoard = { ...model, sections: [{ key: 'done', symbol: '✓', label: '完成／已交接', cards: [{ ...model.sections[0]!.cards[0], key: 'line:code', sessionId: null, lineState: 'done', reportAt: 200 }] }] }
  await clock.advance(5000)
  expect((await ui.find({ key: 'task-row:done:0' }))!.text).toContain('◜')
  expect((await ui.find({ key: 'legend-body' }))!.text).toContain('剛完成')
  expect((await ui.find({ key: 'legend-body' }))!.text).not.toContain('新到')
  await clock.advance(600)
  expect((await ui.find({ key: 'task-row:done:0' }))!.text).not.toMatch(/[◜◝◞◟+∘]/)
  await clock.advance(4400)
  expect((await ui.find({ key: 'task-row:done:0' }))!.text).not.toMatch(/[◜◝◞◟+∘]/)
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
  await hotkey(ui, 'v')
  await ringReach($, ui, w, `unarchive:${items[13]!.key}`)
  await enterFocused(ui, w)
  expect(w.calls).toContainEqual(['unarchive', items[13]!.tag])
  await hotkey(ui, 'q')
  await clock.advance(150)
  expect(await statusOf(ui, busy.key)).toBe('✳')
  await ui.unmount()
  await hiddenBand.unmount()
})

test('任務看板有無切換與預設頁，前三題截斷及 notice problems 摘要呈現，切頁停鐘恢復', async ($, on) => {
  const model = { ...taskBoard(), pending: ['第一個長問題'.repeat(12), '第二題', '第三題', '第四題不應出現'], notice: 'receipt 歸屬不明', problems: ['看板表格欄數不符'], sections: [{ key: 'busy', symbol: '✳', label: '工作中', cards: [{ key: 'line:busy', name: '忙碌工作', line: 'busy', detail: '', star: 0, at: null }] }] }
  const w = world(focusOf('工作', [], { sessions: [card('工作', { status: '執行中' })], taskBoard: model }))
  let invalidations = 0
  on('ui.invalidate', async (_$, e, next) => { invalidations += 1; return next(e) })
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(36), surface: 'terminal' })
  expect((await ui.find({ key: 'tab:task' }))!.props.dimColor).toBe(false)
  expect((await ui.find({ key: 'task-header' }))!.text).toContain(model.name)
  expect((await ui.find({ key: 'task-workers' }))!.text).toContain('worker')
  expect((await ui.find({ key: 'task-pending' }))!.text).toContain('4')
  expect(cardWidth((await ui.find({ key: 'task-question:0' }))!.text)).toBeLessThanOrEqual(36)
  expect((await ui.find({ key: 'task-question:0' }))!.text).toContain('1 第一個長問題')
  expect((await ui.find({ key: 'task-question:1' }))!.text).toBe('2 第二題')
  expect((await ui.find({ key: 'task-question:2' }))!.text).toBe('3 第三題')
  expect((await texts(ui)).join('\n')).not.toContain('第四題不應出現')
  expect((await ui.find({ key: 'task-notice' }))!.text).toContain('receipt 歸屬不明')
  expect((await ui.find({ key: 'task-problem:0' }))!.text).toContain('看板表格欄數不符')
  await clock.advance(150)
  expect((await ui.find({ key: 'task-row:busy:0' }))!.text).toContain('✳ ')
  await hotkey(ui, 'g')
  const stopped = invalidations
  await clock.advance(900)
  expect(invalidations).toBe(stopped)
  await hotkey(ui, 't')
  await clock.advance(150)
  expect((await ui.find({ key: 'task-row:busy:0' }))!.text).toContain('✳ ')
  w.focus.taskBoard = undefined
  await clock.advance(3950)
  expect(await ui.find({ key: 'tab:task' })).toBeUndefined()
  expect((await ui.find({ key: 'tab:pending' }))!.props.dimColor).toBe(false)
  await ui.unmount()
  await openPane($)
  const plain = await $.ui.mount({ ...pane(46), surface: 'terminal' })
  expect(await plain.find({ key: 'tab:task' })).toBeUndefined()
  expect((await plain.find({ key: 'tab:pending' }))!.props.dimColor).toBe(false)
  await plain.unmount()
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
    await clock.advance(5000)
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
    await clock.advance(5000)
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
    await clock.advance(5000)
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

test('操作提示在 36／46／80 欄保留回清單與兩次關閉且不超內寬', async ($, on) => {
  const w = world(pending())
  await start($, on, w)
  await openPane($)
  for (const cols of [36, 46, 80]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'v')
    const text = (await ui.find({ key: 'action-hint' }))!.text
    expect(cardWidth(text)).toBeLessThanOrEqual(cols)
    expect(text).toContain(cols >= 80 ? 'v／Esc 回清單' : 'v 回清單')
    expect(text).toContain(cols >= 80 ? '關閉先回清單，再按關閉' : '關閉按兩次')
    await hotkey(ui, 'v')
    await ui.unmount()
  }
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
  await clock.advance(3200)
  const active = invalidations
  await clock.advance(1200)
  expect(invalidations).toBe(active + 1)
  w.focus.motion = false
  await clock.advance(3800)
  const stopped = invalidations
  await clock.advance(1800)
  expect(invalidations).toBe(stopped)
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
  await clock.advance(3200)
  for (let tick = 1; tick <= 12; tick++) {
    await clock.advance(150)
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

test('首要題在畫面外仍讓所有可見授權共拍呼吸，窄版密集與停用動態一致', async ($, on) => {
  const model = { ...taskBoard(), pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
    { key: 'permission', symbol: '◆', label: '等待授權', cards: ['甲', '乙'].map(name => ({ key: `line:${name}`, name, line: name, detail: '等待授權：執行命令', star: 0, at: null })) },
    { key: 'idle', symbol: '-', label: '閒置', cards: Array.from({ length: 20 }, (_, i) => ({ key: `line:idle${i}`, name: `靜態${i}`, line: null, detail: '', star: 0, at: null })) },
    { key: 'waiting', symbol: '◆', label: '等你', cards: [{ key: 'line:waiting', name: '畫面外首要題', line: null, detail: '', star: 0, at: null }] },
  ] }
  const w = world(focusOf('不存在', [], { current: 'line:waiting', sessions: [], taskBoard: model, waiting: { tag: '總指揮', seconds: 60 }, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  const clock = await start($, on, w)
  await openPane($)
  for (const cols of [80, 46, 36]) {
    const ui = await $.ui.mount({ ...pane(cols, 30), surface: 'terminal' })
    for (const density of [false, true]) {
      if (density) await hotkey(ui, 'd')
      for (let tick = 0; tick < 12; tick++) {
        const glyphs = []
        for (let i = 0; i < 2; i++) {
          const row = (await ui.find({ key: `task-row:permission:${i}` }))!
          expect(cardWidth(row.text)).toBeLessThanOrEqual(cols)
          expect(row.text).not.toContain('等待授權')
          // The reason stays off an unselected row.
          if (!density) expect(await ui.find({ key: `task-detail:permission:${i}` })).toBeUndefined()
          glyphs.push(row.children.filter(node => node.type === 'Text')[1]!.props.color)
        }
        expect(glyphs).toEqual([tick < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3, tick < 8 ? BOARD_THEME.blocked : BOARD_THEME.text3])
        await clock.advance(150)
      }
    }
    await hotkey(ui, 'd')
    await ui.unmount()
  }
  w.focus.motion = false
  await clock.advance(5000)
  const stopped = await $.ui.mount({ ...pane(36, 30), surface: 'terminal' })
  for (let tick = 0; tick < 12; tick++) {
    for (let i = 0; i < 2; i++) {
      const row = (await stopped.find({ key: `task-row:permission:${i}` }))!
      expect(row.children.filter(node => node.type === 'Text')[1]!.props.color).toBe(BOARD_THEME.blocked)
    }
    await clock.advance(150)
  }
  await stopped.unmount()
})

test('兩則新到只閃第一則，授權新到結束後從亮拍開始呼吸', async ($, on) => {
  const initial = { ...card('舊工作', { status: '執行中' }), at: 100 }
  const w = world(focusOf('舊工作', [], { sessions: [initial] }))
  const clock = await start($, on, w)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const first = { ...card('新授權', { status: '等待授權' }), at: 200 }
  const second = { ...card('新回答'), at: 300 }
  w.focus = focusOf('新授權', ['新回答', '舊工作'], { sessions: [initial, first, second] })
  await clock.advance(5000)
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
        await clock.advance(5000)
      }
      await ui.press({ key: `tab:${tab}` })
      expect((await ui.find({ key: 'commander-controls' }))!.props.flexDirection).toBe(cols === 80 ? 'row' : 'column')
      expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe(cols === 80 ? 1 : 2)
      expect((await ui.find({ key: 'task-content' }))?.text).not.toContain('本視窗')
      expect(await ui.find({ key: 'task-current' })).toBeUndefined()
      expect((await ui.find({ key: 'commander:ping' }))!.props.label).toBe('Ping')
    }
    delete w.focus.taskBoard
    await clock.advance(5000)
    await ui.press({ key: 'tab:pending' })
    const height = (await ui.find({ key: 'commander-strip' }))!.props.height
    await personFocus($, `name:${items[29]!.key}`)
    expect(await drawnTags(ui)).toContain(items[29]!.tag)
    expect((await ui.find({ key: 'commander-strip' }))!.props.height).toBe(height)
    expect((await ui.find({ key: 'commander-left' }))!.props.width).toBe(cols === 80 ? 38 : 79)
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
  await ringReach($, ui, w, 'commander:ping')
  await enterFocused(ui, w)
  expect(w.calls.filter(call => call[0] === 'commander-ping')).toEqual([['commander-ping']])
  await ui.press({ key: 'commander:handoff' })
  expect(w.calls.filter(call => call[0] === 'commander-handoff')).toEqual([['commander-handoff']])
  w.focus.commander = commander({ pingBlocked: '這輪結束後可操作', handoffBlocked: '這輪結束後可操作' })
  await clock.advance(5000)
  expect(await ui.find({ key: 'commander:ping' })).toBeUndefined()
  expect(await ui.find({ key: 'commander:handoff' })).toBeUndefined()
  await personFocus($, 'commander:pin')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('density')
  await ui.unmount()
})

test('permission 工作線是首要時只有圖標變暗，換到待回答從實心開始', async ($, on) => {
  const model = { ...taskBoard(), pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
    { key: 'permission', symbol: '◆', label: '等待授權', cards: [{ key: 'line:permission', name: '授權', line: 'permission', detail: '等待授權：執行部署', star: 0, at: null }] },
    { key: 'waiting', symbol: '◆', label: '等你', cards: [{ key: 'line:waiting', name: '回答', line: 'waiting', detail: '', star: 0, at: null }] },
  ] }
  const w = world(focusOf('不存在', [], { current: 'line:permission', sessions: [], waiting: { tag: '總指揮', seconds: 60 }, taskBoard: model }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await clock.advance(1200)
  expect((await ui.find({ key: 'task-row:permission:0' }))!.children.filter(node => node.type === 'Text')[1]!.props.color).toBe(BOARD_THEME.text3)
  // Inside the 等待授權 section the row drops the label; the selected card's reason shows once, in the expanded rows,
  // without the 「等待授權：」 prefix and still in the warning colour.
  expect((await ui.find({ key: 'task-row:permission:0' }))!.text).not.toContain('等待授權')
  expect(await ui.find({ key: 'task-detail:permission:0' })).toBeUndefined()
  expect(await detailLines(ui, 'line:permission')).toEqual(['執行部署'])
  expect((await ui.find({ key: 'detail:line:permission:0' }))!.children.at(-1)!.props.color).toBe(BOARD_THEME.blocked)
  expect((await ui.find({ key: 'task-row:waiting:0' }))!.text).toContain('◊ ')
  w.focus.current = 'line:waiting'
  await clock.advance(3800)
  expect((await ui.find({ key: 'task-row:waiting:0' }))!.text).toContain('◊ ')
  await clock.advance(900)
  expect((await ui.find({ key: 'task-row:waiting:0' }))!.text).toContain('⋄ ')
  expect((await ui.find({ key: 'task-row:permission:0' }))!.children.filter(node => node.type === 'Text')[1]!.props.color).toBe(BOARD_THEME.blocked)
  await clock.advance(300)
  expect((await ui.find({ key: 'task-row:permission:0' }))!.children.filter(node => node.type === 'Text')[1]!.props.color).toBe(BOARD_THEME.text3)
  await ui.unmount()
})

test('本視窗十一種狀態固定按鈕位置，路徑留檔名且截斷失敗只通知一次', async ($, on) => {
  const action = (kind: string, ok: boolean | null, reason: string | null = null) => ({ kind, at: 6000000, ok, reason })
  const handoff = (state: string) => commander({ lastAction: action('handoff', true), handoff: { state, path: '/很長的任務目錄/handoff-v8.md', sentAt: 100 } })
  const reason = '來源身分無法核實，拒絕投遞且不自動重送'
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
    await clock.advance(5000)
    expect((await ui.find({ key: 'commander-status' }))!.text).toContain(expected)
    expect(cardWidth((await ui.find({ key: 'commander-status' }))!.text)).toBeLessThanOrEqual(28)
    expect((await ui.find({ key: 'commander-left' }))!.props.width).toBe(38)
    expect((await ui.find({ key: 'commander-box:ping' }))!.props.width).toBe(8)
    expect((await ui.find({ key: 'commander-box:handoff' }))!.props.width).toBe(16)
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

type Frame = { revision: string | undefined; labels: string[]; rows: { key: string; text: string }[]; screen: string; toasts: number }
const ITEM_ROW = /父項|子項/
const sectionOf = (row: { key: string }) => row.key.split(':')[1]!
const itemRows = (frame: Frame) => frame.rows.filter(row => ITEM_ROW.test(row.text))
// The status glyph follows the selection mark and any tree rails.
const glyphOf = (row: { text: string }) => [...row.text.slice(1).replace(/^[│├╰─ ]+/, '')][0]
// An arrival flash swaps a row's resting glyph for · (or ◊ for ⋄) on alternate frames; no resting item glyph is either.
const arrivalFlash = (frame: Frame) => itemRows(frame).some(row => ['·', '⋄'].includes(glyphOf(row)!))
const spinner = (frame: Frame) => itemRows(frame).some(row => /[◜◝◞◟]/.test(row.text))
// One flash alternates glyphs every two ticks, so frames within three ticks belong to the same episode.
function episodes(frames: Frame[], seen: (frame: Frame) => boolean) {
  let count = 0, gap = Infinity
  for (const frame of frames) {
    if (seen(frame)) { if (gap > 3) count++; gap = 0 } else gap++
  }
  return count
}

// Samples the task tab on every 150ms animation tick, so a notice that starts and ends between two 5s polls is still observed.
// The 已完成 section is expanded as soon as it exists, so done rows are watched too.
async function watch(ui: any, clock: any, w: World, ms: number) {
  const frames: Frame[] = []
  for (let t = 0; t < ms; t += 150) {
    await clock.advance(150)
    if (await ui.find({ key: 'done-toggle' }) && !(await ui.find({ key: 'task-card:done:0' }))) await ui.press({ key: 'done-toggle' })
    const boxes = await ui.findAll({ type: 'Box' })
    frames.push({
      // The header no longer prints the revision; a frame shows whichever payload the last poll was answered with.
      revision: w.served?.taskBoard?.revision === undefined ? undefined : `revision ${w.served.taskBoard.revision}`,
      labels: boxes.filter((b: any) => b.key?.startsWith('task-label:')).map((b: any) => b.key),
      rows: boxes.filter((b: any) => b.key?.startsWith('task-row:')).map((b: any) => ({ key: b.key, text: b.text })),
      screen: (await texts(ui)).join('\n'),
      toasts: w.toasts.length,
    })
  }
  return frames
}

type Watched = { shown: Frame[]; landed: Frame[]; settled: Frame[] }
const allDone = (frame: Frame) => itemRows(frame).length === 2 && itemRows(frame).every(row => sectionOf(row) === 'done')
const noticeChecks: ((f: Watched) => void)[] = [
  ({ shown, landed, settled }) => {
    expect(shown.every(frame => frame.labels.includes('task-label:review'))).toBe(true)
    for (const frame of [...landed, ...settled]) {
      expect(frame.labels).not.toContain('task-label:review')
      expect(allDone(frame)).toBe(true)
      expect(frame.screen).not.toMatch(/執行中斷|執行狀態未確認/)
    }
    expect(episodes(landed, spinner)).toBeLessThanOrEqual(1)
  },
  ({ shown, landed, settled }) => {
    expect(shown.every(frame => frame.screen.includes('✶ 1 份回報未核對') && itemRows(frame).some(row => row.text.includes('✶1')))).toBe(true)
    for (const frame of [...landed, ...settled]) {
      expect(frame.screen).not.toContain('份回報未核對')
      expect(itemRows(frame).some(row => row.text.includes('✶'))).toBe(false)
      expect(frame.labels).toContain('task-label:review')
      expect(frame.labels).not.toContain('task-label:done')
    }
    expect(episodes([...landed, ...settled], spinner)).toBe(0)
  },
  ({ shown, landed, settled }) => {
    expect(shown.every(frame => frame.labels.includes('task-label:review'))).toBe(true)
    for (const frame of [...landed, ...settled]) {
      expect(frame.labels).not.toContain('task-label:review')
      expect(allDone(frame)).toBe(true)
      expect(itemRows(frame).some(row => /父項 .* 1\/1 項/.test(row.text))).toBe(true)
    }
    expect(episodes(landed, spinner)).toBeLessThanOrEqual(1)
  },
  ({ shown, landed, settled }) => {
    for (const frame of [...shown, ...landed, ...settled]) {
      expect(allDone(frame)).toBe(true)
      expect(frame.labels).not.toContain('task-label:review')
      expect(itemRows(frame).some(row => row.text.includes('✶'))).toBe(false)
    }
    expect(episodes([...landed, ...settled], spinner)).toBe(0)
  },
  ({ shown, landed, settled }) => {
    expect(shown.every(frame => frame.screen.includes('執行中斷') && frame.screen.includes('下一步：核對日誌並重開工作'))).toBe(true)
    for (const frame of [...landed, ...settled]) {
      expect(frame.screen).not.toMatch(/執行中斷|重開/)
      expect(allDone(frame)).toBe(true)
    }
    expect(episodes(landed, spinner)).toBeLessThanOrEqual(1)
  },
  ({ landed, settled }) => {
    for (const frame of [...landed, ...settled]) expect(itemRows(frame).find(row => row.text.includes('子項'))?.key).toMatch(/^task-row:idle:/)
    expect(episodes(landed, arrivalFlash)).toBe(1)
  },
]

for (const [index, name] of cases.entries()) test(`M3b Focus ${name}`, async ($, on) => {
  const s = scenarios[index]
  const w = world({ ...s.before, active: true })
  const clock = await start($, on, w)
  const ui = await openTaskPane($, 80, 200)
  const shown = await watch(ui, clock, w, 1500)
  w.focus = { ...s.after, active: true }
  const transition = await watch(ui, clock, w, 15000)
  w.focus = { ...s.again, active: true }
  const settled = await watch(ui, clock, w, 15000)
  const revision = `revision ${s.after.taskBoard.revision}`
  const landedAt = transition.findIndex(frame => frame.revision === revision)
  expect(landedAt).toBeGreaterThanOrEqual(0)
  const landed = transition.slice(landedAt)
  expect([...landed, ...settled].every(frame => frame.revision === revision)).toBe(true)
  expect([...shown, ...transition, ...settled].every(frame => frame.toasts === 0)).toBe(true)
  if (index !== 5) expect(episodes([...shown, ...transition, ...settled], arrivalFlash)).toBe(0)
  expect(episodes([...shown, ...settled], arrivalFlash)).toBe(0)
  expect(episodes(settled, spinner)).toBe(0)
  noticeChecks[index]!({ shown, landed, settled })
  await ui.press({ key: 'tab:todo' })
  await ui.press({ key: 'task-timeline' })
  expect((await ui.find({ key: `task-event:${s.events[0].id}` }))!.text).toContain('r0')
  await ui.unmount()
})

test('M3b Focus 完成分區 ✶ 與 board 同為未核對報告數', async ($, on) => {
  const w = world({ ...doneStars.payload, active: true })
  await start($, on, w)
  const ui = await openTaskPane($, 80, 200)
  expect((await ui.find({ key: 'task-label:done' }))!.text).toContain('✶2')
  await ui.unmount()
})

test('M3b Focus 切換兩任務不保留前一任務項目通知與時間線', async ($, on) => {
  const a = scenarios[5], b = scenarios[4]
  const w = world({ ...a.after, active: true })
  const clock = await start($, on, w)
  const ui = await openTaskPane($, 80, 200)
  await ui.press({ key: 'tab:todo' })
  await ui.press({ key: 'task-timeline' })
  expect((await ui.find({ key: `task-event:${a.events.at(-1).id}` }))!.text).toContain('item reopen')
  w.focus = { ...b.after, active: true }
  await clock.advance(5000)
  // A new task starts with its timeline collapsed again, and none of the previous task's entries.
  expect(await ui.find({ key: `task-event:${a.events.at(-1).id}` })).toBeUndefined()
  expect((await ui.find({ key: 'task-timeline-row' }))!.text).toMatch(/▸$/)
  await ui.press({ key: 'task-timeline' })
  expect((await ui.find({ key: `task-event:${b.events.at(-1).id}` }))!.text).toContain('report accept')
  await ui.press({ key: 'tab:task' })
  expect(await ui.find({ key: `name:${a.after.taskBoard.taskId}:item:leaf` })).toBeUndefined()
  expect((await ui.find({ key: 'task-label:done' }))!.text).toContain('已完成')
  expect(await ui.find({ key: 'task-problem:0' })).toBeUndefined()
  expect(w.toasts).toEqual([])
  await ui.unmount()
})

test('M3b Focus unknown run 首屏保留身分與下一步，不被 doing 隱藏', async ($, on) => {
  const s = unknown
  const w = world({ ...s.payload, active: true, panelPreferences: legendOn })
  await start($, on, w)
  for (const columns of [36, 46, 80]) {
    const ui = await openTaskPane($, columns, 14)
    expect((await ui.find({ key: 'task-problem:0' }))!.text).toContain('unknown-run')
    expect((await ui.find({ key: 'task-problem:1' }))!.text).toContain('下一步：核對原執行身分')
    expect((await ui.find({ key: 'task-problem:0' }))!.children[0]!.props.color).toBe(BOARD_THEME.text3)
    await ui.unmount()
  }
  const full = await $.ui.mount({ ...pane(80, 200), surface: 'terminal' })
  const legend = (await full.find({ key: 'legend-body' }))!.text
  expect(legend).toContain('? 執行狀態未確認')
  expect(legend).not.toContain('! 執行異常')
  await full.unmount()
})

const todoBoard = (extra: object = {}) => ({ ...taskBoard(), todos: todos(), timeline: Array.from({ length: 22 }, (_, i) => ({ id: `e${i}`, revision: i, occurredAt: `2026-10-08T05:${String(i).padStart(2, '0')}:00Z`, command: 'item add', result: { id: `i${i}` } })), ...extra })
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

test('待辦分頁：群組以樹最急狀態著符號，子項在父項下、完成子項收起只留未核對，超過四項顯示還有 N 項', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard() }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 'g')
    const row = async (key: string) => (await ui.find({ key }))?.text
    expect(await row('todo-row:fork panel v2')).toMatch(/^▌◊ fork panel v2 ▾/)
    expect(await row('todo-child:Ghostty 實機檢查')).toBe(' ╰─ ◊ Ghostty 實機檢查')
    expect(await row('todo-child:密集卡')).toBeUndefined()
    expect(await row('todo-child:store 交易')).toBe(' ├─ ✓ store 交易 ✶')
    expect(await row('todo-child:整合檢查')).toBe(' ╰─ ◦ 整合檢查  前置 完成傳播')
    expect(await row('todo-child:Herdr 收線')).toBeUndefined()
    expect(await row('todo-more-row:M2 在途與交接')).toBe(' ╰─ 還有 2 項')
    expect((await boldParts(ui, 'todo-more-row:M2 在途與交接')).find(node => node.props?.bold)!.text).toBe('2')
    // The group row carries n/m at the right at every width; the unit 項 only from 60 cells.
    const progress = 'todo-row:task-state M1'
    expect(await row(progress)).toMatch(cols >= 60 ? /1\/3 項 +\d+m$/ : / 1\/3 +\d+m$/)
    expect(await ui.find({ key: 'todo-progress:task-state M1' })).toBeUndefined()
    expect((await boldParts(ui, progress)).find(node => node.props?.bold && node.text === '1/3')).toBeDefined()
    if (cols >= 60) expect((await boldParts(ui, progress)).find(node => node.text.includes('項'))!.props?.bold).toBeFalsy()
    for (const node of await ui.findAll({ type: 'Box' })) if (/^todo-/.test(node.key ?? '') && node.props.height === 1) expect(cardWidth(node.text)).toBeLessThanOrEqual(cols)
    await ui.press({ key: 'todo:fork panel v2' })
    expect(await row('todo-child:Ghostty 實機檢查')).toBeUndefined()
    expect(await row('todo-row:fork panel v2')).toMatch(/^▌◊ fork panel v2 ▸/)
    await ui.press({ key: 'todo:fork panel v2' })
    if (cols === 46) {
      await ui.press({ key: 'todo:more:M2 在途與交接' })
      expect(await row('todo-child:Herdr 收線')).toBe(' ├─ ◦ Herdr 收線')
      expect(await row('todo-more-row:M2 在途與交接')).toBeUndefined()
    }
    await ui.unmount()
  }
})

test('待辦分頁：已完成 N 項與時間線 · N 數字粗，展開已完成列出完成群組，時間線預設收起、展開只列最近 20 筆', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard() }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await hotkey(ui, 'g')
  expect((await ui.find({ key: 'todo-completed' }))!.text).toBe(' 已完成 5 項 ▸')
  expect((await boldParts(ui, 'todo-completed')).filter(node => node.props?.bold).map(node => node.text)).toEqual(['5'])
  expect(await ui.find({ key: 'todo-row:M0 格式與驗證器' })).toBeUndefined()
  await ui.press({ key: 'todo:completed' })
  expect((await ui.find({ key: 'todo-row:M0 格式與驗證器' }))!.text).toMatch(/^ ✓ M0 格式與驗證器 ▾/)
  expect((await ui.find({ key: 'todo-child:密集卡' }))!.text).toBe(' ├─ ✓ 密集卡')
  // Raw ISO events stay folded until human wording exists.
  expect((await ui.find({ key: 'task-timeline-row' }))!.text).toBe(' 時間線 · 22 ▸')
  expect(await ui.find({ key: 'task-event:e21' })).toBeUndefined()
  await ui.press({ key: 'task-timeline' })
  expect((await ui.find({ key: 'task-timeline-row' }))!.text).toBe('▌時間線 · 22 ▾')
  expect((await boldParts(ui, 'task-timeline-row')).filter(node => node.props?.bold).map(node => node.text)).toEqual(['22'])
  expect(await ui.find({ key: 'task-event:e1' })).toBeUndefined()
  expect(await ui.find({ key: 'task-event:e2' })).toBeDefined()
  expect((await ui.find({ key: 'task-timeline-older' }))!.text).toBe('較早 2 筆未顯示')
  await ui.press({ key: 'task-timeline' })
  expect(await ui.find({ key: 'task-event:e21' })).toBeUndefined()
  await ui.unmount()
})

test('待辦分頁：↑↓ 依畫面順序走群組、還有、已完成與時間線並停在兩端', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard() }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await hotkey(ui, 'g')
  const order = ['todo:fork panel v2', 'todo:task-state M1', 'todo:M2 在途與交接', 'todo:more:M2 在途與交接', 'todo:completed', 'task-timeline']
  await personFocus($, order[0]!)
  for (const key of order.slice(1)) {
    await ringMove($, ui, w)
    expect(w.focused.at(-1)).toBe(key)
    expect((await ui.findAll({ type: 'Box' })).find(node => node.props.backgroundColor === BOARD_THEME.SEL && /^(todo-|task-timeline)/.test(node.key ?? ''))).toBeDefined()
  }
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('task-timeline')
  await ui.unmount()
})

test('工作線：待決框標題 ⋄ 待決 · N 數字粗，區段標題 ⋄ 字樣加 ╌ 線，項目列先接線再放自己的狀態符號', async ($, on) => {
  const tree = (rails: string, status: string, name: string, extra: object = {}) => ({ key: `t:item:${name}`, name, line: null, detail: '', star: 0, at: null, rails, status, state: status === 'doing' ? 'busy' : status === 'waiting' ? 'waiting' : 'idle', ...extra })
  const model = { ...taskBoard(), pending: ['選擇提示方式', '確認欄位'], unacked: 1, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'waiting', symbol: '◊', label: '等你', stars: 0, cards: [tree('', 'waiting', 'M1', { progress: { done: 1, total: 3, review: 1 } }), tree('├─ ', 'doing', '完成傳播'), tree('╰─ ', 'waiting', '實機檢查')] },
    { key: 'done', symbol: '✓', label: '已完成', stars: 2, cards: [tree('', 'done', 'M0'), tree('╰─ ', 'done', 'schema')] },
  ] }
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: model }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    const frame = (await ui.find({ key: 'task-pending' }))!.text
    expect(frame).toMatch(/^╭ ⋄ 待決 · 2 ─+╮$/)
    expect(cardWidth(frame)).toBe(cols)
    expect((await boldParts(ui, 'task-pending')).filter(node => node.props?.bold).map(node => node.text)).toEqual(['2'])
    expect((await ui.find({ key: 'task-question-row:1' }))!.text).toMatch(/^│ 2 確認欄位 +│$/)
    expect((await ui.find({ key: 'task-label:waiting' }))!.text).toMatch(/^⋄ 待回答 ╌+$/)
    expect(cardWidth((await ui.find({ key: 'task-label:waiting' }))!.text)).toBe(cols - 1)
    // 「n/m」 stays on the group's row in the 待辦 rows' column, 項 from 60 cells, then the empty time slot.
    const progressRow = 'task-row:waiting:0'
    expect((await ui.find({ key: progressRow }))!.text).toMatch(cols >= 60 ? /^▌◊ M1 ⍚1 +1\/3 項 {8}$/ : /^▌◊ M1 ⍚1 +1\/3 {6}$/)
    expect(await ui.find({ key: 'task-progress:waiting:0' })).toBeUndefined()
    expect(cardWidth((await ui.find({ key: progressRow }))!.text)).toBe(cols)
    expect((await boldParts(ui, progressRow)).filter(node => node.props?.bold).map(node => node.text)).toEqual(['1/3'])
    expect((await ui.find({ key: 'task-row:waiting:1' }))!.text).toMatch(/^ ├─ ➞ 完成傳播/)
    expect((await ui.find({ key: 'task-row:waiting:2' }))!.text).toMatch(/^ ╰─ ◊ 實機檢查/)
    expect((await ui.find({ key: 'task-label:done' }))!.text).toBe('已完成 2 項 ▸ ✶2')
    expect((await boldParts(ui, 'task-label:done')).filter(node => node.props?.bold).map(node => node.text)).toEqual(['2'])
    expect((await ui.find({ key: 'task-unacked' }))!.text).toBe('✶ 1 份回報未核對')
    await ui.unmount()
  }
})

test('任務模式圖例列出魔改版符號與分頁標記，不留舊的 ◆ ◇ ★ ○ ▶', async ($, on) => {
  const item = (status: string, name: string) => ({ key: `t:item:${name}`, name, line: null, detail: '', star: status === 'done' ? 1 : 0, at: null, rails: '', status, state: status === 'doing' ? 'busy' : status === 'review' ? 'review' : status === 'done' ? 'done' : 'idle' })
  const model = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'waiting', symbol: '◊', label: '等你', stars: 0, cards: [{ key: keyOf('答'), name: '答', line: null, detail: '', star: 0, at: null }] },
    { key: 'permission', symbol: '⊛', label: '等待授權', stars: 0, cards: [{ key: keyOf('授權'), name: '授權', line: null, detail: '', star: 0, at: null }] },
    { key: 'review', symbol: '⍚', label: '待驗收', stars: 0, cards: [item('review', '驗收')] },
    { key: 'busy', symbol: '✳', label: '工作中', stars: 1, cards: [item('doing', '進行'), item('done', '收尾')] },
    { key: 'idle', symbol: '◦', label: '待辦', stars: 0, cards: [item('queued', '排隊'), item('parked', '停泊'), item('cancelled', '取消')] },
  ] }
  const w = world(focusOf('答', ['授權'], { sessions: [card('答'), card('授權', { status: '等待授權' })], taskBoard: model, panelPreferences: { dense: false, legendOpen: true, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const legend = (await ui.find({ key: 'legend-body' }))!.text
  for (const entry of ['◊⋄ 交替＝目前要回答', '⊛ 明暗＝待授權', '⍚ 待驗收', '➞ 進行', '✓ 完成', '✶ 未核對報告', '◦ 待辦', '= 停泊', '✗ 取消']) expect(legend).toContain(entry)
  expect(legend).not.toMatch(/[◆◇★○▶×]/)
  expect(legend).not.toContain('標記')
  await ui.unmount()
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

test('dock 放不下時 ↑↓ 揭露待辦最後一列與時間線、工作線最後一張卡，操作列留在原處', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard(), commander: commander(), panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(80, 20), surface: 'terminal' })
  await hotkey(ui, 'g')
  await personFocus($, 'todo:fork panel v2')
  await ringReach($, ui, w, 'task-timeline')
  expect(await shownInContent(ui, 'task-timeline-row')).toBe(true)
  expect(await shownInContent(ui, 'todo-completed')).toBe(true)
  await ringMove($, ui, w, -1)
  expect(w.focused.at(-1)).toBe('todo:completed')
  expect(await shownInContent(ui, 'todo-completed')).toBe(true)
  const root = (await ui.find({ key: 'task-content' }))!
  expect(root.props.height + (await ui.find({ key: 'commander-strip' }))!.props.height).toBe(20)
  await ui.press({ key: 'tab:task' })
  await personFocus($, 'name:line:waiting')
  await ringReach($, ui, w, 'name:line:offline')
  expect(await shownInContent(ui, 'task-row:offline:0')).toBe(true)
  expect(await shownInContent(ui, 'task-label:done')).toBe(true)
  expect((await ui.find({ key: 'panel-controls' }))!.props.height).toBe(1)
  await ui.unmount()
})

test('只有取消或放棄的任務仍有可展開的已完成入口', async ($, on) => {
  const ended = [node('撤回的群組', 'cancelled', { tone: 'done', children: [node('不做了', 'cancelled'), node('改方向', 'dropped')] })]
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...taskBoard(), todos: ended } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await hotkey(ui, 'g')
  expect((await ui.find({ key: 'todo-completed' }))!.text).toBe('▌已完成 0 項 ▸')
  expect(await ui.find({ key: 'todo-row:撤回的群組' })).toBeUndefined()
  await ui.press({ key: 'todo:completed' })
  expect((await ui.find({ key: 'todo-row:撤回的群組' }))!.text).toMatch(/^ ✓ 撤回的群組 ▾/)
  expect((await ui.find({ key: 'todo-child:不做了' }))!.text).toBe(' ├─ ✗ 不做了  已取消')
  await ui.unmount()
})

test('還有 N 項依整棵子樹判斷，每一層都套用完成收合與數量上限', async ($, on) => {
  const leaves = (prefix: string, n: number, status = 'queued') => Array.from({ length: n }, (_, i) => node(`${prefix}${i + 1}`, status))
  const tree = [node('長群組', 'queued', { tone: 'waiting', children: [
    ...leaves('排隊', 4),
    node('第五項', 'queued', { tone: 'waiting', children: [node('等你回答', 'waiting')] }),
  ] }), node('深群組', 'queued', { tone: 'queued', children: [
    node('六個孫項', 'queued', { children: leaves('孫', 6) }),
    node('孫項都完成', 'queued', { tone: 'done', children: leaves('已做', 2, 'done') }),
  ] })]
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...taskBoard(), todos: tree, timeline: [] } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await hotkey(ui, 'g')
  expect((await ui.find({ key: 'todo-child:第五項' }))!.text).toMatch(/第五項$/)
  expect((await ui.find({ key: 'todo-child:等你回答' }))!.text).toMatch(/◊ 等你回答$/)
  expect((await ui.find({ key: 'todo-more-row:長群組' }))!.text).toMatch(/還有 2 項$/)
  expect(await ui.find({ key: 'todo-child:排隊3' })).toBeUndefined()
  // 孫項都完成 folds into 已完成, so 六個孫項 is the last child shown.
  expect((await ui.find({ key: 'todo-more-row:六個孫項' }))!.text).toBe('    ╰─ 還有 3 項')
  expect(await ui.find({ key: 'todo-child:孫4' })).toBeUndefined()
  expect(await ui.find({ key: 'todo-child:已做1' })).toBeUndefined()
  await personFocus($, 'todo:深群組')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('todo:more:六個孫項')
  await ui.press({ key: 'todo:more:六個孫項' })
  expect((await ui.find({ key: 'todo-child:孫6' }))!.text).toBe('    ╰─ ◦ 孫6')
  await ui.press({ key: 'todo:completed' })
  expect((await ui.find({ key: 'todo-child:已做1' }))!.text).toBe('    ├─ ✓ 已做1')
  await ui.unmount()
})

test('待辦分頁不提供 v 操作，焦點在列與底部按鈕間來回不卡住', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard() }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  await hotkey(ui, 'g')
  expect((await ui.findAll({ type: 'Button' })).some(button => button.props.hotkey === 'v')).toBe(false)
  expect(await ui.find({ key: 'action-hint' })).toBeUndefined()
  expect(await ui.find({ key: 'detail-mode' })).toBeUndefined()
  // Without the mode, ↑↓ keep walking the rows both ways.
  await personFocus($, 'task-timeline')
  await ringMove($, ui, w, -1)
  expect(w.focused.at(-1)).toBe('todo:completed')
  await personFocus($, 'legend')
  await personFocus($, 'todo:M2 在途與交接')
  expect(w.focused.at(-1)).toBe('todo:M2 在途與交接')
  await ui.unmount()
})

test('圖例在工作線與待辦都排在視窗下方不壓到列，按 l 打開後立刻可見', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard(), panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  for (const rows of [36, 40]) {
    const ui = await $.ui.mount({ ...taskPane(80, rows), surface: 'terminal' })
    for (const tab of ['t', 'g']) {
      await hotkey(ui, tab)
      if (tab === 'g') await ui.press({ key: 'task-timeline' })
      await hotkey(ui, 'l')
      // Nothing may overflow the fixed content box: rows drawn past it are what the terminal painted over the legend.
      const content = (await ui.find({ key: 'task-content' }))!
      expect((content.children ?? []).reduce((n: number, child: any) => n + rowsOfNode(child), 0)).toBeLessThanOrEqual(content.props.height)
      expect(await shownInContent(ui, 'legend-body')).toBe(true)
      expect((await ui.find({ key: 'legend-body' }))!.text).not.toContain('標記')
      await hotkey(ui, 'l')
      if (tab === 'g') await ui.press({ key: 'task-timeline' })
    }
    await ui.unmount()
  }
})

test('工作線列尾與待辦同欄：80 欄 n/m 項止於第 71 欄、時間止於第 79 欄，46 欄 n/m 與時間同在標題那一列靠右', async ($, on) => {
  const model = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'busy', symbol: '✳', label: '工作中', stars: 0, cards: [{ key: 't:item:M1', name: 'task-state M1', line: null, detail: '', star: 0, at: 5820000, rails: '', status: 'doing', state: 'busy', progress: { done: 1, total: 3 } }] },
  ] }
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...model, todos: todos() } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await hotkey(ui, 't')
    const row = (await ui.find({ key: 'task-row:busy:0' }))!.text
    expect(cardWidth(row)).toBe(cols)
    expect(row).toMatch(/ 3m$/)
    await hotkey(ui, 'g')
    const group = (await ui.find({ key: 'todo-row:task-state M1' }))!.text
    expect(cardWidth(group)).toBe(cols)
    if (cols === 80) {
      expect(cardWidth(row.slice(0, row.indexOf('項') + 1))).toBe(72)
      expect(cardWidth(group.slice(0, group.indexOf('項') + 1))).toBe(72)
    } else {
      expect(row).toMatch(/ 1\/3 {4}3m$/)
      expect(group).toMatch(/ 1\/3 {4}3m$/)
    }
    expect(await ui.find({ key: 'task-progress:busy:0' })).toBeUndefined()
    await ui.unmount()
  }
})

test('項目列與選中卡詳情都不列預設下一步、空 worktree／session 與無理由停泊，已取消接在標題後', async ($, on) => {
  const item = (name: string, status: string, detail: string, state = 'busy') => ({ key: `t:item:${name}`, name, line: null, detail, star: 0, at: null, rails: '', status, state })
  const model = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'busy', symbol: '✳', label: '工作中', stars: 0, cards: [item('預設', 'doing', '依完成條件執行'), item('自訂', 'doing', '補欄位')] },
    { key: 'idle', symbol: '◦', label: '待辦', stars: 0, cards: [item('停著', 'parked', '停泊：依完成條件執行', 'idle'), item('等設計', 'parked', '停泊：等設計稿', 'idle')] },
    { key: 'done', symbol: '✓', label: '已完成', stars: 0, cards: [item('撤掉', 'cancelled', '已取消：依完成條件執行', 'done')] },
  ] }
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: model }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    await ui.press({ key: 'name:t:item:預設' })
    const screen = (await texts(ui)).join('\n')
    expect(screen).not.toContain('依完成條件執行')
    expect(screen).not.toContain('worktree：—')
    expect(screen).not.toContain('session：未連')
    // Nothing left to add: the selected card is its title row only.
    expect(await detailLines(ui, 't:item:預設')).toEqual([])
    // An unselected row never draws its next action.
    for (const key of ['busy:1', 'idle:0', 'idle:1']) expect(await ui.find({ key: `task-detail:${key}` })).toBeUndefined()
    await ui.press({ key: 'name:t:item:自訂' })
    expect(await detailLines(ui, 't:item:自訂')).toEqual(['補欄位'])
    await ui.press({ key: 'name:t:item:等設計' })
    expect(await detailLines(ui, 't:item:等設計')).toEqual(['停泊：等設計稿'])
    await ui.press({ key: 'done-toggle' })
    expect((await ui.find({ key: 'task-row:done:0' }))!.text).toMatch(/✗ 撤掉  已取消/)
    expect(await ui.find({ key: 'task-detail:done:0' })).toBeUndefined()
    await ui.press({ key: 'done-toggle' })
    await ui.press({ key: 'name:t:item:預設' })
    await ui.unmount()
  }
})

test('標頭不列 revision，右上寫「更新 HH:MM」且「更新 」淡色', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...taskBoard(), revision: 21, problems: [] } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols), surface: 'terminal' })
    expect(await ui.find({ key: 'task-revision' })).toBeUndefined()
    expect((await texts(ui)).join('\n')).not.toContain('revision')
    const header = (await ui.find({ key: 'task-header' }))!.text
    expect(header).toMatch(/^結帳任務 +更新 \d\d:\d\d$/)
    expect(cardWidth(header)).toBe(cols)
    expect((await boldParts(ui, 'task-header')).find(node => node.text === '更新 ')!.props.color).toBe(BOARD_THEME.text3)
    await ui.unmount()
  }
})

test('46 欄浮動面板分頁固定在上、操作列固定在下，中間內容自己捲', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard(), panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 22, 'inline'), surface: 'terminal' })
  for (const tab of ['t', 'g']) {
    await hotkey(ui, tab)
    const boxes = await ui.findAll({ type: 'Box' })
    const root = boxes.find(box => (box.children ?? []).some((child: any) => keyOfNode(child) === 'task-content'))!
    expect(rowsOfNode(root)).toBeLessThanOrEqual(22)
    expect(rowOf(root, 'task-tabs')).toBe(0)
    expect(rowOf(root, 'panel-controls')).toBe(rowsOfNode(root) - 1)
  }
  await personFocus($, 'todo:fork panel v2')
  await ringReach($, ui, w, 'task-timeline')
  const root = (await ui.findAll({ type: 'Box' })).find(box => (box.children ?? []).some((child: any) => keyOfNode(child) === 'task-content'))!
  const at = rowOf(root, 'task-timeline-row')!
  expect(at).toBeGreaterThanOrEqual(3)
  expect(at).toBeLessThan(rowOf(root, 'panel-controls')!)
  await ui.unmount()
})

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

test('單卡高於視窗時 80 與 46 欄都能用 ↓、wheel 讀到尾端詳情，v 能揭露查看問題', async ($, on) => {
  const long = card('長卡', { question: '這張卡的問題很長需要好幾列才讀得完，'.repeat(24), options: ['保留', '改掉'] })
  const model = { ...taskBoard(), pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
    { key: 'waiting', symbol: '◊', label: '等你', stars: 0, cards: [{ key: long.key, name: '長卡', line: null, detail: '', star: 0, at: null }, { key: 'line:next', name: '下一張', line: null, detail: '', star: 0, at: null }] },
  ] }
  const w = world(focusOf('長卡', [], { sessions: [long], taskBoard: model, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const wheel = (by: number) => $.ui.scroll({ component: 'Pane', requestId: PANE, plugin: PLUGIN, by, pointer: true, bodyRows: 14, origin: { kind: 'person' } } as any)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...taskPane(cols, 14), surface: 'terminal' })
    await hotkey(ui, 't')
    await personFocus($, `name:${long.key}`)
    expect(await textInContent(ui, `session：${long.key}`)).toBe(false)
    for (let i = 0; i < 30 && !(await textInContent(ui, '查看問題')); i++) await ringMove($, ui, w)
    expect(w.focused.at(-1)).toBe(`name:${long.key}`)
    expect(await textInContent(ui, `session：${long.key}`)).toBe(true)
    expect(await textInContent(ui, '查看問題')).toBe(true)
    for (let i = 0; i < 30 && w.focused.at(-1) === `name:${long.key}`; i++) await ringMove($, ui, w)
    expect(w.focused.at(-1)).toBe('name:line:next')
    await ringMove($, ui, w, -1)
    expect(w.focused.at(-1)).toBe(`name:${long.key}`)
    for (let i = 0; i < 30; i++) await wheel(-1)
    expect(await textInContent(ui, `session：${long.key}`)).toBe(false)
    for (let i = 0; i < 30 && !(await textInContent(ui, `session：${long.key}`)); i++) await wheel(1)
    expect(await textInContent(ui, `session：${long.key}`)).toBe(true)
    for (let i = 0; i < 30; i++) await wheel(-1)
    await personFocus($, `name:${long.key}`)
    await hotkey(ui, 'v')
    await ringReach($, ui, w, `show:${long.key}`)
    expect(await textInContent(ui, '查看問題')).toBe(true)
    await hotkey(ui, 'v')
    await ui.unmount()
  }
})

test('工作線沒有 session 的項目不提供 v 操作，操作消失時自動回清單', async ($, on) => {
  const item = { key: 't:item:無 session', name: '無 session', line: null, detail: '補欄位', star: 0, at: null, rails: '', status: 'doing', state: 'busy' }
  const model = { ...taskBoard(), pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
    { key: 'waiting', symbol: '◊', label: '等你', stars: 0, cards: [{ key: keyOf('答'), name: '答', line: null, detail: '', star: 0, at: null }] },
    { key: 'busy', symbol: '✳', label: '工作中', stars: 0, cards: [item] },
  ] }
  const w = world(focusOf('答', [], { sessions: [card('答')], taskBoard: model }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  const vButton = async () => (await ui.findAll({ type: 'Button' })).some(button => button.props.hotkey === 'v')
  await ui.press({ key: `name:${item.key}` })
  expect(await vButton()).toBe(false)
  await ui.press({ key: `name:${keyOf('答')}` })
  expect(await vButton()).toBe(true)
  await hotkey(ui, 'v')
  expect(await ui.find({ key: 'action-hint' })).toBeDefined()
  // The session leaves on the next poll, taking its only action with it.
  w.focus = { ...w.focus, sessions: [] }
  await clock.advance(5000)
  expect(await ui.find({ key: 'action-hint' })).toBeUndefined()
  expect(await vButton()).toBe(false)
  // Back in the list, ↓ moves between cards again instead of being refused.
  await personFocus($, `name:${keyOf('答')}`)
  expect(w.focused.at(-1)).toBe(`name:${keyOf('答')}`)
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe(`name:${item.key}`)
  await ui.unmount()
})

test('時間線展開 20 筆時 ↑↓ 走到最後一筆並以選取底色標出', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: todoBoard(), panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...taskPane(cols, 20), surface: 'terminal' })
    await hotkey(ui, 'g')
    await ui.press({ key: 'task-timeline' })
    expect((await ui.find({ key: 'task-timeline-row' }))!.text).toMatch(/▾$/)
    await personFocus($, 'task-timeline')
    await ringReach($, ui, w, 'event:e21')
    expect(await shownInContent(ui, 'task-event:e21')).toBe(true)
    expect((await ui.find({ key: 'task-event:e21' }))!.props.backgroundColor).toBe(BOARD_THEME.SEL)
    await ringMove($, ui, w)
    expect(w.focused.at(-1)).toBe('event:e21')
    await ringMove($, ui, w, -1)
    expect(w.focused.at(-1)).toBe('event:e20')
    await ui.press({ key: 'task-timeline' })
    await ui.unmount()
  }
})

test('總指揮模式下超高 session 卡在中間、最後與封存雙操作時，↓ 先讀完卡再換卡或到總指揮按鈕', async ($, on) => {
  const question = '這張卡的問題很長需要好幾列才讀得完，'.repeat(12)
  const cases = [
    { name: '中間', archived: false, last: false },
    { name: '最後', archived: false, last: true },
    { name: '封存', archived: true, last: true },
  ]
  const focusFor = ({ name, archived, last }: typeof cases[number]) => {
    const long = card(`長卡${name}`, { question, archived })
    const tall = { key: long.key, name: long.tag, line: null, detail: '', star: 0, at: null }
    const other = { key: `line:${name}`, name: '另一張', line: null, detail: '', star: 0, at: null }
    const model = { ...taskBoard(), key: `/task/${name}`, pending: [], unacked: 0, notice: '', problems: [], orphanReports: [], sections: [
      { key: 'waiting', symbol: '◊', label: '等你', stars: 0, cards: last ? [other, tall] : [tall, other] },
    ] }
    return { long, other, focus: focusOf(long.tag, [], { sessions: [long], taskBoard: model, commander: commander(), panelPreferences: { dense: false, legendOpen: false, used: true } }) }
  }
  const w = world(focusFor(cases[0]!).focus)
  const clock = await start($, on, w)
  await openPane($)
  for (const each of cases) {
    const { archived, last } = each
    const { long, other, focus } = focusFor(each)
    w.focus = focus
    await clock.advance(5000)
    for (const cols of [80, 46]) {
      const ui = await $.ui.mount({ ...taskPane(cols, 14), surface: 'terminal' })
      await hotkey(ui, 't')
      await ui.press({ key: `name:${long.key}` })
      await personFocus($, `name:${long.key}`)
      const seen: string[] = []
      for (let i = 0; i < 40 && !(await textInContent(ui, archived ? '取消封存' : '查看問題')); i++) {
        await ringMove($, ui, w)
        seen.push(w.focused.at(-1)!)
      }
      expect(await textInContent(ui, `session：${long.key}`)).toBe(true)
      if (archived) expect(await textInContent(ui, '取消封存')).toBe(true)
      expect(seen.length).toBeGreaterThan(0)
      expect([...new Set(seen)]).toEqual([`name:${long.key}`])
      await ringMove($, ui, w)
      expect(w.focused.at(-1)).toBe(last ? 'density' : `name:${other.key}`)
      await ui.unmount()
    }
  }
})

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

test('46 欄短面板圖例放不下時接在內容後一起捲：l 跳到圖例首列、↓ 讀完圖例、再按 l 回到原選取列，80 欄仍固定在下', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...todoBoard(), todos: reviewTodos() }, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 12, 'inline'), surface: 'terminal' })
  await hotkey(ui, 'g')
  await personFocus($, 'todo:fork panel v2')
  await hotkey(ui, 'l')
  // Pinned under the window it would leave under 4 content rows, so it rides at the end of the content instead.
  expect(await ui.find({ key: 'legend-body' })).toBeUndefined()
  expect((await ui.find({ key: 'task-window' }))!.props.height).toBeGreaterThanOrEqual(4)
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  // ↓ from the last row keeps scrolling until the legend's last line is in view, focus staying on that row.
  await personFocus($, 'task-timeline')
  for (let i = 0; i < 20 && !(await shownInWindow(ui, 'legend:✶:row')); i++) await ringMove($, ui, w)
  expect(await shownInWindow(ui, 'legend:✶:row')).toBe(true)
  expect(w.focused.at(-1)).toBe('task-timeline')
  await hotkey(ui, 'l')
  expect(await ui.find({ key: 'legend:◊:row' })).toBeUndefined()
  expect(await shownInWindow(ui, 'task-timeline-row')).toBe(true)
  await ui.unmount()
  const wide = await $.ui.mount({ ...taskPane(80, 40), surface: 'terminal' })
  await hotkey(wide, 'l')
  expect(await shownInContent(wide, 'legend-body')).toBe(true)
  expect(await wide.find({ key: 'legend:◊:row' })).toBeUndefined()
  await wide.unmount()
})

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

test('短面板從非末列按 l 跳到圖例後，↓ 讀完圖例、↑ 回原列、再按 l 回到原選取列，選取不動', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...todoBoard(), todos: reviewTodos() }, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 12, 'inline'), surface: 'terminal' })
  await hotkey(ui, 'g')
  await personFocus($, 'todo:fork panel v2')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('todo:task-state M1')
  const selected = async () => (await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.SEL && /^todo-row:/.test(box.key ?? '')).map(box => box.key)
  await hotkey(ui, 'l')
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  for (let i = 0; i < 12 && !(await shownInWindow(ui, 'legend:✶:row')); i++) {
    await ringMove($, ui, w)
    expect(await ui.find({ key: 'legend:◊:row' }) ?? await ui.find({ key: 'legend:✶:row' })).toBeDefined()
    expect(await shownInWindow(ui, 'todo-row:task-state M1')).toBe(false)
  }
  expect(await shownInWindow(ui, 'legend:✶:row')).toBe(true)
  // The selected row is scrolled out of the window, but focus never left it.
  expect(w.focused.at(-1)).toBe('todo:task-state M1')
  await ringMove($, ui, w, -1)
  expect(await shownInWindow(ui, 'todo-row:task-state M1')).toBe(true)
  expect(await selected()).toEqual(['todo-row:task-state M1'])
  await hotkey(ui, 'l')
  await hotkey(ui, 'l')
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  await hotkey(ui, 'l')
  expect(await ui.find({ key: 'legend:◊:row' })).toBeUndefined()
  expect(await shownInWindow(ui, 'todo-row:task-state M1')).toBe(true)
  expect(await selected()).toEqual(['todo-row:task-state M1'])
  await ui.unmount()
})

test('密集詳情與有 session 的卡也不列預設下一步、空 worktree／session 與無理由停泊', async ($, on) => {
  const linked = card('會話', { question: '', summary: '' })
  const item = (key: string, name: string, detail: string, status = 'doing') => ({ key, name, line: null, detail, star: 0, at: null, rails: '', status, state: status === 'parked' ? 'idle' : 'busy' })
  const model = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [
    { key: 'busy', symbol: '✳', label: '工作中', stars: 0, cards: [item('t:item:預設', '預設', '依完成條件執行'), item(linked.key, '會話項', '依完成條件執行')] },
    { key: 'idle', symbol: '◦', label: '待辦', stars: 0, cards: [item('t:item:停著', '停著', '停泊：依完成條件執行', 'parked')] },
  ] }
  const w = world(focusOf('perm', [], { sessions: [card('perm'), linked], taskBoard: model, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  for (const cols of [80, 46]) {
    const ui = await $.ui.mount({ ...pane(cols, 40), surface: 'terminal' })
    await hotkey(ui, 't')
    await ui.press({ key: `name:${linked.key}` })
    const linkedRows = await detailLines(ui, linked.key)
    expect(linkedRows.join('\n')).not.toMatch(/依完成條件執行|worktree：—|session：未連/)
    expect(linkedRows.join('\n')).toContain(`session：${linked.key}`)
    await hotkey(ui, 'd')
    for (const key of ['t:item:預設', linked.key, 't:item:停著']) {
      await ui.press({ key: `name:${key}` })
      const box = (await ui.find({ key: `detail:${key}` }))!.text
      expect(box).not.toMatch(/依完成條件執行|worktree：—|session：未連|停泊/)
    }
    await hotkey(ui, 'd')
    await ui.unmount()
  }
})

test('讀圖例時按 d 回到清單，↓ 換到下一項', async ($, on) => {
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...todoBoard(), todos: reviewTodos() }, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 12, 'inline'), surface: 'terminal' })
  await hotkey(ui, 'g')
  await personFocus($, 'todo:fork panel v2')
  await ringMove($, ui, w)
  await hotkey(ui, 'l')
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  await hotkey(ui, 'd')
  expect(await shownInWindow(ui, 'todo-row:task-state M1')).toBe(true)
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('todo:M2 在途與交接')
  expect(await shownInWindow(ui, 'todo-row:M2 在途與交接')).toBe(true)
  await hotkey(ui, 'd')
  await ui.unmount()
})

test('讀圖例時 poll 拿掉選取列，工作線與待辦都結束閱讀並從新選取列以 ↓ 換列', async ($, on) => {
  const lines = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [] }
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...lines, todos: reviewTodos() }, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  const clock = await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 12, 'inline'), surface: 'terminal' })
  // 待辦: the selected group leaves the task on the next poll.
  await hotkey(ui, 'g')
  await personFocus($, 'todo:fork panel v2')
  await ringMove($, ui, w)
  await hotkey(ui, 'l')
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  w.focus = { ...w.focus, taskBoard: { ...w.focus.taskBoard, todos: reviewTodos().filter(group => group.id !== 'task-state M1') } }
  await clock.advance(5000)
  expect(await shownInWindow(ui, 'todo-row:fork panel v2')).toBe(true)
  // The plugin moved focus to the new selection; the kit does not log plugin focus requests, so land there as the host does.
  await personFocus($, 'todo:fork panel v2')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('todo:M2 在途與交接')
  expect(await shownInWindow(ui, 'todo-row:M2 在途與交接')).toBe(true)
  await hotkey(ui, 'l')
  // 工作線: the selected line leaves on the next poll.
  await hotkey(ui, 't')
  await personFocus($, 'name:line:waiting')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('name:line:blocked')
  await hotkey(ui, 'l')
  expect(await shownInWindow(ui, 'legend:◊⋄ 交替＝目前要回答:row')).toBe(true)
  w.focus = { ...w.focus, taskBoard: { ...w.focus.taskBoard, sections: lines.sections.filter(section => section.key !== 'blocked') } }
  await clock.advance(5000)
  expect(await shownInWindow(ui, 'task-row:waiting:0')).toBe(true)
  await personFocus($, 'name:line:waiting')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('name:line:busy')
  expect(await shownInWindow(ui, 'task-row:busy:0')).toBe(true)
  await ui.unmount()
})

test('待辦讀圖例時背景工作線選取消失，不打斷閱讀；工作線讀圖例時背景待辦選取消失亦同', async ($, on) => {
  const lines = { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [] }
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...lines, todos: reviewTodos() }, panelPreferences: { dense: false, legendOpen: false, used: true } }))
  const clock = await start($, on, w)
  await openPane($)
  // Short enough that both tabs carry the legend in their content.
  const ui = await $.ui.mount({ ...taskPane(46, 11, 'inline'), surface: 'terminal' })
  const legendShown = async () => (await ui.findAll({ type: 'Box' })).some(box => /^(legend:|commander-help:).*:row$/.test(box.key ?? ''))
  // The 工作線 selection is 卡住; reading starts on 待辦, then a poll removes that card.
  await hotkey(ui, 't')
  await personFocus($, 'name:line:waiting')
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('name:line:blocked')
  await hotkey(ui, 'g')
  await personFocus($, 'todo:fork panel v2')
  await ringMove($, ui, w)
  await hotkey(ui, 'l')
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  w.focus = { ...w.focus, taskBoard: { ...w.focus.taskBoard, sections: lines.sections.filter(section => section.key !== 'blocked') } }
  await clock.advance(5000)
  expect(await shownInWindow(ui, 'legend:◊:row')).toBe(true)
  expect(await shownInWindow(ui, 'todo-row:task-state M1')).toBe(false)
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('todo:task-state M1')
  expect(await legendShown()).toBe(true)
  expect(await shownInWindow(ui, 'todo-row:task-state M1')).toBe(false)
  await hotkey(ui, 'l')
  // The 待辦 selection is task-state M1; reading starts on 工作線, then a poll removes that group.
  await hotkey(ui, 't')
  await personFocus($, 'name:line:waiting')
  await hotkey(ui, 'l')
  expect(await legendShown()).toBe(true)
  w.focus = { ...w.focus, taskBoard: { ...w.focus.taskBoard, todos: reviewTodos().filter(group => group.id !== 'task-state M1') } }
  await clock.advance(5000)
  expect(await legendShown()).toBe(true)
  await ringMove($, ui, w)
  expect(w.focused.at(-1)).toBe('name:line:waiting')
  expect(await legendShown()).toBe(true)
  await ui.unmount()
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
    else expect(corner).toMatch(/^實作中 · claude/)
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
  const c = card('甲', { repo: 'frontend', summary: '現場結帳端埋' })
  const w = world({ ...focusOf('甲', []), sessions: [c] })
  appearanceConfig.set(w, { appearance: 'refined', motion: false })
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(80), surface: 'terminal' })
  expect(paintOf(await ui.drawn(), '現場結帳端埋')?.color).toBe('gray')
  const stage = await ui.find({ type: 'Text', text: '實作中' })
  expect(stage?.props.color).toBe('gray')
  expect(stage?.props.bold).toBeFalsy()
  await ui.unmount()
})

for (const cols of [36, 46, 70, 80]) {
  test(`refined：${cols} 欄 repo／階段／長摘要底列只佔一行`, async ($, on) => {
    const c = card('甲', { repo: 'frontend', summary: '現場結帳端埋-metrics-完整摘要' })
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
    expect(lines[0]).toContain('現場結帳端埋')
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
  await clock.advance(5_000)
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
    if (card?.props.backgroundColor === BOARD_THEME.SEL && card.props.borderStyle === undefined) return 'fork'
    if (card?.props.borderStyle !== 'double') return undefined
    return (await ui.find({ key: 'status:perm@1' })) ? 'refined' : 'classic'
  }
  expect(await look()).toBe('fork')
  for (const [config, expected] of [
    [{}, 'fork'],
    [{ theme: 'dracula' }, 'fork'],
    [{ motion: false }, 'fork'],
    [{ theme: 'gruvbox', motion: false, other: 1 }, 'fork'],
    [{ appearance: 'fork' }, 'fork'],
    [{ appearance: 'refined' }, 'refined'],
    [{ appearance: 'classic' }, 'classic'],
    [{ appearance: 'fork', theme: 'dracula' }, 'fork'],
  ] as const) {
    appearanceConfig.set(w, config)
    await openPane($)
    expect(await look()).toBe(expected)
  }
  expect(w.toasts).toEqual([])
  appearanceConfig.set(w, { appearance: '錯誤外觀' })
  await openPane($)
  await openPane($)
  expect(await look()).toBe('fork')
  expect(w.toasts).toEqual(['config.json 的 appearance 不認得：錯誤外觀，改用 fork'])
  appearanceConfig.delete(w)
  await openPane($)
  expect(await look()).toBe('fork')
  await ui.unmount()
})

test('設定檔：不是中控台的分頁不讀 config.json，設定錯了也不跳提示；成為中控台後才提示一次', async ($, on) => {
  const w = world({ active: false })
  appearanceConfig.set(w, { theme: '不存在' })
  const clock = await start($, on, w)
  await clock.advance(30_000)
  expect(w.toasts).toEqual([])
  w.focus = pending()
  await clock.advance(15_000)
  expect(w.toasts).toEqual(['config.json 的 theme 不認得：不存在，改用 neutral'])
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
    'config.json 的 appearance 不認得：錯誤外觀，改用 fork',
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
  return { ...taskBoard(), pending: [], unacked: 0, orphanReports: [], notice: '', problems: [], sections: [{ key: 'idle', symbol: '◦', label: '待辦', stars: 0, cards }], todos: nodes, timeline: [], ...extra }
}
const cardKeys = (board: any) => board.sections.flatMap((section: any) => section.cards.map((c: any) => c.key))
const cardRow = (board: any, key: string) => `task-row:idle:${cardKeys(board).indexOf(key)}`
const backgrounds = async (ui: Mounted) => (await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.SEL && /^(task-card|detail):/.test(box.key ?? '')).map(box => box.key!)
const marks = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).filter(text => text.text === '▌')

test('群組是整列 S1 底、粗體標題的色帶，項目是無底色的普通列；46／60／80 欄群組都只佔一列，n/m 在同一列', async ($, on) => {
  const board = treeBoard([5, 4])
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board }))
  await start($, on, w)
  await openPane($)
  for (const cols of [46, 60, 80]) {
    const ui = await $.ui.mount({ ...pane(cols, 40), surface: 'terminal' })
    await hotkey(ui, 't')
    await ui.press({ key: 'name:t:g1i3' })
    for (const key of cardKeys(board)) {
      const group = !/i\d+$/.test(key)
      const wrapper = (await ui.find({ key: `task-card:idle:${cardKeys(board).indexOf(key)}` }))!
      const bold = (await ui.findAll({ type: 'Text' })).some(text => text.text === (board.sections[0].cards.find((c: any) => c.key === key)).name && text.props.bold)
      if (key === 't:g1i3') continue
      expect(wrapper.props.backgroundColor).toBe(group ? BOARD_THEME.S1 : undefined)
      expect(bold).toBe(group)
      if (group) {
        const row = (await ui.find({ key: cardRow(board, key) }))!.text
        expect(cardWidth(row)).toBe(cols)
        expect(row).toMatch(cols >= 60 ? /0\/\d 項 +\d+m$/ : /0\/\d +\d+m$/)
      }
    }
    expect((await ui.findAll({ type: 'Box' })).filter(box => /^task-progress/.test(box.key ?? ''))).toEqual([])
    await ui.unmount()
  }
})

test('下一步只在選中項目下面、在它的反白裡，縮到標題欄、接著上方的線；沒選中就不畫，群組不重複列 n/m 的產生句', async ($, on) => {
  const board = treeBoard([3, 2])
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 40), surface: 'terminal' })
  await hotkey(ui, 't')
  // The first group is selected; its generated sentence says nothing the row does not.
  expect(await detailLines(ui, 't:g0')).toEqual([])
  expect((await ui.findAll({ type: 'Box' })).filter(box => /^(task-detail|detail):/.test(box.key ?? ''))).toEqual([])
  await ui.press({ key: 'name:t:g0i0' })
  expect((await ui.find({ key: 'detail:t:g0i0:0' }))!.text).toBe(' │    Sonnet 施工中，等回報')
  expect(await backgrounds(ui)).toEqual(['task-card:idle:1', 'detail:t:g0i0:0'])
  expect((await ui.find({ key: 'detail:t:g0i0:0' }))!.props.width).toBe(46)
  await ui.press({ key: 'name:t:g0i1' })
  expect((await ui.findAll({ type: 'Box' })).filter(box => /^(task-detail|detail):/.test(box.key ?? ''))).toEqual([])
  expect(await backgrounds(ui)).toEqual(['task-card:idle:2'])
  await ui.unmount()
})

test('只有一個區塊反白：選群組只反白它自己，選項目是它加它的下一步列；▌ 只在選中那列的第 0 欄', async ($, on) => {
  const board = treeBoard([3, 2])
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 40), surface: 'terminal' })
  await hotkey(ui, 't')
  for (const tab of ['t', 'g']) {
    await hotkey(ui, tab)
    const key = tab === 't' ? 'name:t:g1' : 'todo:群組1'
    await ui.press({ key })
    const selected = (await ui.findAll({ type: 'Box' })).filter(box => box.props.backgroundColor === BOARD_THEME.SEL && /^(task-card|todo-row):/.test(box.key ?? ''))
    expect(selected.map(box => box.key)).toEqual([tab === 't' ? 'task-card:idle:4' : 'todo-row:群組1'])
    const bars = await marks(ui)
    expect(bars.length).toBe(1)
    expect(bars[0]!.props.color).toBe(BOARD_THEME.self)
    expect(((await ui.findAll({ type: 'Box' })).find(box => (box.key ?? '') === (tab === 't' ? 'task-row:idle:4' : 'todo-row:群組1')))!.text.startsWith('▌')).toBe(true)
  }
  await ui.unmount()
})

// The window rows (blank ones included) and the two counts as drawn: cards the window shows, those above and below.
async function windowFacts(ui: Mounted, board: any) {
  const keys = cardKeys(board)
  const drawn = (await ui.findAll({ type: 'Box' })).map(box => box.key ?? '').filter(key => /^task-card:idle:\d+$/.test(key)).map(key => Number(key.split(':')[2]))
  const top = (await ui.find({ key: 'tab-rule' }))!.text
  const bottom = (await ui.find({ key: 'panel-controls' }))!.text
  return { height: (await ui.find({ key: 'task-window' }))!.props.height, drawn, above: drawn.length ? Math.min(...drawn) : 0, below: drawn.length ? keys.length - Math.max(...drawn) - 1 : keys.length, top, bottom }
}

test('視窗高度固定、上下各有一條線，↑ N 項／↓ N 項等於窗外的群組與項目數，選取塊與下一個可選列一直在窗內', async ($, on) => {
  const board = treeBoard([5, 5, 5, 5])
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 14, 'inline'), surface: 'terminal' })
  await hotkey(ui, 't')
  await personFocus($, `name:${cardKeys(board)[0]}`)
  const first = await windowFacts(ui, board)
  expect(first.height).toBe(11)
  expect(first.top).not.toMatch(/↑/)
  expect(first.bottom).toMatch(new RegExp(`^密集圖例 ─+ ↓ ${first.below} 項$`))
  expect(await ui.find({ key: 'task-header' })).toBeDefined()
  const keys = cardKeys(board)
  for (let step = 1; step < keys.length; step++) {
    await ringMove($, ui, w)
    const facts = await windowFacts(ui, board)
    const at = keys.indexOf(w.focused.at(-1)!.replace(/^name:/, ''))
    expect(facts.height).toBe(11)
    expect(facts.drawn).toContain(at)
    // The selected item's details come with it; the next selectable row is in view unless this is the last.
    if (keys[at]!.endsWith('i0')) expect(await detailLines(ui, keys[at]!)).toEqual(['Sonnet 施工中，等回報'])
    if (at < keys.length - 1) expect(facts.drawn).toContain(at + 1)
    if (facts.above) expect(facts.top).toMatch(new RegExp(`─ ↑ ${facts.above} 項$`))
    // No card above but the heading scrolled off: a bare arrow, never a count.
    else expect(facts.top).not.toMatch(/↑ \d/)
    if (facts.below) expect(facts.bottom).toMatch(new RegExp(`─ ↓ ${facts.below} 項$`))
    else expect(facts.bottom).not.toMatch(/↓ \d/)
  }
  // Selecting the first row again puts the heading back in view.
  await personFocus($, `name:${keys[0]}`)
  const back = await windowFacts(ui, board)
  expect(back.above).toBe(0)
  expect(await ui.find({ key: 'task-header' })).toBeDefined()
  expect(back.height).toBe(11)
  await ui.unmount()
})

test('圖例預設收合：本視窗列緊接底線沒有空列，按 l 只多出符號行與 Pin／Ping 兩行，沒有標記行也沒有三行說明', async ($, on) => {
  const board = treeBoard([2])
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board, commander: commander() }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...pane(46, 30), surface: 'terminal' })
  await hotkey(ui, 't')
  expect(await ui.find({ key: 'legend-body' })).toBeUndefined()
  expect(await ui.find({ key: 'task-gap' })).toBeUndefined()
  const screen = () => ui.findAll({ type: 'Text' }).then(all => all.map(text => text.text).join('\n'))
  expect(await screen()).not.toMatch(/Pin 保溫[＝：]持續|Ping[＝：]只送|本視窗的操作/)
  const root = (await ui.findAll({ type: 'Box' })).find(box => (box.children ?? []).some((child: any) => keyOfNode(child) === 'task-content'))!
  const order = (root.children as any[]).map(keyOfNode)
  expect(order).toEqual(['task-content', 'commander-strip'])
  const content = (await ui.find({ key: 'task-content' }))!
  expect((content.children as any[]).map(keyOfNode)).toEqual(['task-tabs', 'task-window', 'panel-controls'])
  await hotkey(ui, 'l')
  const legend = (await ui.find({ key: 'legend-body' }))!
  const lines = (legend.children as any[]).map((line: any) => line.children[0] as string)
  expect(lines.filter(line => /^Pin|^Ping/.test(line))).toEqual(['Pin 保溫：持續保溫，不保證擋住自動交棒', 'Ping：只送一次，快取到期時間往後延'])
  expect(lines.some(line => line.includes('標記') || line.includes('本視窗的操作'))).toBe(false)
  expect((content.children as any[]).length).toBe(3)
  await ui.unmount()
})

for (const [cols, withCommander, fixed] of [[46, true, 5], [80, true, 4], [46, false, 3]] as const) {
  test(`視窗外的固定列：${cols} 欄${withCommander ? '有' : '沒有'}總指揮是 ${fixed} 列，v 模式再加 1`, async ($, on) => {
    const board = treeBoard([6, 6])
    const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board, ...(withCommander ? { commander: commander() } : {}) }))
    await start($, on, w)
    await openPane($)
    const rows = 20
    const ui = await $.ui.mount({ ...pane(cols, rows), surface: 'terminal' })
    await hotkey(ui, 't')
    expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(rows - fixed)
    await personFocus($, `name:${cardKeys(board)[0]}`)
    await ui.unmount()
  })
}

test('bodyRows 7 且有總指揮：本視窗收成只剩三顆按鈕的一列、窗內 3 列，結果改用通知；bodyRows 8 還是完整兩列', async ($, on) => {
  const board = treeBoard([6, 6])
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: board, commander: commander() }))
  await start($, on, w)
  await openPane($)
  const short = await $.ui.mount({ ...pane(46, 7), surface: 'terminal' })
  await hotkey(short, 't')
  expect((await short.find({ key: 'task-window' }))!.props.height).toBe(3)
  expect((await short.find({ key: 'commander-strip' }))!.props.height).toBe(1)
  expect(await short.find({ key: 'commander-left' })).toBeUndefined()
  expect((await short.find({ key: 'commander-buttons' }))!.props.width).toBe(31)
  expect((await short.find({ key: 'commander:ping' }))!.props.label).toBe('Ping')
  await short.press({ key: 'commander:ping' })
  expect(w.toasts.some(text => text.includes('已送出 Ping'))).toBe(true)
  await short.unmount()
  const roomy = await $.ui.mount({ ...pane(46, 8), surface: 'terminal' })
  await hotkey(roomy, 't')
  expect((await roomy.find({ key: 'task-window' }))!.props.height).toBe(3)
  expect((await roomy.find({ key: 'commander-strip' }))!.props.height).toBe(2)
  expect(await roomy.find({ key: 'commander-left' })).toBeDefined()
  await roomy.unmount()
})

test('待辦：和工作線同一副骨架（第 0 欄 ▌、群組貼邊、項目 ├─／╰─），選群組時群組列和它的子項盡量在窗內，已取消的子項要展開已完成才出現', async ($, on) => {
  const board = treeBoard([4, 3, 4])
  board.todos = board.todos.map((group: any, g: number) => g === 1 ? { ...group, children: [...group.children, node('已取消的提醒', 'cancelled', { tone: 'done' })] } : group)
  const w = world(focusOf('perm', [], { sessions: [card('perm')], taskBoard: { ...board, todos: board.todos.concat(node('舊群組', 'done', { tone: 'done', children: [node('舊項', 'done')] })) } }))
  await start($, on, w)
  await openPane($)
  const ui = await $.ui.mount({ ...taskPane(46, 12, 'inline'), surface: 'terminal' })
  await hotkey(ui, 'g')
  expect((await ui.find({ key: 'todo-row:群組0' }))!.text).toMatch(/^▌◦ 群組0 ▾ +0\/4 +3m$/)
  expect((await ui.find({ key: 'todo-child:項目0-0' }))!.text).toBe(' ├─ ◦ 項目0-0')
  expect((await ui.find({ key: 'todo-child:項目0-3' }))!.text).toBe(' ╰─ ◦ 項目0-3')
  expect((await ui.find({ key: 'todo-row:群組0' }))!.props.backgroundColor).toBe(BOARD_THEME.SEL)
  expect((await ui.find({ key: 'todo-child:項目0-0' }))!.props.backgroundColor).toBeUndefined()
  expect(await ui.find({ key: 'todo-gap:群組1' })).toBeUndefined()
  const height = (await ui.find({ key: 'task-window' }))!.props.height
  await personFocus($, 'todo:群組1')
  expect(await shownInWindow(ui, 'todo-row:群組1')).toBe(true)
  expect(await shownInWindow(ui, 'todo-child:項目1-0')).toBe(true)
  expect(await shownInWindow(ui, 'todo-child:項目1-1')).toBe(true)
  expect((await ui.find({ key: 'task-window' }))!.props.height).toBe(height)
  expect(await ui.find({ key: 'todo-child:已取消的提醒' })).toBeUndefined()
  await ui.press({ key: 'todo:completed' })
  await personFocus($, 'todo:群組1')
  const cancelled = await ui.find({ key: 'todo-child:已取消的提醒' })
  expect(cancelled!.text).toBe(' ╰─ ✗ 已取消的提醒  已取消')
  expect((await boldParts(ui, 'todo-child:已取消的提醒')).find(part => part.text === '已取消的提醒')!.props.color).toBe(BOARD_THEME.text3)
  await ui.unmount()
})

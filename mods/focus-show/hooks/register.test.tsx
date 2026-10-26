import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const ELSEWHERE = 'focus-show is not the plugin under test'

const REPORT = '### 💬 PROJ-6668 等你回應\n\n> 你要 A、A＋另開後端票做 B，還是其他做法？\n\n- a. 這張票只在卡片上顯示「缺多少」（建議）\n- b. 卡片直接顯示狀態標籤'

async function start($: any, on: On, files: Record<string, string>, env: Record<string, string>, registered: any[] = []) {
  mock.env(on, env)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('command.register', async (_$, e) => {
    registered.push(e)
    return { value: { command: e.name } }
  })
  on('fs.read', async (_$, e) => {
    if (!(e.path in files)) throw new Error('ENOENT')
    return { value: files[e.path] }
  })
  on('command.run', async () => ({ text: ELSEWHERE }))
  on('ui.render', async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  // `claude plugin test` from the worktree-console root also finds this file; there /focus-show reaches the bottom and the test stands down.
  return (await $.command.run({ command: 'focus-show', args: 'x' })).text !== ELSEWHERE
}

test('/focus-show <代號> prints the report the focus band saved, as markdown in the command output', async ($, on) => {
  if (!(await start($, on, { '/tmp/wtc/show/PROJ-6668.md': REPORT, '/tmp/wtc/show/upgrade%232.md': '### ⏸ upgrade#2 回覆完畢' }, { WORKTREE_CONSOLE_HOME: '/tmp/wtc' }))) return
  expect((await $.command.run({ command: 'focus-show', args: 'PROJ-6668' })).text).toBe(REPORT)
  expect((await $.command.run({ command: 'focus-show', args: 'upgrade#2' })).text).toBe('### ⏸ upgrade#2 回覆完畢')
  expect((await $.command.run({ command: 'focus-show', args: 'nope' })).text).toBe('[nope] 沒有可印的題目')
  for (const surface of ['terminal', 'desktop'] as const) {
    const row = await $.ui.mount({ plugin: 'focus-show', surface, component: 'CommandOutput', props: { command: 'focus-show', args: 'PROJ-6668', text: REPORT, isErrored: false } })
    expect((await row.find({ type: 'Markdown' }))?.props.text).toBe(REPORT)
    expect((await row.findAll({ type: 'Text' })).map(x => x.text)).toContain('中控台印出 · PROJ-6668')
    await row.unmount()
  }
})

test('without RELAY_ROOST_HOME or WORKTREE_CONSOLE_HOME it reads ~/.config/relay-roost', async ($, on) => {
  if (!(await start($, on, { '/Users/me/.config/relay-roost/show/focusui.md': '### 💬 focusui 等你回應', '/Users/me/.config/worktree-console/show/focusui.md': '舊位置' }, { HOME: '/Users/me' }))) return
  expect((await $.command.run({ command: 'focus-show', args: 'focusui' })).text).toBe('### 💬 focusui 等你回應')
  expect((await $.command.run({ command: 'focus-show', args: '' })).text).toBe('用法：/focus-show <票號>')
})

test('RELAY_ROOST_HOME wins over WORKTREE_CONSOLE_HOME', async ($, on) => {
  if (!(await start($, on, { '/tmp/rr/show/focusui.md': '新', '/tmp/wtc/show/focusui.md': '舊' }, { RELAY_ROOST_HOME: '/tmp/rr', WORKTREE_CONSOLE_HOME: '/tmp/wtc' }))) return
  expect((await $.command.run({ command: 'focus-show', args: 'focusui' })).text).toBe('新')
})

test('/focus-show 多帶的參數被忽略', async ($, on) => {
  const files = { '/tmp/wtc/show/PROJ-6668.md': REPORT, '/tmp/wtc/focus.json': JSON.stringify({ current: null }) }
  if (!(await start($, on, files, { WORKTREE_CONSOLE_HOME: '/tmp/wtc' }))) return
  expect((await $.command.run({ command: 'focus-show', args: 'PROJ-6668 lat5nl' })).text).toBe(REPORT)
  expect((await $.command.run({ command: 'focus-show', args: '  PROJ-6668   a b ' })).text).toBe(REPORT)
})

test('the command list says the console prints it and asks for a 票號, without 自動', async ($, on) => {
  const registered: any[] = []
  if (!(await start($, on, {}, { WORKTREE_CONSOLE_HOME: '/tmp/wtc' }, registered))) return
  expect(registered).toHaveLength(1)
  expect(registered[0]).toMatchObject({ name: 'focus-show', description: '中控台印出某題完整回報，不必手打', argumentHint: '<票號>' })
  expect(JSON.stringify(registered)).not.toContain('自動')
})

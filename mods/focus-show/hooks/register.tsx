import type { EngineInterface, Register } from 'claude-code'

async function home($: EngineInterface) {
  // A copy of the main plugin's state-dirs.mjs dataHome: this plugin is installed on its own and cannot import from it.
  return (await $.env.get('RELAY_ROOST_HOME')) || (await $.env.get('WORKTREE_CONSOLE_HOME')) || `${await $.env.get('HOME')}/.config/relay-roost`
}

// `/focus-show <票號>`: the worktree-console focus band saves a question's report under the console home, and this prints it as markdown.
// Extra arguments are ignored. The header above the report is drawn by the render hook, so the printed text stays the saved report.
// It is its own plugin because a mod's `$.command.run` never reaches that same mod's `command.run` hook.
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'focus-show', description: '中控台印出某題完整回報，不必手打', argumentHint: '<票號>' })
    return next(e)
  })

  on('command.run', { command: 'focus-show' }, async ($, e) => {
    const [tag] = e.args.trim().split(/\s+/)
    if (!tag) return { text: '用法：/focus-show <票號>' }
    try {
      return { text: await $.fs.read(`${await home($)}/show/${encodeURIComponent(tag)}.md`) }
    } catch {
      return { text: `[${tag}] 沒有可印的題目` }
    }
  })

  on('ui.render', { component: 'CommandOutput', props: { command: 'focus-show' } }, async ($, e) => {
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const tag = typeof e.props.args === 'string' ? e.props.args.trim().split(/\s+/)[0] : ''
    if (!tag) return <Markdown text={e.props.text} />
    return (
      <Box flexDirection="column">
        <Text dimColor>中控台印出 · {tag}</Text>
        <Markdown text={e.props.text} />
      </Box>
    )
  })
}

import "./fixtures/isolate-env.mjs";
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const hooks = new URL('../hooks/', import.meta.url)

test('hooks 的 hex 色碼只放在 board-theme.ts', () => {
  for (const name of fs.readdirSync(hooks)) {
    if (name === 'board-theme.ts' || !/\.[cm]?[jt]sx?$/.test(name)) continue
    assert.doesNotMatch(fs.readFileSync(new URL(name, hooks), 'utf8'), /#[0-9a-f]{3,8}\b/i, `${name} 的色碼應使用 tokens`)
  }
})

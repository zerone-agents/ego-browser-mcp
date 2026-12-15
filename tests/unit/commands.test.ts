import { expect, it } from 'vitest'
import { canUseCommand } from '../../src/core/permissions/commands.js'

it.each(['bilibili.search', 'bilibili.video', 'bilibili.ranking'])(
  'checks the current grant for %s on every call',
  (command) => {
    const grants = new Set([command])
    expect(canUseCommand(command, grants)).toBe(true)
    grants.clear()
    expect(canUseCommand(command, grants)).toBe(false)
  },
)

it('rejects a granted command outside the allowlist', () => {
  expect(canUseCommand('bilibili.other', new Set(['bilibili.other']))).toBe(false)
})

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

it('isolates legacy grants from newly supported commands', async () => {
  const { configuredGrants } = await import('../../src/core/permissions/commands.js')
  expect(configuredGrants({})).toEqual(new Set())
  const legacy = 'bilibili.search, bilibili.video,bilibili.ranking, bilibili.history, reddit.saved'
  expect(configuredGrants({ EGO_GRANTS: legacy })).toEqual(
    new Set(['bilibili.search', 'bilibili.video', 'bilibili.ranking']))
  const grants = configuredGrants({ EGO_GRANTS: legacy, EGO_ADAPTER_GRANTS: ' reddit.saved, reddit.reply, * ' })
  expect(canUseCommand('reddit.saved', grants)).toBe(true)
  expect(canUseCommand('bilibili.history', grants)).toBe(false)
  expect(canUseCommand('reddit.reply', grants)).toBe(false)
})

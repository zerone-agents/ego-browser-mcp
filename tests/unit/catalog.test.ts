import { expect, it } from 'vitest'
import { capabilityProbe } from '../../src/backend/capabilities.js'
import { catalog, discover, excluded } from '../../src/adapters/catalog.js'

it('discovers a new site using only the upstream metadata and browser capabilities', () => {
  const probe = capabilityProbe('/adapters', path => {
    expect(path).toBe('/adapters/example/list.js')
    return "export default { run: ({tab}) => tab.fetchJson('https://example.com/new', { method: 'GET' }) }"
  })
  const list = { access: 'read', domain: 'example.com', description: 'List items',
    args: [{ name: 'recent', type: 'boolean', default: false }, { name: 'offset', type: 'int', min: 0, max: 2 }] }
  const { tools } = discover({ example: { list, write: { ...list, access: 'write' } } }, probe)
  expect([...tools.keys()]).toEqual(['example.list'])
  const schema = tools.get('example.list')?.schema
  expect(schema?.parse({ offset: 0 })).toEqual({ recent: false, offset: 0 })
  expect(schema?.safeParse({ offset: 3 }).success).toBe(false)
  for (const changes of [{ access: 'write' }, { domain: 'a/b' }, { args: [{ name: 'js', type: 'code' }] }]) {
    expect(discover({ example: { list: { ...list, ...changes } } }, probe).tools.size).toBe(0)
  }
  expect(discover({ '../bad': { list }, example: { '../list': list } }, probe).tools.size).toBe(0)
})

it('tracks requirements in imported helpers without assuming all exports are used', () => {
  expect([...excluded]).toEqual([])
  expect(catalog.size).toBe(109)
  expect(catalog.has('discord.channels')).toBe(true)
  expect(catalog.has('linkedin.company')).toBe(true)
  expect(catalog.has('reddit.read')).toBe(true)
  expect(catalog.has('reddit.subreddit-info')).toBe(true)
  expect(catalog.has('bilibili.popular')).toBe(true)
  expect(catalog.get('twitter.trending')?.scripts.size).toBe(1)
  expect(catalog.has('reddit.reply')).toBe(false)
})

it.each([
  "tab.fetchJson('/x', {method: 'DELETE'})", "tab.evaluate(args.script)", "tab.evaluate('document.cookie')",
  "tab['click']()", 'tab.network.stop()', 'tab.cookie(args.name)', 'tab.act({action:"click"})',
])('rejects unsupported capabilities in an imported helper: %s', expression => {
  const probe = capabilityProbe('/adapters', file => file.endsWith('_shared.js')
    ? 'export function load(tab, args) { return ' + expression + ' }'
    : "import {load} from './_shared.js'; export default {run: ({tab, args}) => load(tab, args)}")
  expect(probe('newsite', 'list').unsupported.size).toBeGreaterThan(0)
})

it('fails closed on missing files and malformed modules', () => {
  const probe = capabilityProbe('/adapters', () => 'syntax error {')
  expect(probe('example', 'list').unsupported.has('unresolved adapter')).toBe(true)
})

it('resolves every candidate against its actual read-only descriptor and rejects writes', async () => {
  const { adapters } = await import('../../src/backend/upstream.js')
  for (const { site, command, domain, local } of catalog.values()) {
    if (site === 'watcha') {
      expect(domain).toBe('watcha.cn')
      expect(local).toBeTypeOf('function')
      continue
    }
    expect(local).toBeUndefined()
    const resolved = await adapters.resolve(site, command, domain)
    expect(resolved.run).toBeTypeOf('function')
    expect(resolved.access).toBe('read')
  }
  for (const [site, commands] of Object.entries(adapters.sites)) {
    for (const name of Object.keys(commands)) {
      if (!catalog.has(site + '.' + name)) {
        await expect(adapters.resolve(site, name, site + '.com')).rejects.toThrow('permission_denied')
      }
    }
  }
  await expect(adapters.resolve('reddit', 'search', 'other.org')).rejects.toThrow('permission_denied')
})

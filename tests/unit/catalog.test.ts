import { expect, it } from 'vitest'
import { discover } from '../../src/adapters/catalog.js'

it('discovers an arbitrary site from metadata only within the reviewed capabilities', () => {
  const profiles = { example: {
    domain: 'example.com', origin: 'https://example.com', api: 'https://api.example.com',
    routes: { list: /^\/list$/ },
  } }
  const list = { access: 'read', domain: 'example.com', description: 'List items',
    args: [{ name: 'recent', type: 'boolean', default: false }] }
  const tools = discover({ example: { list, unsupported: list } }, profiles)
  expect([...tools.keys()]).toEqual(['example.list'])
  expect(tools.get('example.list')?.schema.parse({})).toEqual({ recent: false })
  for (const changes of [{ access: 'write' }, { domain: 'other' }, { args: [{ name: 'js', type: 'code' }] }]) {
    expect(discover({ example: { list: { ...list, ...changes } } }, profiles).size).toBe(0)
  }
  expect(discover({}, profiles).size).toBe(0)
})

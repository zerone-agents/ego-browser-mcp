import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import { createServer } from '../../src/mcp/server.js'
import type { Query } from '../../src/adapters/types.js'
import { Failure } from '../../src/core/cancellation/deadline.js'
import { compare } from '../../examples/compare.js'

const a = 'BV1Jgf6YvE8e'
const b = 'BV1rpWjevEip'
const search = 'bilibili.search'
const video = 'bilibili.video'
const query = { query: 'Python 入门' }

async function setup(read: Query, grants = new Set([search, video])) {
  const open = vi.fn(async () => read)
  const client = new Client({ name: 'test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await createServer(() => grants, open, 5000).connect(left)
  await client.connect(right)
  const call = async (name: string, args: object) =>
    (await client.callTool({ name, arguments: { ...args } })).structuredContent
  return { client, call, open, grants }
}

it('filters unsupported and write commands, checks grants again before dispatch', async () => {
  const { client, call, open, grants } = await setup(async () => [], new Set([search, 'reddit.reply', 'example.unknown']))
  const tools = (await client.listTools()).tools
  expect(tools).toMatchObject([{ name: search, inputSchema: { required: ['query'], additionalProperties: false } }])
  for (const name of ['click','eval','register','bilibili.follow','__proto__','reddit.reply','example.unknown']) {
    expect(await call(name, {})).toMatchObject({ code: 'unknown_tool' })
  }
  for (const args of [{}, { query: '  ' }, { ...query, compare: true }, { ...query, type: 'unknown' }, { ...query, script: 'alert()' }]) {
    expect(await call(search, args)).toMatchObject({ code: 'invalid_arguments' })
  }
  grants.clear()
  expect((await client.listTools()).tools).toEqual([])
  expect(await call(search, query)).toMatchObject({ code: 'permission_denied' })
  expect(open).not.toHaveBeenCalled()
})

it('passes upstream args and fields through without implicit detail queries', async () => {
  const read = vi.fn<Query>().mockResolvedValue([{ name: 'Sample', url: 'https://space.bilibili.com/1' }])
  const { call } = await setup(read, new Set([search]))
  expect(await call(search, { ...query, type: 'user', page: 2 })).toMatchObject({
    status: 'ok', path: [search], data: [{ name: 'Sample' }], sources: ['https://space.bilibili.com/1'],
  })
  expect(read).toHaveBeenCalledExactlyOnceWith(search, { ...query, type: 'user', page: 2, limit: 20 })
})

it.each([1, 3])('the client compares up to two distinct valid videos among %i', async count => {
  const ids = [a,b,'BV1234567890'].slice(0,count)
  const read = vi.fn<Query>(async (name, args) => name === search
    ? [{}, { bvid: a }, ...ids.map(bvid => ({ bvid }))]
    : [{ bvid: args.bvid, author: 'Alice', duration_s: 100, parts: 2, url: 'https://www.bilibili.com/video/' + args.bvid }])
  const { client } = await setup(read)
  const result = await compare(client, query.query)
  expect(result.videos.map(row => row.bvid)).toEqual(ids.slice(0,2))
  expect(result.gap).toBe(count === 1 ? '不足两条有效视频' : null)
  expect(read.mock.calls.map(([,args]) => args.bvid)).toEqual([undefined, ...ids.slice(0,2)])
})

it('preserves upstream pagination, objects, scalars, empty results and intervention', async () => {
  const name = 'reddit.search'
  const read = vi.fn<Query>()
    .mockResolvedValueOnce({ rows: [{ title: 'Hello', permalink: 'https://www.reddit.com/r/test/comments/a/' }], nextCursor: 't3_a' })
    .mockResolvedValueOnce({ key: 'value' })
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Failure('verification'))
  const { call, client } = await setup(read, new Set([name]))
  expect((await client.listTools()).tools).toMatchObject([{
    name, description: 'Search Reddit posts (optionally within a subreddit).',
    inputSchema: { required: ['query'], additionalProperties: false, properties: {
      sort: { default: 'relevance' }, limit: { type: 'integer', default: 25 },
    } },
  }])
  expect(await call(name, { ...query, sort: 'bad' })).toMatchObject({ code: 'invalid_arguments' })
  expect(await call(name, query)).toMatchObject({ status: 'ok', path: [name], nextCursor: 't3_a',
    sources: ['https://www.reddit.com/r/test/comments/a/'], data: [{ title: 'Hello' }] })
  expect(await call(name, query)).toMatchObject({ data: [{ key: 'value' }] })
  expect(await call(name, query)).toMatchObject({ data: [0] })
  expect(await call(name, query)).toMatchObject({ code: 'no_results' })
  expect(await call(name, query)).toMatchObject({ status: 'handoff', action: expect.any(String) })
})

it('allows omitted arguments and reports failed cleanup without dropping the result', async () => {
  const name = 'reddit.whoami'
  const client = new Client({ name: 'test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await createServer(() => new Set([name]), async task => {
    task.own('test', async () => { throw new Error('private') })
    return async () => ({ username: 'sample' })
  }, 5000).connect(left)
  await client.connect(right)
  expect((await client.callTool({ name })).structuredContent).toMatchObject({
    code: 'cleanup_failed', residual: ['test'], data: [{ username: 'sample' }],
  })
})

it('rejects nonpositive parts before opening a browser and declares the bound', async () => {
  const { client, open, call } = await setup(async () => [])
  for (const page of [0, -1, 1.5]) {
    expect(await call(video, { bvid: a, page })).toMatchObject({ code: 'invalid_arguments' })
  }
  expect(open).not.toHaveBeenCalled()
  const tool = (await client.listTools()).tools.find(tool => tool.name === video)
  expect(tool?.inputSchema.properties?.page).toMatchObject({ minimum: 1 })
})

const first = { bvid: a, author: 'Alice', duration_s: 100, parts: 1, url: 'https://www.bilibili.com/video/' + a }

it('returns a gap for empty search', async () => {
  const { client } = await setup(async () => [])
  expect(await compare(client, 'test')).toMatchObject({ videos: [], gap: expect.stringContaining('不足') })
})

it('reports missing fields for two incomplete videos', async () => {
  const { client } = await setup(async (name, args) => name === search ? [{ bvid: a }, { bvid: b }]
    : [{ ...first, bvid: args.bvid, author: null, duration_s: null, parts: null }])
  const report = await compare(client, 'test')
  expect(report.videos).toHaveLength(2)
  for (const label of [a, b, '作者', '时长', '分集']) expect(report.gap).toContain(label)
})

it.each([false, true])('preserves the first video if the second is absent, replacement=%s', async replace => {
  const c = 'BV1234567890'
  const { client } = await setup(async (name, args) => {
    if (name === search) return (replace ? [a,b,c] : [a,b]).map(bvid => ({ bvid }))
    if (args.bvid === b) return []
    return [{ ...first, bvid: args.bvid }]
  })
  const report = await compare(client, 'test')
  expect(report.videos.map(row => row.bvid)).toEqual(replace ? [a,c] : [a])
  expect(report.gap).toContain(b)
})

it('does not continue past a challenge', async () => {
  const read = vi.fn<Query>().mockResolvedValueOnce([{ bvid: a },{ bvid: b },{ bvid: 'BV1234567890' }])
    .mockResolvedValueOnce([first]).mockRejectedValueOnce(new Failure('verification'))
  const { client } = await setup(read)
  await expect(compare(client, 'test')).rejects.toMatchObject({ code: 'verification', action: expect.any(String) })
  expect(read).toHaveBeenCalledTimes(3)
})

it('can list every read command together, then immediately revoke all grants', async () => {
  const { readManifest } = await import('../../src/backend/upstream.js')
  const entries = Object.entries(await readManifest()).flatMap(([site, commands]) =>
    Object.entries(commands).map(([name, meta]) => ({
      name: site + '.' + name, read: !!meta && typeof meta === 'object' && 'access' in meta && meta.access === 'read',
    })))
  expect(entries).toHaveLength(149)
  const expected = entries.filter(item => item.read).map(item => item.name)
  expect(expected).toHaveLength(103)
  const { client, grants, open, call } = await setup(async name => [{ name }], new Set(entries.map(item => item.name)))
  const { tools } = await client.listTools()
  expect(tools.map(tool => tool.name)).toEqual(expected)
  expect(tools.every(tool => tool.annotations?.readOnlyHint)).toBe(true)
  for (const { name, inputSchema } of tools) {
    const args = Object.fromEntries((inputSchema.required ?? []).map(key => [key, 'sample']))
    expect(await call(name, args), name).toMatchObject({ status: 'ok', data: [{ name }] })
  }
  expect(open).toHaveBeenCalledTimes(103)
  open.mockClear()
  grants.clear()
  expect((await client.listTools()).tools).toEqual([])
  expect(await call('gmail.labels', {})).toMatchObject({ code: 'permission_denied' })
  expect(open).not.toHaveBeenCalled()
  await client.close()
})

it('does not advertise or accept a cursor that requires the previous task page', async () => {
  const name = 'twitter.search'
  const { client, call, open } = await setup(async () => ({ rows: [{ title: 'one' }], nextCursor: 'page-only' }), new Set([name]))
  const [tool] = (await client.listTools()).tools
  const first = await call(name, query)
  const second = await call(name, { ...query, cursor: 'page-only' })
  expect(first).toMatchObject({ status: 'ok', data: [{ title: 'one' }], gaps: ['page_bound_cursor'] })
  expect(first).not.toHaveProperty('nextCursor')
  expect(tool?.inputSchema.properties).not.toHaveProperty('cursor')
  expect(tool?.description).not.toContain('nextCursor')
  expect(second).toMatchObject({ status: 'error', code: 'invalid_arguments' })
  expect(open).toHaveBeenCalledOnce()
  await client.close()
})

it('requires explicit server context before opening an isolated task', async () => {
  const name = 'discord.channels'
  const { client, call, open } = await setup(async () => [{ id: '1' }], new Set([name]))
  for (const args of [{}, { guild: '' }, { guild: '  ' }]) {
    expect(await call(name, args)).toMatchObject({ code: 'invalid_arguments' })
  }
  expect(open).not.toHaveBeenCalled()
  expect((await client.listTools()).tools[0]?.inputSchema.required).toContain('guild')
  for (const guild of ['@me', 'sample']) expect(await call(name, { guild })).toMatchObject({ status: 'ok' })
  await client.close()
})

it('names the space from adapter metadata without including the search query', async () => {
  const { call, open, client } = await setup(async () => [])
  await call(search, { query: 'private query' })
  expect(open).toHaveBeenCalledWith(expect.anything(), 'Bilibili Search')
  await client.close()
})

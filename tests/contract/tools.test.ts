import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import { createServer } from '../../src/mcp/server.js'
import type { Query } from '../../src/adapters/bilibili.js'
import { Failure } from '../../src/core/cancellation/deadline.js'

const a = 'BV1Jgf6YvE8e'
const b = 'BV1rpWjevEip'
const search = 'bilibili.search'
const video = 'bilibili.video'
const ranking = 'bilibili.ranking'
const query = { query: 'Python 入门' }
const detail = { author: 'Alice', duration_s: 100, parts: 2, title: 'Python' }

async function setup(read: Query, grants = new Set([search, video, ranking])) {
  const open = vi.fn(async () => read)
  const client = new Client({ name: 'test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await createServer(() => grants, open, 5000).connect(left)
  await client.connect(right)
  const call = async (name: string, args: object) =>
    (await client.callTool({ name, arguments: { ...args } })).structuredContent
  return { client, call, open, grants }
}

it('filters discovery, rechecks grants, and rejects invalid inputs before allocation', async () => {
  const { client, call, open, grants } = await setup(async () => [], new Set([search, 'click']))
  const tools = (await client.listTools()).tools
  expect(tools).toMatchObject([{ name: search, inputSchema: { required: ['query'], additionalProperties: false } }])
  expect(await call(search, query)).toMatchObject({ code: 'permission_denied' })
  grants.clear()
  expect((await client.listTools()).tools).toEqual([])
  expect(await call(search, query)).toMatchObject({ code: 'permission_denied' })
  for (const name of ['click','eval','register','bilibili.follow','__proto__']) {
    expect(await call(name, {})).toMatchObject({ code: 'unknown_tool' })
  }
  for (const [name, args] of [
    [search, { query: '  ' }], [video, { bvid: a, page: 0 }], [video, { bvid: 'https://example.com' }],
    [ranking, { limit: 21 }], [ranking, { js: 'alert()' }],
  ] as const) {
    grants.add(name)
    expect(await call(name, args)).toMatchObject({ code: 'invalid_arguments' })
  }
  expect(open).not.toHaveBeenCalled()
})

it('filters, deduplicates and reads only the first two valid videos, in order', async () => {
  const read = vi.fn<Query>(async (name, args) => name === search
    ? [{}, { bvid: a }, { bvid: a }, { bvid: b }, { bvid: 'BV1234567890' }]
    : [{ ...detail, bvid: args.bvid }])
  const { call } = await setup(read)
  expect(await call(search, query)).toMatchObject({
    status: 'ok', path: [search, video, video], gaps: [],
    data: [a,b].map(bvid => ({ bvid, author: 'Alice', durationSeconds: 100, parts: 2, source: 'https://www.bilibili.com/video/' + bvid })),
  })
  expect(read.mock.calls.map(([,args]) => args.bvid)).toEqual([undefined, a, b])
})

it('preserves missing fields and explains the shortfall', async () => {
  const { call } = await setup(async () => [{ bvid: a }])
  expect(await call(search, query)).toMatchObject({
    status: 'partial', data: [{ author: null, parts: null, durationSeconds: null }],
    gaps: expect.arrayContaining([expect.stringContaining('不足两条')]),
  })
  expect(await call(search, { ...query, compare: false })).toMatchObject({ path: [search] })
})

it('preserves completed details on intervention', async () => {
  const { call } = await setup(async (name, args) => {
    if (name === search) return [{ bvid: a }, { bvid: b }]
    if (args.bvid === b) throw new Failure('verification')
    return [{ ...detail, bvid: a }]
  })
  expect(await call(search, query)).toMatchObject({ status: 'handoff', data: [{ bvid: a }], action: expect.any(String) })
})

it('checks part identity and constructs the canonical source', async () => {
  const { call } = await setup(async () => [{ ...detail, bvid: b, page: 2, cid: 500001658674168 }])
  expect(await call(video, { bvid: b, page: 2, mode: 'public_page' })).toMatchObject({
    path: ['public_page'], data: [{ cid: 500001658674168, source: 'https://www.bilibili.com/video/' + b + '?p=2' }],
  })
  expect(await call(video, { bvid: a })).toMatchObject({ code: 'invalid_response' })
})

it('distinguishes empty lists, malformed responses, ranking and missing video', async () => {
  const read = vi.fn<Query>().mockResolvedValueOnce([]).mockResolvedValueOnce(null)
    .mockResolvedValueOnce([{ ...detail, bvid: a }]).mockResolvedValueOnce([])
  const { call } = await setup(read)
  expect(await call(search, query)).toMatchObject({ code: 'no_results' })
  expect(await call(ranking, {})).toMatchObject({ code: 'invalid_response' })
  expect(await call(ranking, { limit: 1 })).toMatchObject({ data: [{ bvid: a }], path: [ranking] })
  expect(await call(video, { bvid: a })).toMatchObject({ code: 'no_results' })
})

import { expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { watchaNames } from '../fixtures/expected-tools.mjs'

it('reads Watcha through the built stdio service without changing account state', async () => {
  const client = new Client({ name: 'watcha-smoke', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['dist/main.js'],
    env: { EGO_ADAPTER_DIR: process.env.WATCHA_PLUGIN_ROOT ?? process.cwd() + '/plugins', PATH: process.env.PATH ?? '', EGO_BIN: process.env.EGO_BIN ?? 'ego-browser' },
  })
  async function first(name: string, args = {}) {
    const reply = await client.callTool({ name: 'watcha.' + name, arguments: args })
    const result = z.object({
      status: z.string(), code: z.string().nullable(), handoffSpaceId: z.number().optional(),
      data: z.array(z.unknown()), residual: z.array(z.unknown()), sources: z.array(z.string()),
    }).parse(reply.structuredContent)
    expect(result.status, name + ': ' + result.code + ' Space ' + result.handoffSpaceId).toBe('ok')
    expect(result.residual).toEqual([])
    expect(result.sources[0]).toMatch(/^https:\/\/watcha\.cn\//)
    return result.data[0]
  }
  try {
    await client.connect(transport)
    const names = (await client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining([...watchaNames]))
    expect(await first('products')).toMatchObject({ section: '热门产品' })
    expect(await first('products', { feed: 'latest' })).toMatchObject({ section: '最新产品' })
    const { slug } = z.object({ slug: z.string() }).parse(await first('search', { query: 'OpenWorldCraft' }))
    expect(await first('product', { slug })).toMatchObject({ name: 'OpenWorldCraft' })
    expect(await first('reviews', { slug })).toMatchObject({ rating: expect.stringMatching(/^(GOOD|BAD)$/) })
    expect(await first('hot_posts')).toMatchObject({ reactions: expect.any(Array) })
    if (process.env.WATCHA_CHECK_ACCOUNT === '1') {
      expect(await first('checkin_status')).toMatchObject({ checkedIn: expect.any(Boolean) })
    }
  } finally { await client.close() }
}, 240000)

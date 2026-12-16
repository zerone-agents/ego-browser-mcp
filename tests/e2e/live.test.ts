import { Readable } from 'node:stream'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

it('reads public videos over stdio twice, stopping on intervention', async () => {
  const client = new Client({ name: 'smoke', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath, stderr: 'pipe', args: ['dist/main.js'],
    env: { PATH: process.env.PATH ?? '', EGO_BIN: process.env.EGO_BIN ?? 'ego-browser',
      EGO_GRANTS: 'bilibili.search,bilibili.video,bilibili.ranking' },
  })
  const started = performance.now()
  try {
    await client.connect(transport)
    expect((await client.listTools()).tools).toHaveLength(3)
    console.log('startupMs', Math.round(performance.now() - started))
    const stderr = transport.stderr
    if (!(stderr instanceof Readable)) throw Error('missing diagnostic stream')
    const events = createInterface({ input: stderr })
    for (let i = 0; i < 2; i++) {
      for (const [name, args] of [
        ['bilibili.search', { query: 'Python 入门' }],
        ['bilibili.video', { bvid: 'BV1Jgf6YvE8e' }],
        ['bilibili.video', { bvid: 'BV1rpWjevEip', page: 2 }],
        ['bilibili.ranking', { limit: 1 }],
        ['bilibili.video', { bvid: 'BV1Jgf6YvE8e', mode: 'public_page' }],
      ] as const) {
        const result = await client.callTool({ name, arguments: args })
        const report = z.object({ status: z.string(), data: z.array(z.unknown()) }).passthrough().parse(result.structuredContent)
        console.log(JSON.stringify(report))
        expect(report.status).toBe('ok')
        if (name === 'bilibili.search') expect(report.data).toHaveLength(2)
        if ('page' in args) expect(report.data).toMatchObject([{ cid: 500001658674168 }])
      }
    }
    const stop = new AbortController()
    const cleaned = new Promise<void>((resolve, reject) => {
      events.on('line', line => {
        const event = JSON.parse(line)
        if (event.dispatch === 'bilibili.video') stop.abort()
        if (event.operation === 'bilibili.search') {
          if (event.code === 'cancelled' && !event.residual.length) resolve()
          else reject(Error(event.code ?? event.status))
        }
      })
    })
    const call = client.callTool({ name: 'bilibili.search', arguments: { query: 'Python 入门' } },
      undefined, { signal: stop.signal })
    await Promise.all([expect(call).rejects.toThrow(), cleaned])
    const next = await client.callTool({ name: 'bilibili.ranking', arguments: { limit: 1 } })
    expect(next.isError).toBe(false)
  } finally { await client.close() }
}, 330000)

import { expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'

it('reads one public Reddit listing through the built-in search adapter', async () => {
  const client = new Client({ name: 'smoke', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['dist/main.js'],
    env: { PATH: process.env.PATH ?? '', EGO_BIN: process.env.EGO_BIN ?? 'ego-browser',
      EGO_ADAPTER_GRANTS: 'reddit.search,reddit.reply,gmail.inbox' },
  })
  try {
    await client.connect(transport)
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['reddit.search'])
    const result = await client.callTool({ name: 'reddit.search', arguments: { query: 'Python', limit: 1 } })
    const report = z.object({
      status: z.string(), code: z.string().nullable(), handoffSpaceId: z.number().optional(),
      sources: z.array(z.string()), data: z.array(z.unknown()),
    }).parse(result.structuredContent)
    expect(report.status, `${report.code} (TaskSpace ${report.handoffSpaceId})`).toBe('ok')
    expect(report.data).toHaveLength(1)
    expect(report.sources[0]).toMatch(/^https:\/\/www\.reddit\.com\//)
  } finally { await client.close() }
}, 45000)

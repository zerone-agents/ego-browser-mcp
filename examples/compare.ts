import { z } from 'zod'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'

// Example client workflow. The server only dispatches the requested adapter.
export async function compare(client: Pick<Client, 'callTool'>, query: string) {
  async function call(name: string, args: Record<string, unknown>) {
    const reply = await client.callTool({ name, arguments: args })
    const result = z.object({ code: z.string().nullable(), data: z.array(z.unknown()) }).parse(reply.structuredContent)
    if (result.code) throw Error(result.code)
    return result.data
  }
  const candidates = await call('bilibili.search', { query, type: 'video' })
  const videos = []
  const seen = new Set<string>()
  const video = z.object({
    bvid: z.string(), author: z.string(), duration_s: z.number(), parts: z.number(), url: z.url(),
  })
  for (const row of candidates) {
    const id = z.object({ bvid: z.string().regex(/^BV[0-9a-zA-Z]{10}$/) }).safeParse(row).data?.bvid
    if (!id || seen.has(id)) continue
    seen.add(id)
    const [detail] = await call('bilibili.video', { bvid: id })
    videos.push(video.parse(detail))
    if (videos.length === 2) break
  }
  return { videos, gap: videos.length < 2 ? '不足两条有效视频' : null }
}

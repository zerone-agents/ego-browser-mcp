import { z } from 'zod'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'

const video = z.object({
  bvid: z.string(),
  author: z.string().trim().min(1).nullable().catch(null),
  duration_s: z.int().positive().nullable().catch(null),
  parts: z.int().positive().nullable().catch(null),
  url: z.url(),
})
const resultSchema = z.object({
  code: z.string().nullable(), data: z.array(z.unknown()),
  status: z.string(), action: z.string().nullish(), handoffSpaceId: z.number().optional(),
})

// Example client workflow. The server only dispatches the requested adapter.
export async function compare(client: Pick<Client, 'callTool'>, query: string) {
  const videos: z.infer<typeof video>[] = []
  const gaps: string[] = []
  async function call(name: string, args: Record<string, unknown>) {
    const reply = await client.callTool({ name, arguments: args })
    const { data, code, status, action, handoffSpaceId } = resultSchema.parse(reply.structuredContent)
    if (code === 'no_results') return []
    if (code) {
      throw Object.assign(new Error(code), { code, status, action, handoffSpaceId, videos, gaps })
    }
    return data
  }

  const candidates = await call('bilibili.search', { query, type: 'video' })
  const seen = new Set<string>()
  for (const row of candidates) {
    const id = z.object({ bvid: z.string().regex(/^BV[0-9a-zA-Z]{10}$/) }).safeParse(row).data?.bvid
    if (!id || seen.has(id)) continue
    seen.add(id)
    const [detail] = await call('bilibili.video', { bvid: id })
    const item = video.safeParse(detail).data
    if (!item || item.bvid !== id) {
      gaps.push(id + ' 无可用详情')
      continue
    }
    videos.push(item)
    const missing = [!item.author && '作者', !item.duration_s && '时长', !item.parts && '分集数'].filter(Boolean)
    if (missing.length) gaps.push(id + ' 缺少' + missing.join('、'))
    if (videos.length === 2) break
  }
  if (videos.length < 2) gaps.push('不足两条有效视频')
  return { videos, gap: gaps.join('，') || null }
}

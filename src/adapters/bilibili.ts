import { z } from 'zod'
import { Failure } from '../core/cancellation/deadline.js'

export const bv = z.string().regex(/^BV[0-9a-zA-Z]{10}$/)
const limit = z.int().min(1).max(20).optional()
export const schemas = {
  'bilibili.search': z.strictObject({
    query: z.string().trim().min(1).max(100),
    compare: z.boolean().optional().describe('Read details of the first two valid videos (default true, requires bilibili.video)'),
  }),
  'bilibili.video': z.strictObject({
    bvid: bv, page: z.int().positive().optional(),
    mode: z.enum(['adapter', 'public_page']).optional().describe('Explicit read-only fallback for public video metadata'),
  }),
  'bilibili.ranking': z.strictObject({ limit }),
}
export type Command = keyof typeof schemas
export type Request = { [K in Command]: { name: K, args: z.infer<typeof schemas[K]> } }[Command]
export type Query = (name: Command, args: Record<string, unknown>) => Promise<unknown>

const row = z.object({
  bvid: z.unknown().optional(), title: z.unknown().optional(), author: z.unknown().optional(),
  parts: z.unknown().optional(), duration_s: z.unknown().optional(), cid: z.unknown().optional(), page: z.unknown().optional(),
})
function rows(raw: unknown) {
  const parsed = z.array(row).safeParse(raw)
  if (!parsed.success) throw new Failure('invalid_response')
  return parsed.data
}
function positive(value: unknown) {
  return z.int().positive().safeParse(value).data ?? null
}
function label(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
export function videoUrl(id: string, page?: number) {
  return 'https://www.bilibili.com/video/' + id + (page ? '?p=' + page : '')
}

export function report() {
  return {
    data: [] as Record<string, unknown>[],
    sources: [] as string[],
    path: [] as string[],
    gaps: [] as string[],
  }
}
export type Report = ReturnType<typeof report>

export async function execute(request: Request, read: Query, out: Report) {
  function append(data: Record<string, unknown>, source: string) {
    out.sources.push(source)
    out.data.push({ ...data, source })
    for (const [key, value] of Object.entries(data)) {
      if (value === null) out.gaps.push(data.bvid + ': missing ' + key)
    }
  }
  async function detail(bvid: string, page?: number, mode?: string) {
    out.path.push(mode === 'public_page' ? 'public_page' : 'bilibili.video')
    const [video] = rows(await read('bilibili.video', { bvid, ...(page && { page }), ...(mode === 'public_page' && { mode }) }))
    if (!video) throw new Failure('no_results')
    if (video.bvid !== bvid || (page && video.page !== page)) throw new Failure('invalid_response')
    append({
      bvid, title: label(video.title), author: label(video.author),
      durationSeconds: positive(video.duration_s), parts: positive(video.parts),
      ...(page && { page, cid: positive(video.cid) }),
    }, videoUrl(bvid, page))
  }
  if (request.name === 'bilibili.video') {
    const { bvid, page, mode } = request.args
    return detail(bvid, page, mode)
  }
  const search = request.name === 'bilibili.search'
  const compare = search && request.args.compare !== false
  out.path.push(request.name)
  out.sources.push(search
    ? 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(request.args.query)
    : 'https://www.bilibili.com/v/popular/rank/all')
  const list = rows(await read(request.name, search
    ? { query: request.args.query, limit: 20 }
    : { limit: request.args.limit ?? 20 }))
  const seen = new Set<string>()
  for (const item of list) {
    const id = bv.safeParse(item.bvid).data
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (compare) {
      try {
        await detail(id)
      } catch (error) {
        out.gaps.push(id + ' 详情读取中断，未完成两条视频的比较')
        throw error
      }
      if (out.data.length === 2) break
    } else {
      append({ bvid: id, title: label(item.title), author: label(item.author) }, videoUrl(id))
    }
  }
  if (compare && out.data.length < 2) out.gaps.push('仅找到 ' + out.data.length + ' 条有效视频，不足两条')
  if (!out.data.length) throw new Failure('no_results')
}

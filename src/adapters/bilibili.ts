import { z } from 'zod'
import { Failure } from '../core/cancellation/deadline.js'
import type { Args, Query, Report, Site } from './types.js'

const bv = z.string().regex(/^BV[0-9a-zA-Z]{10}$/)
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
function videoUrl(id: string, page?: number) {
  return 'https://www.bilibili.com/video/' + id + (page ? '?p=' + page : '')
}

async function execute(command: string, args: Args, read: Query, out: Report) {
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
  if (command === 'video') {
    return detail(bv.parse(args.bvid), z.number().optional().parse(args.page), z.string().optional().parse(args.mode))
  }
  const name = 'bilibili.' + command
  const search = command === 'search'
  const compare = search && args.compare !== false
  out.path.push(name)
  out.sources.push(search
    ? 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(String(args.query))
    : 'https://www.bilibili.com/v/popular/rank/all')
  const list = rows(await read(name, search
    ? { query: args.query, limit: 20 }
    : { limit: args.limit ?? 20 }))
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

function checkAccess(code: unknown, message: unknown) {
  if (code === -101 || code === 401 || /登录|login/i.test(String(message))) throw new Failure('login')
  if ([-352, -412, 412, 429].includes(Number(code)) || /验证|captcha|风控/i.test(String(message))) throw new Failure('verification')
  if ([-111, -403, -400, 403].includes(Number(code)) || /权限|forbidden|permission/i.test(String(message))) throw new Failure('permission_denied')
}

const videoMetadata = z.object({
  videos: z.unknown().optional(),
  duration: z.unknown().optional(),
  pages: z.array(z.object({ page: z.number(), duration: z.unknown().optional() })).nullish(),
})
const envelope = z.object({ code: z.number(), message: z.unknown().optional(), data: z.unknown().optional() })

export const bilibili: Site = {
  domain: 'bilibili.com',
  origin: 'https://www.bilibili.com',
  api: 'https://api.bilibili.com',
  routes: {
    search: /^\/x\/web-interface\/(nav|wbi\/search\/type)$/,
    ranking: /^\/x\/web-interface\/ranking\/v2$/,
    video: /^\/x\/web-interface\/view$/,
  },
  customize(command, shape) {
    if (command === 'search') {
      // This workflow always searches the first page of videos.
      delete shape.type
      delete shape.page
      delete shape.limit
      shape.compare = z.boolean().optional().describe('Read the first two valid videos (default true, requires bilibili.video)')
      return 'Search public videos. Set compare=false for search only.'
    }
    if (command === 'video') {
      shape.bvid = bv.describe('BV identifier only')
      shape.mode = z.enum(['adapter', 'public_page']).optional().describe('Explicit public page fallback')
      return 'Read a public BV video or one part including its CID.'
    }
    shape.limit = z.int().min(1).max(20).optional()
    return undefined
  },
  requires: (command, args) => command === 'search' && args.compare !== false ? ['bilibili.video'] : [],
  execute,
  inspect(url, body) {
    const parsed = envelope.safeParse(body)
    if (!parsed.success) throw new Failure('invalid_response')
    const { code, data, message } = parsed.data
    // Anonymous nav still supplies the public WBI keys.
    if (url.pathname.endsWith('/nav') && code === -101 && z.object({ wbi_img: z.object({}) }).safeParse(data).success) return
    if (code !== 0) {
      checkAccess(code, message)
      throw new Failure(code === -404 ? 'no_results' : 'execution_failed')
    }
    if (url.pathname.endsWith('/view') && !videoMetadata.safeParse(data).success) throw new Failure('invalid_response')
  },
  normalize(command, args, rows, body) {
    if (command !== 'video') return rows
    // Ignore upstream's fallback to one part or the full duration for missing values.
    const view = videoMetadata.parse(envelope.parse(body).data)
    const seconds = args.page ? view.pages?.find(p => p.page === args.page)?.duration : view.duration
    return rows.map(item => ({ ...z.looseObject({}).parse(item), parts: view.videos, duration_s: seconds }))
  },
  guard: `
  else if (await page.evaluate(() => /安全验证|人机验证|验证码/.test(document.title) ||
    !!document.querySelector('.geetest_panel_show'))) emit({status:412});
  else if (await page.evaluate(() => /请先登录/.test(document.title) ||
    !!document.querySelector('.bili-mini-login'))) emit({status:401});
  `,
  fallback(command, args) {
    if (command !== 'video' || args.mode !== 'public_page') return
    const url = videoUrl(bv.parse(args.bvid), Number(args.page))
    const script = `
          emit({status:200,body:await page.evaluate(p => {
            const d=window.__INITIAL_STATE__?.videoData;
            if (!d) return [];
            const part=d.pages?.find(x=>x.page===p);
            return [{bvid:d.bvid,author:d.owner?.name,title:p?part?.part:d.title,
              duration_s:p?part?.duration:d.duration,parts:d.videos,page:part?.page,cid:part?.cid}];
          },` + JSON.stringify(args.page ?? null) + ')})'
    return { url, script }
  },
}

import { z } from 'zod'
import { Failure } from '../core/cancellation/deadline.js'
import type { Tool } from './catalog.js'

const home = 'https://watcha.cn'
const slug = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/)
const limit = z.int().min(1).max(30).default(10)
const text = z.string().trim().min(1)
const author = { author: text.nullish(), published: text.nullish() }

// Fixed page projections. Never interpolate caller arguments into executable code.
// SPA routes can return a shell before the first batch of cards is mounted.
function projection(body: string) {
  return String.raw`(async () => {
    const all = (s, root = document) => Array.from(root.querySelectorAll(s))
    const val = (s, root = document) => root.querySelector(s)?.innerText.trim() || null
    const byline = c => ({ author: val('.display-name', c), published: val('.publish-time', c) })
    const content = c => val('.tiptap.readonly', c)?.replace(/^展开\s+/, '').slice(0, 1600)
    function read() {
      ${body}
    }
    for (let i = 0; i < 25; i++) {
      const rows = read()
      if (rows?.length && rows !== 'login') return rows
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    return read()
  })()`
}

function query<A extends z.ZodObject, R extends z.ZodObject>(
  command: string, description: string, schema: A, path: (args: z.output<A>) => string,
  body: string, row: R, select: (rows: z.output<R>[], args: z.output<A>) => object[] = rows => rows,
): Tool {
  const script = projection(body)
  return {
    site: 'watcha', domain: 'watcha.cn', command, description, schema,
    scripts: new Set([script]), cookies: new Set(), templates: [], pageBoundCursor: false,
    async local(tab, input) {
      const args = schema.parse(input)
      const url = home + path(args)
      const page = await tab.goto(url, { waitUntil: 'none' })
      const target = new URL(page.url)
      if (target.origin !== home) throw new Failure('permission_denied')
      if (target.pathname === '/login') throw new Failure('login')
      const expected = new URL(url)
      if (target.pathname !== expected.pathname ||
          [...expected.searchParams].some(([k, v]) => target.searchParams.get(k) !== v)) {
        throw new Failure('invalid_response')
      }
      const data = await tab.evaluate(script)
      if (data === 'login') throw new Failure('login')
      const parsed = z.array(row).safeParse(data)
      if (!parsed.success) throw new Failure('invalid_response')
      return select(parsed.data, args).map(item => ({ url, ...item }))
    },
  }
}

const cards = String.raw`
  return all('.product-card-unified-wrapper a[href*="/products/"]').filter(a =>
    a.origin === location.origin && /^\/products\/[^/]+$/.test(a.pathname)).map(a => {
    const lines = a.innerText.trim().split(/\n+/)
    const section = a.closest('.products-container')?.innerText.trim().split('\n')[0]
    return { slug: a.pathname.split('/')[2], name: lines[0],
      section, creator: lines.find(s => s.startsWith('@'))?.slice(1),
      summary: lines.length > 2 && !lines.at(-1).endsWith('猹评') ? lines.at(-1) : undefined,
      score: lines.find(s => /^\d+\.\d+$/.test(s)) }
  })`
const card = z.object({ slug, name: text, creator: text.optional(), summary: text.optional(),
  section: text.optional(), score: z.coerce.number().optional() })
function products(rows: z.infer<typeof card>[], args: { limit: number; feed?: string }) {
  const section = args.feed === 'latest' ? '最新产品' : '热门产品'
  const seen = new Set<string>()
  return rows.filter(r => !args.feed || r.section === section).filter(r => {
    if (seen.has(r.slug)) return false
    seen.add(r.slug)
    return true
  }).slice(0, args.limit).map(r => ({ ...r, url: home + '/products/' + r.slug }))
}

export const watchaTools = [
  query('products', '观猹首页热门或最新产品，按展示顺序返回首屏列表和产品 slug。',
    z.strictObject({ feed: z.enum(['hot', 'latest']).default('hot'), limit }), () => '/', cards, card, products),
  query('search', '按关键词模糊搜索观猹产品，返回首批结果和详情链接。',
    z.strictObject({ query: text.max(100), limit }),
    a => '/search?q=' + encodeURIComponent(a.query) + '&tab=products&search_mode=fuzzy', cards, card, products),
  query('product', '根据产品 slug 读取观猹产品介绍和公开访问入口。',
    z.strictObject({ slug }), a => '/products/' + a.slug, `
      const name = val('.product-info h2')
      if (!name) return []
      const link = all('a[href]').find(a => a.innerText.trim() === '访问')
      return [{ name, description: val('.product-info .tiptap.readonly')?.slice(0, 3000),
        website: link?.protocol === 'https:' ? link.origin + link.pathname : undefined }]`,
    z.object({ name: text, description: text.optional(), website: z.url({ protocol: /^https$/ }).optional() })),
  query('reviews', '读取观猹产品首批公开猹评，含 GOOD/BAD 和正文摘录，不含单独置顶的本人评价。',
    z.strictObject({ slug, limit }), a => '/products/' + a.slug, String.raw`
      return all('.review-item-wrapper .review-layout').map(c => ({
        ...byline(c), rating: c.innerText.match(/^(GOOD|BAD)$/m)?.[1], body: content(c)
      }))`,
    z.object({ ...author, rating: z.enum(['GOOD', 'BAD']).optional(), body: text.optional() }),
    (rows, a) => rows.slice(0, a.limit)),
  query('hot_posts', '读取观猹猹馆首批热门帖与页面上的点赞、表情选中状态。来源为列表页。',
    z.strictObject({ limit }), () => '/square/discuss', `
      if (val('.tab-button.active') !== '热门帖子') return null
      return all('.post-layout').map(c => ({
        ...byline(c), title: val('.post-title', c), body: content(c),
        liked: c.querySelector('.lucide-thumbs-up')?.closest('button')?.classList.contains('outline-button--selected'),
        reactions: all('button.emoji-item', c).map(b => ({
          emoji: val('.emoji-icon', b), reacted: b.getAttribute('reacted')
        }))
      }))`,
    z.object({ ...author, title: text.nullable(), body: text.optional(), liked: z.boolean().optional(),
      reactions: z.array(z.object({ emoji: text, reacted: z.enum(['true', 'false']).nullable()
        .transform(v => v === null ? null : v === 'true') })) }),
    (rows, a) => rows.slice(0, a.limit)),
  query('checkin_status', '只读查询观猹今日签到状态、连续天数和瓜子余额，不执行签到。',
    z.strictObject({}), () => '/quest', String.raw`
      const s = document.body.innerText
      const days = s.match(/已连续签到\s*(\d+)\s*天/)
      if (!days) return /登录后即可查看|请先登录/.test(s) && !s.includes('加载中') ? 'login' : null
      const status = s.match(/^(今日已签到|立即签到)$/m)
      if (!status) return null
      return [{ checkedIn: status[1] === '今日已签到', streakDays: Number(days[1]),
        balance: s.match(/^([\d,]+)\s*瓜子$/m)?.[1].replaceAll(',', '') }]`,
    z.object({ checkedIn: z.boolean(), streakDays: z.int().nonnegative(), balance: z.coerce.number().optional() })),
]

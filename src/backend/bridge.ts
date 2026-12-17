import { z } from 'zod'
import { Failure } from '../core/cancellation/deadline.js'
import { matchesTemplate } from './scripts.js'
import type { Tool } from '../adapters/catalog.js'

const options = z.strictObject({
  method: z.enum(['GET', 'POST']).default('GET'),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.unknown().optional(),
})
export type RequestOptions = z.output<typeof options>

export interface BrowserPage {
  goto(url: string, domain: string): Promise<string>
  evaluate(script: string, domain: string): Promise<unknown>
  fetchJson(url: string, domain: string, request: RequestOptions): Promise<unknown>
  reload(domain: string): Promise<string>
  start(domain: string, pattern: string): Promise<void>
  capture(domain: string): Promise<unknown[]>
  cookies(domain: string, names: string[]): Promise<unknown>
}

export function siteUrl(domain: string, input: string, base?: string) {
  if (!URL.canParse(input, base)) throw new Failure('permission_denied')
  const url = new URL(input, base)
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !(url.hostname === domain || url.hostname.endsWith('.' + domain))) throw new Failure('permission_denied')
  return url.href
}
const cookieList = z.array(z.object({ name: z.string(), value: z.string() }))
const entry = z.object({ url: z.string(), requestId: z.string() }).passthrough()
type Entry = z.infer<typeof entry> & { seq: number }

export function bridge({ domain, scripts, templates, cookies }: Tool, page: BrowserPage,
  perform: <T>(action: () => Promise<T>) => Promise<T>) {
  let current = 'about:blank'
  let capturing = false
  let sequence = 0
  let size = 0
  const log = new Map<string, Entry>()
  return {
    id: 'p1',
    url: async () => current,
    title: () => perform(() => page.evaluate('document.title', domain)),
    goto: (url: string) => perform(async () => {
      current = siteUrl(domain, await page.goto(siteUrl(domain, url, current), domain))
      return { url: current }
    }),
    reload: () => perform(async () => {
      current = siteUrl(domain, await page.reload(domain))
    }),
    evaluate: (input: string | (() => unknown)) => perform(async () => {
      const script = typeof input === 'function' ? '(' + input.toString() + ')(undefined)' : input
      if (!scripts.has(script) && !templates.some(template => matchesTemplate(script, template))) {
        throw new Failure('permission_denied')
      }
      return page.evaluate(script, domain)
    }),
    act: ({ action, direction, amount }: { action: string, direction: string, amount: number }) => perform(async () => {
      if (action !== 'scroll' || !['up','down'].includes(direction) ||
          !Number.isSafeInteger(amount) || amount < 1 || amount > 10000) throw new Failure('permission_denied')
      await page.evaluate('window.scrollBy(0,' + (direction === 'down' ? amount : -amount) + ')', domain)
      return { effect: 'scrolled' }
    }),
    cookie: (name: string, scope: { domain?: string } = {}) => perform(async () => {
      const host = new URL(current).hostname
      const requested = scope.domain?.replace(/^\./,'') ?? host
      if (!cookies.has(name) || !(host === requested || host.endsWith('.' + requested)) ||
          !(requested === domain || requested.endsWith('.' + domain))) throw new Failure('permission_denied')
      const list = cookieList.parse(await page.cookies(domain, [name]))
      return list.find(c => c.name === name)?.value
    }),
    network: {
      start: (pattern: string) => perform(async () => {
        if (!pattern || pattern.length > 256) throw new Failure('permission_denied')
        await page.start(domain, pattern)
        capturing = true
      }),
      read: ({ pattern = '', afterSequence = 0, limit = 100 } = {}) => perform(async () => {
        // Ego drains events. Keep a bounded task-local log for repeated cursor reads.
        if (capturing) for (const raw of await page.capture(domain)) {
          const e = entry.parse(raw)
          if (log.has(e.requestId)) continue
          const row = { ...e, seq: ++sequence }
          log.set(e.requestId, row)
          size += JSON.stringify(row).length
          while (log.size > 2000 || size > 32_000_000) {
            const first = log.values().next().value
            if (!first) break
            size -= JSON.stringify(first).length
            log.delete(first.requestId)
          }
        }
        const matching = [...log.values()].filter(e => e.seq > afterSequence && e.url.includes(pattern))
        const entries = matching.slice(0, limit)
        return { entries, cursor: entries.at(-1)?.seq ?? afterSequence, hasMore: matching.length > limit }
      }),
    },
    fetchJson: (url: string, raw = {}) => perform(async () => {
      const request = options.safeParse(raw).data
      if (!request || (request.method === 'GET' && request.body !== undefined) ||
          Object.keys(request.headers).some(key => /^(cookie|host|origin|referer|proxy-|sec-)/i.test(key))) {
        throw new Failure('permission_denied')
      }
      return page.fetchJson(siteUrl(domain, url, current), domain, request)
    }),
  }
}

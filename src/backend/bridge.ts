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
const probe = '({href:location.href,ready:document.readyState,chars:document.body?.innerText.length||0,head:document.body?.innerText.slice(0,100)})'
const viewport = '({ x: innerWidth / 2, y: innerHeight / 2 })'

export function bridge({ site, domain, scripts, templates, cookies }: Tool, page: BrowserPage,
  perform: <T>(action: () => Promise<T>) => Promise<T>) {
  let current = 'about:blank'
  let capturing = false
  return {
    session: 'site:' + site,
    getActivePage: () => 'p1',
    tabs: async () => [{ page: 'p1', selected: true, state: 'active' }],
    getCurrentUrl: async () => current,
    goto: (url: string) => perform(async () => {
      current = siteUrl(domain, await page.goto(siteUrl(domain, url, current), domain))
    }),
    history: (action: string) => perform(async () => {
      if (action !== 'reload') throw new Failure('permission_denied')
      current = siteUrl(domain, await page.reload(domain))
      return { url: current }
    }),
    pageCall: (method: string) => perform(async () => {
      if (method !== 'contentProbe') throw new Failure('permission_denied')
      return page.evaluate(probe, domain)
    }),
    evaluate: (script: string) => perform(async () => {
      if (script.includes('performance.getEntriesByType("navigation")')) return null
      if (script !== 'document.title' && script !== viewport && !scripts.has(script) &&
          !templates.some(template => matchesTemplate(script, template))) throw new Failure('permission_denied')
      return page.evaluate(script, domain)
    }),
    act: ({ kind, direction, amount }: { kind: string, direction: string, amount: number }) => perform(async () => {
      if (kind !== 'scroll' || !['up','down'].includes(direction) ||
          !Number.isSafeInteger(amount) || amount < 1 || amount > 10000) throw new Failure('permission_denied')
      await page.evaluate('window.scrollBy(0,' + (direction === 'down' ? amount : -amount) + ')', domain)
      return { effect: 'scrolled' }
    }),
    getCookies: (scope: { domain?: string }) => perform(async () => {
      const host = new URL(current).hostname
      const requested = scope.domain?.replace(/^\./,'')
      if (!cookies.size || !requested || !(host === requested || host.endsWith('.' + requested)) ||
          !(requested === domain || requested.endsWith('.' + domain))) throw new Failure('permission_denied')
      return page.cookies(domain, [...cookies])
    }),
    startNetworkCapture: (pattern: string) => perform(async () => {
      if (!pattern || pattern.length > 256) throw new Failure('permission_denied')
      await page.start(domain, pattern)
      capturing = true
    }),
    readNetworkCapture: () => perform(async () => capturing ? page.capture(domain) : []),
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

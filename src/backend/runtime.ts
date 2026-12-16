import { z } from 'zod'
import { resolveTool } from '../adapters/catalog.js'
import type { Query } from '../adapters/types.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Task } from '../core/tasks/task.js'
import { loadRuntime } from './upstream.js'

export interface BrowserPage {
  goto(url: string, domain: string): Promise<string>
  evaluate(script: string, domain: string): Promise<unknown>
  fetchJson(url: string, domain: string): Promise<unknown>
}

export function siteUrl(domain: string, input: string, base?: string) {
  if (!URL.canParse(input, base)) throw new Failure('permission_denied')
  const url = new URL(input, base)
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !(url.hostname === domain || url.hostname.endsWith('.' + domain))) throw new Failure('permission_denied')
  return url.href
}

const result = z.union([
  z.object({ ok: z.literal(true), rows: z.array(z.unknown()), nextCursor: z.string().optional() }),
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
])
const probe = '({href:location.href,ready:document.readyState,chars:document.body?.innerText.length||0,head:document.body?.innerText.slice(0,100)})'

export async function browserRuntime(task: Task, page: BrowserPage): Promise<Query> {
  const { Runtime, dir } = await loadRuntime()
  return async (name, args) => {
    const { site, command, domain, scripts } = resolveTool(name)
    let current = 'about:blank'
    let failure: unknown
    // An adapter can catch page exceptions. Never continue after a rejected operation.
    async function perform<T>(action: () => Promise<T>) {
      task.remaining()
      if (failure) throw failure
      try { return await action() } catch (error) {
        failure = error
        throw error
      }
    }
    const target = {
      session: 'site:' + site,
      getActivePage: () => 'p1',
      tabs: async () => [{ page: 'p1', selected: true, state: 'active' }],
      getCurrentUrl: async () => current,
      goto: (url: string) => perform(async () => {
        const destination = siteUrl(domain, url, current)
        current = siteUrl(domain, await page.goto(destination, domain))
      }),
      pageCall: (method: string) => perform(async () => {
        if (method !== 'contentProbe') throw new Failure('permission_denied')
        return page.evaluate(probe, domain)
      }),
      evaluate: (script: string) => perform(async () => {
        // Tab.goto also asks for document status and title.
        if (script !== 'document.title' && !scripts.has(script)) {
          // The navigation receipt already checked the HTTP status.
          if (script.includes('performance.getEntriesByType("navigation")')) return null
          throw new Failure('permission_denied')
        }
        return page.evaluate(script, domain)
      }),
      fetchJson: (url: string, options: { method?: string, body?: unknown } = {}) => perform(async () => {
        if ((options.method ?? 'GET') !== 'GET' || options.body !== undefined) throw new Failure('permission_denied')
        return page.fetchJson(siteUrl(domain, url, current), domain)
      }),
    }
    const runtime = new Runtime({
      sources: [{ dir, kind: 'builtin' }],
      backend: {
        kind: 'extension', available: true, features: () => [], subscribe: () => () => {},
        createPage: async () => target, dispose: async () => {},
      },
    })
    task.own('runtime:' + name, () => runtime.shutdown())
    await runtime.init()
    const raw = await runtime.runSite(site, command, args, { signal: task.signal, timeoutMs: task.remaining() })
    task.remaining()
    if (failure) throw failure
    const reply = result.parse(raw)
    if (!reply.ok) {
      const { code, message } = reply.error
      if (code === 'verification' || code === 'permission_denied') throw new Failure(code)
      if (code === 'empty_result') throw new Failure('no_results')
      if (code === 'invalid_args') throw new Failure('invalid_arguments')
      if (/captcha|verification|验证|风控/i.test(message)) throw new Failure('verification')
      if (/forbidden|permission|权限/i.test(message)) throw new Failure('permission_denied')
      if (code === 'auth_required') throw new Failure('login')
      throw new Failure('execution_failed')
    }
    if ('value' in reply) return reply.value
    return reply.nextCursor ? { rows: reply.rows, nextCursor: reply.nextCursor } : reply.rows
  }
}

import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { resolveTool } from '../adapters/catalog.js'
import type { Tool } from '../adapters/catalog.js'
import type { Query } from '../adapters/types.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Task } from '../core/tasks/task.js'
import { loadRuntime } from './upstream.js'

export function checkRead(tool: Tool, url: string, options: { method?: string, body?: unknown } = {}) {
  const u = new URL(url)
  if (u.origin !== tool.profile.api || !tool.route.test(u.pathname) ||
      (options.method ?? 'GET') !== 'GET' || options.body !== undefined) throw new Failure('permission_denied')
  return u
}

const result = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), rows: z.array(z.unknown()), nextCursor: z.string().optional() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
])

interface Dispatch { tool: Tool, body?: unknown, failure?: unknown }

type Fetch = (url: string) => Promise<unknown>

export async function browserRuntime(task: Task, fetch: Fetch): Promise<Query> {
  const { Runtime, dir } = await loadRuntime()
  // Runtime can cache page handles. Keep policy and response state local to the call.
  const calls = new AsyncLocalStorage<Dispatch>()
  function current() {
    const call = calls.getStore()
    if (!call) throw new Failure('permission_denied')
    return call
  }
  const target = {
    get session() { return 'site:' + current().tool.site },
    getActivePage: () => 'p1',
    tabs: async () => [{ page: 'p1', selected: true, state: 'active' }],
    getCurrentUrl: async () => current().tool.profile.origin + '/',
    async fetchJson(url: string, options?: Parameters<typeof checkRead>[2]) {
      const call = current()
      try {
        task.remaining()
        const u = checkRead(call.tool, url, options)
        call.body = await fetch(url)
        call.tool.profile.inspect?.(u, call.body)
        return call.body
      } catch (error) {
        call.failure = error
        throw error
      }
    },
  }
  const runtime = new Runtime({
    sources: [{ dir, kind: 'builtin' }],
    backend: {
      kind: 'extension', available: true, features: () => [], subscribe: () => () => {},
      createPage: async () => target, dispose: async () => {},
    },
  })
  task.own('runtime', () => runtime.shutdown())
  await runtime.init()
  return async (name, args) => {
    const tool = resolveTool(name)
    const { site, command, profile } = tool
    const call: Dispatch = { tool }
    const raw = await calls.run(call, () => runtime.runSite(site, command, args,
      { signal: task.signal, timeoutMs: task.remaining() }))
    task.remaining()
    if (call.failure) throw call.failure
    const reply = result.parse(raw)
    if (!reply.ok) {
      if (reply.error.code === 'empty_result') throw new Failure('no_results')
      if (reply.error.code === 'auth_required') throw new Failure('login')
      throw new Failure('execution_failed')
    }
    const rows = profile.normalize?.(command, args, reply.rows, call.body) ?? reply.rows
    return reply.nextCursor ? { rows, nextCursor: reply.nextCursor } : rows
  }
}

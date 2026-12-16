import { z } from 'zod'
import { resolveTool } from '../adapters/catalog.js'
import type { Query } from '../adapters/types.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Task } from '../core/tasks/task.js'
import { loadRuntime } from './upstream.js'
import { bridge, type BrowserPage } from './bridge.js'

export { siteUrl } from './bridge.js'
export type { BrowserPage } from './bridge.js'

const result = z.union([
  z.object({ ok: z.literal(true), rows: z.array(z.unknown()), nextCursor: z.string().optional() }),
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
])

export async function browserRuntime(task: Task, page: BrowserPage): Promise<Query> {
  const { Runtime, dir } = await loadRuntime()
  return async (name, args) => {
    const tool = resolveTool(name)
    const { site, command } = tool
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
    const target = bridge(tool, page, perform)
    const runtime = new Runtime({
      sources: [{ dir, kind: 'builtin' }],
      backend: {
        kind: 'extension', available: true, features: () => ['network'], subscribe: () => () => {},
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

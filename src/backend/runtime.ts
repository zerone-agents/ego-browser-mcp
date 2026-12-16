import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { Query } from '../adapters/bilibili.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Task } from '../core/tasks/task.js'

export type Fetch = (url: string) => Promise<unknown>
interface Runtime {
  init(): Promise<void>
  shutdown(): Promise<void>
  runSite(site: string, name: string, args: object, options: object): Promise<unknown>
}

export async function loadRuntime(root?: URL) {
  try {
    root ??= new URL('../', import.meta.resolve('@jackwener/browsermcp/adapter-sdk'))
    const metadata: unknown = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
    z.object({ version: z.literal('0.0.44') }).parse(metadata)
    const { Runtime } = await import(new URL('dist/src/runtime/runtime.js', root).href)
    for (const method of ['init', 'runSite', 'shutdown']) {
      if (typeof Runtime.prototype[method] !== 'function') throw new Error()
    }
    return { Runtime: Runtime as new (options: object) => Runtime, dir: fileURLToPath(new URL('adapters', root)) }
  } catch {
    throw new Failure('incompatible_runtime')
  }
}

const paths = new Set(['nav', 'view', 'wbi/search/type', 'ranking/v2'].map(p => '/x/web-interface/' + p))
export function checkRead(url: string, options: { method?: string, body?: unknown } = {}) {
  const u = new URL(url)
  if (u.origin !== 'https://api.bilibili.com' || !paths.has(u.pathname) ||
      (options.method ?? 'GET') !== 'GET' || options.body !== undefined) throw new Failure('permission_denied')
}

export function checkAccess(code: unknown, message: unknown) {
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
const result = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), rows: z.array(z.unknown()) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
])

export async function browserRuntime(task: Task, fetch: Fetch): Promise<Query> {
  const { Runtime, dir } = await loadRuntime()
  let failure: unknown
  // The adapter substitutes 1 part or the whole duration when metadata is absent.
  let view: z.infer<typeof videoMetadata> | undefined
  const target = {
    session: 'site:bilibili',
    getActivePage: () => 'p1',
    tabs: async () => [{ page: 'p1', selected: true, state: 'active' }],
    getCurrentUrl: async () => 'https://www.bilibili.com/',
    async fetchJson(url: string, options?: Parameters<typeof checkRead>[1]) {
      try {
        task.remaining()
        checkRead(url, options)
        const parsed = envelope.safeParse(await fetch(url))
        if (!parsed.success) throw new Failure('invalid_response')
        const { code, data, message } = parsed.data
        const path = new URL(url).pathname
        // Anonymous nav supplies public WBI keys even when isLogin is false.
        if (path.endsWith('/nav') && code === -101 && z.object({ wbi_img: z.object({}) }).safeParse(data).success) return parsed.data
        if (code !== 0) {
          checkAccess(code, message)
          throw new Failure(code === -404 ? 'no_results' : 'execution_failed')
        }
        if (path.endsWith('/view')) {
          view = videoMetadata.safeParse(data).data
          if (!view) throw new Failure('invalid_response')
        }
        return parsed.data
      } catch (error) {
        failure = error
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
    const raw = await runtime.runSite('bilibili', name.slice('bilibili.'.length), args,
      { signal: task.signal, timeoutMs: task.remaining() })
    task.remaining()
    if (failure) throw failure
    const reply = result.parse(raw)
    if (!reply.ok) throw new Failure(reply.error.code === 'auth' ? 'login' : 'execution_failed')
    if (name !== 'bilibili.video') return reply.rows
    const seconds = args.page
      ? view?.pages?.find(p => p.page === args.page)?.duration
      : view?.duration
    return reply.rows.map(item => ({
      ...z.looseObject({}).parse(item), parts: view?.videos, duration_s: seconds,
    }))
  }
}

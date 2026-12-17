import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Query } from '../adapters/types.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Task } from '../core/tasks/task.js'
import { TaskSpaceHandle } from './task-space.js'
import { scopedScript } from './scripts.js'
import { collect } from './capture.js'
import type { BrowserPage } from './bridge.js'
import { browserRuntime } from './runtime.js'

export async function ego(script: string, timeout: number, signal?: AbortSignal, session?: string): Promise<unknown> {
  try {
    const result = promisify(execFile)(process.env.EGO_BIN || 'ego-browser',
      session ? ['nodejs', '--session', session, '--timeout-ms', String(Math.min(600000, timeout))] : ['nodejs'], { timeout, signal, maxBuffer: 8_000_000 })
    // Never place adapter data, headers or captured traffic in process arguments.
    result.child.stdin?.on('error', () => {}).end(script)
    const { stdout, stderr } = await result
    const line = (stdout + '\n' + stderr).split('\n').find(s => s.startsWith('MCP='))
    if (line) return JSON.parse(line.slice(4))
  } catch {
    signal?.throwIfAborted()
  }
  throw new Failure('browser_unavailable')
}

// Each owner gets a private SDK runtime, independent of its public MCP id.
// Scope declarations to one call so the persistent REPL cannot reuse request data.
export function sdkSession(execute = ego) {
  const key = randomUUID()
  let active = false
  return {
    run: (script: string, timeout: number, signal?: AbortSignal) => {
      active = true
      // The session REPL can buffer console.log across invocations. Return
      // the script's receipt as the cell result instead.
      const cell = 'await (async () => {let receipt;const console={log:v=>{receipt=v}};\n' +
        script + '\nreturn receipt})()'
      return execute(cell, timeout, signal, key)
    },
    async stop() {
      if (!active) return
      active = false
      await execute('console.log("MCP=true");process.exit(0)', 5000, undefined, key)
    },
  }
}

const response = z.object({
  status: z.number(), body: z.unknown().optional(),
  batch: z.object({ entries: z.array(z.unknown()), pending: z.array(z.unknown()) }).optional(),
})

export async function egoBackend(task: Task, run = ego, title = '站点查询'): Promise<Query> {
  if (run === ego) {
    const session = sdkSession()
    run = session.run
    task.own('sdk-' + task.id, session.stop)
  }
  const handle = new TaskSpaceHandle(task.id, title, run)
  let handedOff = false
  task.own('ego-mcp-' + task.id, async () => {
    if (!handedOff) await handle.close()
  })
  const space = await handle.start(task.remaining())
  const prefix = handle.prefix('p1')
  const adapter = await browserRuntime(task, egoPage(task, run, prefix))
  return async (name, args) => {
    try {
      return await adapter(name, args)
    } catch (error) {
      if (error instanceof Failure && ['verification','permission_denied','login'].includes(error.code)) {
        try {
          await run(prefix + 'await task.handOff();emit(true)', task.remaining(), task.signal)
          handedOff = true
          task.handoff(space)
        } catch { /* Retain the original reason and attempt normal cleanup. */ }
      }
      throw error
    }
  }
}

export function egoPage(task: Task, run: typeof ego, prefix: string): BrowserPage {
  let pattern = ''
  let pending: unknown[] = []
  const queue: unknown[] = []
  async function read(script: string, captureDomain?: string) {
    // Page.events() is process-local. Drain after navigation or
    // scrolling and let the task-local Tab assign sequence numbers.
    if (pattern && captureDomain) {
      script = `
        let result;
        await (async emit => { ${script} })(value => { result = value });
        if (result.status !== 200) emit(result);
        else {
          const collect = ${collect.toString()};
          const end = Date.now() + 2000;
          let pending = ${JSON.stringify(pending)};
          for (;;) {
            const batch = await collect(page, ${JSON.stringify(captureDomain)}, ${JSON.stringify(pattern)}, pending);
            if (batch.status !== 200) { emit(batch); break }
            pending = batch.body.pending;
            if (batch.body.entries.length || Date.now() >= end) {
              emit({...result, batch: batch.body}); break
            }
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        }`
    }
    const raw = await run(prefix + script, task.remaining(), task.signal)
    const { status, body, batch } = response.parse(raw)
    if (batch) {
      pending = batch.pending
      queue.push(...batch.entries)
    }
    if (status === 401) throw new Failure('login')
    if (status === 403) throw new Failure('permission_denied')
    if ([412, 429].includes(status)) throw new Failure('verification')
    if (status !== 200) throw new Failure('execution_failed')
    return body
  }
  function guard(domain: string) {
    return `
      const domain = ${JSON.stringify(domain)};
      const u = new URL(await page.url());
      if (u.protocol !== 'https:' || u.port || u.username || u.password || !(u.hostname === domain || u.hostname.endsWith('.' + domain))) emit({status:403});
      else if (await page.evaluate(() => /安全验证|人机验证|验证码|captcha/i.test(document.title))) emit({status:412});
      else if (await page.evaluate(() => /请先登录|sign in required/i.test(document.title))) emit({status:401});
      else `
  }
  async function navigate(action: string, domain: string) {
    const raw = await read(action + guard(domain) + `
      emit({status:await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus || 200),
        body:await page.url()})`, domain)
    return z.string().parse(raw)
  }
  return {
    goto: (url, domain) => navigate('await page.goto(' + JSON.stringify(url) + ');', domain),
    reload: domain => navigate('await page.reload();', domain),
    async start(_domain, filter) {
      pattern = filter
      pending = []
      queue.length = 0
      await read('await page.cdp("Network.enable");await page.events();emit({status:200})')
    },
    capture: async () => queue.splice(0),
    cookies: (domain, names) => read(guard(domain) + `
      emit({status:200,body:await page.evaluate(names => document.cookie.split(/; */).map(pair => {
        const i = pair.indexOf('=');
        return {name:pair.slice(0,i),value:pair.slice(i+1)};
      }).filter(c => names.includes(c.name)),` + JSON.stringify(names) + ')})'),
    evaluate: (script, domain) => read(guard(domain) + `
      { const body=await page.evaluate(` + JSON.stringify(scopedScript(script)) + `);
        emit({status:[401,403,412,429].includes(body?.httpError)?body.httpError:200,body}) }`, script.startsWith('window.scrollBy(') ? domain : undefined),
    fetchJson: (url, domain, request) => read(guard(domain) + `
      emit(await page.evaluate(async ({url,ms,request}) => {
        const {method, headers, body} = request;
        const r=await fetch(url,{method,headers,body:typeof body==='string'?body:JSON.stringify(body),
          credentials:"include",redirect:"error",signal:AbortSignal.timeout(ms)});
        return {status:r.status,body:r.ok?await r.json():null};
      },` + JSON.stringify({ url, ms: task.remaining(), request }) + '))'),
  }
}

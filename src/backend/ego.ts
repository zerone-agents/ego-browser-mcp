import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Query } from '../adapters/types.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Task } from '../core/tasks/task.js'
import { browserRuntime } from './runtime.js'

export async function ego(script: string, timeout: number, signal?: AbortSignal): Promise<unknown> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.env.EGO_BIN || 'ego-browser',
      ['nodejs', '-e', script], { timeout, signal, maxBuffer: 8_000_000 })
    const line = (stdout + '\n' + stderr).split('\n').find(s => s.startsWith('MCP='))
    if (line) return JSON.parse(line.slice(4))
  } catch {
    signal?.throwIfAborted()
  }
  throw new Failure('browser_unavailable')
}

const emit = 'const emit = value => console.log("MCP=" + JSON.stringify(value));'
const response = z.object({ status: z.number(), body: z.unknown().optional() })

export async function egoBackend(task: Task, run = ego): Promise<Query> {
  const name = 'ego-mcp-' + task.id
  let allocated: number | undefined
  let handedOff = false
  // Register by unique name before allocation, including failure before receipt of the ID.
  task.own(name, async () => {
    if (handedOff) return
    const lookup = allocated ?? '(await listTaskSpaces()).find(s => s.name === ' + JSON.stringify(name) + ')?.id'
    await run(emit + 'const id=' + lookup + '; if(id != null) await (await taskSpace(id)).finish({keep:[]}); emit(true)', 5000)
  })
  // Drain allocation even on cancellation so late spaces can be released by ID.
  const space = z.int().positive().parse(await run(emit + 'emit((await taskSpace(' + JSON.stringify(name) + ')).spaceId)', Math.min(task.remaining(), 10000)))
  allocated = space
  const prefix = emit + 'const task=await taskSpace(' + space + '),page=task.page("p1");'
  async function read(script: string) {
    const raw = await run(prefix + script, task.remaining(), task.signal)
    const { status, body } = response.parse(raw)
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
      if (u.protocol !== 'https:' || u.port || !(u.hostname === domain || u.hostname.endsWith('.' + domain))) emit({status:403});
      else if (await page.evaluate(() => /安全验证|人机验证|验证码|captcha/i.test(document.title))) emit({status:412});
      else if (await page.evaluate(() => /请先登录|sign in required/i.test(document.title))) emit({status:401});
      else `
  }
  const adapter = await browserRuntime(task, {
    async goto(url, domain) {
      const raw = await read('await page.goto(' + JSON.stringify(url) + ');' + guard(domain) + `
        emit({status:await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus || 200),
          body:await page.url()})`)
      return z.string().parse(raw)
    },
    evaluate: (script, domain) => read(guard(domain) +
      'emit({status:200,body:await page.evaluate(' + JSON.stringify(script) + ')})'),
    fetchJson: (url, domain) => read(guard(domain) + `
      emit(await page.evaluate(async ({url,ms}) => {
        const r=await fetch(url,{credentials:"include",redirect:"error",signal:AbortSignal.timeout(ms)});
        return {status:r.status,body:r.ok?await r.json():null};
      },` + JSON.stringify({ url, ms: task.remaining() }) + '))'),
  })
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

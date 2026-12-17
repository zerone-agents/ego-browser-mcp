import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createServer } from '../../src/mcp/server.js'
import { Space } from '../../src/browser/space.js'
import { origins } from '../../src/browser/tools.js'

const site = 'https://www.npmjs.com'
const url = site + '/package/demo/access'
const ref = randomUUID()
const items = [{ name: 'Repository', role: 'text', ref }]
const target = { ref, impact: 'Configure publishing for demo' }
async function setup(form = true, timeout = 3000, idleMs = 5000) {
  const permissions = new Set([site])
  const state = { allow: true, blocked: '', fail: false, cleanup: false, failResume: false, revoke: false }
  const run = vi.fn(async (script: string, _timeout?: number, signal?: AbortSignal): Promise<unknown> => {
    if (script.includes('page.waitForTimeout(1000)')) {
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    if (script.includes('.finish(')) {
      if (state.cleanup) throw Error('private')
      return true
    }
    if (state.fail || (state.failResume && script.includes('waitForControl'))) throw Error('private')
    if (script.includes(')).spaceId')) return 123
    if (script.includes('page.snapshot()')) return 'a'.repeat(64)
    if (script.includes('task.newPage')) return 'p2'
    if (script.includes('Runtime.evaluate')) {
      if (state.blocked) return { blocked: state.blocked }
      if (script.includes('screenshot\\\"}')) return { items, image: 'YWJj' }
      return { items }
    }
    return true
  })
  const server = createServer(() => new Set(['browser.open']), vi.fn(), timeout, {
    origins: () => permissions,
    create: (id, title) => new Space(id, title, run),
    idleMs,
  })
  const client = new Client(
    { name: 'test', version: '1' },
    { capabilities: form ? { elicitation: { form: {} } } : {} },
  )
  const prompts: string[] = []
  if (form)
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      prompts.push(request.params.message)
      if (state.revoke) permissions.clear()
      return state.allow ? { action: 'accept', content: { approve: true } } : { action: 'decline' }
    })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  const call = async (op: string, args: object = {}) => {
    const response = await client.callTool({ name: 'browser.' + op, arguments: { ...args } })
    return z.looseObject({ code: z.string().nullable(), status: z.string() }).parse(response.structuredContent)
  }
  const start = async () => ({ sessionId: z.uuid().parse((await call('open', { url })).sessionId) })
  const done = () => run.mock.calls.filter(([s]) => s.includes('.finish(')).length
  return { client, permissions, call, start, run, done, state, prompts }
}

it('keeps browser grants separate and validates URLs and strict inputs before allocation', async () => {
  expect(origins({ EGO_BROWSER_ORIGINS: site + ',*,http://demo,https://*.example.org' })).toEqual(new Set([site]))
  expect(origins({ EGO_BROWSER_ORIGINS_FILE: '/missing/permissions', EGO_BROWSER_ORIGINS: site }).size).toBe(0)
  const { permissions, client, call, run } = await setup()
  const list = (await client.listTools()).tools
  expect(list).toHaveLength(12)
  expect(list.every((t) => t.name.startsWith('browser.') && t.inputSchema.additionalProperties === false)).toBe(
    true,
  )
  for (const input of [
    'file:///tmp/x',
    'javascript:alert(1)',
    site + '?token=s',
    site + '#x',
    'https://u:p@www.npmjs.com',
  ]) {
    expect(await call('open', { url: input })).toMatchObject({ code: 'invalid_arguments' })
  }
  expect(await call('open', { url, script: 'alert(1)' })).toMatchObject({ code: 'invalid_arguments' })
  expect(await call('evaluate')).toMatchObject({ code: 'unknown_tool' })
  expect(await call('open', { url: site + '.evil.net' })).toMatchObject({ code: 'permission_denied' })
  permissions.clear()
  expect((await client.listTools()).tools).toEqual([])
  expect(await call('open', { url })).toMatchObject({ code: 'permission_denied' })
  expect(run).not.toHaveBeenCalled()
})

it('isolates npm sessions, pauses, requires real client confirmation and reviews the form', async () => {
  const a = await setup(),
    b = await setup()
  const [id, other] = await Promise.all([a.start(), b.start()])
  expect(await a.call('snapshot', other)).toMatchObject({ code: 'invalid_session' })
  expect(await a.call('open', { url })).toMatchObject({ code: 'busy' })
  expect(await a.call('resume', id)).toMatchObject({ code: 'not_paused' })
  expect(await a.call('handoff', id)).toMatchObject({ status: 'handoff', handoffSpaceId: 123 })
  expect(await a.call('click', { ...id, ...target })).toMatchObject({ code: 'paused' })
  a.state.allow = false
  expect(await a.call('resume', id)).toMatchObject({ code: 'confirmation_required' })
  a.state.allow = true
  a.state.failResume = true
  expect(await a.call('resume', id)).toMatchObject({ code: 'paused' })
  a.state.failResume = false
  expect(await a.call('resume', id)).toMatchObject({ items })
  expect(await a.call('fill', { ...id, ...target, value: 'demo' })).toMatchObject({ status: 'ok' })
  expect(a.prompts.at(-1)).toContain('Repository')
  expect(await a.call('click', { ...id, ...target, approved: true })).toMatchObject({ code: 'invalid_arguments' })
  expect(await a.call('click', { ...id, ...target, ref: randomUUID() })).toMatchObject({ code: 'stale_ref' })
  a.state.allow = false
  const count = a.run.mock.calls.length
  expect(await a.call('click', { ...id, ...target })).toMatchObject({ code: 'confirmation_required' })
  expect(a.run).toHaveBeenCalledTimes(count)
  a.state.allow = true
  expect(await a.call('click', { ...id, ...target })).toMatchObject({ status: 'ok' })
  expect(a.prompts.at(-1)).toContain(target.impact)
  expect(await a.call('end', id)).toMatchObject({ status: 'ok' })
  expect(a.done()).toBe(1)
  expect(b.done()).toBe(0)
  b.permissions.clear()
  expect(await b.call('snapshot', other)).toMatchObject({ code: 'permission_denied' })
  expect(b.done()).toBe(1)
})

it('limits navigation and tab changes to owned labels, and returns masked screenshots', async () => {
  const { start, call, client } = await setup(false)
  const id = await start()
  const tabs = (mode: string, args = {}) => call('tabs', { ...id, mode, ...args })
  expect(await call('click', { ...id, ...target })).toMatchObject({ code: 'confirmation_required' })
  expect(await call('navigate', { ...id, url: 'https://other.com' })).toMatchObject({ code: 'permission_denied' })
  expect(await call('navigate', { ...id, url })).toMatchObject({ items })
  expect(await tabs('list')).toMatchObject({ tabs: ['p1'] })
  expect(await tabs('new')).toMatchObject({ code: 'invalid_arguments' })
  expect(await tabs('new', { url: 'https://other.com' })).toMatchObject({ code: 'permission_denied' })
  expect(await tabs('close', { tab: 'p1' })).toMatchObject({ code: 'invalid_arguments' })
  expect(await tabs('switch', { tab: 'p9' })).toMatchObject({ code: 'invalid_arguments' })
  expect(await tabs('new', { url })).toMatchObject({ active: 'p2' })
  expect(await tabs('switch', { tab: 'p1' })).toMatchObject({ active: 'p1' })
  expect(await tabs('close', { tab: 'p1' })).toMatchObject({ tabs: ['p2'], active: 'p2' })
  expect(await call('scroll', { ...id, delta: 120 })).toMatchObject({ items })
  expect(await call('wait', { ...id, ms: 1 })).toMatchObject({ items })
  const shot = await client.callTool({ name: 'browser.screenshot', arguments: id })
  expect(shot.content).toMatchObject([{ type: 'text' }, { type: 'image', data: 'YWJj' }])
  await client.close()
})

it.each(['login', 'verification', 'origin'])('preserves the handed-off space on %s', async (blocked) => {
  const a = await setup()
  const id = await a.start()
  a.state.blocked = blocked
  expect(await a.call('navigate', { ...id, url })).toMatchObject({ code: blocked, status: 'handoff' })
  expect(await a.call('end', id)).toMatchObject({ retainedByUser: true })
  expect(a.done()).toBe(0)
})

it('cleans up on errors, timeouts, idle expiry and disconnect, and permits recovery', async () => {
  const a = await setup(true, 100, 100)
  a.state.fail = true
  expect(await a.call('open', { url })).toMatchObject({ code: 'execution_failed' })
  expect(a.done()).toBe(1)
  a.state.fail = false
  const id = await a.start()
  const pending = a.call('wait', { ...id, ms: 1000 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(await a.call('snapshot', id)).toMatchObject({ code: 'busy' })
  expect(await pending).toMatchObject({ code: 'timeout' })
  expect(a.done()).toBe(2)
  await a.start()
  await vi.waitFor(() => expect(a.done()).toBe(3))
  a.state.cleanup = true
  expect(await a.call('end', await a.start())).toMatchObject({ code: 'cleanup_failed' })
  a.state.cleanup = false
  await a.start()
  await a.client.close()
  await vi.waitFor(() => expect(a.done()).toBe(5))
})

it('drains late allocations on cancellation without navigating', async () => {
  const a = await setup()
  const controller = new AbortController()
  let complete: (id: number) => void = () => {}
  const allocation = new Promise<number>((resolve) => {
    complete = resolve
  })
  a.run.mockImplementationOnce(() => allocation)
  const result = a.client.callTool({ name: 'browser.open', arguments: { url } }, undefined, {
    signal: controller.signal,
  })
  await vi.waitFor(() => expect(a.run).toHaveBeenCalled())
  controller.abort()
  await expect(result).rejects.toThrow()
  complete(42)
  await vi.waitFor(() => expect(a.done()).toBe(1))
  expect(a.run.mock.calls[1]?.[0]).toContain('id=42')
})

it('checks grants again after elicitation and rejects secret input before preview', async () => {
  const a = await setup()
  const id = await a.start()
  expect(await a.call('fill', { ...id, ...target, value: 'Bearer private' })).toMatchObject({
    code: 'invalid_arguments',
  })
  expect(a.prompts).toEqual([])
  a.state.revoke = true
  const count = a.run.mock.calls.length
  expect(await a.call('click', { ...id, ...target })).toMatchObject({ code: 'permission_denied' })
  expect(a.run).toHaveBeenCalledTimes(count + 1)
  expect(a.done()).toBe(1)
})

it('gives equal public titles distinct space names and keeps the session UUID private to the protocol', async () => {
  const a = await setup()
  const b = await setup()
  for (const title of [' ', 'x'.repeat(29), 'token 123456', 'https://example.org', 'a\nb', 'a\u202eb']) {
    expect(await a.call('open', { url, title })).toMatchObject({ code: 'invalid_arguments' })
  }
  expect(a.run).not.toHaveBeenCalled()
  const title = 'npm 发布配置'
  const first = await a.call('open', { url, title })
  const second = await b.call('open', { url, title })
  expect(first.spaceName).toMatch(/^MCP · npm 发布配置 · [A-Z0-9]{8}$/)
  expect(second.spaceName).not.toBe(first.spaceName)
  expect(a.run.mock.calls[0]?.[0]).toContain(first.spaceName)
  expect(a.run.mock.calls[0]?.[0]).not.toContain(first.sessionId)
  expect(await a.call('handoff', { sessionId: first.sessionId })).toMatchObject({ spaceName: first.spaceName })
  await a.client.close()
  await b.client.close()
})

it('defaults to the hostname without exposing the URL path', async () => {
  const a = await setup()
  const result = await a.call('open', { url })
  expect(result.spaceName).toMatch(/^MCP · npmjs\.com · [A-Z0-9]{8}$/)
  await a.client.close()
})

it('rejects invalid tab commands and unauthorized destinations before checking the live page', async () => {
  const a = await setup()
  const id = await a.start()
  a.state.blocked = 'login'
  a.run.mockClear()
  for (const args of [
    { mode: 'new' },
    { mode: 'list', url },
    { mode: 'close', tab: 'p1' },
    { mode: 'switch', tab: 'p9' },
  ]) {
    expect(await a.call('tabs', { ...id, ...args })).toMatchObject({ code: 'invalid_arguments' })
  }
  for (const op of ['tabs', 'navigate']) {
    expect(
      await a.call(op, { ...id, ...(op === 'tabs' && { mode: 'new' }), url: 'https://other.org' }),
    ).toMatchObject({ code: 'permission_denied' })
  }
  expect(a.run).not.toHaveBeenCalled()
  expect(await a.call('snapshot', id)).toMatchObject({ status: 'handoff', code: 'login' })
  await a.client.close()
})

it.each([true, false])('reports failed revocation cleanup even with discovery first (%s)', async (listFirst) => {
  const a = await setup()
  const id = await a.start()
  a.state.cleanup = true
  a.permissions.clear()
  if (listFirst) expect((await a.client.listTools()).tools).toEqual([])
  expect(await a.call('snapshot', id)).toMatchObject({ code: 'permission_denied', residual: [id.sessionId] })
  expect(a.done()).toBe(1)
  await a.client.close()
})

it.each(['snapshot', 'click'])('hands off when verification appears before %s', async (op) => {
  const a = await setup()
  const id = await a.start()
  a.state.blocked = 'verification'
  expect(await a.call(op, { ...id, ...(op === 'click' && target) })).toMatchObject({
    status: 'handoff',
    code: 'verification',
    handoffSpaceId: 123,
  })
  expect(await a.call('snapshot', id)).toMatchObject({ code: 'paused' })
  await a.client.close()
})

it.each(['login', 'verification', ''])('checks only the guard when snapshot fails: %s', async blocked => {
  const a = await setup()
  const id = await a.start()
  const run = a.run.getMockImplementation()
  if (!run) throw Error()
  const actions: string[] = []
  a.run.mockImplementation(async (script, timeout, signal) => {
    if (script.includes('page.snapshot()')) {
      actions.push('snapshot')
      throw Error('SDK snapshot failed')
    }
    if (script.includes('Runtime.evaluate')) {
      actions.push(script.includes(JSON.stringify('"action":"guard"').slice(1, -1)) ? 'guard' : 'unexpected')
      return blocked ? { blocked } : { applied: true }
    }
    return run(script, timeout, signal)
  })
  expect(await a.call('fill', { ...id, ...target, value: 'demo' })).toMatchObject({
    code: blocked || 'execution_failed', status: blocked ? 'handoff' : 'error',
  })
  expect(actions).toEqual(['snapshot', 'guard'])
  expect(a.done()).toBe(blocked ? 0 : 1)
  await a.client.close()
})

it.each(['click', 'fill'])('does not dispatch %s if the origin is revoked during the confirmed snapshot', async op => {
  const a = await setup()
  try {
    const id = await a.start()
    a.run.mockClear()
    a.run.mockImplementationOnce(async script => {
      expect(a.prompts).toHaveLength(1)
      expect(script).toContain('page.snapshot()')
      a.permissions.delete(site)
      return 'a'.repeat(64)
    })
    const args = { ...id, ...target, ...(op === 'fill' ? { value: 'demo' } : {}) }
    expect(await a.call(op, args)).toMatchObject({ code: 'permission_denied', residual: [] })
    expect(a.run.mock.calls.some(([script]) => script.includes('Runtime.evaluate'))).toBe(false)
    expect(a.done()).toBe(1)
    a.permissions.add(site)
    expect(await a.call('snapshot', id)).toMatchObject({ code: 'invalid_session' })
  } finally {
    await a.client.close()
  }
})

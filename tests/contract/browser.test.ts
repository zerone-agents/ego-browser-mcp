import { browserNames } from '../fixtures/expected-tools.mjs'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createServer } from '../../src/mcp/server.js'
import { Failure } from '../../src/core/cancellation/deadline.js'
import { Space } from '../../src/browser/space.js'

const site = 'https://www.npmjs.com'
const url = site + '/package/demo/access'
const ref = randomUUID()
const items = [{ name: 'Repository', role: 'text', ref }]
const target = { ref, impact: 'Configure publishing for demo' }
async function setup(timeout = 3000, idleMs = 5000) {
  const state = { blocked: '', fail: false, cleanup: false, failResume: false, failHandoff: false }
  const scene = vi.fn<() => unknown>()
  const run = vi.fn(async (script: string, _timeout?: number, signal?: AbortSignal): Promise<unknown> => {
    if (script.includes('page.waitForTimeout(1000)')) {
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    if (script.includes('.finish(')) {
      if (state.cleanup) throw Error('private')
      return true
    }
    if (state.failHandoff && script.includes('task.handOff()')) throw new Failure('browser_unavailable')
    if (state.fail || (state.failResume && script.includes('waitForControl'))) throw Error('private')
    if (script.includes(')).spaceId')) return 123
    if (script.includes('page.snapshot()')) return 'a'.repeat(64)
    if (script.includes('task.newPage')) return 'p2'
    if (script.includes('ego-mcp-scene')) return scene()
    if (script.includes('Runtime.evaluate')) {
      if (state.blocked) return { blocked: state.blocked, origin: 'https://example.com' }
      if (script.includes('screenshot\\\"}')) return { items, image: 'YWJj' }
      return { items }
    }
    return true
  })
  const server = createServer(vi.fn(), timeout, {
    create: (id, title) => new Space(id, title, run),
    idleMs,
  })
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  const call = async (op: string, args: object = {}) => {
    const response = await client.callTool({ name: 'browser.' + op, arguments: { ...args } })
    return z.looseObject({ code: z.string().nullable(), status: z.string() }).parse(response.structuredContent)
  }
  const start = async () => ({ sessionId: z.uuid().parse((await call('open', { url })).sessionId) })
  const done = () => run.mock.calls.filter(([s]) => s.includes('.finish(')).length
  return { client, call, start, run, done, state, scene }
}

it('lists browser tools by default and validates URLs before allocation', async () => {
  const { client, call, run } = await setup()
  const list = (await client.listTools()).tools.filter(t => t.name.startsWith('browser.'))
  expect(list.map(t => t.name).sort()).toEqual(browserNames)
  expect(list.every(t => t.inputSchema.additionalProperties === false)).toBe(true)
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
  expect(run).not.toHaveBeenCalled()
})

it('isolates npm sessions, pauses, resumes without elicitation and reviews the form', async () => {
  const a = await setup(),
    b = await setup()
  const [id, other] = await Promise.all([a.start(), b.start()])
  expect(await a.call('snapshot', other)).toMatchObject({ code: 'invalid_session' })
  expect(await a.call('open', { url })).toMatchObject({ code: 'busy' })
  expect(await a.call('resume', id)).toMatchObject({ code: 'not_paused' })
  expect(await a.call('handoff', id)).toMatchObject({ status: 'handoff', handoffSpaceId: 123 })
  expect(await a.call('click', { ...id, ...target })).toMatchObject({ code: 'paused' })
  a.state.failResume = true
  expect(await a.call('resume', id)).toMatchObject({ code: 'paused' })
  a.state.failResume = false
  expect(await a.call('resume', id)).toMatchObject({ items })
  expect(await a.call('fill', { ...id, ...target, value: 'demo' })).toMatchObject({ status: 'ok' })
  expect(await a.call('click', { ...id, ...target, approved: true })).toMatchObject({ code: 'invalid_arguments' })
  expect(await a.call('click', { ...id, ...target, ref: randomUUID() })).toMatchObject({ code: 'stale_ref' })
  expect(await a.call('click', { ...id, ...target })).toMatchObject({ status: 'ok' })
  expect(await a.call('end', id)).toMatchObject({ status: 'ok' })
  expect(a.done()).toBe(1)
  expect(b.done()).toBe(0)
  expect(await b.call('snapshot', other)).toMatchObject({ status: 'ok' })
  await b.call('end', other)
  expect(b.done()).toBe(1)
})

it('limits navigation and tab changes to owned labels, and returns masked screenshots', async () => {
  const { start, call, client } = await setup()
  const id = await start()
  const tabs = (mode: string, args = {}) => call('tabs', { ...id, mode, ...args })
  expect(await call('click', { ...id, ref })).toMatchObject({ status: 'ok' })
  expect(await call('navigate', { ...id, url: 'https://other.com' })).toMatchObject({ items })
  expect(await call('navigate', { ...id, url })).toMatchObject({ items })
  expect(await tabs('list')).toMatchObject({ tabs: ['p1'] })
  expect(await tabs('new')).toMatchObject({ code: 'invalid_arguments' })
  expect(await tabs('close', { tab: 'p1' })).toMatchObject({ code: 'invalid_arguments' })
  expect(await tabs('switch', { tab: 'p9' })).toMatchObject({ code: 'invalid_arguments' })
  expect(await tabs('new', { url: 'https://other.com' })).toMatchObject({ active: 'p2' })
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
  const a = await setup(100, 100)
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

it('rejects missing and sensitive fill values before dispatch', async () => {
  const a = await setup()
  const id = await a.start()
  expect(await a.call('fill', { ...id, ...target, value: 'Bearer private' })).toMatchObject({
    code: 'invalid_arguments',
  })
  expect(await a.call('fill', { ...id, ref })).toMatchObject({ code: 'invalid_arguments' })
  await a.client.close()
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

it('rejects invalid tab commands and invalid destinations before checking the live page', async () => {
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
      await a.call(op, { ...id, ...(op === 'tabs' && { mode: 'new' }), url: 'http://other.org' }),
    ).toMatchObject({ code: 'invalid_arguments' })
  }
  expect(a.run).not.toHaveBeenCalled()
  expect(await a.call('snapshot', id)).toMatchObject({ status: 'handoff', code: 'login' })
  await a.client.close()
})

it('keeps discovery side-effect free and reports failed cleanup on end', async () => {
  const a = await setup()
  const id = await a.start()
  a.state.cleanup = true
  await a.client.listTools()
  expect(a.done()).toBe(0)
  expect(await a.call('end', id)).toMatchObject({ code: 'cleanup_failed', residual: [id.sessionId] })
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

it.each(['click', 'fill'])('does not dispatch %s after cancellation during the snapshot', async op => {
  const a = await setup()
  const id = await a.start()
  a.run.mockClear()
  let finish = (_digest: string) => {}
  const snapshot = new Promise<string>(resolve => { finish = resolve })
  a.run.mockImplementationOnce(() => snapshot)
  const stop = new AbortController()
  const args = { ...id, ref, ...(op === 'fill' ? { value: 'demo' } : {}) }
  const result = a.client.callTool({ name: 'browser.' + op, arguments: args }, undefined, { signal: stop.signal })
  await vi.waitFor(() => expect(a.run).toHaveBeenCalled())
  stop.abort()
  await expect(result).rejects.toThrow()
  finish('a'.repeat(64))
  await vi.waitFor(() => expect(a.done()).toBe(1))
  expect(a.run.mock.calls.some(([script]) => script.includes('Runtime.evaluate'))).toBe(false)
  await a.client.close()
})

it('requires explicit pixels and validates gestures before touching the page', async () => {
  const { client, call, start, scene } = await setup()
  const id = await start()
  const canvas = randomUUID()
  for (const [op, args] of [
    ['key', { canvas, keys: ['w', 'w'] }],
    ['key', { canvas, keys: ['w'], durationMs: 3001 }],
    ['key', { canvas, keys: ['password'] }],
    ['pointer', { gesture: { type: 'drag', x: 1, y: 2 } }],
    ['screenshot', { canvas }],
    ['screenshot', { mode: 'masked', canvas }],
  ] as const)
    expect(await call(op, { ...id, ...args })).toMatchObject({ code: 'invalid_arguments' })
  expect(scene).not.toHaveBeenCalled()
  const area = { x: 0, y: 0, width: 1, height: 1 }
  const info = { viewport: area, devicePixelRatio: 1, canvases: [], pointerLocked: false }
  scene
    .mockReturnValueOnce({ info, area, origin: 'https://example.com' })
    .mockReturnValueOnce({ dispatched: true })
    .mockReturnValueOnce({ error: 'pointer_lock_unsupported' })
    .mockReturnValueOnce({ info, area, origin: 'https://example.com' })
    .mockReturnValueOnce({
      info,
      area,
      origin: 'https://example.org',
      image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    })
    .mockReturnValueOnce({ blocked: 'login' })
  expect(await call('canvas', id)).toMatchObject({ ...info, origin: 'https://example.com' })
  expect(await call('key', { ...id, canvas, keys: ['w'] })).toMatchObject({ dispatched: true })
  expect(await call('pointer', { ...id, gesture: { type: 'move', x: 5, y: 5, dx: 1, dy: 0 } })).toMatchObject(
    { code: 'pointer_lock_unsupported' },
  )
  const pixels = { ...id, mode: 'pixels' }
  expect(await call('screenshot', pixels)).toMatchObject({ code: 'screenshot_unavailable' })
  expect(await call('screenshot', pixels)).toMatchObject({
    pixelWidth: 1,
    pixelHeight: 1,
    mode: 'pixels',
    origin: 'https://example.org',
  })
  expect(await call('screenshot', pixels)).toMatchObject({ status: 'handoff', code: 'login' })
  expect(await call('canvas', id)).toMatchObject({ code: 'paused' })
  await call('end', id)
  await client.close()
})

it('rechecks a fresh document after dispatch and reports the new origin on handoff', async () => {
  const { client, call, start, scene, state } = await setup()
  const id = await start()
  scene.mockReturnValueOnce({ dispatched: true, origin: site })
  state.blocked = 'login'
  expect(await call('pointer', { ...id, gesture: { type: 'click', x: 10, y: 20 } })).toMatchObject({
    code: 'login',
    status: 'handoff',
    origin: 'https://example.com',
    dispatched: true,
  })
  await call('end', id)
  await client.close()
})

it('never reports successful dispatch when the current document cannot be checked', async () => {
  const { client, call, start, scene, state } = await setup()
  const id = await start()
  scene.mockImplementationOnce(() => {
    state.fail = true
    return { dispatched: true, origin: site }
  })
  const result = await call('key', { ...id, canvas: randomUUID(), keys: ['w'] })
  expect(result).toMatchObject({
    status: 'error',
    code: 'post_dispatch_unverified',
    dispatched: true,
    retryable: false,
  })
  expect(result).not.toHaveProperty('origin')
  state.fail = false
  await call('end', id)
  await client.close()
})

it.each(['recovered', 'failed'])(
  'preserves the challenge and reports input recovery: %s',
  async (inputRelease) => {
    const { client, call, start, scene } = await setup()
    const id = await start()
    scene.mockReturnValueOnce({
      origin: 'https://example.com',
      blocked: 'verification',
      dispatched: true,
      inputRelease,
    })
    const response = await call('key', { ...id, canvas: randomUUID(), keys: ['w'] })
    expect(response).toMatchObject({
      status: 'handoff',
      code: 'verification',
      origin: 'https://example.com',
      inputRelease,
    })
    if (inputRelease === 'failed') expect(response.residual).toEqual([id.sessionId])
    else expect(response).not.toHaveProperty('residual')
    await call('end', id)
    await client.close()
  },
)

it.each([
  { path: 'scene', cleanup: false, inputRelease: 'failed' },
  { path: 'guard', cleanup: true, inputRelease: 'recovered' },
  { path: 'guard', cleanup: false, inputRelease: 'recovered' },
])('keeps verification when handoff fails after $path (cleanup failure: $cleanup)', async ({ path, cleanup, inputRelease }) => {
  const { client, call, start, scene, state, done } = await setup()
  const id = await start()
  state.failHandoff = true
  state.cleanup = cleanup
  if (path === 'guard') state.blocked = 'verification'
  scene.mockReturnValueOnce({
    ...(path === 'scene' && { blocked: 'verification' }),
    origin: 'https://example.com', dispatched: true, inputRelease,
  })
  const response = await call('key', { ...id, canvas: randomUUID(), keys: ['w'] })
  expect(response).toMatchObject({
    status: 'error', code: 'verification', handoffError: 'browser_unavailable',
    cleanupFailed: cleanup, dispatched: true, retryable: false, inputRelease,
    residual: cleanup || inputRelease === 'failed' ? [id.sessionId] : [],
  })
  expect(response).not.toHaveProperty('handoffSpaceId')
  expect(response).not.toHaveProperty('action')
  expect(done()).toBe(1)
  expect(await call('resume', id)).toMatchObject({ code: 'invalid_session' })
  await client.close()
})

import { expect, it, vi } from 'vitest'
import { bridge } from '../../src/backend/bridge.js'
import { resolveTool } from '../../src/adapters/catalog.js'
import { collect } from '../../src/backend/capture.js'
import { egoPage } from '../../src/backend/ego.js'
import { runTask } from '../../src/core/tasks/task.js'
import { matchesTemplate } from '../../src/backend/scripts.js'
import { capabilityProbe } from '../../src/backend/capabilities.js'

const budget = { signal: new AbortController().signal, remaining: () => 5000 }
const domain = 'example.org'
const url = 'https://www.example.org/query'
const page = () => ({
  goto: vi.fn(async () => url), reload: vi.fn(async () => url),
  cookies: vi.fn(), start: vi.fn(), capture: vi.fn(), evaluate: vi.fn(), fetchJson: vi.fn(),
})

it('scopes tab operations to the current page, static names and read-only actions', async () => {
  const p = page()
  const tool = { ...resolveTool('linkedin.company'), domain, cookies: new Set(['sample']) }
  const tab = bridge(tool, p, action => action(), budget)
  expect(await tab.goto(url, { waitUntil: 'none' })).toEqual({ url })
  await tab.reload()
  expect(p.reload).toHaveBeenCalledWith(domain)
  p.cookies.mockResolvedValue([])
  await tab.cookie('sample', { domain: '.example.org' })
  expect(p.cookies).toHaveBeenCalledWith(domain, ['sample'])
  await tab.network.start('/query')
  p.capture.mockResolvedValue([])
  await tab.network.read()
  expect(p.capture).toHaveBeenCalledWith(domain)
  await tab.act({ action: 'scroll', direction: 'up', amount: 20 })
  await tab.act({ action: 'scroll', direction: 'down', amount: 20 })
  expect(p.evaluate.mock.calls).toEqual([['window.scrollBy(0,-20)',domain],['window.scrollBy(0,20)',domain]])
  for (const request of [
    tab.cookie('other'), tab.cookie('sample', { domain: 'org' }),
    tab.cookie('sample', { domain: 'other.org' }), tab.network.start(''),
    tab.evaluate('alert(1)'), tab.act({ action: 'click', direction: 'up', amount: 1 }),
    tab.act({ action: 'scroll', direction: 'other', amount: 1 }),
    ...[NaN,0,10001].map(amount => tab.act({ action: 'scroll', direction: 'up', amount })),
    tab.fetchJson('/x', { method: 'PUT' }), tab.fetchJson('/x', { headers: { Cookie: 'foo' } }),
    tab.fetchJson('/x', { body: [] }), tab.fetchJson('//other.org', { method: 'POST' }),
  ]) await expect(request).rejects.toThrow('permission_denied')
  expect(p.fetchJson).not.toHaveBeenCalled()
  const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: ['query'] }
  await tab.fetchJson('/query', post)
  expect(p.fetchJson).toHaveBeenCalledWith(url, domain, post)
})

it('accepts only data in template slots and module identifiers in literal imports', () => {
  const template = { before: 'read(', after: ')' }
  expect(matchesTemplate('read("x")', template)).toBe(true)
  for (const bad of ['read(4)', 'read("x");alert(1)', 'read("x");', 'other()']) {
    expect(matchesTemplate(bad, template)).toBe(false)
  }
  const modules = { modules: ["require('", "_Suffix')"] }
  expect(matchesTemplate("require('Query_1_Suffix')", modules)).toBe(true)
  expect(matchesTemplate("require('x');alert('x_Suffix')", modules)).toBe(false)
  for (const expr of ['input', 'input.trim()', 'input + 1']) {
    const probe = capabilityProbe('/', () => 'export default tab => tab.evaluate(\x60x\x24{' + expr + '}\x60)')
    expect(probe('x','y').unsupported.size).toBe(1)
  }
})

function event(method: string, requestId = '1', address = url, status = 200) {
  return { method: 'Network.' + method, params: {
    requestId, wallTime: 123, response: { status },
    request: { url: address, headers: { Cookie: 'private', 'X-Test': 'ok' }, method: 'POST', postData: 'example' },
  } }
}

it('drains only scoped traffic, carries incomplete requests and drops failed or redirected entries', async () => {
  const events = vi.fn().mockResolvedValueOnce([
    event('requestWillBeSent','2','http://example.org/query'),
    event('requestWillBeSent','3','https://example.org.evil/query'),
    event('requestWillBeSent','4','https://example.org/unrelated'),
    event('requestWillBeSent','5'), event('loadingFailed','5'),
    event('requestWillBeSent','6'), event('requestWillBeSent','6','https://elsewhere.org/query'),
    event('requestWillBeSent'), event('responseReceived'),
  ]).mockResolvedValueOnce([event('loadingFinished')])
  const cdp = vi.fn().mockResolvedValue({ body: 'ok', base64Encoded: false })
  const p = { events, cdp }
  const first = await collect(p, domain, 'query', [])
  expect(first.body?.pending).toHaveLength(1)
  expect(JSON.stringify(first)).not.toContain('private')
  const second = await collect(p, domain, 'query', first.body?.pending ?? [])
  expect(second.body).toMatchObject({ entries: [{ responseStatus: 200, requestHeaders: { 'X-Test': 'ok' },
    requestBodyPreview: 'example', responsePreview: 'ok', timestamp: 123000 }], pending: [] })
  events.mockResolvedValueOnce([event('requestWillBeSent'), event('responseReceived','1',url,403)])
  expect(await collect(p, domain, 'query', [])).toEqual({ status: 403 })
  const missing = event('requestWillBeSent')
  Reflect.deleteProperty(missing.params.request, 'postData')
  events.mockResolvedValueOnce([missing, event('loadingFinished')])
  cdp.mockRejectedValueOnce(Error())
  expect((await collect(p, domain, 'query', [])).body?.entries[0]?.requestBodyPreview).toBe('')
})

it('serializes scoped ego calls, drains capture and handles reload and cookie reads', async () => {
  const run = vi.fn().mockResolvedValueOnce({ status: 200 }).mockResolvedValueOnce({
    status: 200, body: url, batch: { entries: [1], pending: [] },
  }).mockResolvedValueOnce({ status: 200, body: [] }).mockResolvedValueOnce({ status: 200, body: {} }).mockResolvedValueOnce({ status: 200, body: url })
  const result = await runTask(new AbortController().signal, 2000, async task => {
    const p = egoPage(task, run, '')
    await p.start(domain, 'query')
    await p.goto(url, domain)
    expect(await p.capture(domain)).toEqual([1])
    expect(await p.capture(domain)).toEqual([])
    await p.cookies(domain, ['sample'])
    await p.evaluate("fetch('/query')", domain)
    return p.reload(domain)
  })
  expect(result).toMatchObject({ value: url })
  expect(run.mock.calls[3]?.[0]).toContain('globalThis.fetch')
  expect(run.mock.calls[2]?.[0]).toContain('["sample"]')
})

it('restricts fetch inside a trusted expression to the page and literal anonymous assets', async () => {
  const { runInNewContext } = await import('node:vm')
  const { scopedScript } = await import('../../src/backend/scripts.js')
  const fetch = vi.fn()
  const execute = (source: string) => runInNewContext(scopedScript(source), { URL, fetch, location: new URL(url) })
  expect(execute('3')).toBe(3)
  execute("fetch('/query', {method:'POST'})")
  expect(fetch).toHaveBeenCalledWith(url, { method: 'POST', redirect: 'error' })
  execute("(''.startsWith('https://static.example.org/'),fetch('https://static.example.org/a'))")
  expect(fetch).toHaveBeenCalledWith('https://static.example.org/a', expect.objectContaining({ credentials: 'omit' }))
  for (const source of ["fetch('https://other.org/')","fetch('https://bad@www.example.org/')","fetch('/',{method:'DELETE'})"]) {
    expect(() => execute(source)).toThrow()
  }
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('keeps a bounded, deduplicated network cursor for repeated adapter reads', async () => {
  const p = page()
  const tab = bridge({ ...resolveTool('reddit.search'), domain }, p, action => action(), budget)
  await tab.goto(url, { settleMs: 0 })
  expect(await tab.url()).toBe(url)
  await tab.title()
  expect(p.evaluate).toHaveBeenCalledWith('document.title', domain)
  expect(await tab.network.read()).toMatchObject({ entries: [], cursor: 0 })
  await tab.network.start('/query')
  const rows = Array.from({ length: 2001 }, (_, i) => ({ requestId: String(i), url }))
  p.capture.mockResolvedValueOnce(rows).mockResolvedValueOnce([rows.at(-1)]).mockResolvedValue([])
  expect(await tab.network.read({ limit: 1 })).toMatchObject({ cursor: 2, hasMore: true })
  expect(await tab.network.read({ afterSequence: 2000 })).toMatchObject({
    entries: [{ seq: 2001 }], cursor: 2001, hasMore: false,
  })
  expect(await tab.network.read({ pattern: 'absent' })).toMatchObject({ entries: [] })
})

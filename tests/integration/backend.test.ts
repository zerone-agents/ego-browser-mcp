import { afterEach, expect, it, vi } from 'vitest'
import { browserRuntime, siteUrl } from '../../src/backend/runtime.js'
import { loadAdapters } from '../../src/backend/upstream.js'
import { z } from 'zod'
import { Failure } from '../../src/core/cancellation/deadline.js'
import { catalog, resolveTool } from '../../src/adapters/catalog.js'
import { ego, egoBackend } from '../../src/backend/ego.js'
import { runTask } from '../../src/core/tasks/task.js'

const url = 'https://api.bilibili.com/x/web-interface/view'
const bvid = 'BV1rpWjevEip'
const args = { bvid, page: 2 }
const video = 'bilibili.video'
const signal = new AbortController().signal

afterEach(() => { vi.unstubAllEnvs() })

it('restricts requests to HTTPS on the declared domain and its subdomains', async () => {
  expect(siteUrl('bilibili.com', url)).toBe(url)
  expect(siteUrl('example.org', '/items', 'https://example.org/home')).toBe('https://example.org/items')
  for (const bad of ['invalid', 'https://example.org.evil.com', 'http://example.org', 'https://example.org:3000',
    'https://a:pwd@example.org', 'https://notexample.org', 'file:///tmp/file']) {
    expect(() => siteUrl('example.org', bad)).toThrow('permission_denied')
  }
  expect(() => resolveTool('unknown')).toThrow('unknown_tool')
  await expect(loadAdapters(new URL('file:///nonexistent/'))).rejects.toThrow('incompatible_runtime')
})

it('handles a missing CLI, a cancelled CLI and a missing receipt', async () => {
  vi.stubEnv('EGO_BIN', '/missing/ego-browser')
  await expect(ego('', 1000, signal)).rejects.toThrow('browser_unavailable')
  await expect(ego('', 1000, AbortSignal.abort())).rejects.toThrow()
  vi.stubEnv('EGO_BIN', '/bin/echo')
  await expect(ego('x\nMCP=77', 1000)).rejects.toThrow('browser_unavailable')
})

function mockPage(body: unknown) {
  return {
    cookies: vi.fn(), start: vi.fn(), capture: vi.fn(), reload: vi.fn(),
    goto: vi.fn(async (url: string) => url),
    evaluate: vi.fn(async (script: string) => script.includes('document.readyState')
      ? { href: 'https://example.org', chars: 2000 } : 'Title'),
    fetchJson: vi.fn(async () => body),
  }
}

it.each([
  [{ code: -352, message: '需要验证' }, 'verification'],
  [{ code: -101, message: 'login' }, 'login'],
  [{ code: -403, message: '权限' }, 'permission_denied'],
  [{ code: -500, message: 'private' }, 'execution_failed'],
] as const)('sanitizes upstream failures for %j', async (body, code) => {
  const result = await runTask(signal, 5000, async task => {
    const read = await browserRuntime(task, mockPage(body))
    return read(video, args)
  })
  expect(result).toMatchObject({ error: { code } })
  expect(JSON.stringify(result)).not.toContain('private')
})

it.each([[401,'login'], [403,'permission_denied'], [429,'verification'], [500,'execution_failed']] as const)(
  'stops when navigation returns %i', async (status, code) => {
    const run = vi.fn<typeof ego>().mockResolvedValueOnce(9).mockResolvedValueOnce({ status })
    const result = await runTask(signal, 5000, async task => (await egoBackend(task, run))(video, args))
    expect(run.mock.calls[2]?.[0]).toContain(status === 500 ? 'finish' : 'handOff')
    expect(result.handoffSpaceId).toBe(status === 500 ? undefined : 9)
    expect(result).toMatchObject({ error: { code } })
  })

it('locates an interrupted allocation by its unique task name', async () => {
  const run = vi.fn<typeof ego>().mockRejectedValue(Error('exit'))
  const result = await runTask(signal, 1000, task => egoBackend(task, run))
  expect(run.mock.calls[1]?.[0]).toContain('listTaskSpaces')
  expect(result.residual).toEqual(['ego-mcp-' + result.id])
})

it('drains a late allocation without scheduling a read and releases it once', async () => {
  const controller = new AbortController()
  const run = vi.fn<typeof ego>().mockImplementationOnce(async () => {
    controller.abort()
    controller.abort()
    return 42
  }).mockResolvedValue(true)
  const result = await runTask(controller.signal, 1000, async task => {
    const read = await egoBackend(task, run)
    return read(video, args)
  })
  expect(result).toMatchObject({ error: { code: 'cancelled' }, residual: [] })
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[1]?.[0]).toContain('id=42')
  expect(run.mock.calls[1]?.[0]).toContain('finish')
})

it('releases the space if browser handoff fails, preserving the challenge', async () => {
  const run = vi.fn<typeof ego>().mockResolvedValueOnce(10).mockResolvedValueOnce({ status: 412 })
    .mockRejectedValueOnce(Error('disconnected')).mockResolvedValueOnce(true)
  const result = await runTask(signal, 1000, async task => {
    const read = await egoBackend(task, run)
    return read(video, args)
  })
  expect(result).toMatchObject({ error: { code: 'verification' }, residual: [] })
  expect(result.handoffSpaceId).toBeUndefined()
  expect(run.mock.calls[3]?.[0]).toContain('finish')
})

it.each([
  ['frontpage', '/r/all.json'], ['popular', '/r/popular.json'], ['hot', '/hot.json'],
  ['search', '/r/test/search.json'], ['subreddit', '/r/test/new.json'],
])('executes built-in reddit.%s through the page backend', async (command, path) => {
  const run = vi.fn<typeof ego>()
    .mockResolvedValueOnce(8)
    .mockResolvedValueOnce({ status: 200, body: 'https://www.reddit.com/' })
    .mockResolvedValueOnce({ status: 200, body: { chars: 2000 } })
    .mockResolvedValueOnce({ status: 200, body: { data: {
      after: 't3_next', children: [{ kind: 't3', data: { title: 'Test', permalink: '/r/test/comments/1/' } }],
    } } })
    .mockResolvedValueOnce(true)
  const result = await runTask(signal, 5000, async task => {
    const read = await egoBackend(task, run)
    const name = 'reddit.' + command
    const params = command === 'search' ? { query: 'test', subreddit: 'test' }
      : command === 'subreddit' ? { subreddit: 'test', sort: 'new' } : {}
    return read(name, resolveTool(name).schema.parse(params))
  })
  expect(result).toMatchObject({ value: { rows: [{ title: 'Test', permalink: 'https://www.reddit.com/r/test/comments/1/' }], nextCursor: 't3_next' } })
  expect(run.mock.calls[1]?.[0]).toContain('https://www.reddit.com/')
  expect(run.mock.calls[3]?.[0]).toContain('https://www.reddit.com' + path + '?')
})

it.each([[{ data: { children: [] } }, 'no_results'], [{ error: 403 }, 'permission_denied']] as const)(
  'maps adapter errors for %j', async (body, code) => {
    const result = await runTask(signal, 5000, async task => {
      const read = await browserRuntime(task, mockPage(body))
      return read('reddit.hot', {})
    })
    expect(result).toMatchObject({ error: { code } })
  })

it('routes a newly discovered DOM reader using the upstream navigation and static evaluation', async () => {
  const page = mockPage(null)
  const evaluate = vi.fn(async (script: string) => script.includes('querySelectorAll')
    ? [{ topic: 'Sample' }] : page.evaluate(script))
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, { ...page, evaluate }))('twitter.trending', {}))
  expect(result).toMatchObject({ value: [{ topic: 'Sample' }] })
  expect(page.goto).toHaveBeenCalledWith('https://x.com/explore/tabs/trending', 'x.com')
  expect(page.fetchJson).not.toHaveBeenCalled()
})

it('preserves value results and rejects off-domain navigation before any read', async () => {
  const page = mockPage({ data: { display_name: 'test', title: 'Test' } })
  const call = () => runTask(signal, 5000, async task =>
    (await browserRuntime(task, page))('reddit.subreddit-info', { name: 'test' }))
  expect(await call()).toMatchObject({ value: { title: 'Test' } })
  page.goto.mockResolvedValueOnce('https://unrelated.example')
  expect(await call()).toMatchObject({ error: { code: 'permission_denied' } })
  expect(page.fetchJson).toHaveBeenCalledOnce()
})

it('supports the upstream rows and paging contract without site-specific mapping', async () => {
  const page = mockPage({ code: 0, data: { list: [{ bvid, title: 'Test' }], no_more: false } })
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, page))('bilibili.popular', { page: 3 }))
  expect(result).toMatchObject({ value: { rows: [{ bvid }], nextCursor: '4' } })
})

it.each([
  [-352, '请求被拦截', 'verification'],
  [-352, 'forbidden', 'verification'],
  [-412, '', 'verification'],
  [-403, '访问拒绝', 'permission_denied'],
  [-403, 'login', 'permission_denied'],
  [-101, '访问拒绝', 'login'],
] as const)('hands off HTTP 200 business error %i (%s) without finishing', async (code, message, expected) => {
  const run = vi.fn<typeof ego>()
    .mockResolvedValueOnce(13)
    .mockResolvedValueOnce({ status: 200, body: 'https://www.bilibili.com/' })
    .mockResolvedValueOnce({ status: 200, body: { chars: 2000 } })
    .mockResolvedValueOnce({ status: 200, body: { code, message } })
    .mockResolvedValueOnce(true)
  const task = await runTask(signal, 5000, async context => (await egoBackend(context, run))(video, args))
  expect(task).toMatchObject({ error: { code: expected }, handoffSpaceId: 13, residual: [] })
  expect(run.mock.calls.filter(([script]) => script.includes('handOff'))).toHaveLength(1)
  expect(run.mock.calls.some(([script]) => script.includes('finish'))).toBe(false)
})

it('preserves unknown metadata instead of substituting one part and zero seconds', async () => {
  const read = (data: object, input: Record<string, unknown>) =>
    runTask(signal, 5000, async task => (await browserRuntime(task, mockPage({ code: 0, data })))(video, input))
  expect(await read({ bvid }, { bvid })).toMatchObject({ value: [{ bvid, author: null, duration_s: null, parts: null }] })
  expect(await read({ bvid, videos: 1, duration: 240, pages: [{ page: 1, cid: 1 }] }, { bvid, page: 1 }))
    .toMatchObject({ value: [{ duration_s: null, parts: 1 }] })
})

it('passes only named cookie context to the pinned adapter and keeps it out of results', async () => {
  const p = mockPage({ elements: [{ entityUrn: 'urn:li:company:1', name: 'Sample' }] })
  p.cookies.mockResolvedValue([{ name: 'JSESSIONID', value: 'fixture-only' }])
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, p))('linkedin.company', { company: 'sample' }))
  expect(p.cookies).toHaveBeenCalledWith('linkedin.com', ['JSESSIONID'])
  expect(p.fetchJson).toHaveBeenCalledWith(expect.any(String), 'linkedin.com',
    expect.objectContaining({ headers: expect.objectContaining({ 'csrf-token': 'fixture-only' }) }))
  expect(result).toMatchObject({ value: [{ name: 'Sample' }] })
  expect(JSON.stringify(result)).not.toContain('fixture-only')
})

it('supports the real upstream network cursor before and after navigation', async () => {
  const p = mockPage([{ id: '1', name: 'Example' }])
  p.capture.mockResolvedValueOnce([]).mockResolvedValueOnce([{ url: 'https://discord.com/api/test',
    requestId: 'example', requestHeaders: { authorization: 'fixture-only' } }]).mockResolvedValue([])
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, p))('discord.servers', {}))
  expect(result).toMatchObject({ value: [{ name: 'Example' }] })
  expect(JSON.stringify(result)).not.toContain('fixture-only')
  expect(p.start).toHaveBeenCalledWith('discord.com', '/api/')
})

it('supports upstream constant extraction and scroll without offering clicks', async () => {
  const p = mockPage(null)
  let count = 0
  const evaluate = vi.fn(async (script: string) => script.includes('UserCell')
    ? [{ screen_name: String(++count) }] : p.evaluate(script))
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, { ...p, evaluate }))('twitter.followers', { user: 'example', limit: 2 }))
  expect(result).toMatchObject({ value: [{ screen_name: '1' }, { screen_name: '2' }] })
  expect(evaluate).toHaveBeenCalledWith('window.scrollBy(0,1200)', 'x.com')
})

it('runs an upstream read-only POST and a JSON-encoded data slot with an embedded helper', async () => {
  const p = mockPage([null, null, [[['^i', 1, 2]]]])
  const names = ['content-type','x-framework-xsrf-token','x-gmail-btai','x-gmail-storage-request','x-google-btd']
  p.capture.mockResolvedValueOnce([]).mockResolvedValueOnce([{
    requestId: 'a', url: 'https://mail.google.com/sync/u/0/i/bv?test', method: 'POST', responseStatus: 200,
    requestHeaders: Object.fromEntries(names.map(key => [key,'fixture'])),
    requestBodyPreview: JSON.stringify([[0,0,0,'in:anywhere']]),
  }]).mockResolvedValue([])
  const evaluate = async (script: string) => script.includes('parseBootstrapUserLabels') ? [] : p.evaluate(script)
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, { ...p, evaluate }))('gmail.labels', { account: 0 }))
  expect(p.fetchJson).toHaveBeenCalledWith('https://mail.google.com/sync/u/0/i/s?test','mail.google.com',
    expect.objectContaining({ method: 'POST', body: [] }))
  expect(result).toMatchObject({ value: [{ name: 'Inbox', unreadCount: 1, totalCount: 2 }] })
})

it('matches pinned module names and serialized form data through actual upstream code', async () => {
  const p = mockPage(null)
  const id = '12345678901'
  const user = { id, name: 'Example', url: 'https://www.facebook.com/example' }
  p.capture.mockResolvedValueOnce([]).mockResolvedValueOnce([{
    requestId: 'a', url: 'https://www.facebook.com/api/graphql/', method: 'POST', requestBodyPreview: 'example=1',
  }]).mockResolvedValue([])
  const evaluate = async (script: string) => {
    if (script.includes('providedVariables')) return { id: '123', provided: {} }
    if (script.includes('fetch(')) return { data: { user: { profile_header_renderer: { user } } } }
    return p.evaluate(script)
  }
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, { ...p, evaluate }))('facebook.profile', { username: id }))
  expect(result).toMatchObject({ value: [{ name: 'Example' }] })
})

it('matches the upstream serialized function and reads the network response timeline', async () => {
  const p = mockPage(null)
  const instructions = [{ type: 'TimelineTerminateTimeline', direction: 'Bottom' }]
  const responsePreview = JSON.stringify({ data: { search_by_raw_query: { search_timeline: { timeline: { instructions } } } } })
  p.capture.mockResolvedValueOnce([{
    url: 'https://x.com/i/api/graphql/sample/SearchTimeline', requestId: 'sample', timestamp: 2,
    requestBodyPreview: JSON.stringify({ rawQuery: 'example', product: 'Top' }), responseStatus: 200, responsePreview,
  }]).mockResolvedValue([])
  const evaluate = async (script: string) => script.includes('performance.timeOrigin')
    ? { url: 'https://x.com/search?q=example', document: 1 } : p.evaluate(script)
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, { ...p, evaluate }))('twitter.search', { query: 'example' }))
  expect(result).toMatchObject({ value: [] })
})

const invalidKeys = [
  '   ', 'https://example.org/', 'https://example.org/.png', 'https://example.org/?v=1', '  .png', 42, null, {},
]
const blockedSearch = [
  { code: -352, expected: 'verification' },
  { code: -412, expected: 'verification' },
  { code: -403, expected: 'permission_denied' },
  { code: -101, expected: 'login' },
  ...invalidKeys.flatMap(value => ['img_url', 'sub_url'].map(field => ({
    code: -101, expected: 'login', field, value,
    data: { wbi_img: { img_url: 'a.png', sub_url: 'b.png', [field]: value } },
  }))),
]

it.each(blockedSearch)(
  'stops at a blocked search preflight and hands off the task page (%j)', async preflight => {
    const { code, expected } = preflight
    const data = 'data' in preflight ? preflight.data : undefined
    const run = vi.fn<typeof ego>().mockImplementation(async script => {
      if (script.includes('spaceId')) return 17
      if (script.includes('page.goto')) return { status: 200, body: 'https://www.bilibili.com/' }
      if (script.includes('/nav')) return { status: 200, body: { code, data, message: 'blocked' } }
      if (script.includes('/search/type')) return { status: 200, body: { code: 0, data: { result: [{ title: 'unexpected' }] } } }
      if (script.includes('handOff') || script.includes('finish')) return true
      return { status: 200, body: { href: 'https://www.bilibili.com/', chars: 2000 } }
    })
    const result = await runTask(signal, 5000, async task =>
      (await egoBackend(task, run))('bilibili.search', { query: 'sample' }))
    expect(run.mock.calls.filter(([script]) => script.includes('await fetch('))).toHaveLength(1)
    expect(run.mock.calls.some(([script]) => script.includes('/search/type') || script.includes('finish'))).toBe(false)
    expect(run.mock.calls.filter(([script]) => script.includes('handOff'))).toHaveLength(1)
    expect(result).toMatchObject({ error: { code: expected }, handoffSpaceId: 17, residual: [] })
  })

it('stops malformed successful preflights without asking the user to log in', async () => {
  const p = mockPage({ code: 0, data: { wbi_img: { img_url: 'a.png', sub_url: ' ' } } })
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, p))('bilibili.search', { query: 'sample' }))
  expect(result).toMatchObject({ error: { code: 'execution_failed' } })
  expect(p.fetchJson).toHaveBeenCalledOnce()
})

it('keeps anonymous public searches when the preflight provides signing data', async () => {
  const p = mockPage({ code: 0, data: { result: [{ title: 'public' }] } })
  p.fetchJson.mockResolvedValueOnce({ code: -101, data: { wbi_img: { img_url: 'a.png', sub_url: 'b.png' } } })
  const result = await runTask(signal, 5000, async task =>
    (await browserRuntime(task, p))('bilibili.search', { query: 'sample' }))
  expect(result).toMatchObject({ value: [{ title: 'public' }] })
  expect(p.fetchJson).toHaveBeenCalledTimes(2)
})

it('leaves a pre-existing space alone when the generated name is taken', async () => {
  const run = vi.fn<typeof ego>().mockResolvedValue(null)
  const result = await runTask(signal, 1000, task => egoBackend(task, run, 'Example Search'))
  expect(result).toMatchObject({ error: { code: 'browser_unavailable' }, residual: [] })
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]?.[0]).toContain('MCP · Example Search · ')
})

it('isolates persistent SDK sessions and retires each started runtime once', async () => {
  const { sdkSession } = await import('../../src/backend/ego.js')
  const exec = vi.fn<typeof ego>().mockResolvedValue(true)
  const a = sdkSession(exec)
  const b = sdkSession(exec)
  await a.stop()
  await a.run('emit(1)', 300)
  await a.run('emit(2)', 200, signal)
  await b.run('emit(3)', 100)
  await a.stop()
  await a.stop()
  await b.stop()
  const ids = exec.mock.calls.map(c => c[3])
  expect(ids[0]).toBeTruthy()
  expect(ids[0]).not.toBe(ids[2])
  expect(ids).toEqual([ids[0], ids[0], ids[2], ids[0], ids[2]])
  expect(exec.mock.calls[3]?.[0]).toContain('process.exit(0)')
})

it('attempts both task and SDK cleanup on native startup failure', async () => {
  vi.stubEnv('EGO_BIN', '/missing/ego-browser')
  const result = await runTask(signal, 3000, task => egoBackend(task))
  expect(result).toMatchObject({ error: { code: 'browser_unavailable' } })
  expect(result.residual).toEqual(['ego-mcp-' + result.id, 'sdk-' + result.id])
})


it('enters all 109 real read adapters and stops at the first blocked navigation', async () => {
  const samples: Record<string, string> = {
    username: 'sample', name: 'sample', thread_or_recipient: '2-test', until: '2026-01-01T00:00:00Z',
  }
  expect(catalog.size).toBe(109)
  for (const [name, tool] of catalog) {
    const schema = z.toJSONSchema(tool.schema, { io: 'input' })
    const args = Object.fromEntries((schema.required ?? []).map(key => [key, samples[key] ?? '123456789012345678']))
    if (schema.properties?.channel) args.channel = '123456789012345678'
    const page = mockPage(null)
    page.start.mockResolvedValue(undefined)
    page.capture.mockResolvedValue([])
    page.goto.mockRejectedValue(new Failure('verification'))
    const outcome = await runTask(signal, 2000, async task => {
      const read = await browserRuntime(task, page)
      return read(name, tool.schema.parse(args))
    })
    expect(outcome, name).toMatchObject({ error: { code: 'verification' }, residual: [] })
    expect(page.goto, name).toHaveBeenCalledTimes(1)
    expect(page.fetchJson, name).not.toHaveBeenCalled()
  }
})

it.each(['render', 'cancel', 'timeout'])('waits for asynchronously rendered content: %s', async mode => {
  const controller = new AbortController()
  const page = mockPage(null)
  let ready = false
  const read = vi.fn(() => ready ? [{ topic: 'Late' }] : [])
  const evaluate = async (script: string) => {
    if (script.includes('querySelectorAll')) return read()
    return ready ? { chars: 2000 } : { chars: 7, loading: true, ready: 'complete' }
  }
  const timer = setTimeout(() => {
    if (mode === 'cancel') controller.abort()
    if (mode === 'render') ready = true
  }, 120)
  try {
    const result = await runTask(controller.signal, mode === 'timeout' ? 80 : 2000, async task =>
      (await browserRuntime(task, { ...page, evaluate }))('twitter.trending', {}))
    if (mode === 'render') expect(result).toMatchObject({ value: [{ topic: 'Late' }] })
    else {
      expect(result).toMatchObject({ error: { code: mode === 'cancel' ? 'cancelled' : 'timeout' } })
      expect(read).not.toHaveBeenCalled()
    }
  } finally { clearTimeout(timer) }
})

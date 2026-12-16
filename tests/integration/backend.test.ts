import { afterEach, expect, it, vi } from 'vitest'
import { browserRuntime, checkRead } from '../../src/backend/runtime.js'
import { loadRuntime } from '../../src/backend/upstream.js'
import { resolveTool } from '../../src/adapters/catalog.js'
import { ego, egoBackend } from '../../src/backend/ego.js'
import { runTask } from '../../src/core/tasks/task.js'

const url = 'https://api.bilibili.com/x/web-interface/view'
const bvid = 'BV1rpWjevEip'
const args = { bvid, page: 2 }
const video = 'bilibili.video'
const signal = new AbortController().signal

afterEach(() => { vi.unstubAllEnvs() })

it('limits the Runtime to four GET endpoints', async () => {
  const tool = resolveTool(video)
  checkRead(tool, url)
  expect(() => checkRead(tool, 'https://example.com')).toThrow()
  expect(() => checkRead(tool, url + 's')).toThrow()
  expect(() => checkRead(tool, url, { method: 'POST' })).toThrow()
  expect(() => checkRead(tool, url, { method: 'GET', body: {} })).toThrow()
  await expect(loadRuntime(new URL('file:///nonexistent/'))).rejects.toThrow('incompatible_runtime')
})

it('handles a missing CLI, a cancelled CLI and a missing receipt', async () => {
  vi.stubEnv('EGO_BIN', '/missing/ego-browser')
  await expect(ego('', 1000, signal)).rejects.toThrow('browser_unavailable')
  await expect(ego('', 1000, AbortSignal.abort())).rejects.toThrow()
  vi.stubEnv('EGO_BIN', '/bin/echo')
  await expect(ego('x', 1000)).rejects.toThrow('browser_unavailable')
  expect(await ego('x\nMCP=77', 1000)).toBe(77)
})

it('runs pinned search, ranking and video adapters and preserves absent part fields', async () => {
  const run = vi.fn<typeof ego>()
    .mockResolvedValueOnce(7)
    .mockResolvedValueOnce({ status: 200 })
    .mockResolvedValueOnce({ status: 200, body: { code: -101, data: { wbi_img: { img_url: 'a', sub_url: 'b' } } } })
    .mockResolvedValueOnce({ status: 200, body: { code: 0, data: { result: [{ bvid }] } } })
    .mockResolvedValueOnce({ status: 200, body: { code: 0, data: { list: [{ bvid }] } } })
    .mockResolvedValueOnce({ status: 200, body: { code: 0, data: { bvid, duration: 120, pages: [{page: 2, cid: 500001658674168}] } } })
    .mockResolvedValueOnce({ status: 200, body: { code: 0, data: { bvid, duration: 120 } } })
    .mockResolvedValueOnce(true)
  const result = await runTask(signal, 5000, async task => {
    const read = await egoBackend(task, run)
    return [
      await read('bilibili.search', { query: 'test' }),
      await read('bilibili.ranking', {}),
      await read(video, args),
      await read(video, { bvid }),
    ]
  })
  expect(result).toMatchObject({ residual: [], value: [
    [{ bvid }], [{ bvid }], [{ bvid, duration_s: undefined, parts: undefined, cid: 500001658674168 }],
    [{ duration_s: 120 }],
  ] })
  expect(run.mock.calls.at(-1)?.[0]).toContain('id=7')
})

it.each([
  [null, 'invalid_response'], [{ code: -404 }, 'no_results'], [{ code: -500 }, 'execution_failed'],
  [{ code: -352 }, 'verification'], [{ code: -101 }, 'login'], [{ code: -403 }, 'permission_denied'], [{ code: 0, data: null }, 'invalid_response'],
  [{ code: 0, data: { bvid, pages: [] } }, 'execution_failed'],
] as const)('classifies upstream %j', async (body, code) => {
  const result = await runTask(signal, 5000, async task => {
    const read = await browserRuntime(task, async () => body)
    return read(video, args)
  })
  expect(result).toMatchObject({ error: { code } })
})

it.each([403, 500, 200])('reads only the fixed public page and handles HTTP %i', async status => {
  const run = vi.fn<typeof ego>().mockResolvedValueOnce(9).mockResolvedValueOnce({ status, body: [] })
  const result = await runTask(signal, 5000, async task => {
    const read = await egoBackend(task, run)
    return read(video, { ...args, mode: 'public_page' })
  })
  expect(run.mock.calls[1]?.[0]).toContain('https://www.bilibili.com/video/' + bvid + '?p=2')
  expect(result.handoffSpaceId).toBe(status === 403 ? 9 : undefined)
  expect(run.mock.calls[2]?.[0]).toContain(status === 403 ? 'handOff' : 'finish')
  expect(result).toMatchObject(status === 200 ? { value: [] } :
    { error: { code: status === 403 ? 'permission_denied' : 'execution_failed' } })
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
])('executes built-in reddit.%s through the GET-only page backend', async (command, path) => {
  const run = vi.fn<typeof ego>()
    .mockResolvedValueOnce(8)
    .mockResolvedValueOnce({ status: 200 })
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
  expect(run.mock.calls[2]?.[0]).toContain('https://www.reddit.com' + path + '?')
})

it.each([[{ data: { children: [] } }, 'no_results'], [{ error: 403 }, 'login']] as const)(
  'maps adapter errors for %j', async (body, code) => {
    const result = await runTask(signal, 5000, async task => {
      const read = await browserRuntime(task, async () => body)
      return read('reddit.hot', {})
    })
    expect(result).toMatchObject({ error: { code } })
  })

it('denies cross-site and cross-command URLs even on trusted domains', () => {
  expect(() => checkRead(resolveTool('reddit.hot'), url)).toThrow('permission_denied')
  expect(() => checkRead(resolveTool('bilibili.search'), url)).toThrow('permission_denied')
  expect(() => resolveTool('reddit.save')).toThrow('unknown_tool')
})

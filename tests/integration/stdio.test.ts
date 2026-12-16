import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { metadata } from '../../src/package.js'
import { beforeAll, expect, it } from 'vitest'

beforeAll(() => {
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'])
}, 30000)

function launch(entry = 'tests/fixtures/offline.mjs', grants = 'bilibili.video', extended = '', file = '') {
  const child = spawn(process.execPath, [entry], { env: {
    ...process.env, EGO_BROWSER_ORIGINS:'', EGO_BROWSER_ORIGINS_FILE:file, EGO_BIN: '/missing/ego-browser', EGO_GRANTS: grants, EGO_ADAPTER_GRANTS: extended,
  } })
  const closed = once(child, 'close')
  const stdout = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const stderr = createInterface({ input: child.stderr })[Symbol.asyncIterator]()
  function send(method: string, params: object, id?: number) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n')
  }
  async function receive(id: number) {
    const line = await stdout.next()
    expect(line.done).toBe(false)
    const message: unknown = JSON.parse(line.value)
    expect(message).toMatchObject({ id, jsonrpc: '2.0' })
    return message
  }
  async function diagnostic(pattern: RegExp) {
    for (;;) {
      const line = await stderr.next()
      if (line.done) throw Error('missing diagnostic')
      if (pattern.test(line.value)) return line.value
    }
  }
  async function initialize() {
    send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, 1)
    expect(await receive(1)).toMatchObject({ result: {
      serverInfo: { name: 'ego-browser-mcp', version: metadata.version },
      instructions: expect.stringContaining('handoff'),
    } })
    send('notifications/initialized', {})
    send('tools/list', {}, 2)
    return receive(2)
  }
  const search = (id: number, query: string) => send('tools/call', { name: 'bilibili.search', arguments: { query } }, id)
  return { child, closed, send, receive, initialize, search, diagnostic }
}

it('keeps stdout clean and cancels only the selected request, including on EOF', async () => {
  const { child, closed, send, receive, initialize, search, diagnostic } = launch()
  try {
    await initialize()
    send('tools/call', { name: 'reddit.search', arguments: { query: 'test' } }, 20)
    expect(await receive(20)).toMatchObject({ result: { structuredContent: {
      status: 'ok', path: ['reddit.search'], nextCursor: 't3_example',
      sources: ['https://www.reddit.com/r/test/comments/example/'],
    } } })
    search(3, 'wait')
    const id = (await diagnostic(/^waiting /)).split(' ')[1]
    search(4, 'Python 入门')
    expect(await receive(4)).toMatchObject({ result: { structuredContent: { status: 'ok' } } })
    send('notifications/cancelled', { requestId: 3 })
    expect(await diagnostic(new RegExp('released ' + id))).toContain(id)
    search(5, 'Python 入门')
    expect(await receive(5)).toMatchObject({ result: { structuredContent: { status: 'ok' } } })
    search(6, 'wait')
    const last = (await diagnostic(/^waiting /)).split(' ')[1]
    child.stdin.end()
    expect(await diagnostic(/^released /)).toContain(last)
    expect(await closed).toEqual([0, null])
  } finally { child.kill() }
})

it('restarts the actual executable after abnormal exit and diagnoses an unavailable browser', async () => {
  const first = launch('dist/main.js')
  try { await first.initialize() } finally { first.child.kill('SIGKILL') }
  expect(await first.closed).toEqual([null, 'SIGKILL'])
  const app = launch('dist/main.js')
  try {
    expect(await app.initialize()).toMatchObject({ result: { tools: [{ name: 'bilibili.video' }] } })
    app.send('tools/call', { name: 'bilibili.video', arguments: { bvid: 'BV1Jgf6YvE8e' } }, 3)
    expect(await app.receive(3)).toMatchObject({ result: { structuredContent: { code: 'browser_unavailable' } } })
    app.child.stdin.end()
    expect(await app.closed).toEqual([0, null])
  } finally { app.child.kill() }
})

it('does not activate previously ignored grants without explicit migration', async () => {
  for (const extended of ['', 'reddit.saved']) {
    const app = launch('dist/main.js', 'bilibili.video,bilibili.history,reddit.saved', extended)
    try {
      const tools = [{ name: 'bilibili.video' }, ...(extended ? [{ name: 'reddit.saved' }] : [])]
      expect(await app.initialize()).toMatchObject({ result: { tools } })
      app.send('tools/call', { name: 'bilibili.history', arguments: {} }, 3)
      expect(await app.receive(3)).toMatchObject({ result: { structuredContent: { code: 'permission_denied' } } })
    } finally { app.child.stdin.end(); await app.closed }
  }
})

it('rejects page-dependent arguments over stdio before contacting ego-lite', async () => {
  const app = launch('dist/main.js', '', 'discord.channels,twitter.search')
  try {
    await app.initialize()
    for (const [id, name, args] of [
      [3, 'twitter.search', { query: 'test', cursor: 'stale' }],
      [4, 'discord.channels', {}],
    ] as const) {
      app.send('tools/call', { name, arguments: args }, id)
      const reply = await app.receive(id)
      expect(reply).toMatchObject({ result: { structuredContent: { status: 'error', code: 'invalid_arguments', path: [] } } })
      expect(reply).not.toHaveProperty('result.structuredContent.handoffSpaceId')
    }
  } finally { app.child.stdin.end(); await app.closed }
})

it('reloads browser origins for both discovery and dispatch in a running stdio process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ego-mcp-grants-'))
  const file = join(dir, 'origins')
  const url = 'https://www.npmjs.com'
  writeFileSync(file, url)
  const app = launch('dist/main.js', '', 'browser.open', file)
  try {
    expect(await app.initialize()).toMatchObject({ result: {
      tools: expect.arrayContaining([expect.objectContaining({ name: 'browser.open' })]),
    } })
    writeFileSync(file, '')
    app.send('tools/call', { name: 'browser.open', arguments: { url } }, 3)
    expect(await app.receive(3)).toMatchObject({ result: { structuredContent: { code: 'permission_denied' } } })
    app.send('tools/list', {}, 4)
    expect(await app.receive(4)).toMatchObject({ result: { tools: [] } })
  } finally {
    app.child.stdin.end()
    await app.closed
    rmSync(dir, { recursive: true })
  }
})

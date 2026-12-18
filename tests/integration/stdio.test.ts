import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { toolNames } from '../fixtures/expected-tools.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { metadata } from '../../src/package.js'
import { beforeAll, expect, it } from 'vitest'

beforeAll(() => {
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'])
}, 30000)

function launch(entry = 'tests/fixtures/offline.mjs', env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [entry], { env: {
    PATH: process.env.PATH, EGO_BIN: '/missing/ego-browser', ...env,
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
    send('tools/call', { name: 'browser.open', arguments: { url: 'https://example.org' } }, 19)
    expect(await receive(19)).toMatchObject({ result: { structuredContent: { code: 'browser_unavailable' } } })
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
    expect(await app.initialize()).toMatchObject({ result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'bilibili.video' })]) } })
    app.send('tools/call', { name: 'bilibili.video', arguments: { bvid: 'BV1Jgf6YvE8e' } }, 3)
    expect(await app.receive(3)).toMatchObject({ result: { structuredContent: { code: 'browser_unavailable' } } })
    app.child.stdin.end()
    expect(await app.closed).toEqual([0, null])
  } finally { app.child.kill() }
})

it.each([{}, {
  EGO_GRANTS: 'bilibili.search', EGO_ADAPTER_GRANTS: 'reddit.reply',
  EGO_BROWSER_ORIGINS: 'https://old.example', EGO_BROWSER_ORIGINS_FILE: '/missing/origins',
}])('exposes the complete catalog and browser without consulting legacy settings', async env => {
  const app = launch('dist/main.js', env)
  try {
    const response = await app.initialize()
    const { result } = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) }).parse(response)
    expect(result.tools.map(t => t.name).sort()).toEqual(toolNames)
    for (const [id, name, args] of [
      [3, 'browser.open', { url: 'https://example.org' }],
      [4, 'reddit.search', { query: 'test' }],
    ] as const) {
      app.send('tools/call', { name, arguments: args }, id)
      expect(await app.receive(id)).toMatchObject({ result: { structuredContent: { code: 'browser_unavailable' } } })
    }
  } finally { app.child.stdin.end(); await app.closed }
})

it('rejects page-dependent arguments over stdio before contacting ego-lite', async () => {
  const app = launch('dist/main.js')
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

it('loads independent read plugins only on opt-in and protects reserved namespaces', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ego-plugins-'))
  const add = (site: string, name: string, run: string, access = 'read') => {
    mkdirSync(join(dir, site), { recursive: true })
    writeFileSync(join(dir, site, name + '.js'), `export default {
      description: 'Example', domain: 'example.org', access: '${access}',
      args: [{ name: 'term', type: 'string', required: true }],
      async run({ tab, args }) { ${run} }
    }`)
  }
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    add('sample', 'lookup', 'await tab.goto("https://example.org"); return [{ term: args.term }]')
    add('sample', 'write', 'return []', 'write')
    add('sample', 'click', 'return tab.click("x")')
    add('sample', '_helper', 'return []')
    add('browser', 'open', 'return []')
    add('reddit', 'search', 'return []')
    symlinkSync('lookup.js', join(dir, 'sample', 'alias.js'))
    for (const enabled of [false, true, false]) {
      const app = launch('tests/fixtures/offline.mjs', enabled ? { EGO_ADAPTER_DIR: dir } : {})
      try {
        const response = await app.initialize()
        const { result } = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) }).parse(response)
        expect(result.tools.map(t => t.name).sort()).toEqual(enabled ? [...toolNames, 'sample.lookup'].sort() : toolNames)
        app.send('tools/call', { name: 'sample.lookup', arguments: { term: 'hello' } }, 3)
        expect(await app.receive(3)).toMatchObject({ result: { structuredContent: enabled
          ? { status: 'ok', data: [{ term: 'hello' }], residual: [] } : { code: 'unknown_tool' } } })
        app.send('tools/call', { name: 'reddit.search', arguments: { query: 'test' } }, 4)
        expect(await app.receive(4)).toMatchObject({ result: { structuredContent: { status: 'ok', nextCursor: 't3_example' } } })
      } finally { app.child.stdin.end(); await app.closed }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

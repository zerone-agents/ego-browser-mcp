import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

const live = process.argv.includes('--live')
const entry = resolve(live ? 'dist/main.js' : 'tests/fixtures/offline.mjs')
const home = await mkdtemp(resolve(tmpdir(), 'codex-ego-'))
const config = { command: process.execPath, args: [entry], env: {
  ...(live ? {} : { EGO_TEST_CRASH: '1' }),
  EGO_BIN: process.env.EGO_BIN || 'ego-browser',
} }
const child = spawn('codex', ['app-server'], { env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe','pipe','inherit'] })
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let id = 0
async function call(method, params) {
  child.stdin.write(JSON.stringify({ id: ++id, method, params }) + '\n')
  for (;;) {
    const { value, done } = await lines.next()
    if (done) throw Error('Codex exited')
    const reply = JSON.parse(value)
    if (reply.id !== id) continue
    if (reply.error) throw Error(reply.error.message)
    return reply.result
  }
}
async function connect() {
  const { thread } = await call('thread/start', { ephemeral: true, config: { mcp_servers: { ego: config } } })
  const { data } = await call('mcpServerStatus/list', { threadId: thread.id, serverName: 'ego' })
  const names = Object.keys(data.find(s => s.name === 'ego')?.tools ?? {})
  console.log('Discovered tools:', names.length)
  assert.equal(names.length, 115)
  for (const name of ['browser.open', 'bilibili.ranking', 'bilibili.search', 'bilibili.video', 'reddit.search'])
    assert(names.includes(name))
  assert(!names.includes('reddit.reply'))
  return query => call('mcpServer/tool/call', {
    threadId: thread.id, server: 'ego', tool: 'bilibili.search', arguments: { query },
  })
}

const timer = setTimeout(() => child.kill(), 90000)
try {
  await call('initialize', { clientInfo: { name: 'ego_test', version: '1' }, capabilities: { experimentalApi: true } })
  child.stdin.write('{"method":"initialized"}\n')
  const search = await connect()
  for (let i = 0; i < 2; i++) {
    const { structuredContent: report } = await search('Python 入门')
    console.log(report?.status, report?.elapsedMs, report?.code, report?.data.map(row => row.bvid))
    assert.equal(report?.status, 'ok')
  }
  if (!live) {
    const crash = await search('test-exit').catch(() => ({ isError: true }))
    assert.equal(crash.isError, true)
    const restart = await connect()
    assert.equal((await restart('Python 入门')).structuredContent?.status, 'ok')
    console.log('New Codex thread recovered after fixture exit')
  }
} finally {
  child.stdin.end()
  clearTimeout(timer)
}

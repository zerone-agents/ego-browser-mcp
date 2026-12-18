import { readNames, toolNames, watchaNames } from '../tests/fixtures/expected-tools.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'))
const tarball = resolve('release', name.slice(1).replace('/', '-') + '-' + version + '.tgz')
const cwd = mkdtempSync(join(tmpdir(), 'ego-mcp-smoke-'))
const exec = (cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 180000 }).trim()
try {
  writeFileSync(join(cwd, 'package.json'), '{"private":true}')
  exec('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball])
  const root = join(cwd, 'node_modules', name)
  const bin = join(cwd, 'node_modules/.bin/ego-browser-mcp')
  assert.equal(exec(bin, ['--version']), version)
  const skill = exec(bin, ['--skill-path'])
  assert.equal(realpathSync(skill), realpathSync(join(root, 'skills/ego-browser-mcp')))
  exec('tar', ['-xzf', resolve('release/ego-browser-mcp-skill-' + version + '.tar.gz')])
  for (const path of ['SKILL.md','references/workflows.md','references/troubleshooting.md','agents/openai.yaml']) {
    assert.deepEqual(readFileSync(join(skill, path)), readFileSync(join(cwd, 'ego-browser-mcp', path)))
  }
  const backend = await import(pathToFileURL(join(root, 'dist/backend/upstream.js')))
  const { dir } = backend.adapters
  assert.equal(realpathSync(dir), realpathSync(join(root, 'vendor/browsermcp/adapters')))
  const { browserRuntime } = await import(pathToFileURL(join(root, 'dist/backend/runtime.js')))
  const { runTask } = await import(pathToFileURL(join(root, 'dist/core/tasks/task.js')))
  let requests = 0
  const result = await runTask(new AbortController().signal, 5000, async task => {
    const read = await browserRuntime(task, {
      goto: async url => url,
      evaluate: async () => ({ href: 'https://www.bilibili.com/', chars: 2000 }),
      fetchJson: async () => { requests++; return { code: -352 } },
    })
    return read('bilibili.search', { query: 'offline' })
  })
  assert.equal(result.error?.code, 'verification')
  assert.equal(requests, 1)
  for (const enabled of [false, true]) {
    const env = { PATH: process.env.PATH }
    const extra = enabled ? watchaNames : []
    if (enabled) env.EGO_ADAPTER_DIR = resolve('plugins')
    const client = new Client({ name: 'package-test', version })
    try {
      await client.connect(new StdioClientTransport({
        command: bin, cwd, env,
      }))
      assert.equal(client.getServerVersion().version, version)
      assert.ok(client.getInstructions())
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map(t => t.name).sort(), [...toolNames, ...extra].sort())
      assert.deepEqual(tools.filter(t => t.annotations?.readOnlyHint).map(t => t.name).sort(), [...readNames, ...extra].sort())
      const schema = name => tools.find(tool => tool.name === name).inputSchema
      assert(schema('discord.channels').required.includes('guild'))
      assert(!('cursor' in schema('twitter.search').properties))
      const reply = await client.callTool({ name: 'bilibili.video', arguments: { bvid: 'sample', page: 0 } })
      assert.equal(reply.structuredContent.code, 'invalid_arguments')
    } finally { await client.close() }
  }
  // Removing the bundled manifest must never switch to unpatched source metadata.
  rmSync(join(dir, 'manifest.json'))
  await assert.rejects(backend.loadAdapters(), /incompatible_runtime/)
  console.log('Installed package, Skill, patched adapters and stdio checks passed:', name, version)
} finally {
  rmSync(cwd, { recursive: true, force: true })
}

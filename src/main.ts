#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { metadata, packageRoot } from './package.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

if (process.argv.length > 2) {
  const flag = process.argv[2]
  if (flag === '--version') console.log(metadata.version)
  else if (flag === '--skill-path') console.log(fileURLToPath(new URL('skills/ego-browser-mcp', packageRoot)))
  else console.error('Usage: ego-browser-mcp [--version | --skill-path | --help]')
  process.exit(flag === '--version' || flag === '--skill-path' || flag === '--help' ? 0 : 1)
}

// Reserve stdout for the transport, including during lazy Runtime imports.
console.log = console.info = console.debug = () => {}
const { egoBackend } = await import('./backend/ego.js')
const { createServer } = await import('./mcp/server.js')
const { configuredGrants } = await import('./core/permissions/commands.js')
const { origins } = await import('./browser/tools.js')
const timeout = Number(process.env.EGO_TIMEOUT_MS ?? 30000)
if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300000) throw new Error('Invalid EGO_TIMEOUT_MS')
const server = createServer(
  () => configuredGrants(process.env),
  (task, title) => egoBackend(task, undefined, title), timeout, { origins: () => origins(process.env) },
)
const close = () => { void server.close() }
process.stdin.once('end', close)
process.once('SIGTERM', close)
process.once('SIGINT', close)
await server.connect(new StdioServerTransport())

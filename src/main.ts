import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

// Reserve stdout for the transport, including during lazy Runtime imports.
console.log = console.info = console.debug = () => {}
const { egoBackend } = await import('./backend/ego.js')
const { createServer } = await import('./mcp/server.js')
const { configuredGrants } = await import('./core/permissions/commands.js')
const timeout = Number(process.env.EGO_TIMEOUT_MS ?? 30000)
if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300000) throw new Error('Invalid EGO_TIMEOUT_MS')
const server = createServer(
  () => configuredGrants(process.env),
  egoBackend, timeout,
)
const close = () => { void server.close() }
process.stdin.once('end', close)
process.once('SIGTERM', close)
process.once('SIGINT', close)
await server.connect(new StdioServerTransport())

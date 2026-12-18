import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from '../../dist/mcp/server.js'
import { browserRuntime } from '../../dist/backend/runtime.js'
import { Failure } from '../../dist/core/cancellation/deadline.js'
import { sample } from './sample.mjs'

const server = createServer(async task => {
  task.own('fixture', async () => console.error('released', task.id))
  return browserRuntime(task, {
    goto: async url => url,
    evaluate: async () => ({ href: 'https://example.org/', chars: 2000 }),
    fetchJson: async url => {
      const query = new URL(url).searchParams.get('keyword')
      if (process.env.EGO_TEST_CRASH === '1' && query === 'test-exit') process.exit(70)
      if (query === 'wait') {
        console.error('waiting', task.id)
        await new Promise(resolve => task.signal.addEventListener('abort', resolve, { once: true }))
      }
      return sample(url)
    },
  })
}, 30000, {
  // Generic tools are always discoverable. Keep the fixture offline too.
  create: () => ({
    async start() { throw new Failure('browser_unavailable') },
    async close() {},
  }),
})
process.stdin.once('end', () => server.close())
await server.connect(new StdioServerTransport())

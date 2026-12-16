import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { execute, report, schemas } from '../adapters/bilibili.js'
import type { Query, Request } from '../adapters/bilibili.js'
import { Failure } from '../core/cancellation/deadline.js'
import { canUseCommand } from '../core/permissions/commands.js'
import { runTask } from '../core/tasks/task.js'
import type { Task } from '../core/tasks/task.js'

const descriptions = {
  'bilibili.search': 'Search public Bilibili videos. Set compare=false for search only.',
  'bilibili.video': 'Read a public BV video or a one-based part including its CID.',
  'bilibili.ranking': 'Read the public all-category Bilibili ranking.',
}
const actions: Record<string, string> = {
  login: '请在浏览器完成登录后重新发起查询',
  verification: '请在浏览器完成人工验证后重新发起查询',
  permission_denied: '请检查客户端授权或站点访问权限',
}

export function createServer(grants: () => ReadonlySet<string>, open: (task: Task) => Promise<Query>, timeout: number) {
  const server = new Server({ name: 'ego-browser-mcp', version: '0.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(schemas).filter(([name]) => canUseCommand(name, grants())).map(([name, schema]) => ({
      name, description: descriptions[name as keyof typeof schemas],
      inputSchema: { ...z.toJSONSchema(schema), type: 'object' as const },
      annotations: { readOnlyHint: true },
    })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const started = performance.now()
    const out = report()
    const operation = Object.hasOwn(schemas, params.name) ? params.name as keyof typeof schemas : undefined
    const task = await runTask(signal, timeout, async context => {
      if (!operation) throw new Failure('unknown_tool')
      const requireGrant = (name: string) => {
        if (!canUseCommand(name, grants())) throw new Failure('permission_denied')
      }
      requireGrant(operation)
      const parsed = schemas[operation].safeParse(params.arguments ?? {})
      if (!parsed.success) throw new Failure('invalid_arguments')
      const request = { name: operation, args: parsed.data } as Request
      if (request.name === 'bilibili.search' && request.args.compare !== false) requireGrant('bilibili.video')
      const query = await open(context)
      await execute(request, async (name, args) => {
        context.remaining()
        requireGrant(name)
        console.error(JSON.stringify({ taskId: context.id, dispatch: name }))
        const data = await query(name, args)
        context.remaining()
        return data
      }, out)
    })
    const code = 'error' in task ? task.error.code : task.residual.length ? 'cleanup_failed' : null
    const action = code && actions[code]
    const status = action ? 'handoff' : code ? 'error' : out.gaps.length ? 'partial' : 'ok'
    const elapsedMs = Math.round(performance.now() - started)
    const summary = { taskId: task.id, operation, elapsedMs, status, code, residual: task.residual }
    console.error(JSON.stringify(summary))
    const result = { ...summary, ...out, action, handoffSpaceId: task.handoffSpaceId }
    return { isError: !!code, structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] }
  })
  return server
}

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { catalog, execute } from '../adapters/catalog.js'
import type { Query, Report } from '../adapters/types.js'
import { Failure } from '../core/cancellation/deadline.js'
import { canUseCommand } from '../core/permissions/commands.js'
import { runTask } from '../core/tasks/task.js'
import type { Task } from '../core/tasks/task.js'

const actions: Record<string, string> = {
  login: '请在浏览器完成登录后重新发起查询',
  verification: '请在浏览器完成人工验证后重新发起查询',
  permission_denied: '请检查客户端授权或站点访问权限',
}

export function createServer(grants: () => ReadonlySet<string>, open: (task: Task) => Promise<Query>, timeout: number) {
  const server = new Server({ name: 'ego-browser-mcp', version: '0.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...catalog].filter(([name]) => canUseCommand(name, grants())).map(([name, { description, schema }]) => ({
      name, description,
      inputSchema: { ...z.toJSONSchema(schema, { io: 'input' }), additionalProperties: false, type: 'object' as const },
      annotations: { readOnlyHint: true },
    })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const started = performance.now()
    const out: Report = { data: [], path: [], gaps: [], sources: [] }
    const tool = catalog.get(params.name)
    const operation = tool ? params.name : undefined
    const task = await runTask(signal, timeout, async context => {
      if (!tool) throw new Failure('unknown_tool')
      const requireGrant = (name: string) => {
        if (!canUseCommand(name, grants())) throw new Failure('permission_denied')
      }
      requireGrant(params.name)
      const parsed = tool.schema.safeParse(params.arguments ?? {})
      if (!parsed.success) throw new Failure('invalid_arguments')
      for (const dependency of tool.profile.requires?.(tool.command, parsed.data) ?? []) requireGrant(dependency)
      const query = await open(context)
      await execute(tool, parsed.data, async (name, args) => {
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

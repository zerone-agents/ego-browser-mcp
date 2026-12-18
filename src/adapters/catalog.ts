import type { bridge } from '../backend/bridge.js'
import { watchaTools } from './watcha.js'
import { z } from 'zod'
import type { Template } from '../backend/scripts.js'
import { capabilityProbe } from '../backend/capabilities.js'
import { adapters } from '../backend/upstream.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { Report } from './types.js'

const identifier = z.string().regex(/^[a-z][a-z0-9_-]*$/)
const descriptor = z.object({
  access: z.literal('read'),
  description: z.string().min(1),
  domain: z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/),
  result: z.object({ cursorScope: z.enum(['page', 'portable']).optional() }).optional(),
  args: z.array(z.object({ name: identifier, default: z.unknown().optional() }).passthrough()).default([]),
})

export interface Tool {
  local?: (tab: Pick<ReturnType<typeof bridge>, 'goto' | 'evaluate'>, args: Record<string, unknown>) => Promise<unknown>
  site: string
  command: string
  domain: string
  description: string
  pageBoundCursor: boolean
  schema: z.ZodObject
  scripts: ReadonlySet<string>
  templates: Template[]
  cookies: ReadonlySet<string>
}

const { dir, argsToShape, validateArgDefinitions } = adapters
export function discover(sites: Record<string, Record<string, unknown>>, probe = capabilityProbe(dir)) {
  const tools = new Map<string, Tool>()
  const excluded = new Map<string, string[]>()
  for (const [site, commands] of Object.entries(sites)) {
    if (!identifier.safeParse(site).success) continue
    for (const [command, raw] of Object.entries(commands)) {
      if (!identifier.safeParse(command).success) continue
      const meta = descriptor.safeParse(raw).data
      if (!meta) continue
      const name = site + '.' + command
      const { scripts, templates, cookies, unsupported } = probe(site, command)
      if (unsupported.size) {
        excluded.set(name, [...unsupported])
        continue
      }
      try {
        validateArgDefinitions(meta.args)
        const shape = argsToShape(meta.args)
        for (const arg of meta.args) {
          const field = shape[arg.name]
          if (field && arg.default !== undefined) shape[arg.name] = field.default(arg.default)
          if (field && arg.required && arg.type === 'string') {
            shape[arg.name] = field.refine(value => typeof value === 'string' && !!value.trim(), 'Required')
          }
        }
        // A TaskSpace and its network log are released after each call.
        const pageBoundCursor = meta.result?.cursorScope === 'page'
        if (pageBoundCursor) delete shape.cursor
        const schema = z.strictObject(shape)
        tools.set(name, { site, command, domain: meta.domain, description: meta.description,
          pageBoundCursor, schema, scripts, templates, cookies })
      } catch { excluded.set(name, ['invalid schema']) }
    }
  }
  return { tools, excluded }
}

export const { tools: catalog, excluded } = discover(adapters.sites)
for (const tool of watchaTools) {
  const name = tool.site + '.' + tool.command
  if (catalog.has(name)) throw new Error('Duplicate adapter: ' + name)
  catalog.set(name, tool)
}

export function resolveTool(name: string) {
  const tool = catalog.get(name)
  if (!tool) throw new Failure('unknown_tool')
  return tool
}

export function recordResult(response: unknown, out: Report, tool: Tool) {
  const page = z.object({ rows: z.array(z.unknown()), nextCursor: z.string().optional() }).safeParse(response)
  if (page.success) {
    out.data = page.data.rows
    if (page.data.nextCursor) {
      if (tool.pageBoundCursor) out.gaps.push('page_bound_cursor')
      else out.nextCursor = page.data.nextCursor
    }
  } else {
    out.data = Array.isArray(response) ? response : [response]
  }
  if (!out.data.length || response == null) throw new Failure('no_results')
  for (const row of out.data) {
    const item = z.object({ permalink: z.string().optional(), url: z.string().optional() }).safeParse(row).data
    const url = item?.permalink ?? item?.url
    if (tool.local && url && out.sources.includes(url)) continue
    if (url && /^https:\/\//i.test(url) && URL.canParse(url)) out.sources.push(url)
  }
}

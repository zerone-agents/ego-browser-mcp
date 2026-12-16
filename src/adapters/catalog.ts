import { z } from 'zod'
import { readManifest } from '../backend/upstream.js'
import { Failure } from '../core/cancellation/deadline.js'
import * as profiles from './profiles.js'
import type { Args, Query, Report, Site } from './types.js'

const identifier = z.string().regex(/^[a-z][a-z0-9_-]*$/)
const descriptor = z.object({
  access: z.literal('read'),
  description: z.string().min(1),
  domain: z.string(),
  args: z.array(z.object({
    name: identifier,
    type: z.enum(['int', 'string', 'boolean']),
    required: z.boolean().optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    choices: z.array(z.string()).nonempty().optional(),
    help: z.string().optional(),
  })),
})
type Argument = z.infer<typeof descriptor>['args'][number]

function field(arg: Argument) {
  let schema: z.ZodType
  if (arg.type === 'int') schema = arg.name === 'limit' ? z.int().min(1).max(100) : z.int().positive()
  else if (arg.type === 'boolean') schema = z.boolean()
  else if (arg.choices) schema = z.enum(arg.choices)
  else schema = z.string().trim().min(1).max(arg.name === 'query' ? 100 : 512)
  if (!arg.required) schema = arg.default === undefined ? schema.optional() : schema.default(arg.default)
  return arg.help ? schema.describe(arg.help) : schema
}

export interface Tool {
  site: string
  command: string
  profile: Site
  route: RegExp
  description: string
  schema: z.ZodObject
}

export function discover(sites: Record<string, Record<string, unknown>>, profiles: Record<string, Site>) {
  const tools = new Map<string, Tool>()
  for (const [site, commands] of Object.entries(sites)) {
    const profile = profiles[site]
    if (!profile || !Object.hasOwn(profiles, site)) continue
    for (const [command, raw] of Object.entries(commands)) {
      const route = profile.routes[command]
      if (!route || !Object.hasOwn(profile.routes, command)) continue
      const meta = descriptor.safeParse(raw).data
      if (!meta || profile.domain !== meta.domain) continue
      const shape = Object.fromEntries(meta.args.map(arg => [arg.name, field(arg)]))
      const description = profile.customize?.(command, shape) ?? meta.description
      tools.set(site + '.' + command, { site, command, profile, route, description, schema: z.strictObject(shape) })
    }
  }
  return tools
}

// The manifest describes access and parameters but not the required page capabilities.
export const catalog = discover(await readManifest(), profiles)

export function resolveTool(name: string) {
  const tool = catalog.get(name)
  if (!tool) throw new Failure('unknown_tool')
  return tool
}

const listing = z.object({ rows: z.array(z.record(z.string(), z.unknown())), nextCursor: z.string().optional() })

export async function execute(tool: Tool, args: Args, read: Query, out: Report) {
  const { profile, command, site } = tool
  if (profile.execute) return profile.execute(command, args, read, out)
  const name = site + '.' + command
  out.path.push(name)
  const response = await read(name, args)
  const result = listing.safeParse(Array.isArray(response) ? { rows: response } : response)
  if (!result.success) throw new Failure('invalid_response')
  if (!result.data.rows.length) throw new Failure('no_results')
  out.data = result.data.rows
  if (result.data.nextCursor) out.nextCursor = result.data.nextCursor
  for (const row of out.data) {
    const url = row.permalink ?? row.url
    if (typeof url === 'string' && url.startsWith(profile.origin + '/')) out.sources.push(url)
  }
}

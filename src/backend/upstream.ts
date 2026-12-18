import { isAbsolute, join, resolve as absolute } from 'node:path'
import { readFile, lstat, readdir } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { Failure } from '../core/cancellation/deadline.js'
import { metadata as distribution, packageRoot } from '../package.js'

const identity = z.object({ site: z.string(), name: z.string() })
const executable = identity.loose().extend({
  access: z.literal('read'), domain: z.string(), run: z.function(),
})
interface Registry {
  manifest(dir: string): Record<string, Record<string, unknown>> | null
  map(): Map<string, Map<string, string>>
  load(): Promise<void>
  all(): Promise<unknown[]>
  resolve(site: string, name: string): Promise<unknown>
}
type Execute = (provider: object, command: object, args: object, options: object) => Promise<unknown>

// Opt-in only. External adapters are trusted Node modules, not sandboxed scripts.
// Snapshot their implementations at startup so changes require a fresh preflight.
const pluginName = /^[a-z][a-z0-9_-]*$/
async function loadPlugins(dir: string, registry: Registry, builtins: Set<string>) {
  if (!isAbsolute(dir) || !(await lstat(dir)).isDirectory()) throw new Failure('incompatible_runtime')
  const commands = new Map<string, z.infer<typeof executable>>()
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const site = entry.name
    if (!entry.isDirectory() || !pluginName.test(site) || site === 'node_modules' || site === 'browser' || builtins.has(site)) continue
    for (const file of await readdir(join(dir, site), { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.js')) continue
      const name = file.name.slice(0, -3)
      if (!pluginName.test(name)) continue
      const raw = await registry.resolve(site, name)
      const cmd = executable.safeParse(raw).data
      if (cmd && cmd.site === site && cmd.name === name) commands.set(site + '.' + name, cmd)
    }
  }
  return commands
}

export async function loadAdapters(root = new URL('../', import.meta.resolve('@jackwener/browsermcp/adapter-sdk')), pluginDir?: string) {
  try {
    const metadata: unknown = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
    z.object({ version: z.literal('0.0.44') }).parse(metadata)
    const load = (name: string) => import(new URL('dist/src/sites/' + name + '.js', root).href)
    const [{ SiteRegistry, adapterMetadata }, { runAdapter }, schema] = await Promise.all([load('loader'), load('executor'), load('schema')])
    const argsToShape: (args: unknown[]) => Record<string, z.ZodType> = schema.argsToShape
    const validateArgDefinitions: (args: unknown[]) => void = schema.validateArgDefinitions
    const execute: Execute = runAdapter
    const dir = fileURLToPath(distribution.bundledAdapters
      ? new URL('vendor/browsermcp/adapters', packageRoot)
      : new URL('adapters', root))
    const registry: Registry = new SiteRegistry([{ dir, kind: 'builtin' }])
    if (![registry.resolve, execute, argsToShape, validateArgDefinitions].every(fn => typeof fn === 'function')) throw Error()
    // The upstream loader accepts missing manifests and imports unlisted
    // files. Reject any mismatch before that fallback can run.
    const manifest = registry.manifest(dir)
    const files = registry.map()
    if (!manifest || !files.size || files.size !== Object.keys(manifest).length) throw Error()
    for (const [site, names] of files) {
      const declared = manifest[site]
      if (!declared || !names.size || names.size !== Object.keys(declared).length ||
          [...names.keys()].some(name => !Object.hasOwn(declared, name))) throw Error()
    }
    await registry.load()
    const sites: Record<string, Record<string, unknown>> = Object.create(null)
    for (const raw of await registry.all()) {
      const { site, name } = identity.parse(raw)
      const commands = sites[site] ??= Object.create(null)
      commands[name] = adapterMetadata(raw)
    }
    if (!isDeepStrictEqual(sites, manifest)) throw Error()
    const plugins = pluginDir
      ? await loadPlugins(pluginDir, new SiteRegistry([{ dir: absolute(pluginDir), kind: 'user' }]), new Set(files.keys()))
      : new Map<string, z.infer<typeof executable>>()
    const pluginSites = new Set<string>()
    for (const cmd of plugins.values()) {
      pluginSites.add(cmd.site)
      const commands = sites[cmd.site] ??= Object.create(null)
      commands[cmd.name] = adapterMetadata(cmd)
    }
    async function resolve(site: string, name: string, domain: string) {
      const raw = plugins.get(site + '.' + name) ?? await registry.resolve(site, name)
      const cmd = executable.safeParse(raw).data
      if (!cmd || cmd.site !== site || cmd.name !== name || cmd.domain !== domain) throw new Failure('permission_denied')
      return cmd
    }
    return { dir, pluginDir, pluginSites, sites, argsToShape, validateArgDefinitions, resolve, execute }
  } catch {
    throw new Failure('incompatible_runtime')
  }
}

export const adapters = await loadAdapters(undefined, process.env.EGO_ADAPTER_DIR)

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { Failure } from '../core/cancellation/deadline.js'
import { metadata as distribution, packageRoot } from '../package.js'

interface Runtime {
  init(): Promise<void>
  shutdown(): Promise<void>
  runSite(site: string, name: string, args: object, options: object): Promise<unknown>
}

export async function loadRuntime(root?: URL) {
  try {
    root ??= new URL('../', import.meta.resolve('@jackwener/browsermcp/adapter-sdk'))
    const metadata: unknown = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
    z.object({ version: z.literal('0.0.44') }).parse(metadata)
    const { Runtime } = await import(new URL('dist/src/runtime/runtime.js', root).href)
    for (const method of ['init', 'runSite', 'shutdown']) {
      if (typeof Runtime.prototype[method] !== 'function') throw new Error()
    }
    const schema = await import(new URL('dist/src/sites/schema.js', root).href)
    if (typeof schema.argsToShape !== 'function' || typeof schema.validateArgDefinitions !== 'function') throw Error()
    const argsToShape: (args: unknown[]) => Record<string, z.ZodType> = schema.argsToShape
    const validateArgDefinitions: (args: unknown[]) => void = schema.validateArgDefinitions
    // npm consumers do not inherit pnpm's patchedDependencies.
    const adapters = distribution.bundledAdapters
      ? new URL('vendor/browsermcp/adapters', packageRoot)
      : new URL('adapters', root)
    return { argsToShape, validateArgDefinitions, Runtime: Runtime as new (options: object) => Runtime, dir: fileURLToPath(adapters) }
  } catch {
    throw new Failure('incompatible_runtime')
  }
}

export async function readManifest() {
  const { dir } = await loadRuntime()
  try {
    const raw: unknown = JSON.parse(await readFile(dir + '/manifest.json', 'utf8'))
    return z.object({ format: z.literal(1), sites: z.record(z.string(), z.record(z.string(), z.unknown())) }).parse(raw).sites
  } catch {
    throw new Failure('incompatible_runtime')
  }
}

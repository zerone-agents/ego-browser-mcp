import { readFileSync } from 'node:fs'
import { z } from 'zod'

export const packageRoot = new URL('../', import.meta.url)
export const metadata = z.object({
  version: z.string(),
  bundledAdapters: z.boolean().default(false),
}).parse(JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8')))

import type { z } from 'zod'

export type Args = Record<string, unknown>
export type Query = (name: string, args: Args) => Promise<unknown>
export interface Report {
  data: Args[]
  sources: string[]
  path: string[]
  gaps: string[]
  nextCursor?: string
}

export interface Site {
  domain: string
  origin: string
  api: string
  // Only routes audited for the GET-only fetchJson backend.
  routes: Record<string, RegExp>
  customize?: (command: string, shape: Record<string, z.ZodType>) => string | undefined
  requires?: (command: string, args: Args) => string[]
  execute?: (command: string, args: Args, read: Query, out: Report) => Promise<void>
  inspect?: (url: URL, body: unknown) => void
  normalize?: (command: string, args: Args, rows: unknown[], body: unknown) => unknown[]
  guard?: string
  fallback?: (command: string, args: Args) => { url: string, script: string } | undefined
}

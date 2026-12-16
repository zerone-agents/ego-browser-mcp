export type Args = Record<string, unknown>
export type Query = (name: string, args: Args) => Promise<unknown>
export interface Report {
  data: unknown[]
  sources: string[]
  path: string[]
  gaps: string[]
  nextCursor?: string
}

import { readFileSync } from 'node:fs'
import { sensitive } from './page.js'
import { z } from 'zod'

export function origins(env: NodeJS.ProcessEnv) {
  try {
    const raw = env.EGO_BROWSER_ORIGINS_FILE
      ? readFileSync(env.EGO_BROWSER_ORIGINS_FILE, 'utf8')
      : (env.EGO_BROWSER_ORIGINS ?? '')
    return new Set(
      raw
        .split(/[\s,]+/)
        .filter(
          (value) => value.startsWith('https://') && !value.includes('*') && new URL(value).origin === value,
        ),
    )
  } catch {
    return new Set<string>()
  }
}

const session = { sessionId: z.uuid() }
const url = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((value) => {
    const parsed = URL.parse(value)
    return parsed && !parsed.username && !parsed.password && !parsed.hash && !parsed.search
  })
const publicText = (text: string) => !sensitive.test(text)
const target = {
  ref: z.uuid(),
  impact: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\p{C}]+$/u)
    .refine(publicText),
}
function tool<K extends string, S extends z.ZodRawShape>(op: K, description: string, shape: S) {
  const schema = z.strictObject(shape)
  return {
    name: 'browser.' + op,
    description,
    schema,
    parse(args: unknown) {
      const result = schema.safeParse(args)
      return result.success ? { op, args: result.data } : undefined
    },
  }
}
export const tools = [
  tool('open', 'Start one isolated session at a granted HTTPS origin. No credentials, query or fragment.', {
    url,
    title: z.string().trim().min(1).max(28)
      .regex(/^[\p{L}\p{M}\p{N} _()（）-]+$/u)
      .refine(publicText)
      .describe('Short public task name in the user’s language. Omit private details, URLs and credentials.')
      .optional(),
  }),
  tool('navigate', 'Visit another URL on this origin.', { ...session, url }),
  tool('snapshot', 'List visible semantic controls and refresh one-use references.', session),
  tool('screenshot', 'Return a masked PNG of control positions and refresh references.', session),
  tool('click', 'Request user approval to activate a referenced control. Explain the object and effect.', {
    ...session,
    ...target,
  }),
  tool('fill', 'Request approval to fill a non-secret text field. Never send credentials.', {
    ...session,
    ...target,
    value: z
      .string()
      .max(500)
      .regex(/^[^\p{C}]*$/u)
      .refine(publicText),
  }),
  tool('scroll', 'Scroll vertically in CSS pixels.', { ...session, delta: z.int().min(-3000).max(3000) }),
  tool('wait', 'Wait briefly, then refresh the snapshot.', { ...session, ms: z.int().min(1).max(5000) }),
  tool('tabs', 'List managed tabs, open a new URL, switch or close by tab label.', {
    ...session,
    mode: z.enum(['list', 'new', 'switch', 'close']),
    tab: z
      .string()
      .regex(/^p[1-9]\d*$/)
      .optional(),
    url: url.optional(),
  }),
  tool('handoff', 'Pause automation for manual work in the browser.', session),
  tool('resume', 'Ask the user to return control after manual work.', session),
  tool('end', 'Finish this session and release its managed pages.', session),
]
export type Command = NonNullable<ReturnType<(typeof tools)[number]['parse']>>

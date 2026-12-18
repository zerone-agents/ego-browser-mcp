import { sensitive } from './page.js'
import { z } from 'zod'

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
    .refine(publicText)
    .optional(),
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
  tool('open', 'Start one isolated session on an HTTPS page. No credentials, query or fragment.', {
    url,
    title: z.string().trim().min(1).max(28)
      .regex(/^[\p{L}\p{M}\p{N} _()（）-]+$/u)
      .refine(publicText)
      .describe('Short public task name in the user’s language. Omit private details, URLs and credentials.')
      .optional(),
  }),
  tool('navigate', 'Visit an HTTPS page, including another site. No credentials, query or fragment.', { ...session, url }),
  tool('snapshot', 'List visible semantic controls and refresh one-use references.', session),
  tool('screenshot', 'Return a masked PNG of control positions and refresh references.', session),
  tool('click', 'Activate a referenced control. Check the target and effect first.', {
    ...session,
    ...target,
  }),
  tool('fill', 'Fill a non-secret text field. Never send credentials.', {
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
  tool('resume', 'Resume only after the user returns control in Ego Lite.', session),
  tool('end', 'Finish this session and release its managed pages.', session),
]
export type Command = NonNullable<ReturnType<(typeof tools)[number]['parse']>>

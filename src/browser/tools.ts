import { sensitive } from './page.js'
import { z } from 'zod'

const session = { sessionId: z.uuid() }
const canvas = z.uuid().describe('Visible main-frame canvas ID from browser.canvas')
const coordinate = z.number().min(0).max(100000)
const delta = z.number().min(-100000).max(100000)
const point = { x: coordinate, y: coordinate }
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
    title: z
      .string()
      .trim()
      .min(1)
      .max(28)
      .regex(/^[\p{L}\p{M}\p{N} _()（）-]+$/u)
      .refine(publicText)
      .describe('Short public task name in the user’s language. Omit private details, URLs and credentials.')
      .optional(),
  }),
  tool('navigate', 'Visit an HTTPS page, including another site. No credentials, query or fragment.', {
    ...session,
    url,
  }),
  tool('snapshot', 'List visible semantic controls and refresh one-use references.', session),
  tool('canvas', 'List visible canvases in CSS pixels. Pass a canvas ID to focus it for keyboard input.', {
    ...session,
    canvas: canvas.optional(),
  }),
  tool(
    'key',
    'Send a bounded chord to a focused canvas. Keys go down in order and up in reverse. Verify the scene afterwards.',
    {
      ...session,
      canvas,
      keys: z
        .array(
          z.string().regex(/^(?:[a-z0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|Shift|Control|Alt)$/),
        )
        .min(1)
        .max(4),
      durationMs: z.int().min(0).max(3000).optional(),
    },
  ),
  tool(
    'pointer',
    'Use CSS pixels relative to the visible canvas or viewport. Move by dx/dy from x/y. Drag to endX/endY. No Pointer Lock.',
    {
      ...session,
      canvas: canvas.optional(),
      gesture: z.discriminatedUnion('type', [
        z.strictObject({ type: z.literal('click'), ...point }),
        z.strictObject({ type: z.literal('move'), ...point, dx: delta, dy: delta }),
        z.strictObject({ type: z.literal('drag'), ...point, endX: coordinate, endY: coordinate }),
      ]),
    },
  ),
  tool(
    'screenshot',
    'Default masked controls. Explicit pixels returns an unredacted visible viewport or canvas PNG, possibly private.',
    {
      ...session,
      mode: z.enum(['masked', 'pixels']).optional(),
      canvas: canvas.optional(),
    },
  ),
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

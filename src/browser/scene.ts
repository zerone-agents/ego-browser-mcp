import { z } from 'zod'
import { inspectPage, sensitive } from './page.js'
import type { Command } from './tools.js'

export type SceneCommand = Extract<Command, { op: 'key' | 'pointer' | 'canvas' | 'screenshot' }>
type Point = { x: number; y: number }
type Rect = Point & { width: number; height: number }

// Runs only in the managed page's isolated world. IDs never follow a navigation.
export function sceneView(cmd: SceneCommand, point?: Point, focus = false) {
  const state = globalThis as typeof globalThis & {
    canvasIds?: WeakMap<Element, string>
    lostFocus?: boolean
    watching?: boolean
    dragCanvas?: Element | undefined
    focusedCanvas?: Element | undefined
  }
  // Ego Lite renders in a background Space where hasFocus() starts false.
  // Observe actual blur events during this gesture instead of activating the user's window.
  if (!state.watching) {
    state.watching = true
    // Element blur does not bubble to window. Watch only the canvas involved
    // in this gesture so ordinary viewport clicks can change focus freely.
    document.addEventListener(
      'focus',
      (event) => {
        if (event.target === state.dragCanvas) state.focusedCanvas = state.dragCanvas
      },
      true,
    )
    document.addEventListener(
      'blur',
      (event) => {
        if (event.target === state.focusedCanvas) state.lostFocus = true
      },
      true,
    )
    window.addEventListener('blur', () => {
      state.lostFocus = true
    })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) state.lostFocus = true
    })
  }
  const ids = (state.canvasIds ??= new WeakMap())
  const viewport = { x: 0, y: 0, width: innerWidth, height: innerHeight }
  const canvases = []
  let target: HTMLCanvasElement | undefined
  let area: Rect = viewport
  for (const node of document.querySelectorAll('canvas')) {
    const rect = node.getBoundingClientRect()
    const x = Math.max(0, Math.ceil(rect.left))
    const y = Math.max(0, Math.ceil(rect.top))
    const width = Math.min(innerWidth, Math.floor(rect.right)) - x
    const height = Math.min(innerHeight, Math.floor(rect.bottom)) - y
    if (
      width <= 0 ||
      height <= 0 ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      continue
    const id = ids.get(node) ?? crypto.randomUUID()
    ids.set(node, id)
    if (cmd.args.canvas === id) {
      target = node
      area = { x, y, width, height }
      if (focus) {
        if (!node.hasAttribute('tabindex')) node.tabIndex = -1
        node.focus({ preventScroll: true })
      }
    }
    canvases.push({ id, x, y, width, height, focused: document.activeElement === node })
  }
  const info = { viewport, canvases, devicePixelRatio, pointerLocked: !!document.pointerLockElement }
  if (cmd.args.canvas && !target) return { error: 'stale_canvas' }
  if (cmd.op === 'canvas' && !focus) return { info, area }
  if (cmd.op !== 'screenshot' && (state.lostFocus || document.hidden)) return { error: 'focus_lost' }
  if (target && document.activeElement === target) state.focusedCanvas = target
  if ((cmd.op === 'key' || focus) && document.activeElement !== target) return { error: 'focus_lost' }
  if (state.focusedCanvas && document.activeElement !== state.focusedCanvas) return { error: 'focus_lost' }
  if (point) {
    if (document.pointerLockElement) return { error: 'pointer_lock_unsupported' }
    if (point.x < 0 || point.y < 0 || point.x >= area.width || point.y >= area.height)
      return { error: 'out_of_bounds' }
    const hit = document.elementFromPoint(area.x + point.x, area.y + point.y)
    if (
      !hit ||
      (target && hit !== target) ||
      hit.closest(
        'iframe,object,embed,input,textarea,select,button,a,form,label,[contenteditable],[role=button]',
      )
    )
      return { error: 'unsafe_target' }
    // Bind the starting canvas before mousedown, even if it only gains
    // focus during the drag. Never require focus from a passive canvas.
    if (cmd.op === 'pointer' && cmd.args.gesture.type === 'drag') {
      const { x, y } = cmd.args.gesture
      if (point.x === x && point.y === y && hit.tagName === 'CANVAS') {
        state.dragCanvas = hit
        if (document.activeElement === hit) state.focusedCanvas = hit
      }
    }
  }
  return { info, area }
}

type View = ReturnType<typeof sceneView> | { blocked: string; area?: never }
type Inputs = {
  keyboard: { down(key: string): Promise<void>; up(key: string): Promise<void> }
  mouse: { move(x: number, y: number): Promise<void>; down(): Promise<void>; up(): Promise<void> }
}

// Serialized into one SDK cell so mouse position/buttons and modifiers share a controller.
export async function gesture(
  page: Inputs,
  cmd: SceneCommand,
  inspect: (point?: Point, focus?: boolean) => Promise<View>,
) {
  if (cmd.op !== 'key' && cmd.op !== 'pointer')
    return inspect(undefined, cmd.op === 'canvas' && !!cmd.args.canvas)
  const releases: (() => Promise<void>)[] = []
  const delivery: { dispatched?: true } = {}
  const perform = async () => {
    if (cmd.op === 'key') {
      for (const key of cmd.args.keys) {
        const view = await inspect()
        if (!view.area) return view
        releases.push(() => page.keyboard.up(key))
        await page.keyboard.down(key)
        delivery.dispatched = true
      }
      const until = performance.now() + (cmd.args.durationMs ?? 40)
      while (performance.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(50, until - performance.now())))
        const view = await inspect()
        if (!view.area) return view
      }
      return {}
    }
    const g = cmd.args.gesture
    const start = { x: g.x, y: g.y }
    const end =
      g.type === 'click'
        ? start
        : g.type === 'move'
          ? { x: g.x + g.dx, y: g.y + g.dy }
          : { x: g.endX, y: g.endY }
    const first = await inspect(start)
    if (!first.area) return first
    const area = first.area
    const check = async (point: Point) => {
      const view = await inspect(point)
      if (!view.area) return view
      if (JSON.stringify(view.area) !== JSON.stringify(area)) return { error: 'scene_changed' }
      return undefined
    }
    const invalid = await check(end)
    if (invalid) return invalid
    await page.mouse.move(area.x + start.x, area.y + start.y)
    delivery.dispatched = true
    const moved = await check(start)
    if (moved) return moved
    if (g.type !== 'move') {
      releases.push(() => page.mouse.up())
      await page.mouse.down()
    }
    const steps = g.type === 'drag' ? 8 : g.type === 'move' ? 1 : 0
    for (let i = 1; i <= steps; i++) {
      const p = { x: g.x + ((end.x - g.x) * i) / steps, y: g.y + ((end.y - g.y) * i) / steps }
      const issue = await check(p)
      if (issue) return issue
      await page.mouse.move(area.x + p.x, area.y + p.y)
    }
    return {}
  }

  // The document can disappear during a gesture. Do not replay the inputs
  // in its successor. Only the post-dispatch guard may cross documents.
  let outcome
  const failed: typeof releases = []
  try {
    outcome = await perform()
  } catch {
    outcome = { error: 'gesture_interrupted' }
  } finally {
    for (const release of releases.reverse()) {
      try {
        await release()
      } catch {
        failed.push(release)
      }
    }
  }
  const receipt = { ...outcome, ...delivery }
  if (!failed.length) return receipt
  // Retry only failed releases. A cleanup error must not replace a challenge.
  let inputRelease = 'recovered'
  for (const release of failed) {
    try {
      await release()
    } catch {
      inputRelease = 'failed'
    }
  }
  return { ...receipt, inputRelease }
}

const rect = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
})
const info = z.object({
  viewport: rect,
  devicePixelRatio: z.number().positive(),
  pointerLocked: z.boolean(),
  canvases: z.array(rect.extend({ id: z.uuid(), focused: z.boolean() })),
})
export const sceneResult = z
  .union([
    z.object({ blocked: z.enum(['login', 'verification', 'origin']) }),
    z.object({
      error: z.enum([
        'gesture_interrupted',
        'stale_canvas',
        'focus_lost',
        'pointer_lock_unsupported',
        'out_of_bounds',
        'unsafe_target',
        'scene_changed',
        'screenshot_unavailable',
      ]),
    }),
    z.object({ dispatched: z.literal(true) }),
    z.object({ info, area: rect, image: z.base64().optional(), origin: z.url({ protocol: /^https$/ }) }),
  ])
  .and(
    z.object({
      origin: z.string().optional(),
      dispatched: z.literal(true).optional(),
      inputRelease: z.enum(['failed', 'recovered']).optional(),
    }),
  )

// page.screenshot() activates the tab and writes a file. Keep the clipped PNG
// inside this Page session and recheck the same isolated world before returning it.
type CapturePage = {
  cdp(
    method: 'Page.getLayoutMetrics',
  ): Promise<{ cssVisualViewport: { pageX: number; pageY: number; scale: number } }>
  cdp(
    method: 'Page.captureScreenshot',
    options: { format: 'png'; clip: Rect & { scale: number }; captureBeyondViewport: false },
  ): Promise<{ data: string }>
}
export async function capturePixels(
  page: CapturePage,
  view: { area: Rect; info: z.infer<typeof info> },
  inspect: () => Promise<View>,
) {
  const unavailable = { error: 'screenshot_unavailable' }
  try {
    const { area } = view
    const { cssVisualViewport: v } = await page.cdp('Page.getLayoutMetrics')
    if (v.scale !== 1) return unavailable
    const scale = Math.min(1, 2048 / (Math.max(area.width, area.height) * view.info.devicePixelRatio))
    const clip = { ...area, x: area.x + v.pageX, y: area.y + v.pageY, scale }
    const capture = () =>
      page.cdp('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false })
    let { data } = await capture()
    // Leave room for the SDK envelope inside ego()'s 8 MB output limit.
    if (data?.length > 7000000) {
      clip.scale /= 2
      data = (await capture()).data
    }
    const after = await inspect()
    if (!after.area) return after
    const { cssVisualViewport: current } = await page.cdp('Page.getLayoutMetrics')
    if (
      current.pageX !== v.pageX ||
      current.pageY !== v.pageY ||
      current.scale !== v.scale ||
      JSON.stringify(after.area) !== JSON.stringify(area)
    )
      return { error: 'scene_changed' }
    if (!data || data.length > 7000000) return unavailable
    return { ...view, image: data }
  } catch {
    return unavailable
  }
}

export function sceneScript(cmd: SceneCommand) {
  const guard = '(' + inspectPage.toString() + ')({action:"guard"},' + sensitive.toString() + ')'
  const expression =
    '(point,focus)=>{const guard=' +
    guard +
    ';return {origin:location.origin, ...(guard.blocked?guard:(' +
    sceneView.toString() +
    ')(' +
    JSON.stringify(cmd) +
    ',point,focus))}}'
  return `
    const {frameTree}=await page.cdp('Page.getFrameTree')
    const {executionContextId:contextId}=await page.cdp('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:"ego-mcp-scene"})
    await page.cdp('Runtime.evaluate',{contextId,expression:"globalThis.lostFocus=false;globalThis.dragCanvas=globalThis.focusedCanvas=undefined"})
    let origin
    const inspect=async(point,focus)=>{
      const {result}=await page.cdp('Runtime.evaluate',{contextId,returnByValue:true,
        expression:"("+${JSON.stringify(expression)}+")("+JSON.stringify(point)+","+!!focus+")"})
      if(!result?.value)throw Error()
      origin=result.value.origin
      return result.value
    }
    const cmd=${JSON.stringify(cmd)}
    const result=await (${gesture.toString()})(page,cmd,inspect)
    const outcome = cmd.op==="screenshot" && result.area
      ? await (${capturePixels.toString()})(page,result,inspect) : result
    emit({...outcome,origin})`
}

import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { capturePixels, gesture, sceneView } from '../../src/browser/scene.js'
import type { SceneCommand } from '../../src/browser/scene.js'
import { Space } from '../../src/browser/space.js'

afterEach(() => vi.unstubAllGlobals())
const sessionId = randomUUID()
const canvas = randomUUID()
const keys = { op: 'key', args: { sessionId, canvas, keys: ['Shift', 'w'], durationMs: 0 } } as const
const pointer = (type: 'click' | 'move' | 'drag'): SceneCommand => ({
  op: 'pointer',
  args: {
    sessionId,
    gesture:
      type === 'click'
        ? { type, x: 0, y: 0 }
        : type === 'move'
          ? { type, x: 4, y: 5, dx: -2, dy: 4 }
          : { type, x: 0, y: 0, endX: 24, endY: 16 },
  },
})
const area = { x: 10, y: 20, width: 64, height: 80 }
const info = { viewport: area, canvases: [], pointerLocked: false, devicePixelRatio: 1 }
function setup() {
  const events: string[] = []
  const page = {
    keyboard: {
      async down(k: string) {
        events.push('+' + k)
      },
      async up(k: string) {
        events.push('-' + k)
      },
    },
    mouse: {
      async move(x: number, y: number) {
        events.push(x + ',' + y)
      },
      async down() {
        events.push('down')
      },
      async up() {
        events.push('up')
      },
    },
  }
  const inspect = vi.fn(async (): Promise<ReturnType<typeof sceneView>> => ({ area, info }))
  return { page, events, inspect }
}
function chord(durationMs = 0): SceneCommand {
  return { op: 'key', args: { ...keys.args, keys: [...keys.args.keys], durationMs } }
}
it('releases in reverse after loss of focus or a down failure', async () => {
  const { page, events, inspect } = setup()
  const lost = { error: 'focus_lost' }
  inspect
    .mockResolvedValueOnce({ area, info })
    .mockResolvedValueOnce({ area, info })
    .mockResolvedValueOnce(lost)
  expect(await gesture(page, chord(2), inspect)).toEqual({ ...lost, dispatched: true })
  expect(events).toEqual(['+Shift', '+w', '-w', '-Shift'])
  events.length = 0
  page.keyboard.down = async (k) => {
    if (k === 'w') throw Error('interrupted')
  }
  expect(await gesture(page, chord(), inspect)).toEqual({ error: 'gesture_interrupted', dispatched: true })
  expect(events).toEqual(['-w', '-Shift'])
})
it('attempts every release even when one fails', async () => {
  const { page, events, inspect } = setup()
  page.keyboard.up = async (k) => {
    events.push(k)
    if (k === 'w') throw Error()
  }
  expect(await gesture(page, chord(), inspect)).toEqual({ dispatched: true, inputRelease: 'failed' })
  expect(events.slice(-3)).toEqual(['w', 'Shift', 'w'])
})
it('translates CSS points, moves by a signed delta and interpolates drag', async () => {
  const { page, events, inspect } = setup()
  for (const cmd of [pointer('click'), pointer('move'), pointer('drag'), chord()]) {
    expect(await gesture(page, cmd, inspect)).toEqual({ dispatched: true })
  }
  expect(events.slice(0, 8)).toEqual(['10,20', 'down', 'up', '14,25', '12,29', '10,20', 'down', '13,22'])
  expect(events.slice(-6)).toEqual(['34,36', 'up', '+Shift', '+w', '-w', '-Shift'])
})
it('stops before an unsafe endpoint and releases during an interrupted drag', async () => {
  const { page, events, inspect } = setup()
  inspect.mockResolvedValueOnce({ area, info }).mockResolvedValueOnce({ error: 'out_of_bounds' })
  expect(await gesture(page, pointer('drag'), inspect)).toEqual({ error: 'out_of_bounds' })
  expect(events).toEqual([])
  inspect.mockImplementation(async () => ({ info, area: events.includes('down') ? { ...area, x: 5 } : area }))
  expect(await gesture(page, pointer('drag'), inspect)).toEqual({ error: 'scene_changed', dispatched: true })
  expect(events).toEqual(['10,20', 'down', 'up'])
})
it('clips the visible canvas, rejects stale targets, overlays, focus loss and Pointer Lock', () => {
  const win = new EventTarget()
  const doc = Object.assign(new EventTarget(), {
    activeElement: null as object | null,
    hidden: false,
    pointerLockElement: null as object | null,
    querySelectorAll: () => [node],
    elementFromPoint: vi.fn(() => node),
  })
  const node = {
    getBoundingClientRect: () => ({ left: -4, top: 20, right: 60, bottom: 200 }),
    checkVisibility: () => true,
    hasAttribute: () => false,
    focus() {
      doc.activeElement = node
    },
    closest: () => null,
  }
  for (const [k, v] of Object.entries({
    window: win,
    document: doc,
    innerWidth: 100,
    innerHeight: 100,
    devicePixelRatio: 2,
    canvasIds: new WeakMap([[node, canvas]]),
    watching: false,
    lostFocus: false,
  }))
    vi.stubGlobal(k, v)
  const select: SceneCommand = { op: 'canvas', args: { sessionId, canvas } }
  expect(sceneView({ op: 'canvas', args: { sessionId } }).area).toEqual({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  })
  expect(sceneView(chord()).error).toBe('focus_lost')
  expect(sceneView(select, undefined, true).area).toEqual({ x: 0, y: 20, width: 60, height: 80 })
  expect(sceneView(chord()).error).toBeUndefined()
  expect(sceneView(select, { x: 60, y: 2 }, true).error).toBe('out_of_bounds')
  const cmd = pointer('move')
  cmd.args.canvas = canvas
  expect(sceneView(cmd, { x: 4, y: 3 }).error).toBeUndefined()
  expect(doc.elementFromPoint).toHaveBeenCalledWith(4, 23)
  doc.elementFromPoint.mockReturnValueOnce({ ...node })
  expect(sceneView(cmd, { x: 4, y: 3 }).error).toBe('unsafe_target')
  doc.pointerLockElement = node
  expect(sceneView(cmd, { x: 0, y: 0 }).error).toBe('pointer_lock_unsupported')
  win.dispatchEvent(new Event('blur'))
  expect(sceneView(chord()).error).toBe('focus_lost')
  doc.querySelectorAll = () => []
  expect(sceneView(cmd).error).toBe('stale_canvas')
})
it.each([chord(), pointer('drag')])(
  'retries release without the aborted signal after a killed SDK cell',
  async (cmd) => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(42)
      .mockRejectedValueOnce(Error('killed'))
      .mockResolvedValue(true)
    const space = new Space(sessionId, 'test', run)
    const call = { check: () => 5000, signal: new AbortController().signal }
    await space.start(call)
    await expect(space.scene(call, cmd)).rejects.toThrow('killed')
    expect(run.mock.calls[2]?.[0]).toContain(cmd.op === 'key' ? 'page.keyboard.up' : 'page.mouse.up')
    expect(run.mock.calls[2]?.[2]).toBeUndefined()
    expect(call).toMatchObject({ inputRelease: 'recovered' })
    await space.close()
  },
)

it('clips in page CSS units and withholds pixels on navigation, scrolling or a challenge', async () => {
  const metrics = { cssVisualViewport: { pageX: 12, pageY: 60, scale: 1 } }
  const view = { info, area }
  const cdp = vi.fn().mockResolvedValue(metrics)
  const capture = (inspect: Parameters<typeof capturePixels>[2]) => capturePixels({ cdp }, view, inspect)
  cdp.mockResolvedValueOnce(metrics).mockResolvedValueOnce({ data: 'PNG' })
  expect(await capture(async () => view)).toMatchObject({ image: 'PNG' })
  expect(cdp.mock.calls[1]).toEqual([
    'Page.captureScreenshot',
    { format: 'png', captureBeyondViewport: false, clip: { ...area, x: 22, y: 80, scale: 1 } },
  ])
  cdp.mockResolvedValueOnce(metrics).mockResolvedValueOnce({ data: 'private' })
  expect(await capture(async () => ({ blocked: 'login' }))).toEqual({ blocked: 'login' })
  cdp
    .mockResolvedValueOnce(metrics)
    .mockResolvedValueOnce({ data: 'private' })
    .mockResolvedValueOnce({ cssVisualViewport: { ...metrics.cssVisualViewport, pageX: 90 } })
  expect(await capture(async () => view)).toEqual({ error: 'scene_changed' })
  expect(
    await capture(async () => {
      throw Error('page destroyed')
    }),
  ).toEqual({ error: 'screenshot_unavailable' })
})

it.each([chord(), pointer('drag')])('does not release before SDK dispatch', async (cmd) => {
  const run = vi.fn().mockResolvedValueOnce(42)
  const space = new Space(sessionId, 'test', run)
  const call = { check: () => 5000, signal: new AbortController().signal }
  await space.start(call)
  await expect(
    space.scene(
      {
        ...call,
        check() {
          throw Error('timeout')
        },
      },
      cmd,
    ),
  ).rejects.toThrow('timeout')
  expect(run).toHaveBeenCalledTimes(1)
  await space.close()
})

it.each([chord(10), pointer('drag')])('retains login during input release failure', async (cmd) => {
  const { page, events } = setup()
  const up = vi.fn().mockRejectedValueOnce(Error('release')).mockResolvedValue(undefined)
  page.keyboard.up = page.mouse.up = up
  const inspect = async () =>
    events.includes('+w') || events.includes('down') ? { blocked: 'login' } : { area, info }
  expect(await gesture(page, cmd, inspect)).toMatchObject({ blocked: 'login', inputRelease: 'recovered' })
  expect(up).toHaveBeenCalledTimes(cmd.op === 'key' ? 3 : 2)
})

it('reports a failed emergency release while preserving the SDK failure', async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(42)
    .mockRejectedValueOnce(Error('killed'))
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValue(true)
  const space = new Space(sessionId, 'test', run)
  const call = { check: () => 5000, signal: new AbortController().signal }
  await space.start(call)
  await expect(space.scene(call, chord())).rejects.toThrow('killed')
  expect(call).toMatchObject({ inputRelease: 'failed' })
  await space.close()
})

it('tracks a focused canvas only at the start of a viewport drag', () => {
  const node = { tagName: 'CANVAS', closest: () => null }
  const doc = {
    activeElement: node as object | null,
    querySelectorAll: () => [],
    elementFromPoint: () => node,
  }
  for (const [key, value] of Object.entries({
    document: doc, innerWidth: 300, innerHeight: 200, devicePixelRatio: 1,
    canvasIds: new WeakMap(), watching: true, lostFocus: false, focusedCanvas: undefined,
  })) vi.stubGlobal(key, value)
  const drag = pointer('drag')
  const start = { x: 0, y: 0 }
  const end = { x: 24, y: 16 }
  expect(sceneView(pointer('click'), start).error).toBeUndefined()
  expect(sceneView(drag, end).error).toBeUndefined()
  doc.activeElement = null
  expect(sceneView(drag, start).error).toBeUndefined()
  doc.activeElement = node
  expect(sceneView(drag, start).error).toBeUndefined()
  doc.activeElement = null
  expect(sceneView(drag, end).error).toBe('focus_lost')
})

it('remembers focus gained and lost between viewport drag steps without requiring initial focus', () => {
  const events = new EventTarget()
  const canvasNode = { tagName: 'CANVAS', closest: () => null }
  const doc = Object.assign(events, {
    activeElement: null as object | null,
    querySelectorAll: () => [],
    elementFromPoint: () => canvasNode,
  })
  for (const [key, value] of Object.entries({
    document: doc, window: new EventTarget(), innerWidth: 300, innerHeight: 200, devicePixelRatio: 1,
    canvasIds: new WeakMap(), watching: false, lostFocus: false, focusedCanvas: undefined, dragCanvas: undefined,
  })) vi.stubGlobal(key, value)
  const drag = pointer('drag')
  const move = { x: 8, y: 6 }
  expect(sceneView(drag, { x: 0, y: 0 }).error).toBeUndefined()
  expect(sceneView(drag, move).error).toBeUndefined()
  const fire = (type: string, target: object) =>
    events.dispatchEvent(Object.defineProperty(new Event(type), 'target', { value: target }))
  fire('focus', {})
  expect(sceneView(drag, move).error).toBeUndefined()
  doc.activeElement = canvasNode
  fire('focus', canvasNode)
  fire('blur', canvasNode)
  fire('focus', canvasNode)
  expect(sceneView(drag, move).error).toBe('focus_lost')
})

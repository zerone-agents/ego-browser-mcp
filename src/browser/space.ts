import { z } from 'zod'
import { TaskSpaceHandle } from '../backend/task-space.js'
import { ego, sdkSession } from '../backend/ego.js'
import { inspectPage, sensitive } from './page.js'
import type { PageRequest } from './page.js'
import type { deadline } from '../core/cancellation/deadline.js'

export type Clock = ReturnType<typeof deadline>
const tab = z.string().regex(/^p[1-9]\d*$/)
const view = z
  .object({
    blocked: z.enum(['login', 'verification', 'origin']).optional(),
    error: z.enum(['stale_ref', 'invalid_arguments']).optional(),
    applied: z.literal(true).optional(),
    items: z
      .array(
        z.object({ name: z.string(), role: z.string(), ref: z.uuid().optional(), filled: z.boolean().optional() }),
      )
      .optional(),
    image: z.base64().optional(),
  })
  .refine((r) => r.blocked || r.error || r.applied || r.items)

export class Space {
  private id?: number
  private readonly handle: TaskSpaceHandle
  private readonly tabs = new Set(['p1'])
  private active = 'p1'
  private readonly runtime = sdkSession()
  private readonly run: typeof ego
  constructor(
    id: string,
    title: string,
    run?: typeof ego,
  ) {
    this.run = run ?? this.runtime.run
    this.handle = new TaskSpaceHandle(id, title, this.run)
  }

  async start(clock: Clock) {
    // Drain creation even if cancelled. close() can also find a late space by its unique name.
    this.id = await this.handle.start(clock.remaining())
  }

  private async command(clock: Clock, script: string) {
    return this.run(this.handle.prefix(this.active) + script, clock.remaining(), clock.signal)
  }

  async navigate(clock: Clock, url: string) {
    await this.command(clock, 'await page.goto(' + JSON.stringify(url) + ');emit(true)')
  }

  async wait(clock: Clock, ms: number) {
    await this.command(clock, 'await page.waitForTimeout(' + JSON.stringify(ms) + ');emit(true)')
  }

  async inspect(clock: Clock, data: PageRequest) {
    let digest = ''
    if (data.action !== 'guard' && data.action !== 'scroll') {
      try {
        // The SDK snapshot stays private. Only its semantic control digest
        // crosses the CLI boundary, never the labels, URLs or field values.
        digest = z.string().regex(/^[a-f0-9]{64}$/).parse(await this.command(clock, `
          if (new URL(await page.url()).origin !== ${JSON.stringify(data.origin)}) throw Error()
          const {createHash} = await import('node:crypto')
          const rows = (await page.snapshot()).split("\\n")
            .filter(line => /^\\s*(button|textbox|combobox|checkbox|radio|listbox|switch|option)\\b/.test(line))
            .map(line => line.replace(/ref=\\d+/g,"ref"))
          emit(createHash('sha256').update(JSON.stringify(rows)).digest('hex'))`))
      } catch (error) {
        clock.remaining()
        const guard = await this.evaluate(clock, { origin: data.origin, action: 'guard' }, '').catch(() => undefined)
        if (guard?.blocked) return guard
        throw error
      }
    }
    return this.evaluate(clock, data, digest)
  }

  private async evaluate(clock: Clock, data: PageRequest, digest: string) {
    const expression =
      '(' + inspectPage.toString() + ')(' + JSON.stringify(data) + ',' + sensitive.toString() + ',' + JSON.stringify(digest) + ')'
    return view.parse(
      await this.command(
        clock,
        `
      const {frameTree}=await page.cdp("Page.getFrameTree")
      const {executionContextId:contextId}=await page.cdp("Page.createIsolatedWorld",{
        frameId:frameTree.frame.id,worldName:"ego-mcp-controls"})
      const {result}=await page.cdp("Runtime.evaluate",{contextId,returnByValue:true,
        expression:${JSON.stringify(expression)}})
      emit(result.value)`,
      ),
    )
  }

  async handoff(clock: Clock) {
    await this.command(clock, 'await task.handOff();emit(true)')
    return this.id
  }

  async resume(clock: Clock) {
    await this.command(clock, 'await task.waitForControl({timeout:2000});emit(true)')
  }

  list() {
    return { spaceName: this.handle.name, active: this.active, tabs: [...this.tabs] }
  }

  prepareChange(mode: 'new' | 'switch' | 'close', label?: string) {
    if (mode === 'new') {
      if (label || this.tabs.size >= 8) return
      return async (clock: Clock) => {
        this.active = tab.parse(await this.command(clock, 'emit((await task.newPage()).label)'))
        this.tabs.add(this.active)
      }
    }
    if (!label || !this.tabs.has(label)) return
    if (mode === 'switch')
      return async () => {
        this.active = label
      }
    if (this.tabs.size === 1) return
    return async (clock: Clock) => {
      await this.command(clock, 'await task.page(' + JSON.stringify(label) + ').close();emit(true)')
      this.tabs.delete(label)
      if (this.active === label) this.active = [...this.tabs][0] ?? 'p1'
    }
  }

  async close(retain = false) {
    try {
      if (!retain) await this.handle.close()
    } finally {
      await this.runtime.stop()
    }
  }
}

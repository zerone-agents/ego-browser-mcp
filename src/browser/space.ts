import { sceneResult, sceneScript } from './scene.js'
import type { SceneCommand } from './scene.js'
import { z } from 'zod'
import { TaskSpaceHandle } from '../backend/task-space.js'
import { ego, sdkSession } from '../backend/ego.js'
import { inspectPage, sensitive } from './page.js'
import type { PageRequest } from './page.js'

export interface BrowserCall {
  signal: AbortSignal
  dispatched?: true
  inputRelease?: 'failed' | 'recovered'
  /** Check cancellation, then return the remaining time. */
  check(): number
}

const tab = z.string().regex(/^p[1-9]\d*$/)
const view = z
  .object({
    origin: z.string().optional(),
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

  async start(call: BrowserCall) {
    // Drain creation even if cancelled. close() can also find a late space by its unique name.
    this.id = await this.handle.start(call.check())
  }

  private async command(call: BrowserCall, script: string) {
    // A snapshot and its action are separate CLI calls. Check the deadline before both.
    return this.run(this.handle.prefix(this.active) + script, call.check(), call.signal)
  }

  async navigate(call: BrowserCall, url: string) {
    await this.command(
      call,
      'await page.goto(' + JSON.stringify(url) + ',{timeout:' + call.check() + '});emit(true)',
    )
  }

  async wait(call: BrowserCall, ms: number) {
    await this.command(call, 'await page.waitForTimeout(' + JSON.stringify(ms) + ');emit(true)')
  }

  async inspect(call: BrowserCall, data: PageRequest) {
    let digest = ''
    if (data.action !== 'guard' && data.action !== 'scroll') {
      try {
        // The SDK snapshot stays private. Only its semantic control digest
        // crosses the CLI boundary, never the labels, URLs or field values.
        digest = z.string().regex(/^[a-f0-9]{64}$/).parse(await this.command(call, `
          if (new URL(await page.url()).protocol !== "https:") throw Error()
          const {createHash} = await import('node:crypto')
          const rows = (await page.snapshot()).split("\\n")
            .filter(line => /^\\s*(button|textbox|combobox|checkbox|radio|listbox|switch|option)\\b/.test(line))
            .map(line => line.replace(/ref=\\d+/g,"ref"))
          emit(createHash('sha256').update(JSON.stringify(rows)).digest('hex'))`))
      } catch (error) {
        call.check()
        const guard = await this.evaluate(call, { action: 'guard' }, '').catch(() => undefined)
        if (guard?.blocked) return guard
        throw error
      }
    }
    return this.evaluate(call, data, digest)
  }

  private async evaluate(call: BrowserCall, data: PageRequest, digest: string) {
    const expression =
      '({origin: location.protocol === "https:" ? location.origin : undefined, ...(' + inspectPage.toString() + ')(' + JSON.stringify(data) + ',' + sensitive.toString() + ',' + JSON.stringify(digest) + ')})'
    return view.parse(
      await this.command(
        call,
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

  async scene(call: BrowserCall, cmd: SceneCommand) {
    const script = this.handle.prefix(this.active) + sceneScript(cmd)
    const timeout = call.check()
    let receipt: unknown
    try {
      receipt = await this.run(script, timeout, call.signal)
    } catch (error) {
      // Cancellation/deadline can kill the SDK cell before its finally block.
      // Retry releases on the same managed page before closing the space.
      if (cmd.op === 'key' || (cmd.op === 'pointer' && cmd.args.gesture.type !== 'move')) {
        const release =
          cmd.op === 'key'
            ? [...cmd.args.keys]
                .reverse()
                .map((key) => 'await page.keyboard.up(' + JSON.stringify(key) + ').catch(()=>{released=false});')
                .join('')
            : 'await page.mouse.up();'
        const recovered = await this.run(
          this.handle.prefix(this.active) + 'let released=true;' + release + 'emit(released)', 2000,
        ).catch(() => false)
        call.inputRelease = recovered === true ? 'recovered' : 'failed'
      }
      throw error
    }
    const result = sceneResult.parse(receipt)
    if (result.dispatched) call.dispatched = true
    if (result.inputRelease) call.inputRelease = result.inputRelease
    return result
  }

  async handoff(call: BrowserCall) {
    await this.command(call, 'await task.handOff();emit(true)')
    return this.id
  }

  async resume(call: BrowserCall) {
    await this.command(call, 'await task.waitForControl({timeout:2000});emit(true)')
  }

  list() {
    return { spaceName: this.handle.name, active: this.active, tabs: [...this.tabs] }
  }

  prepareChange(mode: 'new' | 'switch' | 'close', label?: string) {
    if (mode === 'new') {
      if (label || this.tabs.size >= 8) return
      return async (call: BrowserCall) => {
        this.active = tab.parse(await this.command(call, 'emit((await task.newPage()).label)'))
        this.tabs.add(this.active)
      }
    }
    if (!label || !this.tabs.has(label)) return
    if (mode === 'switch')
      return async () => {
        this.active = label
      }
    if (this.tabs.size === 1) return
    return async (call: BrowserCall) => {
      await this.command(call, 'await task.page(' + JSON.stringify(label) + ').close();emit(true)')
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

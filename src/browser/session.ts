import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { deadline, Failure } from '../core/cancellation/deadline.js'
import { Space } from './space.js'
import type { BrowserCall } from './space.js'
import type { PageRequest } from './page.js'
import type { Command } from './tools.js'
import { tools } from './tools.js'

export type BrowserOptions = {
  create?: (id: string, title: string) => Space
  idleMs?: number
}

type SessionCall = BrowserCall & { pendingHandoff?: string }

class Session {
  readonly id = randomUUID()
  readonly space: Space
  paused = false
  items: { name: string; role: string; ref?: string | undefined }[] = []
  constructor(
    public origin: string,
    options: BrowserOptions,
    title = new URL(origin).hostname.replace(/^www\./, ''),
  ) {
    this.space = options.create?.(this.id, title) ?? new Space(this.id, title)
  }
}

function reply(code: string | null, data: Record<string, unknown> = {}, image?: string) {
  const status = data.action ? 'handoff' : code ? 'error' : 'ok'
  const result = { status, code, ...data }
  return {
    isError: !!code,
    structuredContent: result,
    content: [
      { type: 'text' as const, text: JSON.stringify(result) },
      ...(image ? [{ type: 'image' as const, mimeType: 'image/png', data: image }] : []),
    ],
  }
}

export class BrowserSessions {
  private current?: Session | undefined
  private idle?: NodeJS.Timeout
  private busy = false
  private readonly shutdown = new AbortController()

  constructor(
    private readonly options: BrowserOptions,
    private readonly timeout: number,
  ) {}

  list() {
    return tools.map(({ name, description, schema }) => ({
      name,
      description,
      inputSchema: { ...z.toJSONSchema(schema), type: 'object' as const },
      annotations: { readOnlyHint: false },
    }))
  }

  private async release(): Promise<string | undefined> {
    clearTimeout(this.idle)
    const session = this.current
    this.current = undefined
    // A handed-off space belongs to the user until explicit resumption.
    if (!session) return
    try {
      await session.space.close(session.paused)
      return undefined
    } catch {
      console.error(JSON.stringify({ operation: 'browser.end', code: 'cleanup_failed', taskId: session.id }))
      return session.id
    }
  }

  disconnect() {
    this.shutdown.abort()
    if (!this.busy) void this.release()
  }

  async call(name: string, args: unknown, signal: AbortSignal) {
    const tool = tools.find((t) => t.name === name)
    if (!tool) return reply('unknown_tool')
    if (this.busy) return reply('busy')
    const cmd = tool.parse(args)
    if (!cmd) return reply('invalid_arguments')
    if (cmd.op === 'screenshot' && cmd.args.canvas && cmd.args.mode !== 'pixels')
      return reply('invalid_arguments')
    if (cmd.op === 'key' && new Set(cmd.args.keys).size !== cmd.args.keys.length)
      return reply('invalid_arguments')
    if (cmd.op === 'open') {
      if (this.current) return reply('busy')
      const origin = new URL(cmd.args.url).origin
      this.current = new Session(origin, this.options, cmd.args.title)
    }
    const session = this.current
    if (!session || (cmd.op !== 'open' && cmd.args.sessionId !== session.id)) return reply('invalid_session')
    clearTimeout(this.idle)
    this.busy = true
    const clock = deadline(AbortSignal.any([signal, this.shutdown.signal]), this.timeout)
    const access: SessionCall = {
      signal: clock.signal,
      check: clock.remaining,
    }
    const started = performance.now()
    const record = (code: string | null) => {
      console.error(
        JSON.stringify({
          taskId: session.id,
          operation: name,
          elapsedMs: Math.round(performance.now() - started),
          code,
        }),
      )
    }
    try {
      access.check()
      const response = await this.dispatch(session, cmd, access)
      access.check()
      record(response.structuredContent.code)
      return response
    } catch (error) {
      const cause: unknown = clock.signal.reason ?? error
      const residual = await this.release()
      const failure = cause instanceof Failure ? cause.code : 'execution_failed'
      const code = access.pendingHandoff ?? failure
      record(code)
      return reply(code, {
        ...(access.pendingHandoff && { handoffError: failure, cleanupFailed: !!residual, origin: session.origin }),
        ...(access.dispatched && { dispatched: true, retryable: false }),
        ...(access.inputRelease && { inputRelease: access.inputRelease }),
        residual: residual || access.inputRelease === 'failed' ? [session.id] : [],
      })
    } finally {
      clock.dispose()
      this.busy = false
      if (this.shutdown.signal.aborted) await this.release()
      else if (this.current)
        this.idle = setTimeout(() => void this.release(), this.options.idleMs ?? 300000).unref()
    }
  }

  private async dispatch(session: Session, cmd: Command, access: SessionCall) {
    const { space, id: sessionId } = session
    const info = () => ({ sessionId, origin: session.origin, ...space.list() })
    const inspect = async (request: PageRequest) => {
      const view = await space.inspect(access, request)
      if (view.origin) session.origin = view.origin
      return view
    }
    const handoff = async (reason: string, details: Record<string, unknown> = {}) => {
      session.items = []
      access.pendingHandoff = reason
      const handoffSpaceId = await space.handoff(access)
      delete access.pendingHandoff
      session.paused = true
      return reply(reason, {
        ...info(),
        handoffSpaceId,
        ...details,
        action:
          details.inputRelease === 'failed'
            ? '按键或鼠标可能仍按下，请先在浏览器检查并释放输入，再完成操作并交还控制。'
            : '请在浏览器完成操作并交还控制，再请求 browser.resume。',
      })
    }
    if (cmd.op === 'end') {
      const residual = await this.release()
      return reply(residual ? 'cleanup_failed' : null, {
        retainedByUser: session.paused,
        residual: residual ? [residual] : [],
      })
    }
    if (session.paused && cmd.op !== 'resume') return reply('paused')
    if (
      cmd.op === 'canvas' ||
      cmd.op === 'key' ||
      cmd.op === 'pointer' ||
      (cmd.op === 'screenshot' && cmd.args.mode === 'pixels')
    ) {
      session.items = []
      const result = await space.scene(access, cmd)
      if (result.origin) session.origin = result.origin
      const details = {
        ...(result.dispatched && { dispatched: true }),
        ...(result.inputRelease && { inputRelease: result.inputRelease }),
        ...(result.inputRelease === 'failed' && { residual: [sessionId] }),
      }
      if ('blocked' in result) return handoff(result.blocked, details)
      if (result.dispatched) {
        // A gesture can navigate. Always resolve the current main frame in a
        // fresh call, never continue using the gesture's isolated world.
        const after = await inspect({ action: 'guard' }).catch(() => undefined)
        if (after?.blocked) return handoff(after.blocked, details)
        if (!after && result.inputRelease !== 'failed') {
          return reply('post_dispatch_unverified', {
            sessionId,
            ...space.list(),
            ...details,
            retryable: false,
            message: '输入已派发，无法复检当前页面。请先检查页面，勿重复操作。',
          })
        }
      }
      if (result.inputRelease === 'failed')
        return handoff('error' in result ? result.error : 'input_release_failed', details)
      if ('error' in result) return reply(result.error, { ...info(), ...details })
      if (!('info' in result)) return reply(null, { ...info(), ...details })
      const { image, area } = result
      if (cmd.op === 'canvas') return reply(null, { ...info(), ...result.info, pointerLockSupported: false })
      const png = Buffer.from(image ?? '', 'base64')
      if (png.length < 24 || !image?.startsWith('iVBORw0KGgo')) return reply('screenshot_unavailable', info())
      return reply(
        null,
        {
          ...info(),
          ...result.info,
          mode: 'pixels',
          area,
          pixelWidth: png.readUInt32BE(16),
          pixelHeight: png.readUInt32BE(20),
        },
        image,
      )
    }
    switch (cmd.op) {
      case 'resume':
        if (!session.paused) return reply('not_paused')
        access.check()
        try {
          await space.resume(access)
        } catch {
          return reply('paused')
        }
        session.paused = false
        break
      case 'handoff':
        return handoff('user_requested')
      case 'open':
        await space.start(access)
        access.check()
        await space.navigate(access, cmd.args.url)
        break
      case 'navigate':
      case 'tabs': {
        const { url } = cmd.args
        let change
        if (cmd.op === 'tabs') {
          const { mode, tab } = cmd.args
          if (mode === 'list') return tab || url ? reply('invalid_arguments') : reply(null, info())
          if ((mode === 'new') !== !!url) return reply('invalid_arguments')
          change = space.prepareChange(mode, tab)
          if (!change) return reply('invalid_arguments')
        }
        // Only a valid command may inspect or hand off the current page.
        const view = await inspect({ action: 'guard' })
        if (view.blocked) return handoff(view.blocked)
        access.check()
        if (change) {
          await change(access)
          access.check()
        }
        if (url) await space.navigate(access, url)
        break
      }
      case 'wait':
        await space.wait(access, cmd.args.ms)
        break
      case 'click':
      case 'fill': {
        const item = session.items.find((i) => i.ref === cmd.args.ref)
        if (!item) return reply('stale_ref')
        access.check()
        session.items = []
        const result = await inspect({
          action: cmd.op,
          ref: cmd.args.ref,
          ...(cmd.op === 'fill' && { value: cmd.args.value }),
        })
        if (result.blocked) return handoff(result.blocked)
        if (result.error) return reply(result.error)
        break
      }
      case 'scroll': {
        const result = await inspect({ action: 'scroll', delta: cmd.args.delta })
        if (result.blocked) return handoff(result.blocked)
        break
      }
    }
    access.check()
    const result = await inspect({
      action: cmd.op === 'screenshot' ? 'screenshot' : 'inspect',
    })
    if (result.blocked) return handoff(result.blocked)
    session.items = result.items ?? []
    return reply(null, { ...info(), items: session.items }, result.image)
  }
}

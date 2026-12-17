import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { deadline, Failure } from '../core/cancellation/deadline.js'
import { Space } from './space.js'
import type { BrowserCall } from './space.js'
import type { Command } from './tools.js'
import { tools } from './tools.js'

export type BrowserOptions = {
  origins: () => ReadonlySet<string>
  create?: (id: string, title: string) => Space
  idleMs?: number
}

class Session {
  readonly id = randomUUID()
  readonly space: Space
  paused = false
  items: { name: string; role: string; ref?: string | undefined }[] = []
  constructor(
    readonly origin: string,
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
  private revokedCleanup: Promise<string | undefined> | undefined
  private readonly shutdown = new AbortController()

  constructor(
    private readonly server: Server,
    private readonly options: BrowserOptions,
    private readonly timeout: number,
  ) {}

  list() {
    const allowed = this.options.origins()
    // Discovery can notice revocation before a call. Keep its cleanup receipt for the caller.
    if (this.current && !this.busy && !allowed.has(this.current.origin)) this.revokedCleanup = this.release()
    if (!allowed.size) return []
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
    if (this.revokedCleanup) {
      const cleanup = this.revokedCleanup
      const residual = await cleanup
      if (this.revokedCleanup === cleanup) this.revokedCleanup = undefined
      if (residual) return reply('permission_denied', { residual: [residual] })
    }
    const allowed = this.options.origins()
    if (!allowed.size || (this.current && !allowed.has(this.current.origin))) {
      const residual = this.busy ? undefined : await this.release()
      return reply('permission_denied', { residual: residual ? [residual] : [] })
    }
    if (this.busy) return reply('busy')
    const cmd = tool.parse(args)
    if (!cmd) return reply('invalid_arguments')
    if (cmd.op === 'open') {
      if (this.current) return reply('busy')
      const origin = new URL(cmd.args.url).origin
      if (!allowed.has(origin)) return reply('permission_denied')
      this.current = new Session(origin, this.options, cmd.args.title)
    }
    const session = this.current
    if (!session || (cmd.op !== 'open' && cmd.args.sessionId !== session.id)) return reply('invalid_session')
    clearTimeout(this.idle)
    this.busy = true
    const clock = deadline(AbortSignal.any([signal, this.shutdown.signal]), this.timeout)
    const access: BrowserCall = {
      signal: clock.signal,
      check: () => {
        const remaining = clock.remaining()
        if (!this.options.origins().has(session.origin)) throw new Failure('permission_denied')
        return remaining
      },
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
      const code = cause instanceof Failure ? cause.code : 'execution_failed'
      record(code)
      return reply(code, { residual: residual ? [residual] : [] })
    } finally {
      clock.dispose()
      this.busy = false
      if (this.shutdown.signal.aborted) await this.release()
      else if (this.current)
        this.idle = setTimeout(() => void this.release(), this.options.idleMs ?? 300000).unref()
    }
  }

  private async approve(message: string, access: BrowserCall) {
    if (!this.server.getClientCapabilities()?.elicitation?.form) return false
    const result = await this.server.elicitInput(
      {
        mode: 'form',
        message,
        requestedSchema: {
          type: 'object',
          properties: { approve: { type: 'boolean', title: '确认这一次操作', default: false } },
          required: ['approve'],
        },
      },
      { signal: access.signal, timeout: access.check() },
    )
    return result.action === 'accept' && result.content?.approve === true
  }

  private async dispatch(session: Session, cmd: Command, access: BrowserCall) {
    const { space, origin, id: sessionId } = session
    const info = () => ({ sessionId, origin, ...space.list() })
    const handoff = async (reason: string) => {
      session.items = []
      const handoffSpaceId = await space.handoff(access)
      session.paused = true
      return reply(reason, {
        ...info(),
        handoffSpaceId,
        action: '请在浏览器完成操作并交还控制，再请求 browser.resume。',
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
    switch (cmd.op) {
      case 'resume':
        if (!session.paused) return reply('not_paused')
        if (!(await this.approve('确认已完成手动操作并交还 ' + origin + ' 的浏览器控制权？', access)))
          return reply('confirmation_required')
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
        if (url && new URL(url).origin !== origin) return reply('permission_denied')
        // Only a valid command may inspect or hand off the current page.
        const view = await space.inspect(access, { origin, action: 'guard' })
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
        const operation = cmd.op === 'fill' ? '填写 ' + JSON.stringify(cmd.args.value) : '点击'
        const message = [
          origin + ' ' + space.list().active,
          operation + ' → ' + item.role + ' ' + JSON.stringify(item.name),
          'Agent 描述的对象和影响：' + cmd.args.impact,
          '可能立即提交、发布、删除或变更权限。请先在页面核对实际对象和表单。',
        ].join('\n')
        if (!(await this.approve(message, access))) return reply('confirmation_required')
        access.check()
        session.items = []
        const result = await space.inspect(access, {
          origin,
          action: cmd.op,
          ref: cmd.args.ref,
          ...(cmd.op === 'fill' && { value: cmd.args.value }),
        })
        if (result.blocked) return handoff(result.blocked)
        if (result.error) return reply(result.error)
        break
      }
      case 'scroll': {
        const result = await space.inspect(access, { origin, action: 'scroll', delta: cmd.args.delta })
        if (result.blocked) return handoff(result.blocked)
        break
      }
    }
    access.check()
    const result = await space.inspect(access, {
      origin,
      action: cmd.op === 'screenshot' ? 'screenshot' : 'inspect',
    })
    if (result.blocked) return handoff(result.blocked)
    session.items = result.items ?? []
    return reply(null, { ...info(), items: session.items }, result.image)
  }
}

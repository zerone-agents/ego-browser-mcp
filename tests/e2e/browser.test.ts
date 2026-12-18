import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'
import { expect, it, vi } from 'vitest'
import { createServer } from '../../src/mcp/server.js'
import { ego, sdkSession } from '../../src/backend/ego.js'
import { Space } from '../../src/browser/space.js'

// Replace a dedicated example.org page with an inert local fixture. No npm
// session, API calls, real settings or publishing credentials are involved.
const origin = 'https://example.org'
const html = `<!doctype html><title>Package settings</title>
  <label><input type="checkbox" name="require_2fa" value="">Require two-factor authentication for publishing</label>
  <label><input type="checkbox" name="notifications" value="">Send me login notifications</label>
  <button onclick="document.querySelector('section').hidden=false">Trusted Publisher</button>
  <section hidden><label>Repository<input name="repo"></label>
  <label>Workflow file<input name="workflow"></label>
  <form id="settings" action="/save" onsubmit="return false">
    <select name="permissions" multiple><option selected>read</option><option>admin</option></select>
  </form>
  <button form="settings" formaction="https://example.invalid/save">Offsite</button>
  <button form="settings" formtarget="_blank">Popup</button>
  <button form="settings" onclick="document.querySelector('h2').textContent='Saved'">Save</button></section>
  <h2>Review settings</h2>
  <h2>扫码登录设置</h2><h2>扫码登录通知</h2><h2>Sign in with Google is enabled</h2>`
async function reviewForm(stopAt?: 'login' | 'verification') {
  let fixture: Space | undefined
  let sessionId: string | undefined
  let closed = false
  let manual = false
  // In the automated run, change the fixture heading before the next
  // inspection. The actual isolated-world detector and MCP session run unchanged.
  let nextHeading: string | undefined
  const interactive = process.env.EGO_MANUAL_HANDOFF === '1'
  let failSnapshot = !interactive
  const runtime = sdkSession()
  const run: typeof ego = async (script, timeout, signal) => {
    // Without a human test operator, simulate only the two control-gate
    // calls. All document interactions still use the actual TaskSpace.
    if (!interactive && script.includes('task.handOff()')) {
      manual = true
      return true
    }
    if (!interactive && script.includes('task.waitForControl(')) {
      expect(manual).toBe(true)
      manual = false
      // Finish simulated user edits before the resumed SDK snapshot. Changing
      // the page between that snapshot and DOM inspection can invalidate refs.
      if (!nextHeading) return true
      script = script.replace(
        'await task.waitForControl({timeout:2000})',
        `await page.evaluate(text => { document.querySelector("h2").innerText = text }, ${JSON.stringify(nextHeading)})`,
      )
      nextHeading = undefined
    }
    expect(manual).toBe(false)
    if (script.includes('await page.goto(')) {
      script = script.replace(
        ';emit(true)',
        `;
        await page.cdp("Page.setDocumentContent",{
          frameId:(await page.cdp("Page.getFrameTree")).frameTree.frame.id,html:${JSON.stringify(html)}
        });emit(true)`,
      )
    }
    if (failSnapshot && script.includes('page.snapshot()')) {
      failSnapshot = false
      script = script.replace('page.snapshot()', `(async () => {
        await page.evaluate(text => { document.querySelector('h2').innerText = text }, ${JSON.stringify(nextHeading)})
        throw Error('fixture snapshot failure')
      })()`)
      nextHeading = undefined
    }
    if (nextHeading && script.includes('Runtime.evaluate')) {
      script = script.replace(
        'const {frameTree}',
        `
        await page.evaluate(text => { document.querySelector("h2").innerText = text }, ${JSON.stringify(nextHeading)})
        const {frameTree}`,
      )
      nextHeading = undefined
    }
    const result = await runtime.run(script, timeout, signal)
    if (script.includes('.finish(')) closed = true
    return result
  }
  const client = new Client({ name: 'fixture', version: '1' })
  const server = createServer(
    async () => {
      throw Error()
    },
    30000,
    {
      create: (id, title) => {
        fixture = new Space(id, title, run)
        return fixture
      },
    },
  )
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  let currentOrigin: string | undefined
  const call = async (name: string, args: object = {}, code: string | null = null) => {
    const response = await client.callTool({
      name: 'browser.' + name,
      arguments: {
        ...(sessionId && { sessionId }),
        ...args,
      },
    })
    if (name === 'screenshot')
      expect(response.content).toMatchObject([{ type: 'text' }, { type: 'image', mimeType: 'image/png' }])
    const view = z
      .object({
        origin: z.string().optional(),
        code: z.string().nullable(),
        status: z.string(),
        handoffSpaceId: z.number().optional(),
        sessionId: z.uuid().optional(),
        items: z
          .array(z.object({ name: z.string(), ref: z.uuid().optional(), filled: z.boolean().optional() }))
          .optional(),
      })
      .parse(response.structuredContent)
    sessionId ??= view.sessionId
    expect(view.code).toBe(code)
    if (code === 'verification' || code === 'login') {
      expect(view.status).toBe('handoff')
      expect(view.handoffSpaceId).toBeDefined()
    }
    currentOrigin = view.origin
    return view.items ?? []
  }
  try {
    if (!interactive) nextHeading = '扫码登录以验证身份'
    let start = await call('open', { url: origin + '/', title: 'npm 发布配置' }, interactive ? null : 'login')
    if (!interactive) {
      if (stopAt === 'login') return
      expect(failSnapshot).toBe(false)
      expect(closed).toBe(false)
      await call('snapshot', {}, 'paused')
      nextHeading = '扫码登录您的账号'
      await call('resume', {}, 'login')
      for (const prompt of ['Enter your 2FA code', 'Enter your two-factor authentication code']) {
        nextHeading = prompt
        await call('resume', {}, 'verification')
        if (stopAt === 'verification') return
      }
      nextHeading = 'Review settings'
      start = await call('resume')
      for (const [prompt, reason, restored] of [
        ['Sign in with Google to view your settings', 'login', 'Sign in with Google settings'],
        ['Please complete the CAPTCHA', 'verification', 'Review settings'],
      ] as const) {
        nextHeading = prompt
        await call(
          'click',
          { ref: start.find((item) => item.name === 'Trusted Publisher')?.ref, impact: 'Show settings' },
          reason,
        )
        nextHeading = restored
        start = await call('resume')
        expect(start.some((item) => item.name === 'Repository')).toBe(false)
      }
    }
    expect(start).toContainEqual({ name: 'Review settings' })
    await call('click', {
      ref: start.find((item) => item.name === 'Trusted Publisher')?.ref,
      impact: 'Show settings',
    })
    await call('handoff', {}, 'user_requested')
    await call('snapshot', {}, 'paused')
    if (interactive) {
      console.log('Return control of the Package settings fixture to ego-lite within 3 minutes.')
      await vi.waitFor(() => call('resume'), { timeout: 180000, interval: 2000 })
    } else {
      const form = await call('resume')
      nextHeading = 'Sign in with Google to update your preferences'
      await call(
        'fill',
        {
          ref: form.find((item) => item.name === 'Repository')?.ref,
          impact: 'Edit local example',
          value: 'blocked',
        },
        'login',
      )
      nextHeading = 'Review settings'
      const restored = await call('resume')
      expect(restored.find((item) => item.name === 'Repository')?.filled).toBe(false)
    }
    for (const [name, value] of [
      ['Repository', 'demo'],
      ['Workflow file', 'release.yml'],
    ]) {
      const snapshot = await call('snapshot')
      await call('fill', {
        ref: snapshot.find((item) => item.name === name)?.ref,
        impact: 'Edit local example',
        value,
      })
    }
    const review = await call('screenshot')
    expect(review.filter((item) => item.filled)).toHaveLength(3)
    expect(review.some((item) => ['Offsite', 'Popup'].includes(item.name) && item.ref)).toBe(false)
    await call(
      'click',
      { ref: review.find((item) => item.name === 'Save')?.ref, impact: 'Save settings' },
    )
    expect(await call('snapshot')).toContainEqual({ name: 'Saved' })
    await call('tabs', { mode: 'new', url: 'https://example.com/' })
    expect(currentOrigin).toBe('https://example.com')
    await call('scroll', { delta: 80 })
    await call('wait', { ms: 50 })
    await call('tabs', { mode: 'switch', tab: 'p1' })
    expect(currentOrigin).toBe(origin)
    const original = await call('tabs', { mode: 'close', tab: 'p2' })
    expect(original.filter((item) => item.filled)).toHaveLength(3)
    await call('end')
    expect(closed).toBe(true)
  } finally {
    try {
      if (!interactive && !closed && sessionId) {
        if (manual) {
          // A prompt left on the fixture would immediately trigger handoff again.
          nextHeading = 'Review settings'
          await call('resume')
          expect(manual).toBe(false)
        }
        await call('end')
        expect(closed).toBe(true)
      }
    } finally {
      try {
        // Only the automated fixture is ours to close if MCP cleanup failed.
        if (!interactive && !closed && fixture) {
          manual = false
          await fixture.close()
        }
      } finally {
        await client.close().finally(() => runtime.stop())
      }
    }
  }
}

it('reviews an isolated npm publishing form across browser calls with an inert save button', () => reviewForm(), 240000)
it.skipIf(process.env.EGO_MANUAL_HANDOFF === '1').each(['login', 'verification'] as const)(
  'releases the fixture when the test exits during simulated %s',
  (reason) => reviewForm(reason),
  60000,
)

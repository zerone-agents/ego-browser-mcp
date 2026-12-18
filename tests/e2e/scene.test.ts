import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { sdkSession } from '../../src/backend/ego.js'
import { Space } from '../../src/browser/space.js'
import { createServer } from '../../src/mcp/server.js'

const html = `<!doctype html><style>body{margin:32px}</style><canvas width="240" height="160"></canvas>
<h2>Ready</h2><script>
const c=document.querySelector('canvas'), gl=c.getContext('webgl',{preserveDrawingBuffer:true})
let held=false, drag=false, distance=0, turn=0
function draw(){
  gl.clearColor(0.1,0.2,0.3,1)
  gl.clear(gl.COLOR_BUFFER_BIT)
  // A landmark grows as the camera approaches and shifts left as it turns right.
  const size=20+distance/2
  gl.enable(gl.SCISSOR_TEST)
  gl.scissor(120-turn-size/2,80-size/2,size,size)
  gl.clearColor(1,0.8,0.4,1)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.disable(gl.SCISSOR_TEST)
  document.querySelector('h2').textContent=[distance,turn,held,drag].join(' ')
}
c.onkeydown=e=>{if(e.code==='KeyB'){held=true;c.blur();draw()}if(e.code==='KeyW' && e.shiftKey && e.isTrusted){held=true;distance=100;draw()}}
window.onkeyup=e=>{if(e.code==='KeyW'||e.code==='KeyB'){held=false;draw()}}
let blurOnMove=false
c.onmousedown=e=>{
  drag=true
  if(e.offsetX===40 && e.offsetY===80)c.blur()
  if(e.offsetX===40 && e.offsetY===90){c.focus();blurOnMove=true}
  draw()
}
c.onmouseup=()=>{drag=false;draw()}
c.onmousemove=e=>{
  if(!e.isTrusted || !drag)return
  turn+=e.movementX
  if(blurOnMove && document.activeElement===c){blurOnMove=false;c.blur()}
  draw()
}
draw()
</script>`

it('moves and turns in WebGL with trusted input, releases controls and captures only the requested area', async () => {
  const runtime = sdkSession()
  let next: 'login' | 'pixels' | undefined
  let manual = false
  const server = createServer(
    async () => {
      throw Error()
    },
    30000,
    {
      create: (id, title) =>
        new Space(id, title, async (script, timeout, signal) => {
          if (script.includes('await page.goto('))
            script = script.replace(
              ';emit(true)',
              `;await page.cdp("Page.setDocumentContent",{frameId:(await page.cdp("Page.getFrameTree")).frameTree.frame.id,html:${JSON.stringify(html)}});emit(true)`,
            )
          // Change the actual main document at deterministic points. Only the
          // user control gate is simulated, so no manual Space is left behind.
          if (script.includes('task.handOff()')) {
            manual = true
            return true
          }
          if (script.includes('task.waitForControl(')) {
            manual = false
            script = script.replace(
              'await task.waitForControl({timeout:2000})',
              'await page.goto("https://example.org")',
            )
          }
          if (next === 'pixels' && script.includes('ego-mcp-scene')) {
            script = script.replace(
              'const {frameTree}',
              'await page.goto("https://example.com");const {frameTree}',
            )
            next = undefined
          }
          if (next === 'login' && script.includes('ego-mcp-scene')) {
            script = script.replace(
              'page.mouse.up()',
              `page.mouse.up().then(async()=>{
              await page.goto("https://example.com")
              await page.evaluate(()=>{document.body.innerHTML='<input type=password>'})
            })`,
            )
            next = undefined
          }
          return runtime.run(script, timeout, signal)
        }),
    },
  )
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'scene', version: '1' })
  await server.connect(a)
  await client.connect(b)
  let sessionId: string | undefined
  const call = async (op: string, args = {}) => {
    const response = await client.callTool({
      name: 'browser.' + op,
      arguments: { ...(sessionId && { sessionId }), ...args },
    })
    const data = z.record(z.string(), z.unknown()).parse(response.structuredContent)
    expect(data.code, op).toBeNull()
    return { data, image: op === 'screenshot' ? z.array(z.unknown()).parse(response.content)[1] : undefined }
  }
  try {
    sessionId = z.uuid().parse((await call('open', { url: 'https://example.org' })).data.sessionId)
    const { data } = await call('canvas')
    const canvas = z.array(z.object({ id: z.uuid() })).parse(data.canvases)[0]?.id
    expect(canvas).toBeDefined()
    await call('canvas', { canvas })
    const shot = () => call('screenshot', { mode: 'pixels', canvas })
    const before = await shot()
    expect(before.data.area).toEqual({ x: 32, y: 32, width: 240, height: 160 })
    expect(before.data.pixelWidth).toBe(Math.round(240 * Number(data.devicePixelRatio)))
    const different = (a: unknown, b: unknown) => expect(JSON.stringify(a) === JSON.stringify(b)).toBe(false)
    expect(JSON.stringify(before.image) === JSON.stringify((await shot()).image)).toBe(true)
    different(before.image, (await call('screenshot')).image)
    expect((await call('screenshot', { mode: 'pixels' })).data.pixelWidth).toBeGreaterThan(
      Number(before.data.pixelWidth),
    )
    expect((await call('key', { canvas, keys: ['Shift', 'w'], durationMs: 1000 })).data.dispatched).toBe(true)
    const moved = await shot()
    different(moved.image, before.image)
    await call('pointer', { canvas, gesture: { type: 'drag', x: 40, y: 60, endX: 120, endY: 60 } })
    different((await shot()).image, moved.image)
    expect((await call('snapshot')).data.items).toContainEqual({
      role: 'heading',
      name: '100 80 false false',
    })
    for (const drag of [
      { canvas, gesture: { type: 'drag', x: 40, y: 80, endX: 120, endY: 80 } },
      { gesture: { type: 'drag', x: 72, y: 112, endX: 152, endY: 112 } },
    ]) {
      await call('canvas', { canvas })
      const blurred = await client.callTool({ name: 'browser.pointer', arguments: { sessionId, ...drag } })
      expect(blurred.structuredContent).toMatchObject({ code: 'focus_lost' })
      expect((await call('snapshot')).data.items).toContainEqual({
        role: 'heading',
        name: '100 80 false false',
      })
    }
    await call('pointer', { canvas, gesture: { type: 'move', x: 120, y: 60, dx: 10, dy: 5 } })
    await call('pointer', { gesture: { type: 'click', x: 100, y: 100 } })
    await call('canvas', { canvas })
    const lost = await client.callTool({
      name: 'browser.key',
      arguments: { sessionId, canvas, keys: ['b'], durationMs: 1000 },
    })
    expect(lost.structuredContent).toMatchObject({ code: 'focus_lost' })
    expect((await call('snapshot')).data.items).toContainEqual({
      role: 'heading',
      name: '100 80 false false',
    })
    expect((await call('canvas')).data.canvases).toMatchObject([{ id: canvas, focused: false }])
    const lateFocus = await client.callTool({
      name: 'browser.pointer',
      arguments: { sessionId, gesture: { type: 'drag', x: 72, y: 122, endX: 152, endY: 122 } },
    })
    expect(lateFocus.structuredContent).toMatchObject({ code: 'focus_lost' })
    // Only the first 10px step ran, and mouseup cleared the drag flag.
    expect((await call('snapshot')).data.items).toContainEqual({
      role: 'heading',
      name: '100 90 false false',
    })
    next = 'login'
    const blocked = await client.callTool({
      name: 'browser.pointer',
      arguments: { sessionId, gesture: { type: 'click', x: 100, y: 100 } },
    })
    expect(blocked.structuredContent).toMatchObject({
      status: 'handoff',
      code: 'login',
      origin: 'https://example.com',
      dispatched: true,
    })
    await call('resume')
    next = 'pixels'
    const pixels = await call('screenshot', { mode: 'pixels' })
    expect(pixels.data.origin).toBe('https://example.com')
    expect(pixels.image).toMatchObject({ type: 'image' })
    expect((await call('canvas')).data.origin).toBe('https://example.com')
  } finally {
    if (sessionId && manual) await client.callTool({ name: 'browser.resume', arguments: { sessionId } })
    if (sessionId) await client.callTool({ name: 'browser.end', arguments: { sessionId } })
    await client.close()
    await runtime.stop()
  }
}, 60000)

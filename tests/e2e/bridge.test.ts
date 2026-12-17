import { expect, it } from 'vitest'
import { sdkSession, egoPage } from '../../src/backend/ego.js'
import { runTask } from '../../src/core/tasks/task.js'

it('captures example.com document receipts across CLI calls without an account', async () => {
  const outcome = await runTask(new AbortController().signal, 35000, async task => {
    const { run: ego, stop } = sdkSession()
    task.own('runtime', stop)
    const emit = 'const emit=v=>console.log("MCP="+JSON.stringify(v));'
    const id = await ego(emit + 'emit((await taskSpace("ego-mcp-' + task.id + '")).spaceId)', 5000)
    if (typeof id !== 'number') throw Error()
    const prefix = emit + 'const task=await taskSpace(' + id + '), page=task.page("p1");'
    task.own('page', async () => { await ego(prefix + 'await task.finish({keep:[]});emit(true)', 5000) })
    const page = egoPage(task, ego, prefix)
    const domain = 'example.com'
    await page.start(domain, 'example.com/')
    await page.goto('https://example.com/', domain)
    const initial = await page.capture(domain)
    await page.reload(domain)
    const reload = await page.capture(domain)
    const empty = await page.cookies(domain, ['ego_test_missing'])
    await page.evaluate('window.scrollBy(0,20)', domain)
    const status = await page.evaluate("fetch('/').then(r => r.status)", domain)
    const document = (entries: unknown[]) => entries.some(entry => !!entry && typeof entry === 'object' &&
      'responseStatus' in entry && entry.responseStatus === 200 && 'url' in entry && entry.url === 'https://example.com/')
    return { initial: document(initial), reload: document(reload), empty, status }
  })
  expect(outcome).toMatchObject({ value: { initial: true, reload: true, empty: [], status: 200 }, residual: [] })
}, 45000)

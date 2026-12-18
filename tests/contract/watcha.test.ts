import { runInNewContext } from 'node:vm'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, expect, it, vi } from 'vitest'
import { browserRuntime } from '../../src/backend/runtime.js'
import { createServer } from '../../src/mcp/server.js'

vi.hoisted(() => vi.stubEnv('EGO_ADAPTER_DIR', process.cwd() + '/plugins'))
afterAll(() => vi.unstubAllEnvs())

const origin = 'https://watcha.cn'
const product = origin + '/products/test-app'
const card = (section: string, href = product) => ({
  href, origin: new URL(href).origin, pathname: new URL(href).pathname,
  innerText: 'Test\n@Studio\n7.5\n10 猹评\nExample',
  closest: () => ({ innerText: section }),
})

// Exercise the actual fixed projections against small, offline page fixtures.
async function fixture() {
  const elements = new Map<string, unknown[]>()
  const body = { innerText: '' }
  const document = {
    body, querySelectorAll: (s: string) => elements.get(s) ?? [],
    querySelector: (s: string) => elements.get(s)?.[0],
  }
  const goto = vi.fn(async (url: string) => url)
  const server = createServer(async task => browserRuntime(task, {
    goto, reload: vi.fn(), cookies: vi.fn(), start: vi.fn(), capture: vi.fn(), fetchJson: vi.fn(),
    evaluate: async script => script.includes('document.readyState') ? { chars: 2000 } : runInNewContext(script, {
      document, URL, location: { origin }, setTimeout: (cb: () => void) => cb(),
    }),
  }), 5000)
  const [left, right] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'watcha-test', version: '1' })
  await server.connect(left)
  await client.connect(right)
  const call = async (cmd: string, args = {}) =>
    (await client.callTool({ name: 'watcha.' + cmd, arguments: args })).structuredContent
  return { elements, body, goto, call, client }
}

it('validates before navigation and only exposes read operations', async () => {
  const { goto, call, client } = await fixture()
  for (const [cmd, args] of [
    ['product', { slug: '../quest' }], ['reviews', { slug: 'x?y' }], ['search', { query: '  ' }],
    ['products', { feed: 'unknown' }], ['hot_posts', { limit: 31 }], ['checkin_status', { click: true }],
  ] as const) expect(await call(cmd, args)).toMatchObject({ code: 'invalid_arguments' })
  expect(await call('checkin')).toMatchObject({ code: 'unknown_tool' })
  expect(goto).not.toHaveBeenCalled()
  await client.close()
})

it('separates the feeds, deduplicates products and encodes search parameters', async () => {
  const { elements, goto, call, client } = await fixture()
  elements.set('.product-card-unified-wrapper a[href*="/products/"]', [
    card('热门产品'), card('热门产品'), card('最新产品', product + '-2'), card('最新产品', 'https://example.org/products/x'),
  ])
  expect(await call('products')).toMatchObject({ path: ['watcha.products'], sources: [product],
    data: [{ slug: 'test-app', name: 'Test', creator: 'Studio', summary: 'Example', score: 7.5 }] })
  expect(await call('products', { feed: 'latest' })).toMatchObject({ data: [{ slug: 'test-app-2' }] })
  expect(await call('search', { query: 'x &y', limit: 1 })).toMatchObject({ data: [{ url: product }] })
  expect(goto).toHaveBeenLastCalledWith(origin + '/search?q=x%20%26y&tab=products&search_mode=fuzzy', 'watcha.cn')
  await client.close()
})

it('extracts the public entry, handles missing fields and empty reviews', async () => {
  const { elements, call, client } = await fixture()
  const args = { slug: 'test-app' }
  elements.set('.product-info h2', [{ innerText: 'Test' }])
  elements.set('a[href]', [{ innerText: '访问', protocol: 'https:', origin: 'https://example.org', pathname: '/game' }])
  expect(await call('product', args)).toMatchObject({ data: [{ name: 'Test', website: 'https://example.org/game' }] })
  expect(await call('reviews', args)).toMatchObject({ code: 'no_results' })
  elements.set('.review-item-wrapper .review-layout', ['GOOD','BAD'].map(innerText => ({
    innerText, querySelector: (s: string) => s === '.tiptap.readonly' ? { innerText: '展开\n正文' } : null,
  })))
  expect(await call('reviews', args)).toMatchObject({ sources: [product],
    data: [{ rating: 'GOOD', body: '正文', author: null }, { rating: 'BAD' }] })
  await client.close()
})

it('keeps unknown reaction state distinct from unselected and rejects a different tab', async () => {
  const { elements, call, client } = await fixture()
  elements.set('.tab-button.active', [{ innerText: '最新帖子' }])
  expect(await call('hot_posts')).toMatchObject({ code: 'invalid_response' })
  elements.set('.tab-button.active', [{ innerText: '热门帖子' }])
  elements.set('.post-layout', [{
    querySelector: (s: string) => s === '.lucide-thumbs-up'
      ? { closest: () => ({ classList: { contains: (name: string) => name === 'outline-button--selected' } }) } : null,
    querySelectorAll: () => ['true', 'false', null].map(value => ({
      querySelector: () => ({ innerText: '🎉' }), getAttribute: () => value,
    })),
  }])
  expect(await call('hot_posts')).toMatchObject({ data: [{ liked: true,
    reactions: [{ reacted: true }, { reacted: false }, { reacted: null }] }] })
  await client.close()
})

it('distinguishes loading, login, both sign-in states and redirects', async () => {
  const { goto, body, call, client } = await fixture()
  const check = () => call('checkin_status')
  let loading = true
  Object.defineProperty(body, 'innerText', { configurable: true, get() {
    if (!loading) return '登录后即可查看'
    loading = false
    return '加载中\n登录后即可查看'
  } })
  expect(await check()).toMatchObject({ code: 'login' })
  expect(loading).toBe(false)
  Object.defineProperty(body, 'innerText', { writable: true, value: '' })
  for (const checkedIn of [false, true]) {
    body.innerText = '1,234\n瓜子\n已连续签到 3 天\n' + (checkedIn ? '今日已签到' : '立即签到')
    expect(await check()).toMatchObject({ data: [{ balance: 1234, checkedIn, streakDays: 3 }] })
  }
  goto.mockResolvedValueOnce(origin + '/login').mockResolvedValueOnce(origin + '/').mockResolvedValueOnce('https://other.watcha.cn/')
  for (const code of ['login','invalid_response','permission_denied']) expect(await check()).toMatchObject({ code })
  await client.close()
})

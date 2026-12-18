import { AdapterError, errors } from '@jackwener/browsermcp/adapter-sdk'

export const limit = { name: 'limit', type: 'int', min: 1, max: 30, default: 10, help: 'Maximum rows from the first batch' }
export const slug = { name: 'slug', type: 'string', required: true, maxLength: 120, help: 'Product slug from watcha.search' }
const home = 'https://watcha.cn'
const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/

export function productPath(value) {
  if (!valid.test(value)) throw errors.argument('Invalid product slug')
  return '/products/' + value
}

// Wait for client-rendered cards. Keep selectors and page code independent of caller input.
export async function read(tab, path, project, count = 1) {
  const url = home + path
  await tab.goto(url)
  const target = new URL(await tab.url())
  const expected = new URL(url)
  if (target.origin !== home) throw new AdapterError('permission_denied', 'Unexpected origin')
  if (target.pathname === '/login') throw errors.auth()
  if (target.pathname !== expected.pathname ||
      [...expected.searchParams].some(([key, value]) => target.searchParams.get(key) !== value)) {
    throw new AdapterError('invalid_response', 'Unexpected page')
  }
  const end = Date.now() + 3000
  let rows
  do {
    rows = await project()
    if (Array.isArray(rows) && rows.length) break
    if (rows === 'login') throw errors.auth()
    if (rows === null) throw new AdapterError('invalid_response', 'Unexpected page state')
    if (Date.now() >= end) break
    await new Promise(resolve => setTimeout(resolve, 200))
  } while (true)
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new AdapterError('invalid_response', 'Malformed result')
  }
  return rows.slice(0, count).map(row => ({ ...row, url }))
}

export async function products(tab, path, count, section) {
  const rows = await read(tab, path, () => tab.evaluate(() => {
    const cards = document.querySelectorAll('.product-card-unified-wrapper a[href*="/products/"]')
    return Array.from(cards).filter(a =>
      a.origin === location.origin && /^\/products\/[^/]+$/.test(a.pathname) && a.innerText.trim()
    ).map(a => {
      const lines = a.innerText.trim().split(/\n+/)
      const score = lines.find(s => /^\d+\.\d+$/.test(s))
      return {
        slug: a.pathname.split('/')[2], name: lines[0],
        section: a.closest('.products-container')?.innerText.trim().split('\n')[0],
        creator: lines.find(s => s.startsWith('@'))?.slice(1),
        summary: lines.length > 2 && !lines.at(-1).endsWith('猹评') ? lines.at(-1) : undefined,
        score: score ? Number(score) : undefined,
      }
    })
  }), 100)
  const seen = new Set()
  return rows.filter(r => {
    if (!r.name || !valid.test(r.slug) || seen.has(r.slug) || (section && r.section !== section)) return false
    seen.add(r.slug)
    return true
  }).slice(0, count).map(r => ({ ...r, url: home + productPath(r.slug) }))
}

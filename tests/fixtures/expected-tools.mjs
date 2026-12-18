import { readFileSync } from 'node:fs'

// Derive expectations independently of the server's discovery and capability filters.
const sdk = import.meta.resolve('@jackwener/browsermcp/adapter-sdk')
const manifest = JSON.parse(readFileSync(new URL('../adapters/manifest.json', sdk), 'utf8'))
export const watchaNames = [
  'watcha.products', 'watcha.search', 'watcha.product', 'watcha.reviews', 'watcha.hot_posts', 'watcha.checkin_status',
]
export const readNames = Object.entries(manifest.sites).flatMap(([site, commands]) =>
  Object.entries(commands).filter(([, meta]) => meta.access === 'read').map(([name]) => site + '.' + name),
).concat(watchaNames).sort()

export const browserNames = [
  'browser.click', 'browser.end', 'browser.fill', 'browser.handoff', 'browser.navigate', 'browser.open',
  'browser.resume', 'browser.screenshot', 'browser.scroll', 'browser.snapshot', 'browser.tabs', 'browser.wait',
]
export const toolNames = [...readNames, ...browserNames].sort()

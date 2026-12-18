import { spawnSync } from 'node:child_process'

console.log('Node', process.version)
try {
  const { adapters } = await import('../dist/backend/upstream.js')
  const sites = Object.keys(adapters.sites).filter(site => !adapters.pluginSites.has(site)).map(site => adapters.sites[site])
  if (adapters.pluginDir) console.log('External sites:', [...adapters.pluginSites].join(', ') || '(none)')
  const { catalog, excluded } = await import('../dist/adapters/catalog.js')
  console.log('Built-in sites:', sites.length, 'commands:', sites.reduce((sum, site) => sum + Object.keys(site).length, 0))
  console.log('Read candidates:', catalog.size, 'unsupported:', excluded.size)
  if (process.argv.includes('--verbose')) {
    for (const [name, reasons] of excluded) console.log(name, reasons.join(', '))
  }
  console.log('Available read commands:', [...catalog.keys()].join(', '))
  console.log('BrowserMCP 0.0.44 Adapters OK')
} catch {
  console.error('incompatible_runtime: adapters unavailable. Run pnpm install --frozen-lockfile and pnpm build.')
  process.exitCode = 1
}
try {
  const version = spawnSync(process.env.EGO_BIN || 'ego-browser', ['--version'],
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })
  const label = (version.stdout + version.stderr).match(/^ego-browser [\d.]+/)?.[0]
  const help = spawnSync(process.env.EGO_BIN || 'ego-browser', ['help', 'nodejs'],
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })
  const usage = help.stdout + help.stderr
  if (version.status !== 0 || !label || help.status !== 0 ||
      !usage.includes('--session') || !usage.includes('--timeout-ms')) throw Error()
  console.log(label, 'SDK session OK')
} catch {
  console.error('Check EGO_BIN and ego-browser help nodejs. Tested with 0.6.5.30.')
  process.exitCode = 1
}

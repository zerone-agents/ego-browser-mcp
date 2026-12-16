import { spawnSync } from 'node:child_process'

console.log('Node', process.version)
try {
  const { readManifest } = await import('../dist/backend/upstream.js')
  const sites = Object.values(await readManifest())
  const { catalog, excluded } = await import('../dist/adapters/catalog.js')
  console.log('Built-in sites:', sites.length, 'commands:', sites.reduce((sum, site) => sum + Object.keys(site).length, 0))
  console.log('Read candidates:', catalog.size, 'unsupported:', excluded.size)
  if (process.argv.includes('--verbose')) {
    for (const [name, reasons] of excluded) console.log(name, reasons.join(', '))
  }
  console.log('Candidates before grants:', [...catalog.keys()].join(', '))
  console.log('BrowserMCP 0.0.44 Runtime OK')
} catch {
  console.error('Runtime unavailable. Run pnpm install --frozen-lockfile and pnpm build.')
  process.exitCode = 1
}
try {
  const version = spawnSync(process.env.EGO_BIN || 'ego-browser', ['--version'],
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })
  if (version.status !== 0 || !/^ego-browser 0\.6\.4\.33\b/.test(version.stdout + version.stderr)) throw Error()
  console.log('ego-browser 0.6.4.33 OK')
} catch {
  console.error('Check EGO_BIN and ego-browser --version. Tested with 0.6.4.33.')
  process.exitCode = 1
}

import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const read = path => readFileSync(path, 'utf8')
const { name, version, description, repository, license, type, engines, bin, dependencies } = JSON.parse(read('package.json'))
const upstream = dirname(dirname(fileURLToPath(import.meta.resolve('@jackwener/browsermcp/adapter-sdk'))))
const pinned = dependencies['@jackwener/browsermcp']
assert.equal(JSON.parse(read(join(upstream, 'package.json'))).version, pinned)
const patch = 'patches/browsermcp-' + pinned + '.patch'
const out = resolve('release')
const stage = mkdtempSync(join(tmpdir(), 'ego-mcp-pack-'))
try {
  mkdirSync(out, { recursive: true })
  const dist = join(stage, 'dist')
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json', '--outDir', dist], { stdio: 'inherit' })
  chmodSync(join(dist, 'main.js'), 0o755)
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name, version, description, repository, license, type, engines, bin, dependencies,
    bundledAdapters: true, publishConfig: { access: 'public' },
  }, null, 2) + '\n')
  const vendor = join(stage, 'vendor/browsermcp')
  mkdirSync(vendor, { recursive: true })
  cpSync(join(upstream, 'adapters'), join(vendor, 'adapters'), {
    recursive: true,
    filter: path => lstatSync(path).isDirectory() || path.endsWith('.js') || basename(path) === 'manifest.json',
  })
  // Check every hunk against the exact files being shipped, without modifying them.
  execFileSync('git', ['apply', '--reverse', '--check', resolve(patch)], { cwd: vendor, stdio: 'inherit' })
  cpSync(join(upstream, 'LICENSE'), join(vendor, 'LICENSE'))
  cpSync(patch, join(vendor, 'changes.patch'))
  writeFileSync(join(vendor, 'NOTICE'), [
    'BrowserMCP ' + pinned + ' adapters, Apache-2.0, https://github.com/jackwener/BrowserMCP',
    'Modified by ego-browser-mcp. See changes.patch for affected files and changes.',
  ].join('\n') + '\n')
  cpSync('LICENSE', join(stage, 'LICENSE'))
  const repo = 'https://github.com/zerone-agents/ego-browser-mcp/blob/v' + version + '/'
  const readme = read('README.md').replace(/\]\((?!https?:|#)/g, '](' + repo)
  writeFileSync(join(stage, 'README.md'), readme)
  const skill = 'skills/ego-browser-mcp'
  cpSync(skill, join(stage, skill), {
    recursive: true,
    filter: path => lstatSync(path).isDirectory() || /\.(md|yaml)$/.test(path),
  })
  execFileSync('tar', ['-czf', join(out, 'ego-browser-mcp-skill-' + version + '.tar.gz'),
    '-C', join(stage, 'skills'), 'ego-browser-mcp'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', out, '--loglevel=error'], { cwd: stage, stdio: 'inherit' })
} finally {
  rmSync(stage, { recursive: true, force: true })
}

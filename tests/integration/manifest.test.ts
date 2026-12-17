import { mkdtemp, mkdir, symlink, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { it, expect } from 'vitest'
import { loadAdapters } from '../../src/backend/upstream.js'

it('rejects missing, invalid and inconsistent builtin manifests instead of falling back to source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'adapter-contract-'))
  try {
    const upstream = new URL('../', import.meta.resolve('@jackwener/browsermcp/adapter-sdk'))
    await symlink(new URL('dist', upstream), join(root, 'dist'))
    await writeFile(join(root, 'package.json'), '{"version":"0.0.44","type":"module"}')
    const load = () => loadAdapters(pathToFileURL(root + '/'))
    const reject = () => expect(load()).rejects.toThrow('incompatible_runtime')
    await reject()
    const dir = join(root, 'adapters', 'example')
    await mkdir(dir, { recursive: true })
    const file = join(root, 'adapters/manifest.json')
    const meta = { description: 'Sample', access: 'read', domain: 'example.org', args: [] }
    await writeFile(join(dir, 'list.js'), 'export default { ...' + JSON.stringify(meta) + ', run() {} }')
    await reject()
    for (const manifest of [{ format: 2, sites: {} }, { format: 1, sites: {} },
      { format: 1, sites: { example: { list: null } } },
      { format: 1, sites: { example: { missing: meta } } }]) {
      await writeFile(file, JSON.stringify(manifest))
      await reject()
    }
    await writeFile(file, JSON.stringify({ format: 1, sites: { example: { list: meta } } }))
    expect((await load()).sites.example).toHaveProperty('list')
  } finally { await rm(root, { recursive: true, force: true }) }
})

import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { sdkSession } from '../../src/backend/ego.js'
import { TaskSpaceHandle } from '../../src/backend/task-space.js'

it('shares a synthetic login across distinct default-profile spaces and closes only its own page', async () => {
  const server = createServer((_, response) => response.end('Profile fixture')).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const url = 'http://127.0.0.1:' + address.port
  const key = 'probe_' + randomUUID().replaceAll('-', '')
  function owner() {
    const runtime = sdkSession()
    const space = new TaskSpaceHandle(randomUUID(), 'Profile fixture', runtime.run)
    const run = (script: string) => runtime.run(space.prefix('p1') + script, 10000)
    return { runtime, space, run }
  }
  const a = owner()
  const b = owner()
  const read = 'emit(await page.evaluate(() => document.cookie.split(/; */).includes("' + key + '=test")))'
  try {
    const first = await a.space.start(10000)
    const second = await b.space.start(10000)
    expect(second).not.toBe(first)
    await a.run('await page.goto("' + url + '/first");await page.evaluate(() => document.cookie="' +
      key + '=test; Path=/; Max-Age=60; SameSite=Strict");emit(true)')
    expect(await b.run('await page.goto("' + url + '/second");' + read)).toBe(true)
    await b.space.close()
    await b.runtime.stop()
    expect(await a.run('emit(await page.url())')).toBe(url + '/first')
    expect(await a.run(read)).toBe(true)
  } finally {
    server.close()
    server.closeAllConnections()
    try {
      await a.run('await page.evaluate(() => document.cookie="' + key + '=; Path=/; Max-Age=0");emit(true)')
    } finally {
      await Promise.all([a, b].map(async ({ runtime, space }) => {
        try { await space.close() } finally { await runtime.stop() }
      }))
    }
  }
}, 60000)

import { afterEach, expect, it, vi } from 'vitest'
import { runTask } from '../../src/core/tasks/task.js'
import { Failure } from '../../src/core/cancellation/deadline.js'

afterEach(() => vi.useRealTimers())

it.each(['success','cancelled','timeout','execution_failed','disconnect'])('isolates concurrent tasks on %s', async reason => {
  vi.useFakeTimers()
  const pages = new Set(['user'])
  let resume = () => {}
  const wait = new Promise<void>(resolve => { resume = resolve })
  const controller = new AbortController()
  const b = runTask(new AbortController().signal, 1000, async task => {
    pages.add('B')
    task.own('B', async () => { pages.delete('B') })
    await wait
    return 'finished'
  })
  const a = await runTask(controller.signal, 100, async task => {
    if (reason === 'cancelled' || reason === 'disconnect') {
      controller.abort()
      controller.abort()
    }
    if (reason === 'timeout') vi.advanceTimersByTime(101)
    // Allocation completes after cancellation.
    pages.add('A')
    task.own('A', async () => { pages.delete('A') })
    if (reason === 'execution_failed') throw Error('private')
    return 'done'
  })
  expect(a).toMatchObject(reason === 'success' ? { value: 'done' } :
    { error: { code: reason === 'disconnect' ? 'cancelled' : reason } })
  expect(pages).toEqual(new Set(['user','B']))
  resume()
  expect(await b).toMatchObject({ value: 'finished' })
  expect(pages).toEqual(new Set(['user']))
})

it('reports residual resources without hiding the original failure', async () => {
  const release = vi.fn(async () => {})
  const result = await runTask(new AbortController().signal, 100, async task => {
    task.own('first', release)
    task.own('second', async () => { throw Error() })
    throw new Failure('login')
  })
  expect(result).toMatchObject({ residual: ['second'], error: { code: 'login' } })
  expect(release).toHaveBeenCalledOnce()
})

it('checks pre-aborted signals and deadlines before dispatch', async () => {
  const open = vi.fn()
  await runTask(AbortSignal.abort(), 500, open)
  await runTask(new AbortController().signal, 0, open)
  expect(open).not.toHaveBeenCalled()
})

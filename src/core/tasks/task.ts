import { randomUUID } from 'node:crypto'
import { deadline, Failure } from '../cancellation/deadline.js'

export type Task = ReturnType<typeof deadline> & {
  id: string
  handoff: (space: number) => void
  own: (name: string, release: () => Promise<void>) => void
}

export async function runTask<T>(client: AbortSignal, timeout: number, work: (task: Task) => Promise<T>) {
  const clock = deadline(client, timeout)
  const id = randomUUID()
  const resources = new Map<string, () => Promise<void>>()
  let handoffSpaceId: number | undefined
  const residual: string[] = []
  let result: { value: T } | { error: Failure }
  try {
    clock.remaining()
    const value = await work({
      ...clock, id,
      own: (key, release) => resources.set(key, release),
      handoff: space => { handoffSpaceId = space },
    })
    clock.remaining()
    result = { value }
  } catch (error) {
    const cause: unknown = clock.signal.reason ?? error
    result = { error: cause instanceof Failure ? cause : new Failure('execution_failed') }
  } finally {
    clock.dispose()
    for (const [key, release] of [...resources].reverse()) {
      try { await release() } catch { residual.push(key) }
    }
  }
  return { id, residual, handoffSpaceId, ...result }
}

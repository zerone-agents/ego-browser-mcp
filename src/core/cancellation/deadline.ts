export class Failure extends Error {
  constructor(readonly code:
    | 'timeout' | 'cancelled' | 'browser_unavailable' | 'incompatible_runtime'
    | 'login' | 'verification' | 'permission_denied' | 'execution_failed'
    | 'invalid_response' | 'no_results' | 'unknown_tool' | 'invalid_arguments') {
    super(code)
  }
}

export function deadline(client: AbortSignal, timeout: number) {
  const controller = new AbortController()
  const end = performance.now() + timeout
  const expire = () => controller.abort(new Failure('timeout'))
  const cancel = () => controller.abort(new Failure('cancelled'))
  const timer = setTimeout(expire, timeout)
  if (client.aborted) cancel()
  else client.addEventListener('abort', cancel, { once: true })
  return {
    signal: controller.signal,
    remaining() {
      const ms = Math.ceil(end - performance.now())
      if (ms <= 0) expire()
      controller.signal.throwIfAborted()
      return ms
    },
    dispose() {
      clearTimeout(timer)
      client.removeEventListener('abort', cancel)
    },
  }
}

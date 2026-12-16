// Serialized into ego-lite. Only matching requests on this task's page cross
// the process boundary. Keep unfinished requests across event drains.
interface Entry {
  requestId: string
  method: string
  url: string
  timestamp: number
  requestHeaders: Record<string, string>
  requestBodyPreview: string
  requestBodyTruncated: boolean
  responseStatus?: number
  responsePreview?: string
  responseBodyTruncated?: boolean
}
interface Event {
  method: string
  params: {
    requestId: string
    wallTime: number
    request: { url: string, method: string, postData?: string, headers: Record<string, string> }
    response: { status: number }
  }
}
interface EventPage {
  events(): Promise<Event[]>
  cdp(method: string, params: object): Promise<{ body: string, base64Encoded: boolean }>
}

export async function collect(page: EventPage, domain: string, pattern: string, pending: Entry[]) {
  const active = new Map(pending.map(row => [row.requestId, row]))
  const entries: Entry[] = []
  for (const { method, params } of await page.events()) {
    const { requestId, request } = params
    if (method === 'Network.requestWillBeSent') {
      active.delete(requestId)
      if (!request.url.includes(pattern) || !URL.canParse(request.url)) continue
      const url = new URL(request.url)
      if (url.protocol !== 'https:' || url.port || url.username || url.password ||
          !(url.hostname === domain || url.hostname.endsWith('.' + domain))) continue
      const body = request.postData ?? ''
      const headers = Object.entries(request.headers).filter(([key]) => /^(content-type$|authorization$|x-)/i.test(key))
      active.set(requestId, {
        requestId, method: request.method, url: url.href, timestamp: params.wallTime * 1000,
        requestHeaders: Object.fromEntries(headers),
        requestBodyPreview: body.slice(0, 131072), requestBodyTruncated: body.length > 131072,
      })
    }
    const row = active.get(requestId)
    if (!row) continue
    if (method === 'Network.responseReceived') {
      row.responseStatus = params.response.status
      if ([401,403,412,429].includes(row.responseStatus)) return { status: row.responseStatus }
    }
    if (method === 'Network.loadingFailed') active.delete(requestId)
    if (method === 'Network.loadingFinished') {
      active.delete(requestId)
      const response = await page.cdp('Network.getResponseBody', { requestId }).catch(() => null)
      if (response && !response.base64Encoded) {
        row.responsePreview = response.body.slice(0, 1048576)
        row.responseBodyTruncated = response.body.length > 1048576
      }
      entries.push(row)
    }
  }
  return { status: 200, body: { entries, pending: [...active.values()].slice(-64) } }
}

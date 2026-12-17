/// <reference lib="dom" />
// Serialized into a named isolated world. Never return raw HTML, URLs, field
// values, pixels, or the private state used to detect a changed form.
// Reused in the input schemas and embedded in the isolated script.
export const sensitive =
  /password|passwd|one.time|secret|token|api.?key|authorization|bearer|cookie|credential|private.?key|otp\b|credit.?card|cc-(number|csc|exp)|security.?code|auth.?code|passcode|pin\b|验证码|密[钥码]|令牌|口令|[\w+-]{24,}|\d{6}/i
export type PageRequest = {
  origin: string
  action: 'guard' | 'inspect' | 'screenshot' | 'scroll' | 'click' | 'fill'
  delta?: number
  ref?: string
  value?: string
}

export type Control = { role: string; name: string; ref?: string; filled?: boolean }
export function inspectPage(
  request: PageRequest,
  secret: RegExp,
  nativeControls = '',
): {
  items?: Control[]
  image?: string | undefined
  applied?: true
  error?: string
  blocked?: string
} {
  const { origin, action, ref } = request
  if (location.origin !== origin || location.protocol !== 'https:') return { blocked: 'origin' }
  const visible = (node: HTMLElement) =>
    node.getClientRects().length && getComputedStyle(node).visibility === 'visible'
  // A heading can name a challenge. A setting or explanatory paragraph
  // needs an active request, not just a mention of login or verification.
  const challengeTitle =
    /^(?:captcha|two[ -]?(?:factor|step)(?: authentication| verification)?|2fa|mfa|verification|security check|identity verification|二次验证|两步验证|身份验证|人机验证|安全验证|双重验证|风控)(?:$|\s+[|–—-]\s+)/i
  const loginTitle = /^(?:sign[ -]?in|log[ -]?in|登录)(?:$|\s+[|–—-]\s+)/i
  // Match instructions as a verb and its object, rather than treating every
  // mention of a provider, code or CAPTCHA as an active challenge.
  const factor = /(?:two|multi)[ -]?(?:factor|step)(?: authentication| verification)?/
  const codeKind = `(?:${factor.source}|verification|authentication|authenticator|security|login|2fa|mfa|one[ -]?time)`
  const codeRequest = new RegExp(
    String.raw`\b(?:enter|provide|type) (?:the |your |a )?(?:\d+[ -]digit )?(?:(?:${codeKind} )?(?:code|passcode|otp)|one[ -]time password)\b`,
    'i',
  )
  const codeLabel = new RegExp(
    String.raw`^(?:${codeKind}[ -]?(?:code|password)|otp|(?:短信|动态|手机|邮箱)?验证码|动态口令)[\s:：*]*$`,
    'i',
  )
  const challengeRequests = [
    codeRequest,
    /(?:verification|authentication|2fa|mfa) (?:is )?required|verify (?:your|that you)|access denied|too many requests/i,
    /^(?:please |you must )?(?:complete|solve|pass) (?:the |this |a )?captcha\b/i,
    /访问受限|请求过于频繁|^(?:请|需要|必须)?(?:先)?(?:完成|输入|进行|通过).{0,12}(?:验证码|验证|动态口令|动态密码)/,
  ]
  const loginRequests = [
    /^(?:please )?enter your password\b/i,
    /(?:sign[ -]?in|log[ -]?in) (?:is )?required|^please (?:sign[ -]?in|log[ -]?in)\b|^(?:sign[ -]?in|log[ -]?in) to\b/i,
    /^(?:请|需要|必须)(?:先|重新)?(?:扫码|扫描二维码)?登录|^登录(?:以|后)(?:继续|才可)/,
  ]
  const loginRequested = (text: string) => {
    if (loginRequests.some((pattern) => pattern.test(text))) return true

    // Only the immediate subject of a setting is static. A purpose or account
    // after the login instruction can itself end in "设置" or "settings".
    const qr = /^(?:扫码|扫描二维码)登录\s*(.*)$/.exec(text)
    if (qr) {
      const suffix = qr[1] ?? ''
      const setting = /^(?:设置|通知|偏好|选项|状态|记录|历史|管理|功能|方式)+(?:$|[：:。]|已|未)/
      const state = /^(?:已|未)(?:启用|开启|关闭|禁用|配置|开通)/
      return !setting.test(suffix) && !state.test(suffix)
    }

    const provider = /^(?:sign[ -]?in|log[ -]?in) (?:with|using|via)\s+(.+)$/i.exec(text)?.[1]
    if (!provider) return false
    // Classify the provider phrase before the purpose clause, never its object.
    const [subject, purpose] = provider.split(/\s+to\s+/i, 2)
    if (
      /\b(?:is|was|has been) (?:already )?(?:enabled|disabled|configured|connected|disconnected)\b/i.test(
        subject ?? '',
      )
    )
      return false
    return !!purpose || !/\b(?:settings|notifications|preferences)[.!]?$/i.test(provider)
  }
  const prompts = document.querySelectorAll<HTMLElement>(
    'h1,h2,h3,h4,h5,h6,[role=heading],[role=dialog],legend,label,form p,[role=alert],input[placeholder],input[aria-label]',
  )
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ')
  const headings = [normalize(document.title)]
  const messages = [...headings]
  let codeField = false
  for (const node of Array.from(prompts)) {
    if (!visible(node)) continue
    const text = normalize(node.innerText ?? '')
    if (/^H[1-6]$/.test(node.tagName) || ['heading', 'dialog', 'alert'].includes(node.getAttribute('role') ?? ''))
      headings.push(text)
    const parts = [text, node.getAttribute('placeholder') ?? '', node.getAttribute('aria-label') ?? '']
    if (node.tagName === 'LABEL' || node.tagName === 'INPUT')
      codeField ||= parts.some((part) => codeLabel.test(part.trim()))
    messages.push(...parts.filter(Boolean).map(normalize))
  }
  const status = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)
    ?.responseStatus
  const shown = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).some(visible)
  if (
    codeField ||
    headings.some((text) => challengeTitle.test(text) || codeLabel.test(text)) ||
    messages.some((text) => challengeRequests.some((pattern) => pattern.test(text))) ||
    shown('iframe[src*="captcha"],[id*="captcha"]') ||
    shown(
      'input:is([autocomplete="one-time-code"],[name*="otp" i],[name*="2fa" i]):not([type=checkbox],[type=radio],[type=button],[type=submit])',
    ) ||
    [403, 412, 429].includes(status ?? 0)
  )
    return { blocked: 'verification' }
  if (
    headings.some((text) => loginTitle.test(text)) ||
    messages.some(loginRequested) ||
    status === 401 ||
    shown('input[type=password]')
  )
    return { blocked: 'login' }

  if (action === 'guard') return { applied: true }
  const clean = (s: string) =>
    secret.test(s)
      ? ''
      : s
          .replace(/[\p{C}\s]+/gu, ' ')
          .trim()
          .slice(0, 96)
  const state = globalThis as typeof globalThis & {
    formState?: string
    controls?: Map<string, { node: HTMLElement; signature: string }>
  }
  const controls = new Map<string, { node: HTMLElement; signature: string }>()
  const items: Control[] = []
  if (action === 'scroll') {
    window.scrollBy(0, request.delta ?? 0)
    return { applied: true }
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.min(innerWidth, 1920)
  canvas.height = Math.min(innerHeight, 1080)
  const ctx = action === 'screenshot' ? canvas.getContext('2d') : null
  if (ctx) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.font = '14px sans-serif'
  }
  const nodes = document.querySelectorAll<HTMLElement>(
    'h1,h2,h3,a[href],button,[role=button],input,textarea,select',
  )
  const baseTarget = document.querySelector('base[target]')?.getAttribute('target') ?? ''
  const managed = (target: string) => !target || target.toLowerCase() === '_self'
  const form = JSON.stringify(
    Array.from(document.querySelectorAll<HTMLInputElement>('input,select,textarea'), (field) => [
      field.name,
      field.value,
      field.checked,
      field.matches(':disabled'),
      field.form?.id,
      field instanceof HTMLSelectElement
        ? Array.from(field.selectedOptions, (option) => [option.index, option.value, option.matches(':disabled')])
        : null,
    ]),
  )
  for (const node of Array.from(nodes)) {
    if (items.length >= 150) break
    if (!visible(node)) continue
    const input = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
    const field = input || node instanceof HTMLSelectElement
    const link = node instanceof HTMLAnchorElement
    const role = field ? node.type : link ? 'link' : /^H\d$/.test(node.tagName) ? 'heading' : 'button'
    const name = clean(
      node.getAttribute('aria-label') ||
        (field ? node.labels?.[0]?.innerText || node.getAttribute('placeholder') || node.name : node.innerText),
    )
    if (!name || (field && secret.test([node.name, node.id, node.autocomplete].join(' ')))) continue
    const editable = input && ['text', 'search', 'url', 'textarea'].includes(role) && !node.readOnly
    // The submitter may be outside its form and override the form's own destination.
    // Resolve it again in the same isolated-world call that activates the button.
    let submission
    if (node instanceof HTMLButtonElement && node.type === 'submit' && node.form) {
      const owner = node.form
      const action = node.hasAttribute('formaction') ? node.formAction : owner.action
      const target = node.hasAttribute('formtarget')
        ? node.formTarget
        : (owner.getAttribute('target') ?? baseTarget)
      const url = typeof action === 'string' && URL.parse(action)
      if (
        !url ||
        url.origin !== origin ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        !managed(target)
      )
        continue
      submission = [
        url.href,
        target,
        node.hasAttribute('formmethod') ? node.formMethod : owner.method,
        node.hasAttribute('formenctype') ? node.formEnctype : owner.enctype,
        owner.id,
      ]
    }
    const clickable =
      !field &&
      role !== 'heading' &&
      (!link ||
        (node.origin === origin &&
          node.protocol === 'https:' &&
          !node.username &&
          !node.password &&
          managed(node.getAttribute('target') ?? baseTarget) &&
          !node.hasAttribute('download')))
    const enabled = !node.matches(':disabled,[aria-disabled=true]') && (editable || clickable)
    const id = crypto.randomUUID()
    const signature = JSON.stringify([
      nativeControls,
      location.href,
      messages,
      role,
      name,
      link && node.href,
      node.outerHTML,
      submission ?? node.closest('form')?.action,
    ])
    if (ref && state.controls?.get(ref)?.node === node) {
      if (!enabled || state.formState !== form || state.controls.get(ref)?.signature !== signature)
        return { error: 'stale_ref' }
      state.controls.clear()
      if (action === 'click' && clickable) node.click()
      else if (action === 'fill' && editable && request.value !== undefined && !secret.test(request.value)) {
        node.value = request.value
        node.dispatchEvent(new Event('input', { bubbles: true }))
        node.dispatchEvent(new Event('change', { bubbles: true }))
      } else return { error: 'invalid_arguments' }
      return { applied: true }
    }
    if (enabled) controls.set(id, { node, signature })
    items.push({ role, name, ...(enabled && { ref: id }), ...(field && { filled: !!node.value }) })
    if (ctx) {
      const { x, y, width, height } = node.getBoundingClientRect()
      ctx.strokeStyle = '#728194'
      ctx.strokeRect(x, y, width, height)
      ctx.fillStyle = '#13243a'
      ctx.fillText(name, x + 2, y + 15, Math.max(1, width - 4))
    }
  }
  if (ref) return { error: 'stale_ref' }
  state.formState = form
  state.controls = controls
  return { items, ...(ctx && { image: canvas.toDataURL('image/png').split(',')[1] }) }
}

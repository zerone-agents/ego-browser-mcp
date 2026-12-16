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
  const challenge =
    /captcha|two[ -]?(factor|step)|2fa|mfa\b|verification|verify your|security check|one.time|enter (?:the |your )?(?:\d+[ -]digit )?code\b|(?:authentication|authenticator|security|login|短信|动态)[ -]?(?:code|口令|密码)|二次验证|两步验证|身份验证|access denied|too many requests|验证码|人机验证|安全验证|双重验证|风控|访问受限|请求过于频繁/i
  const login = /sign[ -]?in|log[ -]?in|登录/i
  const prompts = document.querySelectorAll<HTMLElement>(
    'h1,h2,h3,h4,h5,h6,[role=heading],[role=dialog],legend,label,form p,[role=alert],input[placeholder],input[aria-label]',
  )
  const heading = [
    document.title,
    ...Array.from(prompts)
      .filter(visible)
      .map((node) =>
        [node.innerText, node.getAttribute('placeholder'), node.getAttribute('aria-label')].join(' '),
      ),
  ].join(' ')
  const status = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)
    ?.responseStatus
  const shown = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).some(visible)
  if (
    challenge.test(heading) ||
    shown(
      'input[autocomplete="one-time-code"],iframe[src*="captcha"],[id*="captcha"],input[name*="otp" i],input[name*="2fa" i]',
    ) ||
    [403, 412, 429].includes(status ?? 0)
  )
    return { blocked: 'verification' }
  if (login.test(heading) || status === 401 || shown('input[type=password]')) return { blocked: 'login' }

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
      location.href,
      heading,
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

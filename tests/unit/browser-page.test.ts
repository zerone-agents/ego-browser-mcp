import { afterEach, expect, it, vi } from 'vitest'
import { inspectPage, sensitive } from '../../src/browser/page.js'
import type { PageRequest } from '../../src/browser/page.js'

class Element {
  tagName = 'BUTTON'
  innerText = 'Save'
  disabled = false
  attrs: Record<string, string> = {}
  click = vi.fn()
  dispatchEvent = vi.fn()
  getAttribute(name: string) {
    return this.attrs[name]
  }
  hasAttribute(name: string) {
    return name in this.attrs
  }
  matches() {
    return this.disabled
  }
  getClientRects() {
    return [1]
  }
  getBoundingClientRect() {
    return { x: 1, y: 2, width: 90, height: 20 }
  }
  closest() {
    return null
  }
}
class Link extends Element {
  override innerText = 'Settings'
  protocol = 'https:'
  target = ''
  origin = 'https://www.npmjs.com'
  href = this.origin + '/settings'
}
class Input extends Element {
  name = 'Repository'
  labels: { innerText: string }[] = []
  readOnly = false
  type = 'text'
  value = ''
}
class Select extends Input {
  selectedOptions = [Object.assign(new Element(), { value: 'read', index: 0 })]
}
class Button extends Element {
  type = 'submit'
  form: { action: string; getAttribute: (name: string) => string | null; method: string } | null = null
  get formAction() {
    return this.attrs.formaction
  }
  get formTarget() {
    return this.attrs.formtarget
  }
}
const origin = 'https://www.npmjs.com'
function fixture() {
  const field = new Input(),
    save = new Button(),
    link = new Link(),
    title = new Element()
  title.tagName = 'H1'
  title.innerText = 'Trusted publisher'
  const nodes = [title, field, save, link]
  const prompts: Element[] = []
  const settings = { status: 200, gate: '', heading: '', title: 'npm' }
  const draw = vi.fn()
  const context = { fillText: draw, fillRect: vi.fn(), strokeRect: vi.fn() }
  const document = {
    get title() {
      return settings.title
    },
    querySelector: () => null,
    querySelectorAll: (q: string) =>
      q.includes('[role=heading]') || q.includes('legend')
        ? [...prompts, Object.assign(new Element(), { tagName: 'H1', innerText: settings.heading })]
        : q.startsWith('h1')
          ? nodes
          : q.startsWith('input,')
            ? nodes.filter((n) => n instanceof Input)
            : settings.gate && q.includes(settings.gate)
              ? [field]
              : [],
    createElement: () => ({ getContext: () => context, toDataURL: () => 'data:image/png;base64,YWJj' }),
  }
  const scrollBy = vi.fn()
  for (const [key, value] of Object.entries({
    HTMLButtonElement: Button,
    HTMLInputElement: Input,
    HTMLTextAreaElement: class {},
    HTMLAnchorElement: Link,
    HTMLSelectElement: Select,
    document,
    location: { origin, protocol: 'https:', href: link.href },
    innerWidth: 800,
    innerHeight: 600,
    controls: undefined,
    window: { scrollBy },
    getComputedStyle: () => ({ visibility: 'visible' }),
  }))
    vi.stubGlobal(key, value)
  vi.spyOn(performance, 'getEntriesByType').mockImplementation(() => [
    Object.assign(new PerformanceMark('page'), { responseStatus: settings.status }),
  ])
  const inspect = (data: Partial<PageRequest> = {}) =>
    inspectPage({ action: 'inspect', ...data }, sensitive)
  function ref(index: number) {
    const value = inspect().items?.[index]?.ref
    if (!value) throw Error('missing reference')
    return value
  }
  return { prompts, field, save, link, nodes, inspect, settings, draw, ref, scrollBy }
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('masks values and sensitive labels in the snapshot and viewport', () => {
  const { field, save, link, inspect, draw, nodes } = fixture()
  field.value = 'npm_super_private'
  field.labels = [{ innerText: 'Workflow file' }]
  save.innerText = 'npm_super_private_access_123456789'
  link.attrs['aria-label'] = ' Settings\n '
  const sensitive = new Input()
  sensitive.name = 'secret'
  sensitive.attrs['aria-label'] = 'do not show'
  nodes.push(sensitive)
  const result = inspect({ action: 'screenshot' })
  expect(result.items).toMatchObject([
    { role: 'heading' },
    { name: 'Workflow file', filled: true },
    { name: 'Settings', role: 'link' },
  ])
  expect(result.image).toBe('YWJj')
  expect(JSON.stringify([result, draw.mock.calls])).not.toMatch(/private|do not show/)
  link.origin = 'https://other.org'
  link.href = link.origin + '/other'
  expect(inspect().items?.at(-1)).toHaveProperty('ref')
  link.protocol = 'http:'
  expect(inspect().items?.at(-1)).not.toHaveProperty('ref')
})

it('binds one reference to an unchanged element and form state', () => {
  const { inspect, ref, field, save, scrollBy } = fixture()
  const id = ref(1)
  expect(inspect({ action: 'fill', ref: id, value: 'demo' })).toEqual({ applied: true })
  expect(field.value).toBe('demo')
  expect(field.dispatchEvent).toHaveBeenCalledTimes(2)
  expect(inspect({ action: 'fill', ref: id, value: 'other' })).toEqual({ error: 'stale_ref' })
  const button = ref(2)
  field.value = 'changed'
  expect(inspect({ action: 'click', ref: button })).toEqual({ error: 'stale_ref' })
  expect(save.click).not.toHaveBeenCalled()
  expect(inspect({ action: 'click', ref: ref(2) })).toEqual({ applied: true })
  expect(save.click).toHaveBeenCalledOnce()
  expect(inspect({ action: 'fill', ref: ref(1), value: 'token' })).toEqual({ error: 'invalid_arguments' })
  expect(inspect({ action: 'click', ref: ref(1) })).toEqual({ error: 'invalid_arguments' })
  expect(inspect({ action: 'scroll', delta: 150 })).toEqual({ applied: true })
  expect(scrollBy).toHaveBeenCalledWith(0, 150)
  field.readOnly = true
  save.disabled = true
  expect(
    inspect()
      .items?.slice(1, 3)
      .every((item) => !item.ref),
  ).toBe(true)
})

it('pauses before access to a challenge or insecure page', () => {
  const { inspect, settings } = fixture()
  vi.stubGlobal('location', { protocol: 'http:' })
  expect(inspect()).toEqual({ blocked: 'origin' })
  vi.stubGlobal('location', { protocol: 'https:', origin })
  expect(inspect({ action: 'guard' })).toEqual({ applied: true })
  settings.gate = 'password'
  expect(inspect()).toEqual({ blocked: 'login' })
  settings.gate = 'captcha'
  expect(inspect()).toEqual({ blocked: 'verification' })
  settings.gate = ''
  settings.heading = 'Sign in'
  expect(inspect()).toEqual({ blocked: 'login' })
  settings.heading = '双重验证'
  expect(inspect()).toEqual({ blocked: 'verification' })
  settings.heading = ''
  settings.status = 429
  expect(inspect()).toEqual({ blocked: 'verification' })
})

it('invalidates Save on additional selections or changed disabled state', () => {
  const { nodes, ref, inspect, save, field } = fixture()
  const permissions = new Select()
  permissions.value = 'read'
  nodes.push(permissions)
  const admin = Object.assign(new Element(), { value: 'admin', index: 1 })
  for (const change of [
    () => permissions.selectedOptions.push(admin),
    () => {
      admin.disabled = true
    },
    () => {
      field.disabled = true
    },
  ]) {
    const button = ref(2)
    change()
    expect(inspect({ action: 'click', ref: button })).toEqual({ error: 'stale_ref' })
  }
  expect(save.click).not.toHaveBeenCalled()
})

it('checks the associated form and button overrides before offering or activating Save', () => {
  const { inspect, ref, save } = fixture()
  const other = 'https://other.example/save'
  save.form = { action: other, getAttribute: () => null, method: 'post' }
  expect(inspect().items?.some((item) => item.name === 'Save' && item.ref)).toBe(false)
  save.attrs.formaction = origin + '/save'
  const button = ref(2)
  save.attrs.formaction = other
  expect(inspect({ action: 'click', ref: button })).toEqual({ error: 'stale_ref' })
  delete save.attrs.formaction
  save.form.action = origin + '/save'
  save.attrs.formtarget = '_blank'
  expect(inspect().items?.some((item) => item.name === 'Save' && item.ref)).toBe(false)
  delete save.attrs.formtarget
  save.form.getAttribute = () => 'external-window'
  expect(inspect().items?.some((item) => item.name === 'Save' && item.ref)).toBe(false)
  save.attrs.formtarget = '_self'
  const id = ref(2)
  save.form.action = origin + '/publish'
  expect(inspect({ action: 'click', ref: id })).toEqual({ error: 'stale_ref' })
  expect(save.click).not.toHaveBeenCalled()
  expect(inspect({ action: 'click', ref: ref(2) })).toEqual({ applied: true })
})

it.each(['双重验证', 'Enter the authentication code'])(
  'stops on a visible prompt %s before reading or acting',
  (message) => {
    const { inspect, ref, save, prompts, field } = fixture()
    field.name = 'code'
    const button = ref(2)
    prompts.push(Object.assign(new Element(), { tagName: 'H2', innerText: message }))
    expect(inspect({ action: 'click', ref: button })).toEqual({ blocked: 'verification' })
    expect(inspect()).toEqual({ blocked: 'verification' })
    expect(save.click).not.toHaveBeenCalled()
  },
)

it.each([
  ['LABEL', 'Require two-factor authentication for publishing'],
  ['LABEL', 'Send me login notifications'],
  ['P', '启用双重验证后，登录时会要求输入验证码。'],
  ['H2', 'Two-factor authentication settings'],
  ['H2', '登录通知'],
  ['LABEL', '允许扫码登录'],
  ['LABEL', 'Enable sign in with Google'],
  ['LABEL', 'Require CAPTCHA for login'],
])('allows a settings %s with static text %s', (tagName, innerText) => {
  const { inspect, prompts, settings } = fixture()
  settings.title = 'Package settings'
  prompts.push(Object.assign(new Element(), { tagName, innerText }))
  expect(inspect().items?.[2]?.ref).toBeDefined()
  expect(inspect({ action: 'guard' })).toEqual({ applied: true })
})

it.each([
  ['LABEL', 'Authentication code', 'verification'],
  ['P', 'Please enter the code sent to your phone', 'verification'],
  ['P', '请先登录后继续', 'login'],
  ['P', 'Sign in required to continue', 'login'],
  ['P', 'Please sign in', 'login'],
  ['P', '请输入验证码', 'verification'],
])('stops on active %s prompt %s', (tagName, innerText, blocked) => {
  const { inspect, prompts } = fixture()
  prompts.push(Object.assign(new Element(), { tagName, innerText }))
  expect(inspect()).toEqual({ blocked })
})

it.each([
  ['请扫码登录', 'login', '扫码登录设置'],
  ['扫码登录', 'login', '扫码登录通知'],
  ['扫码登录以验证身份', 'login', '扫码登录设置'],
  ['扫码登录您的账号', 'login', '扫码登录通知'],
  ['扫码登录已有账号', 'login', '扫码登录已开启'],
  ['扫码登录管理您的设置', 'login', '扫码登录管理'],
  ['扫描二维码登录以更改设置', 'login', '扫描二维码登录已启用'],
  ['登录以继续', 'login', '登录通知'],
  ['Sign in with Google', 'login', 'Sign in with Google is enabled'],
  ['Sign in with Google to view your settings', 'login', 'Sign in with Google settings'],
  ['Sign in with Google to update your preferences', 'login', 'Sign in with Google preferences'],
  ['Log in via your organization to review notifications', 'login', 'Log in via your organization notifications'],
  ['Sign in with Google to manage settings', 'login', 'Sign in with Google is enabled for this account'],
  ['Log in with your organization', 'login', 'Log in with your organization is disabled'],
  ['Enter your 2FA code', 'verification', '2FA settings'],
  ['Enter your two-factor authentication code', 'verification', 'Two-factor authentication settings'],
  ['Provide the two-step verification code', 'verification', 'Two-step verification is enabled'],
  ['Enter your one-time password', 'verification', 'One-time password settings'],
  ['Please complete the CAPTCHA', 'verification', 'Require CAPTCHA for login'],
  ['Solve the captcha to continue', 'verification', 'CAPTCHA settings'],
  ['Enter your MFA code', 'verification', 'MFA notifications'],
])('blocks "%s" as %s but permits "%s" on the same page', (active, blocked, inactive) => {
  const { inspect, field, save, prompts, settings } = fixture()
  settings.title = 'Account'
  const heading = Object.assign(new Element(), { tagName: 'H2', innerText: inactive })
  prompts.push(heading)
  expect(inspect({ action: 'guard' })).toEqual({ applied: true })
  const snapshot = inspect().items
  const button = snapshot?.[2]?.ref
  const input = snapshot?.[1]?.ref
  if (!button || !input) throw Error('missing references')
  heading.innerText = active
  expect(inspect({ action: 'guard' })).toEqual({ blocked })
  expect(inspect()).toEqual({ blocked })
  expect(inspect({ action: 'click', ref: button })).toEqual({ blocked })
  expect(inspect({ action: 'fill', ref: input, value: 'changed' })).toEqual({ blocked })
  expect(save.click).not.toHaveBeenCalled()
  expect(field.value).toBe('')
  heading.innerText = inactive
  expect(inspect().items?.[2]?.ref).toBeDefined()
})

it('invalidates a confirmed action if the native control snapshot changes', () => {
  const { save, ref } = fixture()
  const button = ref(2)
  expect(inspectPage({ action: 'click', ref: button }, sensitive, 'changed')).toEqual({
    error: 'stale_ref',
  })
  expect(save.click).not.toHaveBeenCalled()
})

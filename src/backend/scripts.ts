import type { Node } from '@babel/types'

// One data slot, only for a JSON-encoded string. All executable source must
// match the pinned adapter, including helper functions embedded with toString().
export type Template = { before: string, after: string } | { modules: string[] }
export function matchesTemplate(script: string, template: Template) {
  if ('modules' in template) {
    const parts = template.modules.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    return new RegExp('^' + parts.join('[a-zA-Z0-9_]{1,200}') + '$').test(script)
  }
  const { before, after } = template
  if (!script.startsWith(before) || !script.endsWith(after)) return false
  const data = script.slice(before.length, script.length - after.length)
  try { return typeof JSON.parse(data) === 'string' } catch { return false }
}

export function pageScript(input: Node | undefined, bindings: Map<string, Node>, source: string) {
  const arg = input?.type === 'Identifier' ? bindings.get(input.name) : input
  const text = (node: Node) => source.slice(Number(node.start), Number(node.end))
  if (arg?.type === 'ArrowFunctionExpression') return '(' + text(arg) + ')(undefined)'
  if (arg?.type === 'StringLiteral') return arg.value
  if (arg?.type !== 'TemplateLiteral') return
  let before: string | undefined
  const modules: string[] = []
  let script = ''
  for (const [index, part] of arg.quasis.entries()) {
    script += part.value.cooked
    const expr = arg.expressions[index]
    if (!expr) break
    if (expr.type === 'Identifier') {
      const constant = bindings.get(expr.name)
      if (constant?.type === 'StringLiteral') script += constant.value
      else if (script.endsWith("require('") && !constant && before === undefined) {
        modules.push(script)
        script = ''
      } else return
    } else if (expr.type === 'CallExpression' && expr.callee.type === 'MemberExpression' &&
      expr.callee.object.type === 'Identifier' && expr.callee.property.type === 'Identifier') {
      const owner = expr.callee.object.name
      const method = expr.callee.property.name
      if (owner === 'JSON' && method === 'stringify' && before === undefined && !modules.length) {
        before = script
        script = ''
      } else {
        const fn = bindings.get(owner)
        if (method !== 'toString' || fn?.type !== 'FunctionDeclaration') return
        script += text(fn)
      }
    } else return
  }
  if (modules.length) return { modules: [...modules, script] }
  return before === undefined ? script : { before, after: script }
}

// Pinned readers use bare fetch() for same-origin queries. An embedded asset
// reader may also use a literal HTTPS CDN prefix, without session credentials.
export function scopedScript(script: string) {
  if (!/\bfetch\s*\(/.test(script)) return script
  const assets = [...script.matchAll(/\.startsWith\(['"](https:\/\/[a-z0-9.-]+)\/['"]\)/g)].map(match => match[1])
  return `((fetch) => (${script}))((input, init = {}) => {
    const url = new URL(input, location.href);
    if (url.username || url.password) throw Error("invalid URL");
    if (url.origin === location.origin && ["GET","POST"].includes(init.method || "GET"))
      return globalThis.fetch(url.href, {...init, redirect:"error"});
    if (!Object.keys(init).length && ${JSON.stringify(assets)}.includes(url.origin))
      return globalThis.fetch(url.href, {credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
    throw Error("out of scope");
  })`
}

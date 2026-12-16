import { readFileSync } from 'node:fs'
import { parse } from '@babel/parser'
import { traverseFast } from '@babel/types'
import type { Node } from '@babel/types'

// The pinned manifest has no capability field. Follow named helper references
// without running adapters or requiring every export of a shared module.
export function capabilityProbe(dir: string, read = (path: string) => readFileSync(path, 'utf8')) {
  const cache = new Map<string, Map<string, Node>>()
  function declarations(path: string) {
    const cached = cache.get(path)
    if (cached) return cached
    const bindings = new Map<string, Node>()
    const ast = parse(read(path), { sourceType: 'module' })
    for (const statement of ast.program.body) {
      const node = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
      if (node?.type === 'ExportDefaultDeclaration') bindings.set('default', node.declaration)
      if (node?.type === 'FunctionDeclaration' && node.id) bindings.set(node.id.name, node)
      if (node?.type === 'VariableDeclaration') {
        for (const item of node.declarations) {
          if (item.id.type === 'Identifier' && item.init) bindings.set(item.id.name, item.init)
        }
      }
      if (node?.type === 'ImportDeclaration') {
        for (const spec of node.specifiers) bindings.set(spec.local.name, node)
      }
    }
    cache.set(path, bindings)
    return bindings
  }

  return (site: string, command: string) => {
    const visited = new Set<Node>()
    const scripts = new Set<string>()
    const unsupported = new Set<string>()
    function visit(file: string, name: string) {
      const bindings = declarations(dir + '/' + site + '/' + file)
      const root = bindings.get(name)
      if (!root) throw Error('missing binding')
      if (root.type === 'ImportDeclaration') {
        const source = root.source.value
        if (['@jackwener/browsermcp/adapter-sdk', 'node:crypto', 'node:https'].includes(source)) return
        const spec = root.specifiers.find(s => s.local.name === name)
        if (/^\.\/[\w-]+\.js$/.test(source) && spec?.type === 'ImportSpecifier' && spec.imported.type === 'Identifier') {
          return visit(source.slice(2), spec.imported.name)
        }
        unsupported.add(source)
        return
      }
      if (visited.has(root)) return
      visited.add(root)
      traverseFast(root, node => {
        if (node.type === 'Identifier' && bindings.has(node.name)) visit(file, node.name)
        if (node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'tab') {
          const method = !node.computed && node.property.type === 'Identifier' ? node.property.name : 'dynamic'
          if (!['url', 'goto', 'fetchJson', 'evaluate', 'title', 'id'].includes(method)) unsupported.add('tab.' + method)
        }
        if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return
        const { object, property } = node.callee
        if (object.type !== 'Identifier' || object.name !== 'tab' || property.type !== 'Identifier') return
        const [arg, options] = node.arguments
        if (property.name === 'fetchJson' && options) {
          const plainGet = options.type === 'ObjectExpression' && options.properties.every(entry =>
            entry.type === 'ObjectProperty' && !entry.computed && entry.key.type === 'Identifier' &&
            entry.key.name === 'method' && entry.value.type === 'StringLiteral' && entry.value.value === 'GET')
          if (!plainGet) unsupported.add('fetch options')
        }
        if (property.name === 'evaluate') {
          const script = arg?.type === 'StringLiteral' ? arg.value
            : arg?.type === 'TemplateLiteral' && !arg.expressions.length ? arg.quasis[0]?.value.cooked : null
          if (script && !/\b(fetch|XMLHttpRequest|sendBeacon|click|submit|cookie|localStorage|sessionStorage)\b/.test(script)) scripts.add(script)
          else unsupported.add('dynamic or privileged evaluation')
        }
      })
    }
    try { visit(command + '.js', 'default') } catch { unsupported.add('unresolved adapter') }
    return { scripts, unsupported }
  }
}

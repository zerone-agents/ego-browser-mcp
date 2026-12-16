import { readFileSync } from 'node:fs'
import { parse } from '@babel/parser'
import { traverseFast } from '@babel/types'
import { pageScript, type Template } from './scripts.js'
import type { Node } from '@babel/types'

// The pinned manifest has no capability field. Follow named helper references
// without running adapters or requiring every export of a shared module.
export function capabilityProbe(dir: string, read = (path: string) => readFileSync(path, 'utf8')) {
  const sources = new Map<string, string>()
  const cache = new Map<string, Map<string, Node>>()
  function declarations(path: string) {
    const cached = cache.get(path)
    if (cached) return cached
    const bindings = new Map<string, Node>()
    const source = read(path)
    sources.set(path, source)
    const ast = parse(source, { sourceType: 'module' })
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
    const templates: Template[] = []
    const cookies = new Set<string>()
    const unsupported = new Set<string>()
    function visit(file: string, name: string) {
      const path = dir + '/' + site + '/' + file
      const bindings = declarations(path)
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
      const local = new Map(bindings)
      traverseFast(root, node => {
        if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) local.set(node.id.name, node.init)
        if (node.type === 'MemberExpression' && node.object.type === 'MemberExpression' &&
            node.object.object.type === 'Identifier' && node.object.object.name === 'tab' &&
            node.object.property.type === 'Identifier' && node.object.property.name === 'network' &&
            (node.computed || node.property.type !== 'Identifier' || !['start','read'].includes(node.property.name))) {
          unsupported.add('network method')
        }
        if (node.type === 'Identifier' && bindings.has(node.name)) visit(file, node.name)
        if (node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'tab') {
          const method = !node.computed && node.property.type === 'Identifier' ? node.property.name : 'dynamic'
          if (!['url', 'goto', 'fetchJson', 'evaluate', 'title', 'id', 'network', 'cookie', 'act', 'reload'].includes(method)) unsupported.add('tab.' + method)
        }
        if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return
        const { object, property } = node.callee
        if (object.type !== 'Identifier' || object.name !== 'tab' || property.type !== 'Identifier') return
        const [arg, options] = node.arguments
        if (property.name === 'cookie') {
          if (arg?.type === 'StringLiteral') cookies.add(arg.value)
          else unsupported.add('dynamic cookie')
        }
        if (property.name === 'act' && !(arg?.type === 'ObjectExpression' && arg.properties.some(entry =>
          entry.type === 'ObjectProperty' && entry.key.type === 'Identifier' && entry.key.name === 'action' &&
          entry.value.type === 'StringLiteral' && entry.value.value === 'scroll'))) unsupported.add('interaction')
        if (property.name === 'fetchJson' && options?.type === 'ObjectExpression') {
          for (const entry of options.properties) {
            if (entry.type === 'ObjectProperty' && entry.key.type === 'Identifier' && entry.key.name === 'method' &&
              entry.value.type === 'StringLiteral' && !['GET','POST'].includes(entry.value.value)) unsupported.add('fetch method')
          }
        }
        if (property.name === 'evaluate') {
          const script = pageScript(arg, local, sources.get(path) ?? '')
          const code = typeof script === 'string' ? script : script && ('modules' in script
            ? script.modules.join('') : script.before + script.after)
          if (!script || !code || /\b(XMLHttpRequest|sendBeacon|click|submit|cookie|localStorage|sessionStorage|eval)\b/.test(code)) {
            unsupported.add('untrusted evaluation')
          } else if (typeof script === 'string') scripts.add(script)
          else templates.push(script)
        }
      })
    }
    try { visit(command + '.js', 'default') } catch { unsupported.add('unresolved adapter') }
    return { scripts, templates, cookies, unsupported }
  }
}

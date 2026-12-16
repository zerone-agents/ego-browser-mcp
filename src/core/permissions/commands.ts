import legacy from './legacy.json' with { type: 'json' }
import { catalog } from '../../adapters/catalog.js'

export function canUseCommand(command: string, grants: ReadonlySet<string>): boolean {
  return catalog.has(command) && grants.has(command)
}

// Freeze the meaning of the original environment variable across catalog upgrades.
// Broader permissions must be named again in the new variable.
export function configuredGrants(env: NodeJS.ProcessEnv) {
  const names = (raw = '') => raw.split(',').map(value => value.trim()).filter(Boolean)
  return new Set([
    ...names(env.EGO_GRANTS).filter(name => legacy.includes(name)),
    ...names(env.EGO_ADAPTER_GRANTS),
  ])
}

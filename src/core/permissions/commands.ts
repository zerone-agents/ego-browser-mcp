import { catalog } from '../../adapters/catalog.js'

export function canUseCommand(command: string, grants: ReadonlySet<string>): boolean {
  return catalog.has(command) && grants.has(command)
}

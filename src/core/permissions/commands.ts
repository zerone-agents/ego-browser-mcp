const allowedCommands = new Set([
  'bilibili.search',
  'bilibili.video',
  'bilibili.ranking',
])

export function canUseCommand(command: string, grants: ReadonlySet<string>): boolean {
  return allowedCommands.has(command) && grants.has(command)
}

import { z } from 'zod'
import type { Tool } from '../adapters/catalog.js'
import { Failure } from '../core/cancellation/deadline.js'
import type { ego } from './ego.js'

const emit = 'const emit = value => console.log("MCP=" + JSON.stringify(value));'

export function queryTitle({ site, command, description }: Pick<Tool, 'site' | 'command' | 'description'>) {
  // Keep the adapter's spelling (e.g. LinkedIn), without including query data.
  const brand = description.match(/[a-z0-9_-]+/gi)?.find(word => word.toLowerCase() === site)
  const humanize = (s: string) => s.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
  return (brand ?? humanize(site)) + ' ' + humanize(command)
}

// ego-lite displays its lookup key directly. Keep the UUID on the MCP side
// and encode its first 40 random bits for concurrent tasks with the same title.
export class TaskSpaceHandle {
  readonly name: string
  private id?: number
  private pending = false

  constructor(id: string, title: string, private readonly run: typeof ego) {
    const suffix = parseInt(id.replaceAll('-', '').slice(0, 10), 16).toString(36).padStart(8, '0').toUpperCase()
    const label = title.length > 28 ? title.slice(0, 27).trimEnd() + '…' : title
    this.name = 'MCP · ' + label + ' · ' + suffix
  }

  async start(timeout: number) {
    // Never attach to an existing space, even on a short-code collision.
    const name = JSON.stringify(this.name)
    this.pending = true
    const result = await this.run(emit +
      'if((await listTaskSpaces()).some(s=>s.name===' + name + '))emit(null);' +
      'else emit((await taskSpace(' + name + ')).spaceId)', Math.min(timeout, 10000))
    if (result === null) {
      this.pending = false
      throw new Failure('browser_unavailable')
    }
    this.id = z.int().positive().parse(result)
    return this.id
  }

  prefix(tab: string) {
    return emit + 'const task=await taskSpace(' + this.id + ');if(task.name!==' + JSON.stringify(this.name) +
      ')throw Error();const page=task.page(' + JSON.stringify(tab) + ');'
  }

  async close() {
    if (!this.pending) return
    this.pending = false
    const name = JSON.stringify(this.name)
    const lookup = this.id ?? '(await listTaskSpaces()).find(s=>s.name===' + name + ')?.id'
    await this.run(emit + 'const id=' + lookup + ';if(id!=null){const task=await taskSpace(id);if(task.name!==' +
      name + ')throw Error();await task.finish({keep:[]})}emit(true)', 5000)
  }
}

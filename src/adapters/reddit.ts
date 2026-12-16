import { z } from 'zod'
import type { Site } from './types.js'

// Reddit's listing adapters use tab.url and tab.fetchJson only.
export const reddit: Site = {
  domain: 'reddit.com',
  customize(_command, shape) {
    if (shape.subreddit) shape.subreddit = z.string().regex(/^(?:\/?r\/)?\w{1,32}$/).optional().describe('Subreddit name')
    return undefined
  },
  origin: 'https://www.reddit.com',
  api: 'https://www.reddit.com',
  routes: {
    frontpage: /^\/r\/all\.json$/,
    popular: /^\/r\/popular\.json$/,
    hot: /^\/(?:r\/\w+\/)?hot\.json$/,
    subreddit: /^\/(?:r\/\w+\/)?(?:hot|new|top|rising)\.json$/,
    search: /^\/(?:r\/\w+\/)?search\.json$/,
  },
}

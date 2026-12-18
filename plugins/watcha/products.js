import { defineAdapter } from '@jackwener/browsermcp/adapter-sdk'
import { limit, products } from './_shared.js'

export default defineAdapter({
  description: '观猹首页热门或最新产品，按展示顺序返回首屏列表和产品 slug。',
  access: 'read', domain: 'watcha.cn',
  args: [{ name: 'feed', type: 'string', choices: ['hot', 'latest'], default: 'hot' }, limit],
  run({ tab, args }) {
    return products(tab, '/', args.limit, args.feed === 'latest' ? '最新产品' : '热门产品')
  },
})

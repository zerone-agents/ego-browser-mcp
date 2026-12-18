import { defineAdapter } from '@jackwener/browsermcp/adapter-sdk'
import { limit, products } from './_shared.js'

export default defineAdapter({
  description: '按关键词模糊搜索观猹产品，返回首批结果和详情链接。',
  access: 'read', domain: 'watcha.cn',
  args: [{ name: 'query', type: 'string', required: true, maxLength: 100 }, limit],
  run({ tab, args }) {
    const path = '/search?q=' + encodeURIComponent(args.query.trim()) + '&tab=products&search_mode=fuzzy'
    return products(tab, path, args.limit)
  },
})

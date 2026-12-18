import { defineAdapter } from '@jackwener/browsermcp/adapter-sdk'
import { limit, slug, productPath, read } from './_shared.js'

export default defineAdapter({
  description: '读取观猹产品首批公开猹评和正文摘录，排除独立置顶的本人评价。',
  access: 'read', domain: 'watcha.cn', args: [slug, limit],
  run({ tab, args }) {
    return read(tab, productPath(args.slug), () => tab.evaluate(() =>
      Array.from(document.querySelectorAll('.review-item-wrapper .review-layout'), c => ({
        author: c.querySelector('.display-name')?.innerText.trim() || null,
        published: c.querySelector('.publish-time')?.innerText.trim() || null,
        rating: c.innerText.match(/^(GOOD|BAD)$/m)?.[1],
        body: c.querySelector('.tiptap.readonly')?.innerText.trim().replace(/^展开\s+/, '').slice(0, 1600),
      }))
    ), args.limit)
  },
})

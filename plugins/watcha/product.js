import { defineAdapter } from '@jackwener/browsermcp/adapter-sdk'
import { slug, productPath, read } from './_shared.js'

export default defineAdapter({
  description: '根据产品 slug 读取观猹产品介绍和公开访问入口。',
  access: 'read', domain: 'watcha.cn', args: [slug],
  run({ tab, args }) {
    return read(tab, productPath(args.slug), () => tab.evaluate(() => {
      const name = document.querySelector('.product-info h2')?.innerText.trim()
      if (!name) return []
      const link = Array.from(document.querySelectorAll('a[href]')).find(a => a.innerText.trim() === '访问')
      return [{ name, description: document.querySelector('.product-info .tiptap.readonly')?.innerText.slice(0, 3000),
        website: link?.protocol === 'https:' ? link.origin + link.pathname : undefined }]
    }))
  },
})

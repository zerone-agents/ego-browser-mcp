import { defineAdapter } from '@jackwener/browsermcp/adapter-sdk'
import { read } from './_shared.js'

export default defineAdapter({
  description: '只读查询观猹今日签到状态、连续天数和瓜子余额，不执行签到。',
  access: 'read', domain: 'watcha.cn',
  run({ tab }) {
    return read(tab, '/quest', () => tab.evaluate(() => {
      const s = document.body.innerText
      const days = s.match(/已连续签到\s*(\d+)\s*天/)
      if (!days) return s.includes('加载中') ? [] : /登录后即可查看|请先登录/.test(s) ? 'login' : null
      const status = s.match(/^(今日已签到|立即签到)$/m)
      if (!status) return null
      const balance = s.match(/^([\d,]+)\s*瓜子$/m)?.[1]
      return [{ checkedIn: status[1] === '今日已签到', streakDays: Number(days[1]),
        balance: balance ? Number(balance.replaceAll(',', '')) : undefined }]
    }))
  },
})

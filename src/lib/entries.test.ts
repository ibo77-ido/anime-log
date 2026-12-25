import { describe, expect, it } from 'vitest'
import { ENTRY_TABS } from '@/lib/entries'

describe('顶栏入口配置', () => {
  it('周历紧邻番账，Bangumi 和 AI 助手都使用站内入口', () => {
    expect(ENTRY_TABS.map((tab) => tab.key)).toEqual(['home', 'weekly', 'bangumi', 'assistant'])
    expect(ENTRY_TABS.every((tab) => !tab.href)).toBe(true)
  })

  it('入口 key 不重复', () => {
    const keys = ENTRY_TABS.map((tab) => tab.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('Bangumi 不再直接跳外站，改为站内发现页', () => {
    expect(ENTRY_TABS.find((tab) => tab.key === 'bangumi')?.href).toBeUndefined()
  })
})

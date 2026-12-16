import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { emptyTurnUsage } from '@/lib/assistantModels'
import {
  deleteAssistantConversation,
  listAssistantConversations,
  loadAssistantConversation,
  saveAssistantTurn,
  updateAssistantTurn,
  type AssistantTurn,
} from '@/lib/assistantHistory'

function turn(id: string, question: string): AssistantTurn {
  return {
    id,
    question,
    reply: { kind: 'dialogue', message: '好', sources: [], notes: [] },
    private: false,
    details: { activity: [], usage: emptyTurnUsage, reportUsage: false, usageSupported: null },
  }
}

beforeEach(async () => {
  await db.assistantConversations.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('AI 助手历史对话：最近排序与删除', () => {
  it('「最近」规则：新对话和继续对话自动排到最前，轮次本身保持原顺序', async () => {
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    await saveAssistantTurn('chat_a', turn('a1', '第一问'))
    now = 2000
    await saveAssistantTurn('chat_b', turn('b1', 'B 的第一问'))
    expect((await listAssistantConversations()).map((item) => item.id)).toEqual(['chat_b', 'chat_a'])

    // 继续原来的对话：即便系统时间没往前走，也应自动排到最前。
    await saveAssistantTurn('chat_a', turn('a2', '接着问'))
    expect((await listAssistantConversations()).map((item) => item.id)).toEqual(['chat_a', 'chat_b'])
    expect((await listAssistantConversations())[0]).toMatchObject({ title: '第一问', count: 2 })
    expect((await loadAssistantConversation('chat_a'))?.turns.map((item) => item.id)).toEqual(['a1', 'a2'])
  })

  it('修改历史轮次也算一次活动：对话前移，轮次不动，其他对话不受影响', async () => {
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await saveAssistantTurn('chat_a', turn('a1', 'A'))
    now = 2000
    await saveAssistantTurn('chat_b', turn('b1', 'B'))
    expect((await listAssistantConversations()).map((item) => item.id)).toEqual(['chat_b', 'chat_a'])

    now = 3000
    const turns = await updateAssistantTurn('chat_b', 'b1', { handedOff: true })
    expect(turns?.map((item) => item.id)).toEqual(['b1'])
    expect(await updateAssistantTurn('missing', 'x', { handedOff: true })).toBeUndefined()
    expect((await listAssistantConversations()).map((item) => item.id)).toEqual(['chat_b', 'chat_a'])

    now = 2500 // 系统时间回拨也不该让最新活动排到后面
    await updateAssistantTurn('chat_a', 'a1', { handedOff: true })
    expect((await listAssistantConversations()).map((item) => item.id)).toEqual(['chat_a', 'chat_b'])
    expect((await loadAssistantConversation('chat_a'))?.turns.map((item) => item.id)).toEqual(['a1'])
  })

  it('删除一条对话只移除它，其余顺序和内容不变；重复删除不报错', async () => {
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await saveAssistantTurn('chat_a', turn('a1', 'A'))
    now = 2000
    await saveAssistantTurn('chat_b', turn('b1', 'B'))
    now = 3000
    await saveAssistantTurn('chat_c', turn('c1', 'C'))

    await deleteAssistantConversation('chat_b')
    expect((await listAssistantConversations()).map((item) => item.id)).toEqual(['chat_c', 'chat_a'])
    expect(await loadAssistantConversation('chat_b')).toBeUndefined()
    expect((await loadAssistantConversation('chat_a'))?.turns.length).toBe(1)
    expect((await loadAssistantConversation('chat_c'))?.turns.length).toBe(1)

    await deleteAssistantConversation('chat_b')
    await deleteAssistantConversation('chat_a')
    await deleteAssistantConversation('chat_c')
    expect(await listAssistantConversations()).toEqual([])
    expect(await db.assistantConversations.count()).toBe(0)
  })
})

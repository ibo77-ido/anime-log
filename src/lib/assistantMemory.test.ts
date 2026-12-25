import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { buildSnapshot, mergeSnapshot } from '@/lib/backup'
import type { SeasonRow } from '@/types'
import {
  clearMemory, clearSessionMemory, dismissPreview, editMemory, getMemory, getPreferences, handleMemoryRequest,
  pausePersonalization, rememberFeedback, removeInbox, resetDamagedMemory, retryMemory, saveInbox, savePreference,
  setSkipSaved, setTemporary,
} from './assistantMemory'
import { deadline, inferHabit } from './assistantMemoryRules'
import { MEMORY_KEY } from './assistantMemoryStore'

const values = new Map<string, string>()
const storage = {
  getItem: (k: string) => values.get(k) ?? null,
  setItem(k: string, value: string) { values.set(k, value) },
  removeItem(k: string) { values.delete(k) },
}
const now = +new Date(2026, 11, 23, 23, 58)
function row(id: string, origin: 'cn' | 'jp' | null = 'cn'): SeasonRow {
  return { multi: true, work: { title: '同名作品', origin, deletedAt: null }, season: {
    id, label: '第一季', watchedEps: 7, lastWatchedAt: now - 60000,
    resume: { episode: 8, seconds: 30 }, episodes: [{ no: 8, title: '后续剧情绝不能进入记忆' }],
  } } as SeasonRow
}

beforeEach(() => {
  vi.stubGlobal('localStorage', storage)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  values.clear()
  clearSessionMemory()
  retryMemory()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('本人授权、临时例外与期限', () => {
  it('长期要求仅生成限时预览；不能从旧聊天、重复确认或已取消的草稿恢复', () => {
    expect(handleMemoryRequest('请记住：优先国漫')).toContain('核对')
    const [draft] = getMemory().previews
    expect(draft.text).toBe('优先国漫')
    expect(getPreferences()).toEqual([])
    expect(values.size).toBe(0)
    expect(savePreference('优先日漫', null, draft)).toBeNull()
    expect(getPreferences()).toEqual(['优先日漫'])
    expect(getMemory().entries[0]).toMatchObject({ source: '对话确认', usedAt: now })
    expect(editMemory(getMemory().entries[0], 'delete')).toBeNull()
    expect(savePreference('优先日漫', null, draft)).toBeTruthy()
    expect(getPreferences()).toEqual([])
    handleMemoryRequest('记住：优先国漫')
    const [other] = getMemory().previews
    dismissPreview(other.id)
    expect(savePreference('优先国漫', null, other)).toBeTruthy()
    handleMemoryRequest('记住：喜剧')
    const [expires] = getMemory().previews
    vi.mocked(Date.now).mockReturnValue(now + 15 * 60000)
    expect(savePreference('喜剧', null, expires)).toContain('过')
    expect(getMemory().previews).toEqual([])
    expect(getPreferences()).toEqual([])
  })
  it('否定、转述、任务引用、假设和普通问题不接管，不记录材料和凭证', () => {
    for (const q of ['别记住轻松', '如果我说记住：优先国漫', '他说“记住我喜欢日漫”', '记住选中的这三季',
      '记住了吗？', '记住这些了吗', '你记住了什么', '今天想看什么？', '帮我看看今天的排期', '这次给我推荐一部',
      '不要把甲放进待定箱', '朋友说把乙放进待定箱']) expect(handleMemoryRequest(q), q).toBeNull()
    for (const secret of ['密钥：abc', 'API_KEY=abc', 'sk-examplesecret', 'token=secret', '配对码 123', 'https://example.test', '内容\n原文', '看过了:s_1']) {
      expect(handleMemoryRequest('记住：' + secret)).not.toContain(secret)
      expect(savePreference(secret, null)).toBeTruthy()
      expect(saveInbox('甲', secret)).toBeTruthy()
    }
    expect(getMemory().previews).toEqual([])
    expect(values.size).toBe(0)
  })
  it('会话要求覆盖同类偏好，保留无冲突条件，临时忽略不改变设置；会话结束清除预览', () => {
    savePreference('优先国漫，平日 60 分钟，喜欢热血', null)
    expect(handleMemoryRequest('这次想看日漫')).toContain('本次')
    expect(handleMemoryRequest('今天想看轻松一点，这周别推长篇')).toContain('本次')
    expect(getPreferences()).toEqual(['别推长篇', '轻松一点', '日漫', '平日 60 分钟'])
    expect(handleMemoryRequest('这次别用偏好')).toContain('本次对话')
    expect(getPreferences()).toEqual(['别推长篇', '轻松一点', '日漫'])
    expect(getMemory().paused).toBe(false)
    expect(values.get(MEMORY_KEY)).not.toContain('轻松一点')
    handleMemoryRequest('恢复使用偏好')
    expect(getPreferences()).toContain('平日 60 分钟')
    handleMemoryRequest('记住：短篇')
    clearSessionMemory()
    expect(getMemory().previews).toHaveLength(0)
    expect(getPreferences()).toEqual(['优先国漫', '平日 60 分钟', '喜欢热血'])
  })
  it('本地日、周、月边界自动失效；失效条目不能改成新临时要求', () => {
    const date = new Date(now)
    const tomorrow = +new Date(2026, 11, 24)
    expect(deadline('今天', date)).toBe(tomorrow)
    expect(deadline('这周', date)).toBe(+new Date(2026, 11, 28))
    expect(deadline('本月', date)).toBe(+new Date(2027, 0, 1))
    setTemporary('轻松', tomorrow)
    savePreference('国漫', tomorrow)
    expect(getPreferences()).toEqual(['轻松', '国漫'])
    vi.mocked(Date.now).mockReturnValue(tomorrow)
    expect(getPreferences()).toEqual([])
    expect(getMemory().temporary).toEqual([])
    expect(savePreference('喜剧', tomorrow)).toBeTruthy()
  })
})

describe('管理、反馈与待定箱', () => {
  it('编辑、暂停、恢复、撤回，不能从旧页面覆盖新修改；全局暂停仍可提出本次要求', () => {
    savePreference('国漫', null)
    const [old] = getMemory().entries
    expect(editMemory(old, { text: '日漫', until: null })).toBeNull()
    expect(editMemory(old, { paused: true })).toContain('变化')
    expect(getPreferences()).toEqual(['日漫'])
    editMemory(getMemory().entries[0], { paused: true })
    expect(getPreferences()).toEqual([])
    editMemory(getMemory().entries[0], { paused: false })
    pausePersonalization(true)
    setTemporary('喜剧', null)
    expect(getPreferences()).toEqual(['喜剧'])
    clearSessionMemory()
    expect(getPreferences()).toEqual([])
    pausePersonalization(false)
    expect(getPreferences()).toEqual(['日漫'])
    values.delete(MEMORY_KEY)
    expect(editMemory(old, { text: '别写回去', until: null })).toContain('变化')
    expect(getPreferences()).toEqual([])
  })
  it('反馈只按季去重，不改进度，不保留续看点、后续片名或剧情；可编辑和撤回', () => {
    const target = row('s_a'), original = structuredClone(target)
    rememberFeedback(target, '不感兴趣')
    rememberFeedback(target, '不感兴趣')
    rememberFeedback(row('s_b'), '看过了')
    expect(getPreferences()).toEqual(['看过了:s_b', '不感兴趣:s_a'])
    rememberFeedback(target, '看过了')
    expect(getPreferences()).toEqual(['看过了:s_a', '看过了:s_b'])
    expect(target).toEqual(original)
    expect(values.get(MEMORY_KEY)).not.toMatch(/后续剧情|episodes|resume|watchedEps|lastWatchedAt/)
    const [a] = getMemory().entries
    editMemory(a, { text: a.text, kind: '不感兴趣', until: null })
    expect(getPreferences()).toContain('不感兴趣:s_a')
    setSkipSaved(true)
    expect(getPreferences()).toEqual([])
    clearSessionMemory()
    editMemory(getMemory().entries[0], 'delete')
    expect(getPreferences()).toEqual(['看过了:s_b'])
  })
  it('推测只按有记录样本计算，默认不用，临时授权低于表态，转为偏好删除后不恢复', () => {
    const rows = [row('a'), row('b'), row('c', 'jp'), row('d', null), row('a'), row('e', 'jp'), row('f', 'jp')]
    rows[5].season.watchedEps = 0
    rows[6].season.lastWatchedAt = now - 100 * 86400000
    expect(inferHabit(rows.slice(0, 2), new Date(now)).text).toBeNull()
    const habit = inferHabit(rows, new Date(now))
    expect(habit.text).toBe('优先国漫')
    expect(habit.basis).toContain('3 季')
    expect(getPreferences()).toEqual([])
    setTemporary(habit.text!, null, true)
    expect(getPreferences()).toEqual(['优先国漫'])
    savePreference('优先日漫', null)
    expect(getPreferences()).toEqual(['优先日漫'])
    savePreference(habit.text!, null, 'habit')
    expect(getMemory().temporary).toEqual([])
    clearMemory()
    expect(getPreferences()).toEqual([])
    expect(values.size).toBe(0)
  })
  it('待定线索单独预览、核对、编辑、移除；清空记忆不碰待定，清空待定不碰反馈', () => {
    expect(handleMemoryRequest('先记着，等完结再考虑')).toContain('作品名')
    expect(handleMemoryRequest('《灵笼》先记着，等完结再考虑')).toContain('待定箱')
    const [p] = getMemory().previews
    expect(p).toMatchObject({ kind: 'inbox', text: '灵笼', clue: '等完结再考虑' })
    expect(values.size).toBe(0)
    expect(saveInbox(p.text, p.clue, p)).toBeNull()
    expect(saveInbox(' 灵笼 ', p.clue)).toContain('已有')
    expect(saveInbox(p.text, p.clue, p)).toBeTruthy()
    savePreference('喜剧', null)
    rememberFeedback(row('a'), '看过了')
    clearMemory()
    expect(getPreferences()).toEqual([])
    const [item] = getMemory().inbox
    expect(item.title).toBe(p.text)
    expect(saveInbox('灵笼 第二季', '朋友推荐', item)).toBeNull()
    expect(removeInbox(item)).toContain('变化')
    expect(removeInbox(getMemory().inbox[0])).toBeNull()
    handleMemoryRequest('把《灵笼》放进待定箱')
    expect(getMemory().previews[0].text).toBe('灵笼')
    rememberFeedback(row('a'), '看过了')
    removeInbox()
    expect(getMemory().inbox).toEqual([])
    expect(getMemory().previews).toEqual([])
    expect(getPreferences()).toEqual(['看过了:a'])
  })
})

describe('私有存储、迁移失败与恢复', () => {
  it('旧格式只迁移明确确认项，缺省字段可读，去除多余字段；迁移受阻保留原值，可重试', () => {
    const raw = JSON.stringify({ version: 1, entries: [
      { id: 'old', text: '优先国漫', createdAt: now, confirmed: true, secret: '丢弃未知字段' },
      { id: 'ghost', text: '历史聊天不是授权', createdAt: now },
    ] })
    values.set(MEMORY_KEY, raw)
    expect(getMemory().upgrade).toBe(true)
    expect(getMemory().entries).toMatchObject([{ text: '优先国漫', paused: false, usedAt: null, until: null }])
    vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError') })
    expect(retryMemory()).toContain('空间不足')
    expect(values.get(MEMORY_KEY)).toBe(raw)
    expect(retryMemory()).toBeNull()
    expect(getMemory().upgrade).toBe(false)
    expect(values.get(MEMORY_KEY)).not.toMatch(/丢弃|历史聊天|confirmed/)
    expect(getPreferences()).toEqual(['优先国漫'])
    expect(clearMemory()).toBeNull()
    expect(getPreferences()).toEqual([])
  })
  it('新版、非法字段与损坏内容不覆盖；重置仅允许已损坏版本，其他命名空间不受影响', () => {
    values.set('other', 'keep')
    const newer = JSON.stringify({ version: 99, entries: [] })
    values.set(MEMORY_KEY, newer)
    expect(clearMemory()).toContain('新版')
    expect(resetDamagedMemory()).toBeTruthy()
    expect(values.get(MEMORY_KEY)).toBe(newer)
    for (const raw of ['bad', '{"version":2,"entries":[null]}', JSON.stringify({ version: 2, entries: [
      { id: 'bad', createdAt: now, text: '口令是示例', source: '手动保存' },
    ] })]) {
      values.set(MEMORY_KEY, raw)
      expect(getPreferences()).toEqual([])
      expect(savePreference('短篇', null)).toContain('格式异常')
      expect(values.get(MEMORY_KEY)).toBe(raw)
      expect(resetDamagedMemory()).toBeNull()
    }
    expect([...values]).toEqual([['other', 'keep']])
  })
  it('配额不足不假装成功，不丢预览；禁用存储时临时要求仍可用', () => {
    handleMemoryRequest('记住：喜剧')
    const [p] = getMemory().previews
    const writes = vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    expect(savePreference(p.text, null, p)).toContain('空间不足')
    expect(getMemory().previews).toHaveLength(1)
    expect(() => rememberFeedback(row('s'), '看过了')).toThrow('空间不足')
    expect(getMemory().error).toContain('空间不足')
    expect(getPreferences()).toEqual([])
    writes.mockRestore()
    expect(savePreference(p.text, null, p)).toBeNull()
    const read = vi.spyOn(storage, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
    expect(getMemory().error).toContain('存储')
    expect(saveInbox('甲', '')).toContain('存储')
    setTemporary('国漫', null)
    expect(getPreferences()).toEqual(['国漫'])
    read.mockRestore()
    expect(retryMemory()).toBeNull()
    expect(getPreferences()).toEqual(['国漫', '喜剧'])
  })
  it('另一页在读写之间清空，不回写旧整份副本', () => {
    savePreference('优先国漫', null)
    const raw = values.get(MEMORY_KEY)!
    vi.spyOn(storage, 'getItem').mockImplementationOnce(() => { values.delete(MEMORY_KEY); return raw })
    expect(saveInbox('甲', '')).toContain('变化')
    expect(values.size).toBe(0)
    expect(getPreferences()).toEqual([])
  })
  it('真实番库快照（备份、同步和配对共用）不带记忆，旧备份合并不恢复私有条目，反馈不动日志', async () => {
    const work = await createWork({ title: '番库作品', totalEps: 12 })
    const before = await buildSnapshot()
    savePreference('只在本机的偏好', null)
    saveInbox('私有片名', '朋友的线索')
    rememberFeedback({ ...work, multi: false }, '看过了')
    const after = await buildSnapshot()
    expect(after).toEqual(before)
    expect(JSON.stringify(after)).not.toMatch(/本机的偏好|私有片名|朋友的线索|看过了/)
    expect(await db.logs.count()).toBe(0)
    expect((await db.seasons.get(work.season.id))?.status).toBe('wish')
    clearMemory()
    removeInbox()
    await mergeSnapshot(before)
    expect(getPreferences()).toEqual([])
    expect(getMemory().inbox).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { blankPosition, type ShelfRecord } from './mediaShelf'
import { matchesShelfDraft } from './shelfDraft'

const existing: ShelfRecord = {
  id: 'media_prior1', kind: 'novel', sourceRef: '', title: '海岸 A', year: '2024', author: '云间', region: '中国', edition: '第1版',
  links: [], position: { ...blankPosition('novel'), number: 5 }, updatedAt: 10, linksAt: 10, progressAt: 10, deletedAt: 0, restoredAt: 0,
}
const draft = { ...existing, id: 'media_draft1', position: blankPosition('novel'), title: ' 海岸ａ ', year: '２０２４', edition: '第 １ 版' }

describe('新收藏查重', () => {
  it('无来源时按完整资料规范化查重，不比较进度，任一边缺少来源都适用', () => {
    expect(matchesShelfDraft(draft, existing)).toBe(true)
    expect(matchesShelfDraft(draft, { ...existing, sourceRef: 'jjwxc:book:12' })).toBe(true)
    expect(matchesShelfDraft({ ...draft, sourceRef: 'jjwxc:book:12' }, existing)).toBe(true)
    expect(matchesShelfDraft({ ...draft, title: ' ' }, { ...existing, title: '' })).toBe(false)
  })

  it.each(['title', 'year', 'edition', 'author', 'region'] as const)('缺少或不同的 %s 不能当成相同版本', field => {
    expect(matchesShelfDraft({ ...draft, [field]: '' }, existing)).toBe(false)
    expect(matchesShelfDraft({ ...draft, [field]: '不同' }, existing)).toBe(false)
  })

  it('来源都明确时使用精确编号和版次，改过名也不能重收，异源不凭同名合并', () => {
    const prior = { ...existing, sourceRef: 'jjwxc:book:12' }
    const same = { ...draft, sourceRef: prior.sourceRef }
    expect(matchesShelfDraft({ ...same, title: '改名' }, prior)).toBe(true)
    expect(matchesShelfDraft({ ...same, edition: '修订版' }, prior)).toBe(false)
    expect(matchesShelfDraft({ ...same, sourceRef: 'jjwxc:book:123' }, prior)).toBe(false)
    expect(matchesShelfDraft({ ...same, sourceRef: 'bgm:subject:12' }, prior)).toBe(false)
  })

  it('排除跨分类、已移除；恢复的记录仍须查重', () => {
    expect(matchesShelfDraft({ ...draft, kind: 'manga' }, existing)).toBe(false)
    expect(matchesShelfDraft(draft, { ...existing, deletedAt: 15, restoredAt: 15 })).toBe(false)
    expect(matchesShelfDraft(draft, { ...existing, deletedAt: 15, restoredAt: 16 })).toBe(true)
  })
})

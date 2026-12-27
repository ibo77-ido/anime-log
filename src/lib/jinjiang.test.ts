import { describe, expect, it } from 'vitest'
import { jinjiangBook, jinjiangSearch } from './jinjiang'
import { directPlatforms, officialUrl, searchLinks } from './mediaLaunch'
import { blankPosition, checkedRecord } from './mediaShelf'

const url = 'https://m.jjwxc.net/book2/4292425'
const item = jinjiangBook('4292425')!
const row = { ...item, id: 'media_jj1234', kind: 'novel' as const, title: '开端', author: '祈祷君', year: '', edition: '', region: '',
  position: blankPosition('novel'), updatedAt: 1, linksAt: 1, progressAt: 1, deletedAt: 0, restoredAt: 0 }

describe('晋江主动跳转与手动关联', () => {
  it('GBK 中文书名、表单分隔符及不能回转的字符', () => {
    const search = 'https://m.jjwxc.net/search?version=1&kw=%BF%AA%B6%CB&t=1'
    expect(jinjiangSearch('开端')).toBe(search)
    expect(jinjiangSearch('开端 &+#')).toBe(search.replace('&t=', '%20%26%2B%23&t='))
    expect(searchLinks('novel','开端')).toContainEqual({ name: '晋江文学城', url: search })
    expect(searchLinks('manga','开端').some(p => p.url === search)).toBe(false)
    expect(jinjiangSearch('书🌸')).toBeNull()
    expect(jinjiangSearch('https://example.org/')).toBeNull()
  })
  it('公开书号、桌面与移动作品页生成同一身份，不存原始地址', () => {
    expect(jinjiangBook(url)).toEqual(item)
    expect(jinjiangBook('https://www.jjwxc.net/onebook.php?novelid=4292425')).toEqual(item)
    expect(checkedRecord(row)).toEqual(row)
    expect(directPlatforms(row.links)[0].name).toBe('晋江文学城')
    expect(checkedRecord({ ...row, links: [] }).links).toEqual([])
    for (const other of ['0123','0','1e3','-1','1234567890123456', url + '?ref=1',url + '/1',url.replace('https:', 'http:'),url.replace('net','net.example.org')]) {
      expect(jinjiangBook(other)).toBeNull()
      expect(officialUrl({level: 'work', label: '', url: other})).toBeNull()
    }
  })
  it('拒绝错媒介、书号与地址冲突、假冒作品页、跟踪参数、跨站替换', () => {
    for (const patch of [{ kind: 'manga' as const, position: blankPosition('manga') }, { sourceRef: '' },
      { sourceRef: 'jjwxc:book:42' }, { sourceRef: 'bgm:subject:4292425' }, { links: [...item.links,...item.links] },
      ...[url + '?v=1', 'https://www.qidian.com/book/4292425/'].map(url => ({ links: [{...item.links[0], url}] }))]) {
      expect(() => checkedRecord({ ...row, ...patch })).toThrow()
    }
  })
})

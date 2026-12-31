import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db'
import type { SeasonRow, Status } from '@/types'
import { defaultView, libraryDetail, libraryGroups, matchesLibrary, projectLibrary, quickPosition, resumeEntry, scopedEntries, targetOf } from './crossLibrary'
import { libraryAnchor, libraryOffset, updateLibraryView } from './crossLibraryView'
import { createEdition, otherEditions, setRecordStates } from './crossLibraryStore'
import { changeRecord, draftRecord, saveRecord } from './mediaStore'
import type { ShelfRecord } from './mediaShelf'
import type { RecordState } from './r7'

const season = (id: string, status: Status = 'watching') => ({
  work: { id: 'a', title: '晴空', aliases: ['青空'], type: 'tv', updatedAt: 1 },
  season: { id, status, order: Number(id), label: '第' + id + '季', watchedEps: 3, totalEps: 12,
    airedEps: 3, updatedAt: 2, lastWatchedAt: 3 }, multi: true,
} as SeasonRow)
function record(kind: ShelfRecord['kind'], n = 0) {
  const row = draftRecord(kind, '晴空')
  row.position.number = n
  row.progressAt = 10
  return row
}

describe('列表与封面墙的滚动锚点', () => {
  const viewport = { top: 95, bottom: 786 }
  const card = (i: number, top: number, height = 86) => ({
    dataset: { group: 'work:' + i }, getBoundingClientRect: () => ({ top, bottom: top + height }),
  })
  const list = Array.from({ length: 96 }, (_, i) => card(i + 1, 138 + (i - 45) * 94))

  it('第二批第 49 张优先于首个露出的第 46 张，工具栏获取焦点并重排后仍认稳定 ID', () => {
    const clicked = libraryAnchor(list, viewport, 143, 4352, undefined, 'work:49')
    expect(clicked).toMatchObject({ group: 'work:49', index: 48, offset: 325, focus: 'work:49' })
    expect(libraryAnchor(list, viewport, 143, 4352, clicked)).toEqual(clicked)
    const reordered = list.slice(1)
    expect(libraryAnchor(reordered, viewport, 143, 4352, clicked)).toMatchObject({ group: 'work:49', index: 47 })
    expect(libraryOffset(clicked.offset, 388, 48, 691, true)).toBe(299)
    expect(libraryOffset(clicked.offset, 86, 48, 691, false)).toBe(clicked.offset)
  })

  it('快记、选季也定位到右侧卡，用户滚走后不回跳过期项或不可见卡', () => {
    const wall = [card(49, 150, 360), card(50, 150, 360)]
    for (const focus of ['act:work:50', 'choose:work:50']) {
      const anchor = libraryAnchor(wall, viewport, 143, 6000, undefined, focus)
      expect(anchor).toMatchObject({ group: 'work:50', index: 1, focus })
      expect(libraryAnchor(wall, viewport, 143, 6000, { ...anchor, focus: '' }).index).toBe(1)
      const moved = [card(50, 13), card(51, 155), card(52, 800)]
      expect(libraryAnchor(moved, viewport, 143, 6120, anchor)).toMatchObject({ group: 'work:51', focus: '' })
      expect(libraryAnchor([card(52, 800)], viewport, 143, 0, anchor)).toMatchObject({ group: '', index: -1, focus: '' })
    }
  })

  it('未滚动、工具栏折行及长标题时，切换都为原卡留出可操作区域', () => {
    expect(libraryOffset(500, 360, 96, 600, true)).toBe(236)
    expect(libraryOffset(-820, 89, 96, 600, true)).toBe(100)
    expect(libraryOffset(150, 750, 96, 600, true)).toBe(100)
  })
})

describe('本地搜索范围', () => {
  it('带限定词收录后原词能找回该版本，不把题名或版次里的年份当作出版年', () => {
    const book = { ...record('novel'), title: '溪桥 1984', year: '2024', author: '陆川、青灯', edition: '春季版', region: '中国' }
    const other = { ...book, year: '2002', edition: '2024 修订版' }
    const peer = { ...book, author: '青灯客' }
    const scope = projectLibrary([], [book, other, peer])
    const find = (query: string) => matchesLibrary(scope, { ...defaultView, query }).map(e => e.record)
    expect(find('《溪桥 1984》 2024 作者：青灯')).toEqual([book])
    expect(find('《溪桥 1984》 ２０２４ 作者:青灯')).toEqual([book])
    expect(find('溪桥（2024） 作者：陆川')).toEqual([book])
    expect(find('溪桥 中国 春季')).toHaveLength(2)
    expect(find('１９８４')).toHaveLength(3)
    expect(matchesLibrary(scope, { ...defaultView, query: '《溪桥 1984》 作者：青灯', region: '日本' })).toHaveLength(0)
  })
  it('纯数字题名、带年份题名、书名号内的作者字样和别名仍可搜索', () => {
    const row = season('1')
    row.work.yearSeason = '2024年春'
    const books = ['1984', '故事 作者：佚名', '夏天 1999'].map(title => ({ ...record('novel'), title }))
    const scope = projectLibrary([row], books)
    for (const book of books) expect(matchesLibrary(scope, { ...defaultView, query: '《' + book.title + '》' })[0].record).toBe(book)
    expect(matchesLibrary(scope, { ...defaultView, query: '夏天 1999' })[0].record).toBe(books[2])
    expect(matchesLibrary(scope, { ...defaultView, query: '《青空》 ２０２４' })[0].anime).toBe(row)
  })
  it('扩展到全部收藏时暂存原分类的限定，返回或清空时不带回异类的类型和地区', () => {
    const local = { ...defaultView, query: '晴空', kind: 'novel', region: '中国', progress: 'started' as const }
    const all = updateLibraryView(local, 'novel', { everywhere: true })
    expect(all).toMatchObject({ query: '晴空', everywhere: true, kind: '', region: '', progress: 'started' })
    const filtered = updateLibraryView(all, 'novel', { kind: 'movie', region: '日本' })
    expect(updateLibraryView(filtered, 'novel', { everywhere: false })).toEqual(local)
    for (const query of ['', '  ']) {
      expect(updateLibraryView(filtered, 'novel', { query })).toEqual({ ...local, query })
    }
    expect(updateLibraryView({ ...local, everywhere: true }, 'all', { query: '' })).toEqual({ ...local, query: '' })
  })
  it('明确清除筛选后退出扩展搜索，不复活已清除的原类型', () => {
    const all = updateLibraryView({ ...defaultView, kind: 'movie', query: '晴空' }, 'screen', { everywhere: true })
    const cleared = updateLibraryView(all, 'screen', { kind: '', region: '', localFilters: undefined })
    expect(updateLibraryView(cleared, 'screen', { query: '' })).toEqual(defaultView)
  })
})

describe('作品库只读投影', () => {
  it('右栏默认关闭，按本地季或版本 ID 重读最新位置，选季变化或原版本消失就清空', () => {
    const a = { ...record('novel', 6), id: 'old', edition: '旧译本' }
    const b = { ...record('novel', 2), id: 'new', edition: '新译本' }
    const groups = libraryGroups(projectLibrary([season('1'), season('2')], [a, b]))
    expect(defaultView.split).toBe(false)
    expect(libraryDetail(groups, {})).toBeUndefined()
    expect(libraryDetail(groups, {}, 'record:old')?.record).toBe(a)
    expect(libraryDetail(groups, {}, 'record:new')?.record).toBe(b)
    expect(libraryDetail(groups, {}, 'season:2')).toBeUndefined()
    expect(libraryDetail(groups, { 'work:a': 'season:2' }, 'season:2')?.edition).toBe('第2季')
    expect(libraryDetail(groups, { 'work:a': 'season:1' }, 'season:2')).toBeUndefined()
    const refreshed = libraryGroups(projectLibrary([], [{ ...b, position: { ...b.position, number: 5 } }]))
    expect(libraryDetail(refreshed, {}, 'record:old')).toBeUndefined()
    expect(libraryDetail(refreshed, {}, 'record:new')?.label).toContain('第5章')
  })
  it('按季匹配再按作品归组，多季并行要选季；同名影视、小说与不同译本不折叠', () => {
    const a = { ...record('novel'), sourceRef: 'bgm:subject:6', edition: '旧版' }
    const b = { ...record('novel'), sourceRef: a.sourceRef, edition: '新版' }
    const entries = projectLibrary([season('1'), season('2'), season('3', 'wish')], [a, b, record('movie')])
    expect(libraryGroups(entries)).toHaveLength(4)
    const [group] = libraryGroups(matchesLibrary(entries, { ...defaultView, query: '青空' }))
    expect(targetOf(group)).toBeUndefined()
    expect(targetOf(group, 'season:2')?.key).toBe('season:2')
    expect(matchesLibrary(entries, { ...defaultView, intent: 'wish' }).map(e => e.key)).toEqual(['season:3'])
    expect(matchesLibrary(entries, { ...defaultView, query: '新版 晴空' }).map(e => e.key)).toEqual(['record:' + b.id])
    expect(group[0].label).toContain('已追平')
    expect(group[0].release).toBe('ongoing')
  })
  it('不从进度推断意愿；状态、移除、搜索与分类都约束续看', () => {
    const book = record('novel', 4), film = record('movie'), paused = record('manga', 7)
    const trash = { ...record('novel', 6), deletedAt: 100, progressAt: 99 }
    const changed = { ...record('series', 5), updatedAt: 130, linksAt: 140, restoredAt: 200, progressAt: 4 }
    const entries = projectLibrary([season('1')], [book, film, paused, changed, trash], [
      { id: paused.id, intent: 'hold', release: 'finished', updatedAt: 22 },
    ])
    const scope = scopedEntries(entries, 'all', defaultView)
    expect(scope).toHaveLength(5)
    expect(resumeEntry(scope, defaultView)).toMatchObject({ record: book, intent: 'none', release: 'unknown' })
    expect(resumeEntry(scopedEntries(entries, 'screen', defaultView), defaultView)?.record).toEqual(changed)
    expect(resumeEntry(scopedEntries(entries, 'manga', defaultView), defaultView)).toBeUndefined()
    expect(resumeEntry(scope, { ...defaultView, query: '晴空' })).toBeUndefined()
    expect(resumeEntry(scope, { ...defaultView, intent: 'wish' })).toBeUndefined()
    expect(matchesLibrary(scope, { ...defaultView, intent: 'doing' }).map(e => e.key)).toEqual(['season:1'])
    expect(matchesLibrary(scope, { ...defaultView, release: 'finished', progress: 'started' }).map(e => e.record)).toEqual([paused])
    expect(scopedEntries(entries, 'novel', { ...defaultView, trash: true }).map(e => e.record)).toEqual([trash])
    expect(scopedEntries(entries, 'novel', { ...defaultView, everywhere: true, query: '晴空' })).toEqual(scope)
  })
  it('只在单位明确且不掩盖特殊位置时一击记录', () => {
    expect(quickPosition(record('movie'))).toMatchObject({ done: true, unit: '部', number: 1 })
    expect(quickPosition(record('series', 4))).toMatchObject({ done: false, unit: '集', number: 5 })
    for (const kind of ['novel', 'manga', 'variety', 'documentary'] as const) expect(quickPosition(record(kind, 6))).toBeNull()
    const series = record('series', 4)
    for (const patch of [{ part: '上' }, { seconds: 60 }, { done: true }, { number: 9999999 }]) {
      expect(quickPosition({ ...series, position: { ...series.position, ...patch } })).toBeNull()
    }
  })
  it('千季独立匹配，旧作品移除后不出现在结果', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => season(String(i + 1)))
    const hidden = season('1001')
    hidden.work.deletedAt = 9
    const all = projectLibrary([...rows, hidden], [])
    expect(all.length).toBe(1000)
    expect(matchesLibrary(all, { ...defaultView, query: '第１０００季' })[0].key).toBe('season:1000')
  })
})

describe('独立版本事务', () => {
  beforeEach(async () => { await Promise.all([db.mediaShelf.clear(), db.recordStates.clear(), db.recordEvents.clear()]) })
  it('恢复批选时不接纳已经变更作者或年份的同名版本', async () => {
    const row = await saveRecord(record('novel', 2))
    for (const patch of [{ author: '青灯' }, { year: '2018' }]) {
      await db.mediaShelf.put({ ...row, ...patch })
      await expect(setRecordStates([{ row }], { intent: 'hold' })).rejects.toThrow(/变化/)
      expect(await db.recordStates.count()).toBe(0)
    }
  })
  it('同源同类只列在库版本；创建空白版不复制位置、链接和意愿，不产生足迹', async () => {
    const old = await saveRecord({ ...record('novel', 6), sourceRef: 'bgm:subject:123', edition: '原版',
      links: [{ label: '资料', level: 'info', url: 'https://bgm.tv/subject/123' }] })
    await setRecordStates([{ row: old }], { intent: 'hold' })
    const fresh = await createEdition(old, '新译本')
    await expect(createEdition(old, ' 新译本 ')).rejects.toThrow(/版本/)
    expect(fresh.position.number).toBe(0)
    expect(fresh.links).toEqual([])
    expect(await db.recordStates.get(fresh.id)).toBeUndefined()
    expect(await db.recordEvents.where('recordId').equals(fresh.id).count()).toBe(0)
    expect((await db.mediaShelf.get(old.id))?.position.number).toBe(6)
    expect(otherEditions(old, [old, fresh, { ...record('manga'), sourceRef: old.sourceRef },
      { ...record('novel'), sourceRef: old.sourceRef, deletedAt: 2 }, record('novel')])).toEqual([fresh])
    expect(otherEditions(record('novel'), [record('novel')])).toEqual([])
  })
  it('同版发行与意愿独立变更，批量遇到过期版本整批不写，已移除时不可修改', async () => {
    const a = await saveRecord(record('novel')), b = await saveRecord(record('series'))
    await setRecordStates([{ row: a }], { release: 'ongoing' })
    const previous = await db.recordStates.get(a.id) as RecordState
    expect(previous.intent).toBe('none')
    await setRecordStates([{ row: a, previous }], { intent: 'hold' })
    await expect(setRecordStates([{ row: b }, { row: a, previous }], { intent: 'done' })).rejects.toThrow(/变化/)
    expect(await db.recordStates.get(b.id)).toBeUndefined()
    expect(await db.recordStates.get(a.id)).toMatchObject({ intent: 'hold', release: 'ongoing' })
    await changeRecord(b, { action: 'remove' })
    await expect(setRecordStates([{ row: b }], { intent: 'wish' })).rejects.toThrow(/变化/)
    expect(await db.recordEvents.count()).toBe(0)
  })
  it('快记和撤销只作用于该版本，晚到的撤销不能覆盖新进度', async () => {
    const row = await saveRecord(record('series', 6))
    const next = await changeRecord(row, { action: 'progress', position: quickPosition(row)! })
    const previous = await changeRecord(next, { action: 'progress', position: row.position, undo: true })
    expect(previous.position.number).toBe(6)
    const events = await db.recordEvents.orderBy('updatedAt').toArray()
    expect(events.at(-1)?.undoOf).toBe(events.at(-2)?.id)
    const advanced = await changeRecord(previous, { action: 'progress', position: { ...row.position, number: 9 } })
    await expect(changeRecord(next, { action: 'progress', position: row.position, undo: true })).rejects.toThrow(/变化/)
    expect(await db.mediaShelf.get(row.id)).toEqual(advanced)
  })
})

import { describe, expect, it } from 'vitest'
import { animeDestinations, animeLaunch, calendarLaunch, officialUrl, searchLinks } from './mediaLaunch'
import type { BiliEvent, BiliTimeline, ScheduleEntry } from './updateCalendar'
import type { Season, Work } from '@/types'

const work: Work = { id: 'w', title: '同名作品', type: 'tv', titleOriginal: null, aliases: [], coverUrl: null,
  coverSeed: '', pinned: false, createdAt: 1, updatedAt: 1, deletedAt: null, yearSeason: null, bgmId: null, biliSeasonId: null }
const at = Date.parse('2024-03-01T01:30:00+08:00')
const season: Season = { id: 'local-2', workId: work.id, label: '第二季', order: 2, source: 'bili', sourceId: 53,
  sourceTitle: '同名作品 第二季', kind: 'main', watchedEps: 6, airedEps: 8, totalEps: 12, status: 'watching',
  prevStatus: null, startedAt: null, finishedAt: null, lastWatchedAt: null, updatedAt: 1,
  episodes: [{ no: 7, title: '归途', publishedAt: at }, { no: 8, title: '星火' }] }
const event: BiliEvent = { key: '53:7', seasonId: 53, episodeId: 804, episode: '第 7 话', date: '2024-03-01',
  at, time: '01:30', title: work.title, published: true, delayed: false, delayReason: '', cover: null }
const next: BiliEvent = { ...event, key: '53:8', episodeId: 811, episode: '第8集' }
const timeline: BiliTimeline = { fetchedAt: at + 1000, dates: [event.date], items: [event, next] }
const entry: ScheduleEntry = { key: 'schedule', title: work.title, row: { work, season, multi: true }, bili: event }
const base = 'https://www.bilibili.com/bangumi/play/'
const urls = (s: Season, t: BiliTimeline | null = timeline) => animeLaunch(s, work, t).links.map(link => link.url)

describe('番库统一跳转', () => {
  it('排期与详情共享本机季度身份；正片 ID 不等于集号，仍保留本季入口，不改变进度', () => {
    const before = structuredClone(entry)
    const detail = animeLaunch(season, work, timeline)
    const calendar = calendarLaunch(entry, timeline)
    expect(calendar.launch).toEqual(detail)
    expect(detail.workKey).toBe(season.id)
    expect(detail.title).toBe(season.sourceTitle)
    expect(detail.links.map(officialUrl)).toEqual([base + 'ep804', base + 'ss53'])
    expect(detail.links[0].label).toContain('第 7 集')
    expect(calendar.biliUrl).toBe(detail.links[0].url)
    expect(entry).toEqual(before)
  })
  it('周历跟随点选的集，详情优先续看；不带进度时间戳、不选最新一集', () => {
    expect(calendarLaunch({ ...entry, bili: next }, timeline).biliUrl).toBe(base + 'ep811')
    expect(urls({ ...season, resume: { episode: 8, seconds: 92 } })[0]).toBe(base + 'ep811')
    expect(urls({ ...season, watchedEps: 2 })).toEqual([base + 'ss53'])
    expect(urls({ ...season, sourceId: undefined, biliSeasonId: 53 })[0]).toBe(base + 'ep804')
    expect(calendarLaunch({ ...entry, bili: undefined, local: 'manual' }, timeline).launch.links.map(officialUrl)).toEqual([base + 'ss53'])
  })
  it.each(['第7话预告', '第7集~第8集', '第7话 上', '花絮7', 'SP7', '第7.5集', '第0话', '7', ''])('拒绝非单集正片标注 %s', episode => {
    const bili = { ...event, episode }
    const result = calendarLaunch({ ...entry, bili }, { ...timeline, items: [bili] })
    expect(result.launch.links.map(officialUrl)).toEqual([base + 'ss53'])
    expect(result.biliUrl).toBe(base + 'ss53')
  })
  it('分集 ID 无效、延播、未发布、未来、跨季或有冲突时，快捷入口也不得跳单集', () => {
    for (const patch of [{ episodeId: null }, { episodeId: -1 }, { episodeId: 0.5 }, { episodeId: 2 ** 53 },
      { delayed: true }, { published: false }, { at: Date.now() + 86400000 }, { seasonId: 54 }]) {
      const bili = { ...event, ...patch }
      const result = calendarLaunch({ ...entry, bili }, { ...timeline, items: [bili] })
      expect(result.biliUrl).toBe(base + 'ss' + bili.seasonId)
      expect(result.launch.links.map(officialUrl)).toEqual([base + 'ss53'])
    }
    for (const t of [null, { ...timeline, stale: true }, { ...timeline, dates: [] }, { ...timeline, items: [next] },
      { ...timeline, items: [event, { ...event, episodeId: 805 }] }, { ...timeline, items: [event, { ...next, episodeId: 804 }] }]) {
      expect(calendarLaunch(entry, t).biliUrl).toBe(base + 'ss53')
      expect(urls(season, t)).toEqual([base + 'ss53'])
    }
    expect(calendarLaunch({ ...entry, bili: { ...event, episodeId: 999 } }, timeline).biliUrl).toBe(base + 'ss53')
  })
  it('本地无正片、错集、番外、时间矛盾或已结束均不能推导下一集', () => {
    const changes: Partial<Season>[] = [{ episodes: null }, { episodes: [{ no: 1, title: '第7集' }] },
      { episodes: [{ no: 7, title: '第7集预告' }] }, { episodes: [{ no: 7, title: '', airDate: '2024-03-02' }] },
      { kind: 'extra' }, { airedEps: 6 }, { totalEps: 6 }, { biliSeasonId: 54 }, { mediaType: 'movie' },
      { status: 'done' }, { status: 'dropped' }, { resume: { episode: 7, seconds: -1 } }]
    for (const patch of changes) expect(urls({ ...season, ...patch })).toEqual([base + 'ss53'])
  })
  it('排期标为普通集，但本地同号条目明确是宣传片或特别篇时只给整季', () => {
    for (const title of ['第7集預告', '特別篇', '片花', 'PV2', 'SP7']) {
      const local = { ...season, episodes: [{ no: 7, title }] }
      expect(urls(local), title).toEqual([base + 'ss53'])
      expect(calendarLaunch({ ...entry, row: { work, season: local, multi: true } }, timeline).biliUrl, title).toBe(base + 'ss53')
    }
  })
  it('同一平台的不同整季在选择面板中可区分，周历仍指向点选的版本', () => {
    const linked = { ...season, sourceLinks: [{ key: 'bili:54', title: '配音版' }, { key: 'bili:55', title: '配音版' }] }
    const selected = { ...entry, row: { work, season: linked, multi: true }, bili: { ...event, seasonId: 54 } }
    const { launch, biliUrl } = calendarLaunch(selected, timeline)
    expect(biliUrl).toBe(base + 'ss54')
    expect(launch.links.map(officialUrl)).toEqual([base + 'ss53', base + 'ss54', base + 'ss55'])
    expect(new Set(launch.links.map(link => link.label)).size).toBe(3)
    expect(launch.links[1].label).toContain('配音版')
  })
  it('无归属、同名候选和非 B 站主来源不复用同名私链或推测分集', () => {
    const external = calendarLaunch({ ...entry, row: undefined }, timeline)
    expect(external.launch.workKey).not.toBe(season.id)
    expect(external.launch.links.map(officialUrl)).toEqual([base + 'ss53'])
    const provisional = calendarLaunch({ ...entry, bili: undefined, provisional: true }, timeline)
    expect(provisional.launch.workKey).not.toBe(season.id)
    expect(provisional.launch.links).toEqual([])
    const bgm = { ...season, source: 'bgm' as const, sourceLinks: [{ key: 'bili:53', title: '确认整季' }] }
    const linked = calendarLaunch({ ...entry, row: { work, season: bgm, multi: true } }, timeline)
    expect(linked.launch.links.map(officialUrl)).toEqual(['https://bgm.tv/subject/53', base + 'ss53'])
    expect(linked.biliUrl).toBe(base + 'ss53')
    expect(animeDestinations({ ...season, sourceId: -1 }, timeline)).toEqual([])
    expect(urls({ ...season, source: 'iqiyi', pageUrl: 'https://v.qq.com/x/cover/abc123.html' })).toEqual(['https://v.qq.com/x/cover/abc123.html'])
    expect(urls({ ...season, source: 'iqiyi', pageUrl: 'https://v.qq.com/x/cover/abc123/ep.html' })).toEqual([])
    expect(searchLinks('anime', work.title).every(item => item.url.includes(encodeURIComponent(work.title)))).toBe(true)
  })
})

it('跨来源整季入口与周历一致，不借用集号、不重复、不还原墓碑或把分篇视作整季', () => {
  const mixed: Season = { ...season, source: 'bgm', sourceId: 37, sourceLinkAt: { 'bili:121': 11, 'bili:53': 12 },
    sourceLinks: [ { key: 'bili:53', title: '整季' }, { key: 'bili:53', title: '重复' },
      { key: 'bgm:37', title: '主源' }, { key: 'tencent:mzc002007knmh3g', title: '腾讯整季' },
      { key: 'bili:122', title: '分篇', start: 1 }, { key: 'bgm:88', title: '分篇', end: 8 } ] }
  const expected = ['https://bgm.tv/subject/37', base + 'ss53', 'https://v.qq.com/x/cover/mzc002007knmh3g.html']
  expect(urls(mixed)).toEqual(expected)
  const calendar = { ...entry, row: { work, season: mixed, multi: true } }
  expect(calendarLaunch(calendar, timeline).launch.links.map(officialUrl)).toEqual(expected)
  expect(calendarLaunch({ ...calendar, provisional: true }, timeline).launch.links).toEqual([])
  expect(urls({ ...mixed, sourceLinks: [] })).toEqual(expected.slice(0, 1))
  expect(urls({ ...season, sourceLinks: [{ key: 'bgm:37', title: '资料' }] }, null)).toEqual([base + 'ss53', expected[0]])
})

it('不从可疑关联键、非影视页或分集地址构造整季', () => {
  const keys = ['bili:01','bili:1/2','bgm:0','bgm:9007199254740993','iqiyi:224466','youku:1',
    'tencent:abc','tencent:mzc002007knmh3g/episode','tencent:mzc002007knmh3g?x','tencent:mzc002007knmh3g\n']
  const sourceLinks = keys.map(key => ({ key, title: '不可直达' }))
  expect(urls({ ...season, sourceLinks }, null)).toEqual([base + 'ss53'])
  expect(urls({ ...season, source:'iqiyi', pageUrl: 'https://m.jjwxc.net/book2/4292425' }, null)).toEqual([])
})

import { describe, expect, it } from 'vitest'
import {
  behindEps,
  epCeiling,
  fullyAired,
  percentOf,
  progressDone,
  progressDenom,
  progressBitsForSeason,
  runStateOf,
  workPercent,
  workProgress,
} from '@/lib/runstate'

const base = { type: 'tv' as const, totalEps: 24, airedEps: 10, watchedEps: 5 }

describe('连载状态文案', () => {
  it('没追平：连载中，分母是实际已更新集数', () => {
    expect(runStateOf(base)).toEqual({ text: '连载中 · 5/10', tone: 'live' })
  })

  it('标签跟观看进度走：多看一集数字就变（实时性回归）', () => {
    const before = runStateOf(base).text
    const after = runStateOf({ ...base, watchedEps: 6 }).text
    expect(before).toBe('连载中 · 5/10')
    expect(after).toBe('连载中 · 6/10')
  })

  it('预期 78、已更新 50：分母只算 50，不把没播的算进来', () => {
    expect(
      runStateOf({ type: 'tv', totalEps: 78, airedEps: 50, watchedEps: 12 }),
    ).toEqual({ text: '连载中 · 12/50', tone: 'live' })
  })

  it('追平更新：说已追平，不再报落后的集数', () => {
    expect(runStateOf({ ...base, watchedEps: 10 })).toEqual({
      text: '已追平 · 等更新',
      tone: 'done',
    })
  })

  it('播完了：已完结，带总集数', () => {
    expect(runStateOf({ ...base, airedEps: 24 })).toEqual({
      text: '已完结 · 共 24 集',
      tone: 'done',
    })
  })

  it('播过头也算完结，不能出现「看到 26/24」', () => {
    expect(runStateOf({ ...base, airedEps: 26 }).text).toBe('已完结 · 共 24 集')
  })

  it('不知道播到哪，但知道总集数', () => {
    expect(runStateOf({ ...base, airedEps: null })).toEqual({
      text: '共 24 集',
      tone: 'plain',
    })
  })

  it('连载中且终点未知：分母用实际已更新集数', () => {
    expect(
      runStateOf({ type: 'tv', totalEps: null, airedEps: 202, watchedEps: 5 }),
    ).toEqual({ text: '连载中 · 5/202', tone: 'live' })
  })

  it('两样都不知道才叫集数未知', () => {
    expect(runStateOf({ ...base, totalEps: null, airedEps: null })).toEqual({
      text: '集数未知',
      tone: 'plain',
    })
  })

  it('剧场版只分已看未看', () => {
    expect(runStateOf({ type: 'movie', totalEps: 1, airedEps: 1, watchedEps: 1 })).toEqual({
      text: '已看',
      tone: 'done',
    })
    expect(runStateOf({ type: 'movie', totalEps: 1, airedEps: 1, watchedEps: 0 })).toEqual({
      text: '未看',
      tone: 'plain',
    })
  })
})

describe('进度分母', () => {
  it('连载中：分母是实际已更新集数，不是预期总集数', () => {
    expect(progressDenom({ totalEps: 24, airedEps: 10 })).toBe(10)
    expect(progressDenom({ totalEps: 78, airedEps: 50 })).toBe(50)
  })

  it('播完了：分母回到总集数', () => {
    expect(progressDenom({ totalEps: 78, airedEps: 78 })).toBe(78)
  })

  it('数据源播过头也按总集数收住', () => {
    expect(progressDenom({ totalEps: 24, airedEps: 26 })).toBe(24)
  })

  it('终点未知就用已播集数，进度条才不会退成虚线', () => {
    expect(progressDenom({ totalEps: null, airedEps: 202 })).toBe(202)
  })

  it('两样都没有就真的算不了', () => {
    expect(progressDenom({ totalEps: null, airedEps: null })).toBeNull()
  })

  it('0 不能当分母', () => {
    expect(progressDenom({ totalEps: 0, airedEps: 0 })).toBeNull()
  })

  it('总集数是 0 但已播有值，退回已播', () => {
    expect(progressDenom({ totalEps: 0, airedEps: 12 })).toBe(12)
  })
})

describe('作品整体进度（封面墙格子）', () => {
  it('回归：长期连载、只知已播集数时，分母必须是已播而不是 null', () => {
    // 凡人修仙传这种：B 站只给「更新至第 202 话」，没有终点
    const p = workProgress([{ totalEps: null, airedEps: 202, watchedEps: 12 }])
    expect(p.denom).toBe(202)
    expect(p.percent).not.toBeNull()
    expect(p.percent!).toBeCloseTo((12 / 202) * 100, 5)
    expect(p.totalKnown).toBeNull()
    expect(p.done).toBe(false)
  })

  it('回归：预期 78、已更新 50 的季，整部进度不会按 78 算', () => {
    const p = workProgress([{ totalEps: 78, airedEps: 50, watchedEps: 12 }])
    expect(p.denom).toBe(50)
    expect(p.percent).toBe(24)
    expect(p.done).toBe(false)
  })

  it('回归：多季里有一季缺总集数，整部不能因此丢掉分母', () => {
    // 旧实现是 every(totalEps != null)，一季未知就整块变 null，进度条直接消失
    const p = workProgress([
      { totalEps: 11, airedEps: 11, watchedEps: 11 },
      { totalEps: null, airedEps: 13, watchedEps: 13 },
    ])
    expect(p.denom).toBe(24)
    expect(p.percent).toBe(100)
    // 有一季终点未知，所以不能标「完结」
    expect(p.totalKnown).toBeNull()
    expect(p.done).toBe(false)
  })

  it('两样都没有才是真的算不出：percent 为 null，界面留空轨道', () => {
    const p = workProgress([{ totalEps: null, airedEps: null, watchedEps: 3 }])
    expect(p.denom).toBeNull()
    expect(p.percent).toBeNull()
    expect(p.watched).toBe(3)
    expect(p.done).toBe(false)
  })

  it('每季都知道总集数：分母是总和，看完了才算完结', () => {
    const rows = [
      { totalEps: 12, airedEps: 12, watchedEps: 12 },
      { totalEps: 12, airedEps: 12, watchedEps: 0 },
    ]
    expect(workProgress(rows)).toMatchObject({
      watched: 12,
      denom: 24,
      totalKnown: 24,
      percent: 50,
      done: false,
    })
    expect(
      workProgress([
        { totalEps: 12, airedEps: 12, watchedEps: 12 },
        { totalEps: 12, airedEps: 12, watchedEps: 12 },
      ]).done,
    ).toBe(true)
  })

  it('目录是空的不会算出 0/0', () => {
    const p = workProgress([])
    expect(p.denom).toBeNull()
    expect(p.percent).toBeNull()
    expect(p.watched).toBe(0)
  })

  it('旧数据看超了也不出 120%，封顶 100', () => {
    const p = workProgress([{ totalEps: 12, airedEps: 12, watchedEps: 30 }])
    expect(p.percent).toBe(100)
    expect(p.done).toBe(true)
  })
})

describe('能记到第几集（epCeiling）', () => {
  it('播到哪就记到哪：total 24 只播到 10，上限是 10', () => {
    expect(epCeiling({ totalEps: 24, airedEps: 10 })).toBe(10)
  })

  it('已播未知才退回总集数', () => {
    expect(epCeiling({ totalEps: 24, airedEps: null })).toBe(24)
  })

  it('终点未知的长期连载：上限是已播集数', () => {
    expect(epCeiling({ totalEps: null, airedEps: 202 })).toBe(202)
  })

  it('两样都没有就没有上限', () => {
    expect(epCeiling({ totalEps: null, airedEps: null })).toBeNull()
  })

  it('播过头（数据错）也按总集数收住', () => {
    expect(epCeiling({ totalEps: 12, airedEps: 15 })).toBe(12)
  })
})

describe('播完了没（fullyAired）', () => {
  it('已播 >= 总集数：播完了', () => {
    expect(fullyAired({ totalEps: 12, airedEps: 12 })).toBe(true)
    expect(fullyAired({ totalEps: 12, airedEps: 15 })).toBe(true)
  })

  it('还在播：没播完', () => {
    expect(fullyAired({ totalEps: 24, airedEps: 10 })).toBe(false)
  })

  it('已播未知时按播完处理，否则标「看完」补不上进度', () => {
    expect(fullyAired({ totalEps: 12, airedEps: null })).toBe(true)
  })

  it('总集数未知：永远不算播完', () => {
    expect(fullyAired({ totalEps: null, airedEps: 202 })).toBe(false)
  })
})

describe('单季百分比（percentOf）', () => {
  it('正常算：6/12', () => {
    expect(percentOf({ totalEps: 12, airedEps: 12 }, 'tv', 6)).toBe(50)
  })

  it('连载番分母退到已播集数', () => {
    expect(percentOf({ totalEps: null, airedEps: 20 }, 'tv', 5)).toBe(25)
  })

  it('预期 78、已更新 50：百分比也按 50 算', () => {
    expect(percentOf({ totalEps: 78, airedEps: 50 }, 'tv', 12)).toBe(24)
  })

  it('剧场版按看没看算，集数未知也说得清', () => {
    expect(percentOf({ totalEps: null, airedEps: null }, 'movie', 0)).toBe(0)
    expect(percentOf({ totalEps: null, airedEps: null }, 'movie', 1)).toBe(100)
  })

  it('看完超过分母也封顶 100', () => {
    expect(percentOf({ totalEps: 12, airedEps: 12 }, 'tv', 30)).toBe(100)
  })

  it('两样都没有才是 null', () => {
    expect(percentOf({ totalEps: null, airedEps: null }, 'tv', 3)).toBeNull()
  })
})

describe('作品级百分比（workPercent）', () => {
  it('多季按整体算', () => {
    const w = workProgress([
      { totalEps: 12, airedEps: 12, watchedEps: 12 },
      { totalEps: 12, airedEps: 12, watchedEps: 6 },
    ])
    expect(workPercent(w, 'tv')).toBe(75)
  })

  it('剧场版没填集数也算得出', () => {
    const w = workProgress([{ totalEps: null, airedEps: null, watchedEps: 1 }])
    expect(workPercent(w, 'movie')).toBe(100)
  })
})

describe('落后更新（behindEps）', () => {
  it('连载中按已播算：播到 36 看了 5，落后 31', () => {
    expect(behindEps({ totalEps: 50, airedEps: 36, watchedEps: 5 })).toBe(31)
  })

  it('完结番不说「落后」——那是「还剩几集没看」，两回事', () => {
    expect(behindEps({ totalEps: 50, airedEps: 50, watchedEps: 5 })).toBe(0)
  })

  it('连载番 total 写着 24、实际才播到 10：落后按 10 算，不用 24', () => {
    expect(behindEps({ totalEps: 24, airedEps: 10, watchedEps: 4 })).toBe(6)
  })

  it('追平了就是 0，不会算出负数', () => {
    expect(behindEps({ totalEps: 50, airedEps: 36, watchedEps: 36 })).toBe(0)
    expect(behindEps({ totalEps: 50, airedEps: 36, watchedEps: 40 })).toBe(0)
  })

  it('两样都不知道就没有「落后」可言', () => {
    expect(behindEps({ totalEps: null, airedEps: null, watchedEps: 3 })).toBe(0)
  })
})

it('没有分集数据的旧记录也能展示看完，电影始终折算为 1/1', () => {
  const legacy = { status: 'done' as const, totalEps: null, airedEps: null, watchedEps: 0 }
  expect(percentOf(legacy, 'tv', 0)).toBe(100)
  expect(progressDone(legacy, 'tv', 0)).toBe(true)
  expect(workProgress([legacy])).toMatchObject({ watched: 0, denom: null, percent: 100 })
  expect(progressBitsForSeason({ ...legacy, kind: 'extra', label: '剧场版' }, 'tv')).toMatchObject({
    totalEps: 1, airedEps: 1, watchedEps: 1,
  })
})

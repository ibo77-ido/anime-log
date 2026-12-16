import { describe, expect, it } from 'vitest'
import { diagnose } from '@/lib/doctor'
import type { Season, Work } from '@/types'

let seq = 0
function work(title: string, over: Partial<Work> = {}): Work {
  seq += 1
  return {
    id: `w${seq}`, title, titleOriginal: null, aliases: [], type: 'tv',
    coverUrl: 'x.jpg', coverSeed: title, biliSeasonId: null, bgmId: null,
    pinned: false, deletedAt: null, yearSeason: null, createdAt: seq, updatedAt: seq, ...over,
  }
}

function season(workId: string, over: Partial<Season> = {}): Season {
  seq += 1
  return {
    id: `s${seq}`, workId, label: '第 1 季', order: 1,
    totalEps: 12, airedEps: 12, watchedEps: 0, status: 'watching',
    prevStatus: null, startedAt: null, finishedAt: null, lastWatchedAt: null,
    updatedAt: seq, ...over,
  }
}

const kinds = (r: ReturnType<typeof diagnose>) => r.issues.map((i) => i.kind)

describe('数据体检', () => {
  it('干净的数据什么都扫不出来', () => {
    const w = work('干净番')
    expect(diagnose([w], [season(w.id, { watchedEps: 12, status: 'done' })]).issues).toEqual([])
  })

  it('进度超过总集数', () => {
    const w = work('异常番')
    const r = diagnose([w], [season(w.id, { watchedEps: 20 })])
    expect(kinds(r)).toContain('over')
    expect(r.issues[0].fixable).toBe(true)
  })

  it('标了看完但低于已播上限，列为待补；无集数的电影按一部', () => {
    const a = work('完结番')
    const b = work('连载番')
    const c = work('剧场版', { type: 'movie' })
    const d = work('未知番')
    const r = diagnose(
      [a, b, c, d],
      [
        season(a.id, { watchedEps: 5, status: 'done' }),
        season(b.id, { watchedEps: 5, status: 'done', totalEps: 24, airedEps: 12 }),
        season(c.id, { status: 'done', totalEps: null, airedEps: null }),
        season(d.id, { status: 'done', totalEps: null, airedEps: null }),
      ]
    )
    const doneShort = r.issues.find((i) => i.kind === 'doneShort')
    expect(doneShort?.sample).toEqual(['完结番', '连载番', '剧场版'])
  })

  it('同系列散成多个作品', () => {
    const r = diagnose(
      [work('鬼灭之刃'), work('鬼灭之刃 柱训练篇')],
      []
    )
    expect(kinds(r)).toContain('dupSeries')
    expect(r.issues.find((i) => i.kind === 'dupSeries')?.workIds).toHaveLength(2)
  })

  it('总集数未知和没封面不提供一键修', () => {
    const w = work('没集数', { coverUrl: null })
    const r = diagnose([w], [season(w.id, { totalEps: null })])
    const noTotal = r.issues.find((i) => i.kind === 'noTotal')
    const noCover = r.issues.find((i) => i.kind === 'noCover')
    expect(noTotal?.fixable).toBe(false)
    expect(noCover?.fixable).toBe(false)
  })

  it('回收站里的作品不参与体检', () => {
    const w = work('已删的番', { deletedAt: Date.now() })
    expect(diagnose([w], [season(w.id, { watchedEps: 999 })]).issues).toEqual([])
  })

  it('分集号不从 1 开始的旧数据能被扫出来，且可修', () => {
    const w = work('沧元图 第二季')
    const s = season(w.id, {
      episodes: [
        { no: 31, title: '是挺二的！' },
        { no: 32, title: '我们总是不说话' },
      ],
    })
    const r = diagnose([w], [s])
    const bad = r.issues.find((i) => i.kind === 'badEpNo')
    expect(bad).toBeDefined()
    expect(bad?.fixable).toBe(true)
    expect(bad?.seasonIds).toEqual([s.id])
  })

  it('分集号正常（从 1 开始）不报', () => {
    const w = work('正常番')
    const s = season(w.id, {
      episodes: [
        { no: 1, title: '第一集' },
        { no: 2, title: '第二集' },
      ],
    })
    expect(kinds(diagnose([w], [s]))).not.toContain('badEpNo')
  })

  it('外站条目缺总集数能被扫出来，修法是换源重收', () => {
    const w = work('沧元图 动画版')
    const s = season(w.id, { source: 'iqiyi', totalEps: null, airedEps: 60 })
    const r = diagnose([w], [s])
    const weak = r.issues.find((i) => i.kind === 'weakSource')
    expect(weak).toBeDefined()
    expect(weak?.fixable).toBe(true)
    expect(weak?.sample).toEqual(['沧元图 动画版'])
  })

  it('直连源条目缺总集数不算「外站条目」', () => {
    const w = work('连载中的 B 站番')
    const s = season(w.id, { source: 'bili', totalEps: null, airedEps: 5 })
    expect(kinds(diagnose([w], [s]))).not.toContain('weakSource')
  })
})

describe('同一季被收了两遍', () => {
  it('同一部作品里两个季指向同一个数据源条目 → 扫得出来，可修', () => {
    const w = work('沧元图')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, source: 'bgm', sourceId: 403607 }),
        season(w.id, { label: '第二季', order: 2, source: 'bgm', sourceId: 458935 }),
        season(w.id, { label: '第 4 季', order: 4, source: 'bgm', sourceId: 403607 }),
        season(w.id, { label: '第 10 季', order: 10, source: 'bgm', sourceId: 458935 }),
      ]
    )
    const issue = r.issues.find((i) => i.kind === 'dupSeason')
    expect(issue).toBeTruthy()
    expect(issue!.fixable).toBe(true)
    expect(issue!.seasonIds).toHaveLength(4)
    expect(issue!.workIds).toEqual([w.id])
  })

  it('不同 id 的两季是正常的多季，不算重复', () => {
    const w = work('沧元图')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, source: 'bgm', sourceId: 403607 }),
        season(w.id, { label: '第二季', order: 2, source: 'bgm', sourceId: 458935 }),
        season(w.id, { label: '第三季', order: 3, source: 'bgm', sourceId: 575244 }),
      ]
    )
    expect(kinds(r)).not.toContain('dupSeason')
  })

  /*
   * 「第 1 季」是序号，不是名字，所以它不算身份证据。
   *
   * 原来这里拿季名当身份，两个都叫「第 1 季」的老条目会被判成「同一季收了两遍」
   * 直接并掉。但它们完全可能是第 1 季和第 2 季——只是当年按序号改名的旧 bug
   * 把两个都写成了「第 1 季」。并掉就是拿用户的进度赌博。
   * 现在的做法：不并（dupSeason 不报），但作为「同名」报出来让人自己看。
   */
  it('没有 id 的老条目都叫「第 1 季」：不当重复去并，只报同名', () => {
    const w = work('手加番')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, sourceId: null }),
        season(w.id, { label: '第 1 季', order: 2, sourceId: null }),
      ]
    )
    expect(kinds(r)).not.toContain('dupSeason')
    expect(kinds(r)).toContain('dupLabel')
  })

  it('没有 id 但有名字的老条目，名字相同就是同一季', () => {
    const w = work('手加番')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '柱训练篇', order: 1, sourceId: null }),
        season(w.id, { label: '柱训练篇', order: 2, sourceId: null }),
      ]
    )
    expect(kinds(r)).toContain('dupSeason')
  })
})

describe('季号与同名季', () => {
  it('季号 1、3、5（合并/拆番外留下的空洞）→ 扫得出来、可修', () => {
    const w = work('沧元图')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, sourceId: 403607 }),
        season(w.id, { label: '第三季', order: 3, sourceId: 575244 }),
        season(w.id, { label: '第 5 季', order: 5, sourceId: 999 }),
      ]
    )
    const issue = r.issues.find((i) => i.kind === 'seasonOrder')
    expect(issue).toBeTruthy()
    expect(issue!.fixable).toBe(true)
    expect(issue!.workIds).toEqual([w.id])
  })

  it('季号连续时不算问题', () => {
    const w = work('沧元图')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, sourceId: 403607 }),
        season(w.id, { label: '第二季', order: 2, sourceId: 458935 }),
      ]
    )
    expect(kinds(r)).not.toContain('seasonOrder')
  })

  it('两季同名但身份不同：只报出来，不自动改（硬改名就是编序号）', () => {
    const w = work('沧元图')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '番外篇', order: 1, sourceId: 100 }),
        season(w.id, { label: '番外篇', order: 2, sourceId: 200 }),
      ]
    )
    const issue = r.issues.find((i) => i.kind === 'dupLabel')
    expect(issue).toBeTruthy()
    expect(issue!.fixable).toBe(false)
  })

  /*
   * 「重新检索不到《葬送的芙莉莲 第二季》」那一类：
   * 同一部作品里，有的季认得出数据源条目、有的季一条 id 都没有。
   * 没 id 的那季，分集就没有出处（常常是别季的），必须报出来、而且能一键认领回去。
   */
  it('同作品里有的季对不上数据源：报出来，可一键修', () => {
    const w = work('葬送的芙莉莲')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, source: 'bili', sourceId: 46089 }),
        season(w.id, { label: '第 2 季', order: 2, source: 'bili', sourceId: null }),
      ]
    )
    const issue = r.issues.find((i) => i.kind === 'noSeasonId')
    expect(issue).toBeTruthy()
    expect(issue!.label).toContain('1 条')
    expect(issue!.fixable).toBe(true)
    expect(issue!.sample[0]).toContain('葬送的芙莉莲')
    expect(issue!.seasonIds).toHaveLength(1)
  })

  it('纯手动加的作品（每一季都没有 id）不报：那种本来就没有数据源', () => {
    const w = work('自己记的番')
    const r = diagnose(
      [w],
      [
        season(w.id, { label: '第 1 季', order: 1, sourceId: null }),
        season(w.id, { label: '第 2 季', order: 2, sourceId: null }),
      ]
    )
    expect(kinds(r)).not.toContain('noSeasonId')
  })
})

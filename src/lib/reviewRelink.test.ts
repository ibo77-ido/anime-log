import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWork, db } from '@/db'
import { planRelinkWork, runPlan, type ReviewPlan } from '@/lib/reviewPlan'
import type { BiliItem, Work } from '@/types'

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  await db.seasonTrash.clear()
})

const item = (id: number, title: string, totalEps: number | null = 10): BiliItem => ({
  seasonId: id,
  source: 'bili',
  title,
  cover: null,
  indexShow: totalEps ? `全${totalEps}话` : '',
  totalEps,
  airedEps: totalEps,
  type: 'tv',
  styles: '',
  yearSeason: null,
})

/** 库里：第一季有 id，第二季没 id（对不上数据源） */
async function twoSeasons() {
  const { work, season } = await createWork({ title: '葬送的芙莉莲', totalEps: 28, status: 'watching' })
  await db.seasons.update(season.id, { sourceId: 515759, source: 'bili' })
  const orphan = {
    id: 's_orphan',
    workId: work.id,
    label: '第 2 季',
    order: 2,
    totalEps: 10,
    airedEps: 10,
    watchedEps: 4,
    status: 'watching' as const,
    prevStatus: null,
    startedAt: null,
    finishedAt: null,
    lastWatchedAt: null,
    updatedAt: Date.now(),
  }
  await db.seasons.add(orphan)
  return { work: work as Work, first: { ...season, sourceId: 515759 }, orphan }
}

const wrap = (actions: ReturnType<typeof planRelinkWork>): ReviewPlan => ({
  title: '核对',
  hint: '',
  confirmLabel: '确认',
  actions,
})

describe('对不上数据源的季度：先确认再认领', () => {
  it('清单按「有 id / 没 id」分两段，没 id 的给候选下拉', async () => {
    const { work, first, orphan } = await twoSeasons()
    const actions = planRelinkWork(work, {
      error: null,
      seasons: [
        { seasonId: first.id, label: '第 1 季', haveId: true, candidates: [] },
        {
          seasonId: orphan.id,
          label: '第 2 季',
          haveId: false,
          candidates: [
            { value: 'bili:900', title: '葬送的芙莉莲 第二季', source: 'bili', totalEps: 10, item: item(900, '葬送的芙莉莲 第二季') },
            { value: 'bgm:516413', title: '葬送的芙莉莲 第二季（BGM）', source: 'bgm', totalEps: 10, item: { ...item(516413, '葬送的芙莉莲 第二季'), source: 'bgm' } },
          ],
        },
      ],
    })

    expect(actions).toHaveLength(2)
    const claim = actions.find((a) => a.section.id === 'claim')!
    const row = claim.section.items[0]
    expect(row.id).toBe(orphan.id)
    expect(row.options?.map((o) => o.value)).toEqual(['bili:900', 'bgm:516413'])
    // 默认选第一条，并且默认勾上（用户只要「不改」才动手）
    expect(row.defaultOption).toBe('bili:900')
    expect(row.checked).toBe(true)
    expect(row.label).toContain('葬送的芙莉莲')
  })

  it('选了哪条就认哪条：sourceId / 集数 / 季名都按那条写', async () => {
    const { work, orphan } = await twoSeasons()
    const actions = planRelinkWork(work, {
      error: null,
      seasons: [
        {
          seasonId: orphan.id,
          label: '第 2 季',
          haveId: false,
          candidates: [
            { value: 'bili:900', title: '葬送的芙莉莲 第二季', source: 'bili', totalEps: 10, item: item(900, '葬送的芙莉莲 第二季') },
            { value: 'bili:901', title: '葬送的芙莉莲 中配版', source: 'bili', totalEps: 28, item: item(901, '葬送的芙莉莲 中配版', 28) },
          ],
        },
      ],
    })

    // 用户在下拉里改选了第二条（中配版）
    await runPlan(wrap(actions), { claim: [orphan.id] }, { [orphan.id]: 'bili:901' })

    const s = await db.seasons.get(orphan.id)
    expect(s?.sourceId).toBe(901)
    expect(s?.totalEps).toBe(28)
    // 季名存的是「去掉作品名之后的那一截」，显示时由 displayLabel 拼回来
    expect(s?.label).toBe('中配版')
  })

  it('取消勾选的那一季一点都不动', async () => {
    const { work, orphan } = await twoSeasons()
    const before = await db.seasons.get(orphan.id)
    const actions = planRelinkWork(work, {
      error: null,
      seasons: [
        {
          seasonId: orphan.id,
          label: '第 2 季',
          haveId: false,
          candidates: [
            { value: 'bili:900', title: '葬送的芙莉莲 第二季', source: 'bili', totalEps: 10, item: item(900, '葬送的芙莉莲 第二季') },
          ],
        },
      ],
    })

    await runPlan(wrap(actions), { claim: [] })
    const after = await db.seasons.get(orphan.id)
    expect(after).toEqual(before)
  })

  it('数据源上没有对得上的条目：不给勾、写清楚原因', async () => {
    const { work, orphan } = await twoSeasons()
    const actions = planRelinkWork(work, {
      error: null,
      seasons: [{ seasonId: orphan.id, label: '第 2 季', haveId: false, candidates: [] }],
    })
    const row = actions[0].section.items[0]
    expect(row.checked).toBe(false)
    expect(row.disabled).toBe(true)
    expect(row.meta).toContain('没有对得上')
  })
})

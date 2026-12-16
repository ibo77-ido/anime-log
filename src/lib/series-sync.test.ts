import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { buildSnapshot, mergeSnapshot, parseSnapshot } from '@/lib/backup'
import { changeSourceLink } from '@/lib/libraryIdentity'
import { mergeCrossWork, planCrossWork } from '@/lib/seasonAudit'
import { claimSeason } from '@/lib/series'
import { primarySourceKey } from '@/lib/source'
import type { BiliItem, ProgressLog } from '@/types'

const clear = () => Promise.all(db.tables.map(table => table.clear()))
beforeEach(clear)
afterEach(() => vi.restoreAllMocks())

const episodes = ['焕离神火', '嗔兽孔雀', '幻指结界', '犀川幻紫', '山雨欲来'].map((title, i) => ({ no: i + 1, title }))
const bgm: BiliItem = {
  source: 'bgm', seasonId: 2, title: '雾山五行', type: 'tv', totalEps: 3, airedEps: 3,
  cover: 'cover.png', yearSeason: null, indexShow: '', styles: '', episodes: episodes.slice(0, 3),
}

it('P0-2：手动季认领整季关联后，备份可解析且只更新被提升的键', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10)
  const { season } = await createWork({ title: bgm.title, totalEps: 3 })
  await changeSourceLink({ ...bgm, source: 'bili', seasonId: 3 }, season.id)
  clock.mockReturnValue(30)
  await changeSourceLink(bgm, season.id)
  await db.seasons.update(season.id, { watchedEps: 1, status: 'watching', progressAt: 15,
    resume: { episode: 2, seconds: 40 }, resumeAt: 25 })
  const before = await buildSnapshot()
  expect(primarySourceKey(before.seasons[0])).toBeNull()
  expect(before.seasons[0].sourceLinks?.map(link => link.key)).toEqual(['bili:3', 'bgm:2'])

  clock.mockReturnValue(20)
  expect(await claimSeason(season.id, bgm)).toMatchObject({ ok: true })
  const after = parseSnapshot(await buildSnapshot())
  const saved = after.seasons[0]
  expect(primarySourceKey(saved)).toBe('bgm:2')
  expect(saved).toMatchObject({ watchedEps: 1, progressAt: 15, resume: { episode: 2, seconds: 40 }, resumeAt: 25,
    sourceLinks: [{ key: 'bili:3', title: bgm.title }], sourceLinkAt: { 'bgm:2': 31, 'bili:3': 11 } })
  expect(saved.updatedAt).toBeGreaterThan(before.seasons[0].updatedAt)
  // 已切换的主来源不能被较旧的认领前快照恢复成备用。
  await mergeSnapshot(before)
  expect(await db.seasons.get(season.id)).toEqual(saved)
})

it('P0-2：手动合集的分篇关联不能升为主来源', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(10)
  const { season } = await createWork({ title: bgm.title, totalEps: episodes.length, episodes })
  await db.seasons.update(season.id, { sourceLinks: [{ key: 'bgm:2', title: bgm.title, start: 1, end: 3 }],
    sourceLinkAt: { 'bgm:2': 11 } })
  const before = await buildSnapshot()
  expect(await claimSeason(season.id, bgm)).toMatchObject({ ok: false })
  expect(await buildSnapshot()).toEqual(before)
})

it.each([
  { mode: '全量', since: 0, now: 100, loseProgressAt: 30, logUpdatedAt: undefined, resumeAt: 35, resumeEpisode: 3 },
  { mode: '增量', since: 50, now: 100, loseProgressAt: 30, logUpdatedAt: 40, resumeAt: 35, resumeEpisode: 3 },
  { mode: '时钟回拨后的增量', since: 120, now: 100, loseProgressAt: 110, logUpdatedAt: 120, resumeAt: 115, resumeEpisode: 2 },
])('P0-3：跨作品合并后的$mode：保留进度和改挂日志', async ({ since, now, loseProgressAt, logUpdatedAt, resumeAt, resumeEpisode }) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1)
  const { season: keep } = await createWork({ title: '雾山五行', source: 'bgm', sourceId: 2, totalEps: 3 })
  const { season: lose } = await createWork({ title: '第 1 季', source: 'bgm', sourceId: 2, totalEps: 3 })
  await db.seasons.update(keep.id, { watchedEps: 1, status: 'watching', updatedAt: 10, progressAt: 10 })
  const resume = { episode: resumeEpisode, seconds: 40 }
  await db.seasons.update(lose.id, { watchedEps: 2, status: 'watching', updatedAt: 30, progressAt: loseProgressAt, resume, resumeAt })
  const log: ProgressLog = { id: 'history', seasonId: lose.id, fromEp: 0, toEp: 2, source: 'tap',
    at: 30, watchedAt: 20, datePrecision: 'day', ...(logUpdatedAt === undefined ? {} : { updatedAt: logUpdatedAt }) }
  await db.logs.add(log)
  const before = await buildSnapshot()
  const groups = planCrossWork(before.works, before.seasons)
  expect(groups[0]).toMatchObject({ keepWorkId: keep.workId, seasonIds: [keep.id, lose.id] })
  clock.mockReturnValue(now)
  expect(await mergeCrossWork(groups)).toEqual({ merged: 1, removed: 1 })
  const outgoing = await buildSnapshot(since)

  // 用合并前的快照恢复另一端，确保走的是已有记录的同步合并，而不是空库导入。
  await clear()
  await mergeSnapshot(before)
  expect((await mergeSnapshot(outgoing)).conflicts).toBe(0)
  expect.soft(await db.seasons.get(keep.id)).toMatchObject({ watchedEps: 2, status: 'watching' })
  expect.soft((await db.seasons.get(keep.id))?.progressAt).toBeGreaterThan(loseProgressAt)
  expect.soft(await db.seasons.get(lose.id)).toBeUndefined()
  expect.soft(await db.logs.get(log.id)).toMatchObject({ ...log, seasonId: keep.id, updatedAt: expect.any(Number) })
  expect.soft((await db.logs.get(log.id))?.updatedAt).toBeGreaterThan(Math.max(since, logUpdatedAt ?? log.at))
  const saved = await db.seasons.get(keep.id)
  if (resumeEpisode > 2) {
    expect(saved).toMatchObject({ resume, resumeAt })
  } else {
    expect.soft(saved?.resume).toBeNull()
    expect.soft(saved?.resumeAt).toBeGreaterThan(resumeAt)
  }
})

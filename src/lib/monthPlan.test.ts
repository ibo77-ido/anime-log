import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AnimeDB, createWork, db } from '@/db'
import { prepareMonthPlanConfirmation } from '@/lib/assistantMonthPlan'
import { addToMonthPlan, currentPlanMonth, migrateMonthPlans, monthPlanTarget, readMonthPlan, removeFromMonthPlan } from '@/lib/monthPlan'

const december = '2026-12'
const instant = new Date('2026-12-15T14:00:00+08:00')
const legacy = (values: Record<string, string>) => ({ length: Object.keys(values).length,
  key: (index: number) => Object.keys(values)[index] ?? null, getItem: (key: string) => values[key] ?? null })

beforeEach(async () => {
  vi.setSystemTime(instant)
  await Promise.all([db.works.clear(), db.seasons.clear(), db.monthPlans.clear(), db.assistantReceipts.clear(), db.localMigrations.clear()])
})
afterEach(() => vi.useRealTimers())

it('旧计划跨月份保留，重复迁移不恢复用户已移出的季度', async () => {
  const oldKeys = { 'anime-log-watch-plan-2026-12': '["season:sA","season:sA","bgm:1",0,null]',
    'anime-log-watch-plan-2026-11': '["season:sB"]', 'anime-log-watch-plan-2026-10': '坏数据',
    'unrelated': '["season:sC"]' }
  const storage = legacy(oldKeys)
  await Promise.all([migrateMonthPlans(storage), migrateMonthPlans(storage)])
  expect(await readMonthPlan(december)).toEqual([{ month: december, seasonId: 'sA' }])
  expect(await readMonthPlan('2026-11')).toEqual([{ month: '2026-11', seasonId: 'sB' }])
  await removeFromMonthPlan(december, 'sA')
  await migrateMonthPlans(storage)
  expect(await readMonthPlan(december)).toEqual([])
  expect(storage.getItem('anime-log-watch-plan-2026-12')).toBe(oldKeys['anime-log-watch-plan-2026-12'])
})

it('旧存储读取失败时保留重试机会', async () => {
  await expect(migrateMonthPlans({ ...legacy({ 'anime-log-watch-plan-2026-12': '[]' }), getItem() { throw new Error('暂不可读') } })).rejects.toThrow('暂不可读')
  expect(await db.localMigrations.count()).toBe(0)
  await migrateMonthPlans(legacy({ 'anime-log-watch-plan-2026-12': '["season:sA"]' }))
  expect(await db.monthPlans.count()).toBe(1)
})

it('周历与助手并发新增不同季度时保留两项，回执可安全重试', async () => {
  const a = { ...await createWork({ title: '测试甲' }), multi: false }
  const b = { ...await createWork({ title: '测试乙' }), multi: false }
  const confirmation = prepareMonthPlanConfirmation(december, [a, a])
  const [first, , retry] = await Promise.all([confirmation.commit(), addToMonthPlan(december, [monthPlanTarget(b)]), confirmation.commit()])
  expect(first).toEqual(retry)
  expect(first.result.message).toContain('已加入 1 季')
  expect((await readMonthPlan(december)).map(entry => entry.seasonId).sort()).toEqual([a.season.id, b.season.id].sort())
  expect(await db.assistantReceipts.count()).toBe(1)
})

it('跨月边界拒绝旧预览，批量选择中有失效项时全部不写入', async () => {
  const a = { ...await createWork({ title: '测试甲' }), multi: false }
  const b = { ...await createWork({ title: '测试乙' }), multi: false }
  await db.seasons.update(b.season.id, { status: 'done' })
  await expect(prepareMonthPlanConfirmation(december, [a, b]).commit()).rejects.toThrow('已看完或弃番')
  vi.setSystemTime(new Date('2026-12-31T23:59:59+08:00'))
  const confirmation = prepareMonthPlanConfirmation(december, [a])
  vi.setSystemTime(new Date('2027-01-01T00:00:00+08:00'))
  expect(currentPlanMonth()).toBe('2027-01')
  await expect(confirmation.commit()).rejects.toThrow('月份已切换')
  expect(await db.monthPlans.count()).toBe(0)
  expect(await db.assistantReceipts.count()).toBe(0)
})

it('写回执遇到配额错误时，先前写入的计划同事务回滚', async () => {
  const row = { ...await createWork({ title: '存储失败验收' }), multi: false }
  const confirmation = prepareMonthPlanConfirmation(december, [row])
  const failure = vi.spyOn(db.assistantReceipts, 'add').mockRejectedValueOnce(new DOMException('配额用尽', 'QuotaExceededError'))
  try { await expect(confirmation.commit()).rejects.toMatchObject({ name: 'QuotaExceededError' }) }
  finally { failure.mockRestore() }
  expect(await db.monthPlans.count()).toBe(0)
  expect(await db.assistantReceipts.count()).toBe(0)
  expect((await confirmation.commit()).result.message).toContain('已加入 1 季')
})

it('v5 旧标签页占用时等待关闭，升级保留番库和助手回执', async () => {
  const name = 'anime-log-month-plan-upgrade-test'
  const old = new Dexie(name)
  old.version(5).stores({ works: 'id, title, pinned, deletedAt, createdAt, updatedAt', seasons: 'id, workId, status, lastWatchedAt, order',
    logs: 'id, seasonId, at', graves: 'id, at', seasonTrash: 'id, workId, deletedAt', importDraft: 'key', assistantReceipts: 'id, savedAt, pendingAt' })
  await old.open()
  await old.table('works').add({ id: 'old-work', title: '旧库' })
  await old.table('assistantReceipts').add({ id: 'old-receipt', result: { message: '旧回执' } })
  const upgraded = new AnimeDB(name)
  old.on('versionchange', () => false)
  let blocked = false
  upgraded.on('blocked', () => { blocked = true; old.close() })
  try {
    await upgraded.open()
    expect(blocked).toBe(true)
    expect(await upgraded.works.get('old-work')).toMatchObject({ title: '旧库' })
    expect(await upgraded.assistantReceipts.get('old-receipt')).toMatchObject({ result: { message: '旧回执' } })
    expect(await upgraded.monthPlans.count()).toBe(0)
  } finally { old.close(); await upgraded.delete() }
})

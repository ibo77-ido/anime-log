import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWork, db } from '@/db'
import { commitTask, editTask, planCollectedMonth, planMonthTask, planRecordTask, readTask, recordHandoff } from '@/lib/assistantTaskPlanner'
import { parseRecordRequest } from '@/lib/assistantTaskPlannerParse'
import { undoLabel, undoTaskReceipt } from '@/lib/assistantTaskPlannerUndo'
import { latestAssistantReceipt, readAssistantHistory, receiptRetention } from '@/lib/assistantReceipt'
import { addToMonthPlan, currentPlanMonth, monthPlanTarget, readMonthPlan, removeFromMonthPlan } from '@/lib/monthPlan'
import { applyProgress, completeProgress, setLogWatchDate, startNextSeason, undoLog } from '@/lib/progress'
import { setManualContinuation } from '@/lib/seasonContinuation'
import { executeProgressPlan, makeProgressPlan } from '@/lib/assistant'
import { prepareWorkEdit } from '@/lib/assistantWork'
import { saveAssistantCollection } from '@/lib/assistantImport'
import { prepareWatchDate } from '@/lib/assistantTargetEdits'
import { dateKeyOf, relativeDate, watchDateOf } from '@/lib/watchdate'
import type { SeasonRow } from '@/types'

beforeEach(async () => {
  vi.setSystemTime(new Date(2026, 11, 23, 13))
  await Promise.all([db.works.clear(), db.seasons.clear(), db.logs.clear(), db.monthPlans.clear(), db.assistantReceipts.clear(), db.graves.clear()])
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function enableManualContinuation() {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value) })
  expect(setManualContinuation(true)).toBe(true)
}

async function row(title: string, totalEps: number | null = 12): Promise<SeasonRow> {
  return { ...await createWork({ title, totalEps }), multi: false }
}
async function task(id: string | null) {
  if (!id) throw new Error('未匹配')
  const saved = await readTask(id)
  if (!saved) throw new Error('未持久化')
  return saved
}
async function withNext() {
  const first = await row('甲', 2)
  const second = { ...first.season, label: '第 2 季', order: 2, id: 's_following' }
  await db.seasons.add(second)
  return { first, second }
}

it('计划去重、区分已有和未选；跨窗口确认和响应丢失只提交一次，只撤实际新增', async () => {
  const [a, b, c] = await Promise.all([row('甲'), row('乙'), row('丙')])
  const month = currentPlanMonth()
  await addToMonthPlan(month, [monthPlanTarget(a)])
  const preview = await task(await planMonthTask([a, b, b, c]))
  expect(preview.lines.map(line => line.selected)).toEqual([false, true, true])
  expect(await latestAssistantReceipt()).toBeUndefined()
  const chosen = await editTask(preview, { action: 'select', index: 2, selected: false })
  await expect(commitTask(preview)).rejects.toThrow('其他窗口')
  const [one, two] = await Promise.all([commitTask(chosen), commitTask(chosen)])
  expect(one).toEqual(two)
  expect(one.result.monthPlan?.added.map(t => t.seasonId)).toEqual([b.season.id])
  expect(one.result.monthPlan?.existing.map(t => t.seasonId)).toEqual([a.season.id])
  expect(one.result.skipped?.[0]).toContain('丙')
  db.close(); await db.open()
  expect(await commitTask(chosen)).toEqual(one)
  expect((await task(preview.id)).lines[2].skipped).toBe(true)
  await undoTaskReceipt(one.id)
  await undoTaskReceipt(one.id)
  expect((await readMonthPlan(month)).map(e => e.seasonId)).toEqual([a.season.id])
  expect((await commitTask(chosen)).undoneAt).toBeTruthy()
})

it('移出再加入会失去原归属；拒绝整批撤销，不移走其他季度', async () => {
  const a = await row('甲'), b = await row('乙')
  const receipt = await commitTask(await task(await planMonthTask([a, b])))
  const month = currentPlanMonth()
  await removeFromMonthPlan(month, b.season.id)
  await addToMonthPlan(month, [monthPlanTarget(b)])
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow('计划已变化')
  expect(await readMonthPlan(month)).toHaveLength(2)
})

it('仅明确记录进入任务；不拦截单条普通指令、否定、问题、其他编辑或转述', async () => {
  const rows = [await row('甲'), await row('乙')]
  for (const text of ['甲加两集', '甲看完', '昨天甲看了几集？', '不要甲两集，乙三集', '甲两集，乙看完了吗', '截图说昨天甲两集，乙三集',
    '朋友昨天甲两集，乙三集', '如果甲两集，乙三集', '昨天甲两集，乙想看', '把甲加进月计划', '甲的日期改到昨天', '甲两集，打开乙', '上周六看完了这三部']) {
    expect(await planRecordTask(text, rows), text).toBeNull()
  }
  expect(await db.assistantReceipts.count()).toBe(0)
})

it('一句话区分增量、未知总集数的看完与绝对进度；使用本地日历，回读、回滚续看与日志', async () => {
  const rows = [await row('甲'), await row('乙', null), await row('丙')]
  await db.seasons.update(rows[0].season.id, { resume: { episode: 2, seconds: 42 } })
  const preview = await task(await planRecordTask('昨天甲两集，乙看完，丙到第 12 集', rows))
  expect(preview.lines.map(l => l.intent?.mode)).toEqual(['delta', 'finish', 'absolute'])
  expect(preview.lines[1].detail).toContain('只改状态')
  expect(await db.logs.count()).toBe(0)
  const [saved, retry] = await Promise.all([commitTask(preview), commitTask(preview)])
  expect(retry).toEqual(saved)
  const actual = await db.seasons.bulkGet(rows.map(r => r.season.id))
  expect(actual.map(s => [s?.watchedEps, s?.status])).toEqual([[2, 'watching'], [0, 'done'], [12, 'done']])
  expect(actual[0]!.resume).toBeNull()
  expect(actual[1]!.finishedAt).toBe(new Date(2026, 11, 22, 12).getTime())
  expect((await db.logs.toArray()).map(log => dateKeyOf(watchDateOf(log)))).toEqual(['2026-12-22', '2026-12-22'])
  await undoTaskReceipt(saved.id)
  expect(await db.logs.count()).toBe(0)
  expect(await db.graves.count()).toBe(2)
  expect(await db.seasons.get(rows[0].season.id)).toMatchObject({ status: 'wish', startedAt: null, resume: { episode: 2, seconds: 42 } })
  expect(await db.seasons.get(rows[1].season.id)).toMatchObject({ status: 'wish', finishedAt: null })
})

it('声明数量的补记须整批匹配；无日期的单条补记和增量不代填日期', async () => {
  const rows = [await row('甲'), await row('乙', null)]
  expect(await planRecordTask('补记三季：甲到第2集，乙看完', rows)).toBeNull()
  for (const text of ['补记甲到第2集', '补录2部：甲两集，乙看完']) {
    const preview = await task(await planRecordTask(text, rows))
    expect(preview.lines[0].blocked).toContain('日期')
    expect(preview.lines[0].selected).toBe(false)
  }
  const preview = await task(await planRecordTask('补记2季：甲到第2集，乙看完', rows))
  expect(preview.lines.map(line => line.intent?.date)).toEqual(['2026-12-23', '2026-12-23'])
  expect(await db.logs.count()).toBe(0)
})

it('上周六按日历计算；已存在同日记录不默认追加；已达进度指向更正', async () => {
  const rows = [await row('甲'), await row('乙'), await row('丙')]
  const group = await task(await planRecordTask('上周六看完了这三部', rows))
  expect(group.lines.map(l => l.intent?.date)).toEqual(Array(3).fill('2026-12-19'))
  await applyProgress({ seasonId: rows[0].season.id, delta: 2, source: 'input', watchedAt: new Date(2026, 11, 22, 12).getTime() })
  const preview = await task(await planRecordTask('补记昨天甲看了两集', rows))
  expect(preview.lines[0].preview?.existing[0]).toContain('0 → 2')
  expect(preview.lines[0].selected).toBe(false)
  const existing = await task(await planRecordTask('昨天甲到第2集', rows))
  expect(existing.lines[0].blocked).toContain('更正')
  expect(parseRecordRequest('昨天甲两集，乙三集', rows, new Date(2027, 0, 1))?.[0].intent?.date).toBe('2026-12-31')
})

it('歧义独立选择，单行提交可取消剩余；关闭重开不重放，恢复保留真实 ID', async () => {
  const rows = [await row('甲'), await row('甲'), await row('乙')]
  const preview = await task(await planRecordTask('昨天甲看了两集，乙看了三集', rows))
  expect(preview.lines[0].ref).toBeUndefined()
  const chosen = await editTask(preview, { action: 'choose', index: 0, seasonId: rows[1].season.id })
  await commitTask(chosen, 0)
  const cancelled = await editTask(await task(chosen.id), { action: 'cancel' })
  db.close(); await db.open()
  await expect(commitTask(cancelled)).rejects.toThrow('暂停')
  expect(await db.logs.count()).toBe(1)
  const resumed = await editTask(await task(chosen.id), { action: 'refresh' })
  await commitTask(resumed)
  expect((await db.logs.toArray()).map(l => l.seasonId).sort()).toEqual(rows.slice(1).map(r => r.season.id).sort())
})

it('下一季改为下篇时拒绝旧预览；刷新后只完成本季，不改写分篇', async () => {
  const { first, second } = await withNext()
  const preview = await task(await planRecordTask('昨天甲两集', [first]))
  expect(preview.lines[0].detail).toContain('第 2 季')
  await db.seasons.update(second.id, { label: '下篇' })
  await expect(commitTask(preview)).rejects.toThrow('下一季')
  expect(await db.logs.count()).toBe(0)
  const fresh = await editTask(await task(preview.id), { action: 'refresh' })
  expect(fresh.lines[0].preview?.next).toBeUndefined()
  expect(fresh.lines[0].detail).not.toContain('联动')
  const saved = await commitTask(fresh)
  expect(await db.seasons.get(first.season.id)).toMatchObject({ status: 'done', watchedEps: 2 })
  expect(await db.seasons.get(second.id)).toEqual({ ...second, label: '下篇' })
  await undoTaskReceipt(saved.id)
  expect(await db.logs.count()).toBe(0)
  expect(await db.seasons.get(second.id)).toEqual({ ...second, label: '下篇' })
})

it('下一季与番外乱序时只预览并联动明确的第二季，联动后有独立记录则整批拒绝撤销', async () => {
  const { first, second } = await withNext()
  const special = { ...second, id: 's_extra', order: 2, label: '番外 SP', kind: 'extra' as const }
  await db.seasons.add(special)
  await db.seasons.update(second.id, { order: 3 })
  const fresh = await task(await planRecordTask('昨天甲两集', [first]))
  expect(fresh.lines[0].preview?.next?.seasonId).toBe(second.id)
  expect(fresh.lines[0].detail).toContain('第 2 季')
  const saved = await commitTask(fresh)
  expect((await db.seasons.get(second.id))?.status).toBe('watching')
  expect(await db.seasons.get(special.id)).toEqual(special)
  await applyProgress({ seasonId: second.id, source: 'tap', delta: 1 })
  const before = await undoSnapshot()
  await expect(undoTaskReceipt(saved.id)).rejects.toThrow('已变化')
  expect(await undoSnapshot()).toEqual(before)
  expect((await db.seasons.get(first.season.id))?.status).toBe('done')
  expect(await db.logs.count()).toBe(2)
})

it('15 分钟过期、同步抢先、写回执失败均不部分提交；暂停可重核', async () => {
  const rows = [await row('甲'), await row('乙')]
  const preview = await task(await planRecordTask('甲加一集，乙加两集', rows))
  vi.setSystemTime(Date.now() + 15 * 60000)
  await expect(commitTask(preview)).rejects.toThrow('过期')
  const fresh = await editTask(await task(preview.id), { action: 'refresh' })
  await db.seasons.update(rows[1].season.id, { watchedEps: 1 })
  await expect(commitTask(fresh)).rejects.toThrow('已变化')
  expect(await db.logs.count()).toBe(0)
  const retried = await editTask(await task(preview.id), { action: 'refresh' })
  vi.spyOn(db.assistantReceipts, 'add').mockRejectedValueOnce(new Error('配额不足'))
  await expect(commitTask(retried)).rejects.toThrow('配额不足')
  expect(await db.logs.count()).toBe(0)
  expect((await task(preview.id)).state).toBe('paused')
})

async function savedEnding() {
  const { first, second } = await withNext()
  const receipt = await executeProgressPlan(makeProgressPlan({ title: '甲', season: 1, delta: 2 }, first))
  return { first, second, receipt, logId: receipt.result.progress!.logId }
}

async function undoSnapshot() {
  return {
    works: await db.works.toArray(), seasons: await db.seasons.toArray(), logs: await db.logs.toArray(),
    graves: await db.graves.toArray(), receipts: await db.assistantReceipts.toArray(),
  }
}

it('助手任务预览、回执和手动接续一致，明确开始后撤销前季不改下一季', async () => {
  enableManualContinuation()
  const { first, second } = await withNext()
  const preview = await task(await planRecordTask('昨天甲两集', [first]))
  expect(preview.lines[0].detail).toContain('由你决定是否开始「第 2 季」')
  expect(preview.lines[0].detail).not.toContain('想看 → 在追')
  const receipt = await commitTask(preview)
  expect(receipt.result.records?.[0].linked).toBeUndefined()
  expect(await db.seasons.get(second.id)).toEqual(second)
  expect(await db.logs.count()).toBe(1)
  expect(undoLabel(receipt)).not.toContain('联动')
  db.close()
  await db.open()
  const completion = (await db.assistantReceipts.get(receipt.id))!.result.records![0].completion!
  expect(await startNextSeason(completion)).toBe(true)
  const started = await db.seasons.get(second.id)
  expect(started).toMatchObject({ status: 'watching', watchedEps: 0 })
  await undoTaskReceipt(receipt.id)
  expect(await db.logs.count()).toBe(0)
  expect(await db.seasons.get(second.id)).toEqual(started)
})

it('两个助手确认入口都拒绝模式变化，重做后按当前模式结算，不回退独立进度', async () => {
  enableManualContinuation()
  const { first, second } = await withNext()
  const preview = await task(await planRecordTask('昨天甲两集', [first]))
  const plan = makeProgressPlan({ title: '甲', season: 1, delta: 2 }, first)
  setManualContinuation(false)
  await expect(commitTask(preview)).rejects.toThrow('下一季')
  await expect(executeProgressPlan(plan)).rejects.toThrow('接续')
  expect(await db.logs.count()).toBe(0)
  setManualContinuation(true)
  const saved = await executeProgressPlan(makeProgressPlan({ title: '甲', season: 1, delta: 2 }, first))
  vi.setSystemTime(Date.now() + 5000)
  const completion = (await completeProgress(saved.result.progress!.logId, saved.id))!
  expect(completion.next?.manual).toBeTruthy()
  expect(await db.seasons.get(second.id)).toEqual(second)
  await applyProgress({ seasonId: second.id, delta: 1, source: 'tap' })
  const independent = await db.seasons.get(second.id)
  expect(await startNextSeason(completion)).toBe(false)
  await undoTaskReceipt(saved.id)
  expect(await db.seasons.get(second.id)).toEqual(independent)
})

it('助手绝对进度不把追平当末集，末集预览明确接续对象并拒绝过期确认', async () => {
  enableManualContinuation()
  const { first, second } = await withNext()
  const args = { title: '甲', season: 1, operation: 'absolute_progress' as const, value: 2,
    date: null, status: null, text: null, seconds: null, pin: null }
  for (const totalEps of [12, null]) {
    const ongoing = prepareWorkEdit(args, { ...first, season: { ...first.season, totalEps, airedEps: 2 } })
    if (ongoing.kind !== 'confirm') throw new Error('缺少进度预览')
    expect(ongoing.confirmation.details.join('')).not.toContain('末集')
  }
  const rows = [first, { ...first, season: second }]
  const manual = prepareWorkEdit(args, first, rows)
  if (manual.kind !== 'confirm') throw new Error('缺少手动预览')
  expect(manual.confirmation.details.join('')).toContain('由你决定是否开始下一季「第 2 季」')
  setManualContinuation(false)
  await expect(manual.confirmation.commit()).rejects.toThrow('接续')
  const auto = prepareWorkEdit(args, first, rows)
  if (auto.kind !== 'confirm') throw new Error('缺少自动预览')
  expect(auto.confirmation.details.join('')).toContain('「第 2 季」将从想看转为在追')
  const delta = makeProgressPlan({ title: '甲', season: 1, delta: 2 }, first, rows)
  await db.seasons.update(second.id, { label: '第二季 下篇' })
  await expect(auto.confirmation.commit()).rejects.toThrow('接续')
  await expect(executeProgressPlan(delta)).rejects.toThrow('接续')
  expect(await db.logs.count()).toBe(0)
  expect(await db.assistantReceipts.count()).toBe(0)
  expect(await db.seasons.get(first.season.id)).toEqual(first.season)
})

it.each(['保留期', '下一季', '观看日志'])('助手快捷撤销：%s冲突时与任务中心一样整笔拒绝', async conflict => {
  const { second, receipt, logId } = await savedEnding()
  vi.setSystemTime(Date.now() + 5000)
  const completion = await completeProgress(logId, receipt.id)
  expect(completion?.next).toMatchObject({ id: second.id, startedVersion: expect.any(Number) })
  if (conflict === '保留期') vi.setSystemTime(receipt.savedAt + receiptRetention + 1)
  if (conflict === '下一季') await applyProgress({ seasonId: second.id, delta: 1, source: 'tap' })
  // 与完结同毫秒改日期，进度版本相同，只有核对原日志才能发现冲突。
  if (conflict === '观看日志') await setLogWatchDate(logId, Date.now() - 86400000, 'day')

  const before = await undoSnapshot()
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow(conflict)
  expect(await undoSnapshot()).toEqual(before)
  // 旧快捷入口传的是回执 ID，不带已经落库的完结信息。
  expect(await undoLog(logId, undefined, receipt.id)).toBe(false)
  expect(await undoSnapshot()).toEqual(before)
})

it.each(['待完结', '已联动'])('助手快捷撤销：%s时按库内回执整体撤销，重试不重复写', async stage => {
  const { first, second, receipt, logId } = await savedEnding()
  expect(receipt.pendingAt).toEqual(expect.any(Number))
  if (stage === '已联动') {
    vi.setSystemTime(receipt.pendingAt!)
    expect((await completeProgress(logId, receipt.id))?.next?.startedVersion).toEqual(expect.any(Number))
  }
  const undone = await undoTaskReceipt(receipt.id)
  expect(undone).toMatchObject({ pendingAt: null, undoneAt: expect.any(Number) })
  expect((await db.seasons.get(first.season.id))?.watchedEps).toBe(0)
  expect((await db.seasons.get(second.id))?.status).toBe('wish')
  expect(await db.logs.count()).toBe(0)
  expect(await db.graves.get(logId)).toMatchObject({ kind: 'log' })
  const after = await undoSnapshot()
  vi.setSystemTime(Date.now() + 5000)
  expect(await completeProgress(logId, receipt.id)).toBeNull()
  expect(await undoTaskReceipt(receipt.id)).toEqual(undone)
  expect(await undoSnapshot()).toEqual(after)
})

it('助手快捷撤销：写回执失败，前季、联动季、日志与墓碑一起回滚', async () => {
  const { receipt, logId } = await savedEnding()
  vi.setSystemTime(receipt.pendingAt!)
  await completeProgress(logId, receipt.id)
  const before = await undoSnapshot()
  vi.spyOn(db.assistantReceipts, 'update').mockRejectedValueOnce(new Error('模拟回执写入失败'))
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow('模拟回执写入失败')
  expect(await undoSnapshot()).toEqual(before)
})

it('助手快捷撤销：面板保留的收录回执过期后不移入回收站', async () => {
  const receipt = await saveAssistantCollection([{ item: { title: '新番', seasonId: 77, cover: null, indexShow: '全12集',
    totalEps: 12, airedEps: 12, type: 'tv', styles: '', yearSeason: null, episodes: [] }, watchedEps: null }])
  expect(receipt.result.collection?.added).toHaveLength(1)
  vi.setSystemTime(receipt.savedAt + receiptRetention + 1)
  const before = await undoSnapshot()
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow('保留期')
  expect(await undoSnapshot()).toEqual(before)
})

it('普通撤销：联动后下一季已有新进度，仍可只撤前季', async () => {
  const { first, second } = await withNext()
  const saved = await applyProgress({ seasonId: first.season.id, delta: 2, source: 'tap' })
  const completion = await completeProgress(saved!.logId)
  expect(completion?.next?.startedVersion).toEqual(expect.any(Number))
  const added = await applyProgress({ seasonId: second.id, delta: 1, source: 'tap' })
  expect(await undoLog(saved!.logId, completion!)).toBe(true)
  expect((await db.seasons.get(first.season.id))?.watchedEps).toBe(0)
  expect(await db.seasons.get(second.id)).toMatchObject({ status: 'watching', watchedEps: 1 })
  expect(await db.logs.toCollection().primaryKeys()).toEqual([added!.logId])
})

it('旧进度回执的下一季有变更时拒绝，不给人工交接、过期回执假撤销', async () => {
  const { first, second } = await withNext()
  const receipt = await executeProgressPlan(makeProgressPlan({ title: '甲', season: 1, delta: 2 }, first))
  vi.setSystemTime(Date.now() + 5000)
  await completeProgress(receipt.result.progress!.logId, receipt.id)
  await db.seasons.update(second.id, { progressAt: Date.now() + 1 })
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow('下一季')
  recordHandoff('打开备份页')
  await vi.waitFor(async () => expect((await readAssistantHistory()).some(r => r.result.handoff)).toBe(true))
  const handoff = (await readAssistantHistory()).find(r => r.result.handoff)
  expect(handoff?.result.message).toContain('原页面')
  expect(undoLabel(handoff!)).toBeUndefined()
  vi.setSystemTime(Date.now() + receiptRetention + 1)
  expect(await readAssistantHistory()).toEqual([])
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow('保留期')
})

it('更正已有日志后能撤销，保持原日期和精度，不改变集数', async () => {
  const a = await row('日期')
  await applyProgress({ seasonId: a.season.id, toEp: 2, source: 'backfill', watchedAt: new Date(2025, 10, 1, 12).getTime(), datePrecision: 'month' })
  const current = { ...a, season: (await db.seasons.get(a.season.id))!, work: (await db.works.get(a.work.id))! }
  const preview = prepareWatchDate(current, await db.logs.toArray(), null, 2, relativeDate(-1))
  if (preview.kind !== 'confirm') throw new Error('未预览更正')
  expect(preview.confirmation.details[0]).toContain('2025-11 ·')
  const receipt = await preview.confirmation.commit()
  await undoTaskReceipt(receipt.id)
  expect(await db.logs.count()).toBe(1)
  expect((await db.logs.toArray())[0]).toMatchObject({ datePrecision: 'month', toEp: 2 })
})

it('从收录回执接续月计划，仅传本次落库真实 ID；原有、同名与撤销项不混入', async () => {
  const payload = (title: string, seasonId: number) => ({ item: { title, seasonId, cover: null, indexShow: '全12集', totalEps: 12,
    airedEps: 12, type: 'tv' as const, styles: '', yearSeason: null, episodes: [] }, watchedEps: null })
  await saveAssistantCollection([payload('已有作品', 77)])
  const collected = await saveAssistantCollection([payload('已有作品', 77), payload('新作品', 78)])
  await row('新作品')
  const preview = await task(await planCollectedMonth(collected.id))
  expect(preview.lines.map(l => l.target?.seasonId)).toEqual([collected.result.collection!.added[0].id])
  const saved = await commitTask(preview)
  await expect(undoTaskReceipt(collected.id)).rejects.toThrow('变化')
  await undoTaskReceipt(saved.id)
  await undoTaskReceipt(collected.id)
  await expect(planCollectedMonth(collected.id)).rejects.toThrow('撤销')
})

it('月精度补记、日期更正不补造日精度，写入后日志变化拒绝撤销', async () => {
  const a = await row('晨光')
  const first = await task(await planRecordTask('上月补记晨光到第3集', [a]))
  expect(first.lines[0].intent?.date).toBe('2026-11')
  const receipt = await commitTask(first)
  const log = (await db.logs.toArray())[0]
  expect(log.datePrecision).toBe('month')
  const current = { ...a, season: (await db.seasons.get(a.season.id))!, work: (await db.works.get(a.work.id))! }
  const reply = prepareWatchDate(current, [log], '上月', 3, '2026-10')
  if (reply.kind !== 'confirm') throw new Error('缺少月精度日期预览')
  const edit = await reply.confirmation.commit()
  expect(dateKeyOf(watchDateOf((await db.logs.get(log.id))!))).toBe('2026-10')
  await expect(undoTaskReceipt(receipt.id)).rejects.toThrow('已变化')
  await undoTaskReceipt(edit.id)
  expect(dateKeyOf(watchDateOf((await db.logs.get(log.id))!))).toBe('2026-11')
})

it('同一预览不同行抢先提交不会拿错回执，跨月必须重新预览', async () => {
  vi.setSystemTime(new Date('2026-12-31T23:59:59+08:00'))
  const initial = await task(await planMonthTask([await row('甲'), await row('乙')]))
  const saved = await commitTask(initial, 0)
  await expect(commitTask(initial, 1)).rejects.toThrow('其他行')
  expect(await db.monthPlans.count()).toBe(1)
  const rest = await task(initial.id)
  vi.setSystemTime(new Date('2027-01-01T00:00:00+08:00'))
  expect(undoLabel(saved)).toBeUndefined()
  await expect(commitTask(rest)).rejects.toThrow('过期')
  const next = await editTask(await task(rest.id), { action: 'refresh' })
  expect(next.month).toBe('2027-01')
  expect(next.lines[0].receiptId).toBe(saved.id)
  expect(await readMonthPlan('2027-01')).toEqual([])
})

it('批量完结联动可整体撤销，保留同期未涉及的季度', async () => {
  const { first, second } = await withNext()
  const unrelated = await row('同名之外')
  const receipt = await commitTask(await task(await planRecordTask('昨天甲看完，同名之外加一集', [first, unrelated])))
  expect((await db.seasons.get(second.id))?.status).toBe('watching')
  const undone = await undoTaskReceipt(receipt.id)
  expect(undone.undoneAt).toBeTruthy()
  expect((await db.seasons.get(second.id))?.status).toBe('wish')
  expect((await db.seasons.get(first.season.id))?.watchedEps).toBe(0)
  expect(await db.logs.count()).toBe(0)
})

it('重复季度不成批写入；先确认一行后不能把同一日同一季重放为增量', async () => {
  const a = await row('甲')
  const preview = await task(await planRecordTask('甲两集，甲加两集', [a]))
  await expect(commitTask(preview)).rejects.toThrow('重复选择')
  const fresh = await editTask(await task(preview.id), { action: 'refresh' })
  await commitTask(fresh, 0)
  await expect(commitTask(await task(preview.id), 1)).rejects.toThrow('避免重复')
  expect(await db.logs.count()).toBe(1)
})

import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, expect, it, vi } from 'vitest'
import { AnimeDB, createWork, db } from '@/db'
import { progress, schedule } from '../../shared/assistant-contracts.mjs'
import { actionDefinition, parseActionArgs } from '../../shared/assistant-catalog.mjs'
import { assistantMatches, executeProgressPlan, executeSchedulePlan, makeProgressPlan, makeSchedulePlan, parseLocalCommand } from '@/lib/assistant'
import { assistantBindings, assistantRegistry } from '@/lib/assistantActions'
import { newAssistantCommand, saveAssistantCommand } from '@/lib/assistantReceipt'
import { bindAction, createAssistantRegistry, type ActionContext } from '@/lib/assistantRegistry'
import { datesForSchedule, scheduleLabel } from '@/lib/assistantSchedule'
import { applyProgress, completeProgress, setSeasonStatus, undoLog } from '@/lib/progress'
import { createScheduleView, domesticCoverage } from '@/lib/scheduleView'
import { personalDaySchedule } from '@/lib/updateCalendar'

beforeEach(async () => { await Promise.all([db.works.clear(), db.seasons.clear(), db.logs.clear(), db.assistantReceipts.clear()]) })

it('区分查询、记集、修改排期与建议，否定、组合请求不走直接规则', () => {
  expect(parseLocalCommand('搜灵笼第二季')).toEqual({ kind: 'search', args: { title: '灵笼', season: 2 } })
  expect(parseLocalCommand('灵笼第二季帮我加看一集')).toEqual({ kind: 'progress', args: { title: '灵笼', season: 2, delta: 1 } })
  expect(parseLocalCommand('灵笼减一集')).toMatchObject({ kind: 'progress', args: { delta: -1 } })
  expect(parseLocalCommand('把凡人修仙传少记一集。')).toMatchObject({ args: { title: '凡人修仙传', delta: -1 } })
  expect(parseLocalCommand('把灵笼的更新日改成星期三')).toMatchObject({ kind: 'setSchedule', args: { title: '灵笼', weekday: 3 } })
  expect(parseLocalCommand('灵笼排期恢复自动')).toMatchObject({ kind: 'setSchedule', args: { weekday: null } })
  expect(parseLocalCommand('今天平台排期')).toMatchObject({ kind: 'schedule', args: { when: 'today', scope: 'platform' } })
  expect(parseLocalCommand('周五我追的番有哪些排期')).toMatchObject({ kind: 'schedule', args: { weekday: 5 } })
  expect(parseLocalCommand('今晚看什么')).toMatchObject({ kind: 'recommend' })
  for (const text of ['不要给灵笼加一集', '灵笼加一集，然后改排期', '灵笼更新到第六集', '能不能给灵笼加一集？']) {
    expect(parseLocalCommand(text)).toBeNull()
  }
})

it('同名的不同季度和番外分开；明确季度时排除同名番外', async () => {
  const first = { ...await createWork({ title: '灵笼', totalEps: 12 }), multi: true }
  const second = { ...first, season: { ...first.season, id: 'second', label: '第 2 季', order: 2 } }
  const extra = { ...second, season: { ...second.season, id: 'ova', kind: 'extra' as const, label: '第 2 季' } }
  expect(assistantMatches([first, second, extra], '灵笼', null)).toHaveLength(3)
  expect(assistantMatches([first, second, extra], '灵笼', 2)).toEqual([second])
})

it('并发确认只更新一次，连接重开后返回同一回执，过期预览不写入', async () => {
  const row = { ...await createWork({ title: '灵笼', totalEps: 12, airedEps: 4 }), multi: false }
  const args = { title: '灵笼', season: null, delta: 1 }
  const plan = makeProgressPlan(args, row)
  expect(await db.logs.count()).toBe(0)
  const [first, second] = await Promise.all([executeProgressPlan(plan), executeProgressPlan(plan)])
  expect(second).toEqual(first)
  expect((await db.seasons.get(row.season.id))?.watchedEps).toBe(1)
  expect(await db.logs.count()).toBe(1)
  db.close()
  await db.open()
  expect(await executeProgressPlan(plan)).toEqual(first)
  expect(await db.assistantReceipts.count()).toBe(1)
  const expired = { ...makeProgressPlan(args, row), command: { ...newAssistantCommand(), expiresAt: Date.now() - 1 } }
  await expect(executeProgressPlan(expired)).rejects.toThrow('操作预览已过期')
  expect(() => makeProgressPlan({ ...args, delta: 8 }, row)).toThrow('0–4 集')
})

it('预览后来源、期数或排期已变动时拒绝写入新回执', async () => {
  const row = { ...await createWork({ title: '灵笼', totalEps: 12, airedEps: 4 }), multi: false }
  const plan = makeProgressPlan({ title: '灵笼', season: null, delta: 1 }, row)
  await applyProgress({ seasonId: row.season.id, delta: 1, source: 'tap' })
  await expect(executeProgressPlan(plan)).rejects.toThrow('进度或可观看集数已改变')
  const current = { ...row, season: (await db.seasons.get(row.season.id))! }
  const nextPlan = makeProgressPlan({ title: '灵笼', season: null, delta: 1 }, current)
  await db.seasons.update(row.season.id, { source: 'bili', sourceId: 99 })
  await expect(executeProgressPlan(nextPlan)).rejects.toThrow('该季度已变更')
  const linked = { ...row, season: (await db.seasons.get(row.season.id))! }
  const setting = makeSchedulePlan({ title: '灵笼', season: null, weekday: 3 }, linked)
  await db.seasons.update(row.season.id, { airingWeekday: 2, airingWeekdayAt: alignedDate })
  await expect(executeSchedulePlan(setting)).rejects.toThrow('排期已改变')
  expect(await db.assistantReceipts.count()).toBe(0)
})

const alignedDate = Date.parse('2026-12-14T10:00:00+08:00')
it('个人排期只改自己的星期，平台明确事件优先', async () => {
  const row = { ...await createWork({ title: '灵笼', totalEps: 12 }), multi: false }
  const plan = makeSchedulePlan({ title: '灵笼', season: null, weekday: 3 }, row)
  await executeSchedulePlan(plan)
  const updated = { ...row, season: (await db.seasons.get(row.season.id))! }
  expect(updated.season.airingWeekday).toBe(3)
  expect(personalDaySchedule([], [updated], 3, new Set(), () => '灵笼')).toMatchObject([{ local: 'manual' }])
  expect(personalDaySchedule([{ key: 'bili', title: '灵笼', row: updated, bili: {
    key: 'entry', episodeId: null, title: '灵笼', date: '2026-12-17', time: '20:00', at: null,
    published: false, delayed: false, episode: '第 2 集', cover: null, delayReason: '', seasonId: 9,
  } }], [updated], 4, new Set(), () => '灵笼')[0]?.bili?.time).toBe('20:00')
  const local = parseLocalCommand('明天我的排期')!
  expect(datesForSchedule(parseActionArgs(schedule, local.args)!, Date.parse('2026-12-14T23:59:00+08:00'))).toEqual(['2026-12-15'])
})

it('排期共用停更、跨周复播、已更新和周期覆盖证据', async () => {
  const row = { ...await createWork({ title: '测试更新', totalEps: 12 }), multi: false }
  row.season = { ...row.season, sourceLinks: [{ key: 'tencent:album', title: row.work.title }], airingWeekday: 1 }
  const event = { id: 'album', source: 'tencent' as const, key: 'event', title: row.work.title, cover: null, pageUrl: null }
  const notice = { id: event.id, title: event.title, source: event.source, note: '下周一恢复', nextDate: '2026-12-21', pageUrl: '' }
  const view = createScheduleView({ rows: [row], now: alignedDate, timeline: null, days: [],
    domesticEvents: [{ ...event, date: '2026-12-14', time: '09:00' }, { ...event, key: 'weekday', weekday: 1 }], announcements: [notice] })
  expect(view.entriesFor('2026-12-14', 'all', true)).toEqual([])
  for (const personal of [true, false]) {
    const restored = view.entriesFor('2026-12-21', 'all', personal)
    expect(restored).toHaveLength(1)
    expect(scheduleLabel(restored[0], '2026-12-21', alignedDate)).toContain('计划复播')
  }
  expect(view.entriesFor('2026-12-28', 'all', true)).toEqual([])
  const coverage = { fetchedAt: alignedDate, weekdays: [1 as const], items: [] }
  expect(domesticCoverage(coverage, '2026-12-14', '2026-12-14')).toBe('reference')
  expect(domesticCoverage(coverage, '2026-12-21', '2026-12-14')).toBe('unannounced')
  const published = createScheduleView({ rows: [row], now: alignedDate, timeline: null, days: [],
    domesticEvents: [{ ...event, date: '2026-12-14', published: true }], announcements: [] })
  expect(published.confirmed.has(row.season.id)).toBe(true)
  expect(scheduleLabel(published.entriesFor('2026-12-14', 'all', true)[0], '2026-12-14', alignedDate)).toContain('已更新')
})

it('末集回执走共享结算，撤销只回退本次引起的状态', async () => {
  const row = { ...await createWork({ title: '灵笼', totalEps: 1 }), multi: true }
  await setSeasonStatus(row.season.id, 'watching')
  const current = { ...row, season: (await db.seasons.get(row.season.id))! }
  const next = { ...row.season, id: 'season-two', order: 2, status: 'wish' as const, label: '第二季' }
  await db.seasons.add(next)
  const plan = makeProgressPlan({ title: '灵笼', season: 1, delta: 1 }, current)
  const receipt = await executeProgressPlan(plan)
  const { progress: saved } = receipt.result
  expect(saved?.atEnd).toBe(true)
  expect(await db.seasons.get(row.season.id)).toMatchObject({ status: 'watching', watchedEps: 1 })
  await db.assistantReceipts.update(receipt.id, { pendingAt: Date.now() - 1 })
  db.close()
  await db.open()
  const completion = await completeProgress(saved!.logId, receipt.id)
  expect(completion?.logId).toBe(saved!.logId)
  expect(await db.seasons.get(next.id)).toMatchObject({ status: 'watching' })
  expect(await completeProgress(saved!.logId)).toBeNull()
  expect(await undoLog(saved!.logId, undefined, receipt.id)).toBe(true)
  expect(await db.assistantReceipts.get(receipt.id)).toMatchObject({ undoneAt: expect.any(Number), pendingAt: null })
  expect(await db.seasons.get(next.id)).toMatchObject({ status: 'wish' })
  expect(await db.seasons.get(row.season.id)).toMatchObject({ status: 'watching', watchedEps: 0 })
  const other = await applyProgress({ seasonId: row.season.id, delta: 1, source: 'tap' })
  await setSeasonStatus(row.season.id, 'wish')
  expect(await completeProgress(other!.logId)).toBeNull()
  expect(await undoLog(other!.logId)).toBe(false)
  expect(await db.seasons.get(row.season.id)).toMatchObject({ status: 'wish', watchedEps: 1 })
})

const actionContext = (text: string, rows: ActionContext['rows'] = []): ActionContext => ({ text, rows, origin: 'model',
  signal: new AbortController().signal, openWork() {}, searchWork() {} })

it('应用从原句核对写参数，拒绝模型改错季度、改方向、或扩充参数', async () => {
  const row = { ...await createWork({ title: '灵笼', totalEps: 12 }), multi: false }
  const context = actionContext('灵笼多记了一集', [row])
  const candidate = { kind: progress.id, args: { title: '灵笼', season: null, delta: 1 } }
  expect((await assistantRegistry.dispatch(candidate, context)).kind).toBe('confirm')
  for (const patch of [{ season: 2 }, { delta: -1 }, { from: 0 }, { delta: 0 }]) {
    expect((await assistantRegistry.dispatch({ ...candidate, args: { ...candidate.args, ...patch } }, context)).kind).toBe('text')
  }
  expect((await assistantRegistry.dispatch(candidate, actionContext('不要给灵笼多记一集', [row]))).kind).toBe('text')
  expect(await db.logs.count()).toBe(0)
})

it('测试待定箱只登记自己的读写处理，复用列表和确认卡', async () => {
  const inbox = new Set<string>()
  const list = actionDefinition<Record<string, never>, 'inbox.read'>({ id: 'inbox.read', effect: 'read',
    description: '查看待定箱', fields: {}, examples: [['看看待定箱', {}]] })
  const add = actionDefinition<{ title: string }, 'inbox.add'>({ id: 'inbox.add', effect: 'write',
    description: '加入待定箱', fields: { title: { type: 'string', maxLength: 120 } }, examples: [['灵笼放待定箱', { title: '灵笼' }]] })
  const registry = createAssistantRegistry([...assistantBindings,
    bindAction(list, () => ({ kind: 'list', message: '待定箱', items: [...inbox].map(title => ({ key: title, title })) })),
    bindAction(add, ({ title }) => ({ kind: 'confirm', message: title, confirmation: { details: ['加入待定箱'],
      async commit() { inbox.add(title); return { id: title, savedAt: Date.now(), result: { message: `已加入 ${title}` } } },
    } })),
  ])
  const proposed = await registry.dispatch({ kind: add.id, args: { title: '灵笼' } }, actionContext('灵笼放待定箱'))
  expect(proposed.kind).toBe('confirm')
  expect(inbox.size).toBe(0)
  if (proposed.kind !== 'confirm') throw new Error('缺少确认步骤')
  await proposed.confirmation.commit()
  await proposed.confirmation.commit()
  expect(await registry.dispatch({ kind: list.id, args: {} }, actionContext('看看待定箱'))).toMatchObject({ items: [{ title: '灵笼' }] })
  expect((await assistantRegistry.dispatch({ kind: add.id, args: { title: '灵笼' } }, actionContext('灵笼放待定箱'))).kind).toBe('text')
})

it('v4 升级保留老番库和草稿，回执事务失败时回滚业务写入', async () => {
  const old = new Dexie('assistant-upgrade-test')
  old.version(4).stores({ works: 'id, title, pinned, deletedAt, createdAt, updatedAt', seasons: 'id, workId, status, lastWatchedAt, order',
    logs: 'id, seasonId, at', graves: 'id, at', seasonTrash: 'id, workId, deletedAt', importDraft: 'key' })
  await old.open()
  await old.table('works').add({ id: 'w_old', title: '老作品' })
  await old.table('importDraft').add({ key: 'draft', draft: { id: 'old-draft' } })
  old.close()
  const upgraded = new AnimeDB(old.name)
  await upgraded.open()
  expect(await upgraded.works.get('w_old')).toMatchObject({ title: '老作品' })
  expect(await upgraded.importDraft.get('draft')).toMatchObject({ draft: { id: 'old-draft' } })
  expect(await upgraded.assistantReceipts.count()).toBe(0)
  await upgraded.delete()

  const row = await createWork({ title: '回滚测试' })
  const command = newAssistantCommand()
  await expect(saveAssistantCommand(command, [db.works], async () => {
    await db.works.update(row.work.id, { title: '没有保存' })
    throw new Error('模拟写入失败')
  })).rejects.toThrow('模拟写入失败')
  expect(await db.works.get(row.work.id)).toMatchObject({ title: '回滚测试' })
  expect(await db.assistantReceipts.get(command.id)).toBeUndefined()
})

it('开放对话拒绝明确的负授权与错季度，但不复解析结构化排期参数', async () => {
  const row = { ...await createWork({ title: '灵笼', totalEps: 12 }), multi: false }
  const command = { kind: 'progress', args: { title: '灵笼', season: null, delta: 1 } }
  const context = (text: string) => ({ ...actionContext(text, [row]), origin: 'dialogue' as const })
  expect(await assistantRegistry.dispatch(command, context('不要给灵笼多记一集'))).toMatchObject({ kind: 'text', message: expect.stringContaining('不会修改') })
  expect(await assistantRegistry.dispatch(command, context('灵笼第二季记一集'))).toMatchObject({ kind: 'text', message: expect.stringContaining('季度') })
  const arrangement = { when: 'tomorrow', weekday: null, minutes: 45, priority: 'monthPlan' }
  vi.stubGlobal('localStorage', { length: 0, getItem: () => null, key: () => null })
  try {
    const reply = await assistantRegistry.dispatch({ kind: 'watchArrangement', args: arrangement }, context('明儿晚上有三刻钟，月计划排前面'))
    expect(reply).toMatchObject({ kind: 'arrangement', args: arrangement })
  } finally { vi.unstubAllGlobals() }
  expect(await db.logs.count()).toBe(0)
})

it('绝对进度回执保存实际进度和补记日期，并复用普通撤销', async () => {
  const row = { ...await createWork({ title: '验收补记番', totalEps: 12, airedEps: 6 }), multi: false }
  const action = { kind: 'edit_work', args: { title: row.work.title, season: null, operation: 'absolute_progress', value: 4,
    date: '2025-12-03', status: null, text: null, seconds: null, pin: null } }
  const context = { ...actionContext('上次看到了第四集，把日期补成 2025 年 12 月 3 日', [row]), origin: 'dialogue' as const }
  const preview = await assistantRegistry.dispatch(action, context)
  if (preview.kind !== 'confirm') throw new Error('缺少进度预览')
  const saved = await preview.confirmation.commit()
  expect(saved.result.progress).toMatchObject({ from: 0, to: 4 })
  expect(await db.logs.get(saved.result.progress!.logId)).toMatchObject({ watchedAt: Date.parse('2025-12-03T12:00:00+08:00') })
  expect(await undoLog(saved.result.progress!.logId, undefined, saved.id)).toBe(true)
  expect((await db.seasons.get(row.season.id))?.watchedEps).toBe(0)
  const impossible = { ...action, args: { ...action.args, value: 7 } }
  expect((await assistantRegistry.dispatch(impossible, context)).kind).toBe('text')
})

it('开放动作目录与本地执行绑定完整，来源公共检索的权限可区分解除关联', async () => {
  const { appActions, externalAppActions } = await import('../../shared/assistant-app-actions.mjs')
  for (const action of appActions) expect(assistantRegistry.ids).toContain(action.id)
  expect(externalAppActions.has('source_workflow')).toBe(true)
  expect(externalAppActions.has('unlink_source')).toBe(false)
})

it('按来源解除确切关联，只移除目标版本，并拒绝写入已经变化的预览', async () => {
  const { prepareUnlink } = await import('@/lib/assistantTargetEdits')
  const { work, season } = await createWork({ title: '来源验收', sourceId: 71, source: 'bili' })
  const links = [{ key: 'bgm:12', title: '角色主线' }, { key: 'iqiyi:15', title: '分篇限定版', start: 3, end: 5 }]
  await db.seasons.update(season.id, { sourceLinks: links, sourceLinkAt: { 'bgm:12': 22 }, watchedEps: 3 })
  const row = { work, season: (await db.seasons.get(season.id))!, multi: false }
  expect(prepareUnlink(row, 'youku', null).kind).toBe('list')
  const preview = prepareUnlink(row, 'bgm', null)
  if (preview.kind !== 'confirm') throw new Error('缺少解除关联确认')
  expect((await db.seasons.get(season.id))?.sourceLinks).toHaveLength(2)
  await db.seasons.update(season.id, { sourceLinkAt: { 'bgm:12': 23 } })
  await expect(preview.confirmation.commit()).rejects.toThrow('已变化')
  const next = prepareUnlink({ ...row, season: (await db.seasons.get(season.id))! }, 'bgm', '角色主线')
  if (next.kind !== 'confirm') throw new Error('缺少最新预览')
  await next.confirmation.commit()
  expect(await db.seasons.get(season.id)).toMatchObject({ sourceId: 71, watchedEps: 3, sourceLinks: [links[1]] })
})

it('更正既有观看日期不增加集数，多个同日记录要求选择', async () => {
  const { prepareWatchDate } = await import('@/lib/assistantTargetEdits')
  const { work, season } = await createWork({ title: '日期验收', totalEps: 12 })
  const logged = await applyProgress({ seasonId: season.id, toEp: 2, source: 'input', watchedAt: Date.parse('2025-11-02T08:00:00+08:00') })
  await applyProgress({ seasonId: season.id, toEp: 3, source: 'input', watchedAt: Date.parse('2025-11-02T11:00:00+08:00') })
  const row = { work, season: (await db.seasons.get(season.id))!, multi: false }
  const logs = await db.logs.toArray()
  expect(prepareWatchDate(row, logs, '2025-11-02', null, '2025-11-01').kind).toBe('list')
  const edited = prepareWatchDate(row, logs, '2025-11-02', 2, '2025-11-01')
  if (edited.kind !== 'confirm') throw new Error('缺少日期确认')
  await edited.confirmation.commit()
  expect(await db.logs.count()).toBe(2)
  expect(await db.logs.get(logged!.logId)).toMatchObject({ watchedAt: Date.parse('2025-11-01T12:00:00+08:00'), toEp: 2 })
  expect((await db.seasons.get(season.id))?.watchedEps).toBe(3)
})

it('按作品合并时可预选多个季度，不错把同系列多季当成同名歧义', async () => {
  const first = await createWork({ title: '合并甲' })
  const second = await createWork({ title: '合并乙' })
  const rows = [first, second, { ...first, season: { ...first.season, id: 's_merge_second', order: 2 } }].map(row => ({ ...row, multi: row.work.id === first.work.id }))
  const openDestination = vi.fn()
  const reply = await assistantRegistry.dispatch({ kind: 'select_library_batch', args: { operation: 'merge', works: [first, second].map(row => ({ title: row.work.title, season: null })),
    status: null, type: null, region: null } }, { ...actionContext('合并这两部作品', rows), origin: 'dialogue', openDestination })
  if (reply.kind !== 'handoff') throw new Error('缺少批量合并确认入口')
  reply.open()
  expect(openDestination).toHaveBeenCalledWith({ kind: 'batch', operation: 'merge', rows })
})

it('批量移除不会将唯一模糊匹配直接预选，且选择后清单列出确切季度', async () => {
  const row = { ...await createWork({ title: '迷宫饭' }), multi: false }
  const openDestination = vi.fn()
  const preview = await assistantRegistry.dispatch({ kind: 'select_library_batch', args: { operation: 'delete', works: [{ title: '迷宫', season: null }],
    status: null, type: null, region: null } }, { ...actionContext('批量删除迷宫', [row]), origin: 'dialogue', openDestination })
  if (preview.kind !== 'list' || !preview.requiresSelection) throw new Error('模糊标题必须选择')
  expect(openDestination).not.toHaveBeenCalled()
  const selected = preview.items[0].select?.()
  if (selected?.kind !== 'handoff') throw new Error('没有生成二次核对')
  selected.open()
  expect(openDestination).toHaveBeenCalledWith({ kind: 'batch', operation: 'delete', rows: [row] })
})

it('主来源切换拒绝无匹配、同名未证实、他季和分篇；仅接受已验证同一整季', async () => {
  const { canSwitchVerifiedSource, libraryItem } = await import('@/lib/libraryIdentity')
  const { work, season } = await createWork({ title: '来源验收本季' })
  const entry = { work, season, item: libraryItem(work, season) }
  expect(canSwitchVerifiedSource(undefined, season.id)).toBe(false)
  for (const kind of ['possible', 'stored', 'overlap', 'ambiguous', 'covered'] as const) expect(canSwitchVerifiedSource({ kind, entry }, season.id)).toBe(false)
  expect(canSwitchVerifiedSource({ kind: 'linked', entry, range: { start: 1, end: 3 } }, season.id)).toBe(false)
  expect(canSwitchVerifiedSource({ kind: 'linked', entry }, 'different')).toBe(false)
  expect(canSwitchVerifiedSource({ kind: 'same', entry }, season.id)).toBe(true)
  expect(canSwitchVerifiedSource({ kind: 'linked', entry }, season.id)).toBe(true)
})

it('多步里的第二部未指定季度，不套用第一部的季度；单步仍拒绝错季', async () => {
  const row = { ...await createWork({ title: '迷宫饭', totalEps: 12 }), multi: false }
  const context = { ...actionContext('灵笼第二季再记一集，然后给迷宫饭加一集', [row]), origin: 'dialogue' as const }
  const action = { kind: 'progress', args: { title: '迷宫饭', season: null, delta: 1 } }
  expect((await assistantRegistry.dispatch(action, { ...context, sequenceStep: true })).kind).toBe('confirm')
  expect((await assistantRegistry.dispatch(action, context)).kind).toBe('text')
})

it('本机按年份、状态、来源及季度交集筛选，不把首季年份猜给后续季度', async () => {
  const seed = await createWork({ title: '筛选验收', yearSeason: '2021年10月', source: 'bgm', sourceId: 22001 })
  const first = { ...seed, multi: true }
  const second = { ...first, season: { ...first.season, id: 's_filter_second', order: 2, label: '', sourceYear: '2024-01', sourceId: 22002 } }
  const rows = [first, second, { ...second, season: { ...second.season, id: 's_filter_unknown', sourceYear: null, source: 'bili' as const } }]
  const ctx = { ...actionContext('查 2024 年的 Bangumi 第二季', rows), origin: 'dialogue' as const }
  const args = { title: '筛选验收', season: 2, year: 2024, source: 'bgm', status: 'wish' }
  expect(assistantMatches(rows, '筛选验收', 2).map(row => row.season.id)).toEqual([second.season.id, 's_filter_unknown'])
  expect(await assistantRegistry.dispatch({ kind: 'filter_library', args }, ctx)).toMatchObject({ kind: 'list', items: [{ key: second.season.id }] })
  expect(await assistantRegistry.dispatch({ kind: 'filter_library', args: { ...args, year: 2021 } }, ctx)).toMatchObject({ kind: 'list', items: [] })
  const related = await assistantRegistry.dispatch({ kind: 'open_work_editor', args: { title: '筛选验收', season: 1, editor: 'related' } }, ctx)
  expect(related).toMatchObject({ kind: 'list', items: [{ key: second.season.id }, { key: 's_filter_unknown' }] })
})

it('多步也按片名或作品别名守住明确季度；错误模型返回和历史重审都不会预览错误写入', async () => {
  const { work, season } = await createWork({ title: '灵笼', aliases: ['验收别称'], totalEps: 12 })
  const row = { work, season, multi: false }
  const action = { kind: 'progress', args: { title: '灵笼', season: 1, delta: 1 } }
  for (const prompt of ['给《灵笼》第二季加一集，再打开月计划', '给验收别称的第二季加一集，再打开月计划', '先为第二季的灵笼记一集，再查更新']) {
    const context = { ...actionContext(prompt, [row]), origin: 'dialogue' as const, sequenceStep: true }
    expect(await assistantRegistry.dispatch(action, context)).toMatchObject({ kind: 'text', message: expect.stringContaining('不一致') })
    expect(await assistantRegistry.dispatch({ ...action, args: { ...action.args, season: null } }, context)).toMatchObject({ kind: 'text', message: expect.stringContaining('不一致') })
  }
  expect(await db.logs.count()).toBe(0)
  const preview = await assistantRegistry.dispatch(action, { ...actionContext('给灵笼第一季记一集', [row]), origin: 'dialogue' as const })
  expect(preview).toMatchObject({ kind: 'confirm', message: '灵笼 · 第 1 季' })
})

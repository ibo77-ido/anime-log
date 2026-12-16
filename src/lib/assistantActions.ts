import { appActions, appSequence, appSummary, applyLibraryBatch, auditWorkflow, dataWorkflow, editMetadata, filterLibrary, shortcutWorkflow, editWatchDate, manageQueue, setPreference, sourceWorkflow, trashWorkflow, unlinkSource, manualEntry, collectWorks, editWork, findWorks, inspectWork, openFeature, openWorkEditor, selectLibraryBatch }  from '../../shared/assistant-app-actions.mjs'
import { db } from '@/db'
import { SHORTCUTS } from '@/lib/shortcuts'
import { prepareMetadataEdit, prepareUnlink, prepareWatchDate } from '@/lib/assistantTargetEdits'
import { rankByRelevance, searchSource, SEARCH_SOURCES } from '@/lib/query'
import { primarySourceKey, sameSourceItem, slotOf, sourceItemKey } from '@/lib/source'
import { DEFAULT_ORDER, getSourceOrder, SLOT_LABEL } from '@/lib/sourcePrefs'
import { libraryItem, searchableNames } from '@/lib/libraryIdentity'
import { THEME_LABEL } from '@/lib/useTheme'
import type { AuditFlow, BatchTargets, BatchValue, DataFlow } from '../../shared/assistant-app-actions.mjs'
import { assistantCalendarDate, prepareWorkEdit } from '@/lib/assistantWork'
import { netEpisodes } from '@/lib/stats'
import { getSyncState, readLastSync, syncReady } from '@/lib/sync'
import { beijingDate } from '@/lib/updateCalendar'
import { prepareAssistantCollection } from '@/lib/assistantCollection'
import { literalTitle } from '../../shared/search-title.mjs'
import { search, progress, schedule, setSchedule, recommend, watchArrangement, readMonthPlan as readMonthPlanAction, addMonthPlan, unknown, type WorkTarget } from '../../shared/assistant-contracts.mjs'
import { asNumber, assistantMatches, assistantSeasonNumber, assistantSeasonTitle, assistantTitle, days, executeProgressPlan, executeSchedulePlan,
  makeProgressPlan, makeSchedulePlan, parseLocalCommand, unsupportedChange, watchBrief, weekdayTitle } from '@/lib/assistant'
import { bindAction, createAssistantRegistry, type ActionContext, type ActionReply, type AssistantDestination } from '@/lib/assistantRegistry'
import { queryAssistantSchedule } from '@/lib/assistantSchedule'
import { arrangementConstraints } from '@/lib/arrangementRequest'
import { currentPlanMonth, migrateMonthPlans, monthPlanLabel, readMonthPlan } from '@/lib/monthPlan'
import { arrangementDate, queryWatchSchedule, viewingCandidates } from '@/lib/watchArrangement'
import { prepareMonthPlanConfirmation } from '@/lib/assistantMonthPlan'
import { STATUS_LABEL, type SeasonRow } from '@/types'

const unresolved: ActionReply = { kind: 'text', message: '这条请求需要说得更具体。可以分开问，例如「搜灵笼」「灵笼第二季加一集」或「今天我的排期」。' }

function candidates(target: WorkTarget, context: ActionContext, choose?: (row: SeasonRow) => ActionReply): ActionReply {
  const found = assistantMatches(context.rows, target.title, target.season)
  if (choose && found.length === 1) {
    const [{ work, season }] = found
    const exact = [work.title, work.titleOriginal, ...work.aliases, season.label, season.entryTitle, season.sourceTitle,
      ...(season.sourceLinks ?? []).filter(link => link.start == null && link.end == null).map(link => link.title)]
      .some(name => name && literalTitle(name) === literalTitle(target.title))
    if (exact) return choose(found[0])
  }
  return { kind: 'list', requiresSelection: !!choose, message: found.length ? choose ? '请选择要修改的季度' : '番库里的匹配' : '番库中未找到匹配的季度',
    items: found.slice(0, 12).map(row => ({ key: row.season.id, title: assistantTitle(row),
      detail: `${STATUS_LABEL[row.season.status]} · 已看 ${row.season.watchedEps} 集`,
      select: () => choose ? choose(row) : context.openWork(row) })),
    link: { label: '继续检索作品', open: () => context.searchWork(`${target.title}${target.season ? ` 第${target.season}季` : ''}`) },
  }
}

function targetInText(target: WorkTarget, text: string) {
  const title = literalTitle(target.title)
  const ordinals = [...text.matchAll(/第\s*([一二三四五六七八九十两\d]{1,2})\s*季/g)].map(match => asNumber(match[1]))
  const seasonMatches = ordinals.length ? ordinals.every(value => value === target.season) : target.season === null
  return title && literalTitle(text).includes(title) && seasonMatches && !unsupportedChange.test(text)
}

export const assistantFeatureNames = {
  import: '导入作品 / 继续草稿', manual_create: '番名检索与手动添加', library: '番库', history: '观看记录', stats: '观看统计',
  doctor: '番库体检', trash: '回收站', move_send: '设备搬家', move_receive: '接收备份', backup: '备份与恢复', export: 'JSON / CSV 导出',
  pair: '设备配对', sync: '同步设置与状态', refresh: '全库资料刷新', settings: '设置', shortcuts: '快捷键', theme: '外观设置',
  import_settings: '导入来源优先级', assistant_settings: 'AI 模型设置', calendar: '我的周历', month_plan: '本月补番计划',
  draw: '抽卡池', draw_one: '今晚抽一张', popular: '本期热门', discovery: 'Bangumi 发现',
} satisfies Record<import('../../shared/assistant-app-actions.mjs').Feature, string>
const editorNames = { metadata: '编辑资料', history_date: '编辑观看记录日期', season_order: '管理季度顺序', split: '拆分季度', source: '管理条目来源', refresh: '刷新本季资料', delete: '移除条目', related: '查看相关条目', calendar_follow: '管理手动追更' }
function handoff(message: string, destination: AssistantDestination, context: ActionContext): ActionReply {
  return context.openDestination ? { kind: 'handoff', message, label: '继续到番账', open: () => context.openDestination!(destination) } : unresolved
}

export const assistantDataNames: Record<DataFlow, string> = {
  export_json: '下载 JSON 备份', export_csv: '导出 CSV 表格', sync_now: '手动快照同步', sync_setup: '配置口令快照', pair_create: '发起设备配对', pair_join: '输入对方配对码',
  bili_login: 'B 站登录', refresh_all: '刷新全部资料', region_fill: '补全缺失产地', region_review: '复核产地',
}
const auditNames: Record<AuditFlow, string> = { fix_all: '全部可修问题', merge: '同系列合并', dupSeason: '重复季度', twins: '同名季度', dupes: '重复来源季', extras: '番外归属',
  cross: '跨作品主来源冲突', relink: '来源缺失', over: '进度超过集数', doneShort: '看完状态与进度不一致', seasonOrder: '季度顺序', badEpNo: '分集号错位', rescue: '来源残缺' }

function relatedWorks(row: SeasonRow, context: ActionContext): ActionReply {
  return { kind: 'list', message: `${assistantTitle(row)} · 库内关联`, empty: '未记录同系列其他季度或关联来源。',
    items: [...context.rows.filter(other => other.work.id === row.work.id && other.season.id !== row.season.id).map(other => ({ key: other.season.id,
      title: assistantTitle(other), detail: STATUS_LABEL[other.season.status], select: () => context.openWork(other) })),
      ...(row.season.sourceLinks ?? []).map(link => ({ key: link.key, title: link.title, detail: link.start ? `关联分篇 · 第 ${link.start}–${link.end} 集` : '整季关联' }))],
    link: { label: '打开作品详情', open: () => context.openWork(row) } }
}

function prepareBatch(args: BatchTargets, context: ActionContext, change?: BatchValue): ActionReply {
  const workLevel = args.operation === 'merge' || args.operation === 'type' || args.operation === 'region'
  const sameName = (row: SeasonRow, name: string) => searchableNames(row.work,
    { ...row.season, sourceLinks: row.season.sourceLinks?.filter(link => link.start == null && link.end == null) })
    .some(alias => literalTitle(alias) === literalTitle(name))
  const filtered = context.rows.filter(({ work, season }) => (!args.status || season.status === args.status) &&
    (!args.type || work.type === args.type) && (!args.region || work.origin === args.region))
  function chooseAt(index: number, ids: ReadonlySet<string>): ActionReply {
    const target = args.works[index]
    if (!target) {
      const found = filtered.filter(row => !args.works.length || ids.has(workLevel ? row.work.id : row.season.id))
      const workIds = new Set(found.map(row => row.work.id))
      const selected = workLevel ? context.rows.filter(row => workIds.has(row.work.id)) : found
      if (!selected.length || args.operation === 'merge' && workIds.size < 2) return { kind: 'text', message: '没有足够的符合条件的条目。' }
      return handoff(`待核对 ${workIds.size} 部作品、${selected.length} 个季度`,
        { kind: 'batch', operation: args.operation, rows: selected, ...(change && { change }) }, context)
    }
    const matches = assistantMatches(filtered, target.title, target.season)
    const options = workLevel ? [...new Map(matches.map(row => [row.work.id, row])).values()] : matches
    const select = (row: SeasonRow) => chooseAt(index + 1, new Set([...ids, workLevel ? row.work.id : row.season.id]))
    if (options.length === 1 && matches.some(row => sameName(row, target.title))) return select(options[0])
    return { kind: 'list', requiresSelection: true, message: `请选择「${target.title}」对应的${workLevel ? '作品' : '季度'}`,
      items: options.slice(0, 12).map(row => ({ key: row.season.id, title: workLevel ? row.work.title : assistantTitle(row),
        detail: `已看 ${row.season.watchedEps} 集`, select: () => select(row) })), empty: '没有可选的匹配条目。' }
  }
  return chooseAt(0, new Set())
}

export const assistantBindings = [
  bindAction(filterLibrary, (args, context) => {
    const matching = args.title ? assistantMatches(context.rows, args.title, args.season) : context.rows
    const result = matching.filter(({ work, season }) => {
      const year = season.sourceYear === undefined && season.order === 1 ? work.yearSeason : season.sourceYear
      return (args.season == null || assistantSeasonNumber(season) === args.season) &&
        (!args.year || Number(year?.match(/\b\d{4}\b/)?.[0]) === args.year) && (!args.status || season.status === args.status) &&
        (!args.source || primarySourceKey(season) != null && slotOf(season) === args.source ||
          args.source !== 'iqiyi' && season.sourceLinks?.some(link => link.key.startsWith(`${args.source}:`)))
    })
    return { kind: 'list', message: `符合条件的番库季度 · ${result.length}`, empty: '没有找到同时符合所有条件且资料已核实的条目。',
      items: result.slice(0, 25).map(row => ({ key: row.season.id, title: assistantTitle(row), detail: STATUS_LABEL[row.season.status], select: () => context.openWork(row) })) }
  }),
  bindAction(shortcutWorkflow, ({ control }, context) => handoff(control === 'reset' ? '恢复默认快捷键' : `录入快捷键 · ${SHORTCUTS.find(shortcut => shortcut.id === control)!.label}`,
    { kind: 'shortcut', control }, context)),
  bindAction(editMetadata, (args, context) => {
    const matches = assistantMatches(context.rows, args.title, args.season)
    const works = [...new Map(matches.map(row => [row.work.id, row])).values()]
    const choose = (row: SeasonRow) => prepareMetadataEdit(row.work, args)
    if (works.length === 1 && [works[0].work.title, works[0].work.titleOriginal, ...works[0].work.aliases].some(name => name && literalTitle(name) === literalTitle(args.title))) return choose(works[0])
    return { kind: 'list', message: '请选择要修改资料的作品', requiresSelection: true, empty: '番库中没有找到符合条件的作品。',
      items: works.slice(0, 12).map(row => ({ key: row.work.id, title: row.work.title, detail: '此操作作用于整部作品', select: () => choose(row) })) }
  }),
  bindAction(dataWorkflow, ({ operation }, context) => handoff(`继续到「${assistantDataNames[operation]}」`, { kind: 'data', operation }, context)),
  bindAction(auditWorkflow, ({ issue }, context) => handoff(`准备体检预览 · ${auditNames[issue]}`, { kind: 'audit', issue }, context)),
  bindAction(trashWorkflow, async (args, context) => {
    const [works, seasons] = await Promise.all([db.works.filter(work => work.deletedAt != null).toArray(), db.seasonTrash.toArray()])
    const needle = literalTitle(args.title)
    const scope = args.season ? 'season' : args.scope
    const options = [
      ...(scope === 'season' ? [] : works.filter(work => [work.title, work.titleOriginal, ...work.aliases].some(name => name && literalTitle(name) === needle))
        .map(work => ({ scope: 'work' as const, id: work.id, title: work.title, deletedAt: work.deletedAt! }))),
      ...(scope === 'work' ? [] : seasons.filter(entry => {
        const [title, ...suffix] = entry.title.split(' · ')
        return (literalTitle(entry.title) === needle || literalTitle(title) === needle) &&
          (!args.season || suffix.some(label => [...label.matchAll(/第\s*([一二三四五六七八九十两\d]{1,2})\s*季/g)].some(match => asNumber(match[1]) === args.season)))
      }).map(entry => ({ scope: 'season' as const, id: entry.id, title: entry.title, deletedAt: entry.deletedAt }))),
    ]
    const action = args.operation === 'restore' ? '恢复' : '彻底删除'
    const choose = (target: typeof options[number]) => handoff(`到回收站核对${action} · ${target.title}`, { kind: 'trash', operation: args.operation, target }, context)
    if (options.length === 1) return choose(options[0])
    return { kind: 'list', message: `请选择要${action}的回收站条目`, items: options.slice(0, 12).map(target => ({ key: `${target.scope}:${target.id}`,
      title: target.title, detail: `${target.scope === 'work' ? '整部作品' : '单季'} · 删除于 ${beijingDate(target.deletedAt)}`, select: () => choose(target) })),
      empty: '回收站中没有找到这个准确名称或季度。', ...(context.openDestination && { link: { label: '查看回收站', open: () => context.openDestination!({ kind: 'feature', feature: 'trash' }) } }) }
  }),
  bindAction(sourceWorkflow, async (args, context) => {
    if (!assistantMatches(context.rows, args.title, args.season).length) return candidates(args, context)
    const keyword = args.keyword ?? (args.season ? `${args.title} 第${args.season}季` : args.title)
    const requested = args.source === 'youku' ? 'iqiyi' : args.source
    const checks = requested ? [requested] as const : SEARCH_SOURCES
    const results = await Promise.all(checks.map(source => searchSource(source, keyword, context.signal)))
    context.signal.throwIfAborted()
    const items = rankByRelevance(results.flatMap(result => result.items), keyword).filter(item => !args.source || slotOf(item) === args.source)
    return candidates(args, context, row => {
      const available = [...new Map(items.filter(item => !sameSourceItem(row.season, item)).map(item => [sourceItemKey(item), item])).values()].slice(0, 12)
      if (!available.length) return { kind: 'text', message: results.some(result => result.error)
        ? '来源暂时无法完整查询，未找到可核对的其他来源。可以重试或指定平台和候选名称。'
        : '没有找到可核对的其他来源。可补充平台或候选准确片名后重试。' }
      const action = { link: '关联备用来源', compare: '比较来源', switch: '切换主来源' }[args.operation]
      return handoff(`${assistantTitle(row)} · ${action}`, { kind: 'source', operation: args.operation, source: args.source,
        items: args.operation === 'compare' && primarySourceKey(row.season) ? [libraryItem(row.work, row.season), ...available] : available, row }, context)
    })
  }),
  bindAction(unlinkSource, (args, context) => candidates(args, context, row => prepareUnlink(row, args.source, args.linkTitle))),
  bindAction(editWatchDate, async (args, context) => {
    const targets = assistantMatches(context.rows, args.title, args.season)
    const logs = targets.length ? await db.logs.where('seasonId').anyOf(targets.map(row => row.season.id)).toArray() : []
    return candidates(args, context, row => prepareWatchDate(row, logs, args.previous, args.episode, args.next))
  }),
  bindAction(setPreference, (args, context) => {
    const before = args.operation === 'theme' ? undefined : getSourceOrder()
    const detail = args.operation === 'theme' ? `切换主题 → ${THEME_LABEL[args.mode!]}` : args.operation === 'reset_source_order'
      ? `恢复导入来源顺序 · ${DEFAULT_ORDER.map(slot => SLOT_LABEL[slot]).join(' → ')}` : `导入来源 · 将 ${SLOT_LABEL[args.source!]} 移到第 ${args.rank} 位`
    return handoff(detail, { kind: 'preference', args, before }, context)
  }),
  bindAction(manageQueue, (args, context) => {
    const labels = { calendar_add: '加入手动追更', calendar_remove: '移出手动追更', draw_add: '加入抽卡池', draw_remove: '移出抽卡池', draw_one: '按当前卡池实际抽一张', draw_reset: '重洗当前卡池' }
    if (!args.title) return handoff(labels[args.operation], { kind: 'queue', operation: args.operation }, context)
    return candidates({ title: args.title, season: args.season }, context, row => handoff(`${assistantTitle(row)} · ${labels[args.operation]}`,
      { kind: 'queue', operation: args.operation, seasonId: row.season.id }, context))
  }),
  bindAction(appSummary, async ({ section, month }, context) => {
    if (section === 'sync') {
      const sync = getSyncState()
      const last = sync.lastAt ?? readLastSync()
      return { kind: 'list', message: '本机快照同步', items: [{ key: 'sync', title: !syncReady() ? '未配置口令同步' : sync.running ? '正在同步' : sync.error ? '上次同步出现问题' : '未在同步',
        detail: last ? `上次成功：${new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' }).format(last)}` : '尚无成功记录' }],
        ...(context.openDestination && { link: { label: '查看配对和同步详情', open: () => context.openDestination!({ kind: 'feature', feature: 'sync' }) } }) }
    }
    const logs = await db.logs.toArray()
    if (section === 'library') return { kind: 'list', message: '本机番库', items: [
      { key: 'works', title: `${new Set(context.rows.map(row => row.work.id)).size} 部作品` },
      { key: 'seasons', title: `${context.rows.length} 个季度` }, { key: 'logs', title: `${logs.length} 条观看记录` },
    ] }
    const target = month ?? currentPlanMonth()
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(target)) return { kind: 'text', message: '请输入有效的统计月份，例如 2026-12。' }
    const [year, part] = target.split('-').map(Number)
    const endMonth = part === 12 ? `${String(year + 1).padStart(4, '0')}-01` : `${target.slice(0, 5)}${String(part + 1).padStart(2, '0')}`
    const { total, perSeason } = netEpisodes(logs, Date.parse(`${target}-01T00:00:00+08:00`), Date.parse(`${endMonth}-01T00:00:00+08:00`))
    const items = [...perSeason].sort((a, b) => b[1] - a[1]).slice(0, 10).flatMap(([id, n]) => {
      const row = context.rows.find(row => row.season.id === id)
      return row ? [{ key: id, title: assistantTitle(row), detail: `净推进 ${n} 集`, select: () => context.openWork(row) }] : []
    })
    return { kind: 'list', message: `${target} · 净推进 ${total} 集`, empty: total ? '部分记录没有对应的在库季度。' : '没有净推进记录。', items,
      ...(context.openDestination && { link: { label: '打开完整观看回顾', open: () => context.openDestination!({ kind: 'feature', feature: 'stats' }) } }) }
  }),
  bindAction(manualEntry, ({ title }, context) => handoff(`继续检查同名条目，再手动添加「${title}」`, { kind: 'feature', feature: 'manual_create', title }, context)),
  bindAction(appSequence, ({ steps }) => ({ kind: 'sequence', steps, message: `安排了 ${steps.length} 个步骤，将按顺序核对。` })),
  bindAction(openFeature, ({ feature, date }, context) => {
    assistantCalendarDate(date)
    return handoff(`打开${assistantFeatureNames[feature]}${date ? ` · ${date}` : ''}`, { kind: 'feature', feature, date: date ?? undefined }, context)
  }),
  bindAction(openWorkEditor, (args, context) => candidates(args, context, row =>
    args.editor === 'related' ? relatedWorks(row, context) : handoff(`${editorNames[args.editor]} · ${assistantSeasonTitle(row)}`, { kind: 'editor', editor: args.editor, row }, context))),
  bindAction(editWork, (args, context) => candidates(args, context, row => prepareWorkEdit(args, row,
    context.rows.filter(entry => entry.work.id === row.work.id).sort((a, b) => a.season.order - b.season.order).map(entry => entry.season.id)))),
  bindAction(inspectWork, ({ operation, ...target }, context) => {
    const found = assistantMatches(context.rows, target.title, target.season)
    if (found.length !== 1) return candidates(target, context, row => operation === 'related' ? relatedWorks(row, context) : handoff(`查看${assistantTitle(row)}`, { kind: 'editor', editor: operation === 'history' ? 'history_date' : 'related', row }, context))
    const row = found[0]
    if (operation === 'related') return relatedWorks(row, context)
    if (operation === 'detail') return { kind: 'list', message: assistantTitle(row), items: [{ key: row.season.id, title: STATUS_LABEL[row.season.status],
      detail: `已看 ${row.season.watchedEps}${row.season.totalEps == null ? '' : ` / ${row.season.totalEps}`} 集`, select: () => context.openWork(row) }],
      link: { label: '打开完整作品详情', open: () => context.openWork(row) } }
    return db.logs.where('seasonId').equals(row.season.id).toArray().then(logs => ({ kind: 'list' as const,
      message: `${assistantTitle(row)} · 最近观看记录`, empty: '没有观看记录。',
      items: logs.sort((a, b) => (b.watchedAt ?? b.at) - (a.watchedAt ?? a.at)).slice(0, 10).map(log => ({ key: log.id,
        title: beijingDate(log.watchedAt ?? log.at), detail: `${log.fromEp} → ${log.toEp} 集` })),
      ...(context.openDestination && { link: { label: '打开观看记录', open: () => context.openDestination!({ kind: 'editor', editor: 'history_date', row }) } }) }))
  }),
  bindAction(selectLibraryBatch, (args, context) => prepareBatch(args, context)),
  bindAction(applyLibraryBatch, (args, context) => {
    const change = (args.operation === 'progress' || args.operation === 'total'
      ? { mode: args.operation, value: args.count }
      : { mode: args.operation, value: args.change === 'none' ? null : args.change }) as BatchValue
    return prepareBatch(args, context, change)
  }),
  bindAction(findWorks, ({ works }, context) => prepareAssistantCollection(works, false, context.signal)),
  bindAction(collectWorks, ({ works }, context) => prepareAssistantCollection(works, true, context.signal)),
  bindAction(search, (args, context) => candidates(args, context)),
  bindAction(progress, (args, context) => {
    if (context.origin === 'model') {
      const amount = context.text.match(/(多看|多记|少记|少看|加看|加|退回|退|减|[+＋−-])(?:了|上|掉)?\s*([一二三四五六七八九十两\d]{1,2})\s*(?:集|话)?/)
      if (!targetInText(args, context.text) || !amount || args.delta !== asNumber(amount[2]) * (/^(多|加|[+＋])/.test(amount[1]) ? 1 : -1)) return unresolved
    }
    return candidates(args, context, row => {
      const plan = makeProgressPlan(args, row)
      const details = [`已看 ${plan.from} 集 → ${plan.to} 集`, '按今天的操作记录观看进度。']
      if (plan.ending) details.push('到达末集后，等待 3 秒转为看完。如果下一季在想看，也会转为在追。')
      return { kind: 'confirm', message: plan.title, confirmation: { details, commit: () => executeProgressPlan(plan) } }
    })
  }),
  bindAction(setSchedule, (args, context) => {
    if (context.origin === 'model') {
      const day = context.text.match(/(?:星期|周)([一二三四五六日天])/)
      const grounded = args.weekday === null ? /恢复自动/.test(context.text)
        : day && args.weekday === days.indexOf(day[1].replace('天', '日')) + 1
      if (!targetInText(args, context.text) || !/改|调|设|恢复/.test(context.text) || !grounded) return unresolved
    }
    return candidates(args, context, row => {
      const plan = makeSchedulePlan(args, row)
      return { kind: 'confirm', message: plan.title, confirmation: {
        details: [`更新日 · ${weekdayTitle(plan.from)} → ${weekdayTitle(plan.to)}`], commit: () => executeSchedulePlan(plan),
      } }
    })
  }),
  bindAction(schedule, async (args, context) => {
    const date = context.text.match(/今天|明天|本周|(?:星期|周)[一二三四五六日天]/)?.[0]
    const day = date && days.indexOf(date.replace(/^(周|星期)/, '').replace('天', '日')) + 1
    const scope = /平台/.test(context.text) ? 'platform' : /我追|我的|番库/.test(context.text) ? 'mine' : args.scope
    const requested = day ? { ...args, scope, when: null, weekday: day }
      : date ? { ...args, scope, weekday: null, when: (date === '明天' ? 'tomorrow' : date === '本周' ? 'week' : 'today') as typeof args.when }
        : { ...args, scope }
    return { kind: 'schedule', message: scope === 'platform' ? '平台排期' : '我的追更',
      result: await queryAssistantSchedule(requested, context.rows, context.signal) }
  }),
  bindAction(recommend, (_, context) => ({ kind: 'list', message: '可以接着追',
    empty: '没有已确认待看的在追季度。可到周历查看计划和本期热门。',
    items: watchBrief(context.rows).slice(0, 5).map(({ row, pending }) => ({ key: row.season.id, title: assistantTitle(row),
      detail: `待看 ${pending} 集`, select: () => context.openWork(row) })),
  })),
  bindAction(watchArrangement, async (structured, context) => {
    const args = context.origin === 'rule' ? arrangementConstraints(context.text) : structured
    if (!args) {
      return { kind: 'text', message: '请明确要安排哪一天及可用时间，例如「周五只有 40 分钟，优先补月计划，帮我安排」。' }
    }
    const now = Date.now()
    const date = arrangementDate(args, now)
    const [result, planned] = await Promise.all([
      queryWatchSchedule(context.rows, context.signal, now, date),
      migrateMonthPlans().then(() => readMonthPlan(currentPlanMonth(now))),
    ])
    const candidates = viewingCandidates(context.rows, result, new Set(planned.map(entry => entry.seasonId)), args.priority === 'monthPlan')
    return { kind: 'arrangement', message: '观看安排', date, args, schedule: result, candidates }
  }),
  bindAction(readMonthPlanAction, async (_, context) => {
    const month = currentPlanMonth()
    await migrateMonthPlans()
    const planned = new Set((await readMonthPlan(month)).map(entry => entry.seasonId))
    return { kind: 'list', message: `${monthPlanLabel(month)} 补番计划`, empty: '本月计划还没有可显示的季度。',
      items: context.rows.filter(row => planned.has(row.season.id)).map(row => ({ key: row.season.id,
        title: assistantTitle(row), detail: STATUS_LABEL[row.season.status], select: () => context.openWork(row) })) }
  }),
  bindAction(addMonthPlan, async (args, context) => {
    if (context.origin === 'model') {
      const explicit = parseLocalCommand(context.text)
      if (explicit?.kind !== addMonthPlan.id || explicit.args.title !== args.title || explicit.args.season !== args.season) return unresolved
    }
    if (/^(?:这[个部季些]|那[个部季些]|它们?|以上|都|全部)$/.test(args.title)) {
      return { kind: 'text', message: '请说出番名和季度，或从观看安排里勾选要加入的季度。' }
    }
    await migrateMonthPlans()
    const month = currentPlanMonth()
    return candidates(args, context, row => {
      if (row.season.status !== 'watching' && row.season.status !== 'wish') return { kind: 'text', message: '请选择在追或想看的季度。' }
      return { kind: 'confirm', message: `加入 ${monthPlanLabel(month)} 补番计划`, confirmation: prepareMonthPlanConfirmation(month, [row]) }
    })
  }),
  bindAction(unknown, () => unresolved),
]

const seasonLabelPattern = '第([一二三四五六七八九十两0-9]{1,3})季'
function seasonAssertions(text: string, title: string, rows: SeasonRow[], sequenceStep: boolean) {
  const normalized = literalTitle(text)
  const qualifiers = [...normalized.matchAll(new RegExp(seasonLabelPattern, 'g'))]
  if (!qualifiers.length) return []
  const key = literalTitle(title)
  const related = rows.filter(row => [row.work.title, row.work.titleOriginal, ...row.work.aliases].some(alias => alias && literalTitle(alias) === key))
  const aliases = [...new Set([title, ...related.flatMap(row => [row.work.title, row.work.titleOriginal ?? '', ...row.work.aliases])].map(literalTitle).filter(Boolean))]
  const specific = qualifiers.flatMap(match => {
    const position = match.index ?? 0
    const before = normalized.slice(0, position).replace(/(?:[》」』”"']+)?(?:的)?$/, '')
    const after = normalized.slice(position + match[0].length).replace(/^(?:的)?[《「『“"']*/, '')
    return aliases.some(name => before.endsWith(name) || after.startsWith(name)) ? [asNumber(match[1])] : []
  })
  // In a sequence never carry another work's explicit qualifier forward.
  return [...new Set(specific.length || sequenceStep ? specific : qualifiers.map(match => asNumber(match[1])))].filter(n => n > 0)
}

const writes = new Set(appActions.filter(action => action.effect === 'write').map(action => action.id))
const registry = createAssistantRegistry(assistantBindings)
export const assistantRegistry = { ...registry, dispatch(raw: unknown, context: ActionContext) {
  if (context.origin === 'dialogue' && raw && typeof raw === 'object' && 'kind' in raw && typeof raw.kind === 'string' && writes.has(raw.kind)) {
    // Fail closed on explicit non-authorization. Do not infer the requested command, title or amount here.
    if (/^(?:(?:先|请|麻烦你?|千万|暂时|这次|先请)\s*)*(?:不要|别|不用|不必|先不|禁止|无需|只(?:查|看|问|想了解)|仅(?:查|看))/.test(context.text.trim()) ||
      /(?:[，。；！？、,;!?]\s*|(?:但|不过)\s*)(?:先|请|暂时)?(?:不要|别|不用|不必|不用帮我|先不|无需)(?:动|改|写|操作|收录|保存|记|加|减|删|移除|入库|给|帮|把)/.test(context.text)) {
      return Promise.resolve<ActionReply>({ kind: 'text', message: '这句话包含明确的非写入要求，本轮不会修改番库。若有独立的修改请求，请另发一条。' })
    }
    if ('args' in raw && raw.args && typeof raw.args === 'object' && 'season' in raw.args && 'title' in raw.args && typeof raw.args.title === 'string') {
      const ordinals = seasonAssertions(context.text, raw.args.title, context.rows, !!context.sequenceStep)
      if (ordinals.length && (typeof raw.args.season !== 'number' || !ordinals.includes(raw.args.season))) {
        return Promise.resolve<ActionReply>({ kind: 'text', message: '请求的季度与模型选出的季度不一致。未生成修改预览，请核对后重试。' })
      }
    }
  }
  return registry.dispatch(raw, context)
} }

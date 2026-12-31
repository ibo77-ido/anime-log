import { db, moveSeasonTo, renameSeason, setWorkPinned } from '@/db'
import { applyProgress, setResumePoint, setSeasonStatus, setTotalEps } from '@/lib/progress'
import { currentPlanMonth, monthPlanLabel, removeFromMonthPlan } from '@/lib/monthPlan'
import { assistantSeasonTitle, checkContinuation, previewContinuation } from '@/lib/assistant'
import { finishTarget, seasonProgressType } from '@/lib/runstate'
import { newAssistantCommand, saveAssistantCommand } from '@/lib/assistantReceipt'
import { todayText, parseWatchDate } from '@/lib/watchdate'
import { STATUS_LABEL, type SeasonRow } from '@/types'
import type { ActionReply } from '@/lib/assistantRegistry'
import type { WorkEdit } from '../../shared/assistant-app-actions.mjs'

export function assistantCalendarDate(date: string | null) {
  if (date === null) return undefined
  const parsed = parseWatchDate(date)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || parsed?.precision !== 'day' || todayText(new Date(parsed.ts)) !== date) throw new Error('日期无效，请使用真实的年月日。')
  return parsed.ts
}

export function prepareWorkEdit(args: WorkEdit, row: SeasonRow, rows?: SeasonRow[]): ActionReply {
  const { season, work } = row
  const order = args.operation === 'season_position' && rows ? rows.filter(entry => entry.work.id === work.id)
    .sort((a, b) => a.season.order - b.season.order).map(entry => entry.season.id) : []
  const title = assistantSeasonTitle(row)
  const empty = (message: string): ActionReply => ({ kind: 'text', message })
  const command = newAssistantCommand()
  const date = assistantCalendarDate(args.date)
  if (date !== undefined && args.date! > todayText()) return empty('不能补记尚未发生的观看日期。')
  const month = currentPlanMonth()
  const limit = finishTarget(season, work.type)
  const total = seasonProgressType(work.type, season) === 'movie' ? 1 : season.totalEps
  const continuation = args.operation === 'absolute_progress' && total != null && args.value === total && season.status !== 'done'
    ? previewContinuation(row, rows) : undefined
  const numberOf = (n: number | null) => n == null ? '未设定' : `${n} 集`
  const value = {
    absolute_progress: `已看 ${season.watchedEps} 集 → ${args.value} 集${args.date ? ` · 观看日期（本地）${args.date}` : ''}`,
    status: `状态 · ${STATUS_LABEL[season.status]} → ${args.status ? STATUS_LABEL[args.status] : ''}`,
    resume: args.value ? `续看 · 第 ${args.value} 集 ${Math.floor((args.seconds ?? 0) / 60)} 分 ${(args.seconds ?? 0) % 60} 秒` : '清除续看位置',
    total: `总集数 · ${numberOf(season.totalEps)} → ${numberOf(args.value)}`,
    pin: args.pin === 'on' ? '置顶作品' : '取消置顶',
    rename_season: `季度名 · ${season.label} → ${args.text}`,
    season_position: `季度排序 · 第 ${order.indexOf(season.id) + 1} 位 → 第 ${args.value} 位`,
    remove_month_plan: `移出 ${monthPlanLabel(month)} 补番计划，不删除作品`,
  }[args.operation]
  if (args.operation === 'season_position' && (!order.includes(season.id) || !args.value || args.value > order.length)) return empty(`该作品有 ${order.length} 个季度，请指定有效位次。`)
  if (args.operation === 'season_position' && order.indexOf(season.id) + 1 === args.value) return empty('该季度已经在所请求的位次。')
  const details = [value]
  if (args.operation === 'absolute_progress') {
    if (date !== undefined && args.value! < season.watchedEps) return empty('补记不能往回改已看进度。修改旧日志用更正观看日期；纠正当前进度时不要附历史日期。')
    if (args.value === season.watchedEps) return empty('已是这个进度。修改既有记录的日期，请打开观看记录。')
    if (limit != null && args.value! > limit) return empty(`当前最多可记 ${limit} 集，请核对季度或已播集数。`)
    if (continuation) details.push(continuation.detail)
  }
  if (args.operation === 'total' && args.value != null && season.watchedEps > args.value) details.push(`已看进度也会降至 ${args.value} 集。`)
  if (args.operation === 'status' && args.status === 'dropped' && season.watchedEps > 0) details.push(`弃番会将已看 ${season.watchedEps} 集重置为 0。`)
  if (args.operation === 'status' && args.status === 'done' && limit != null) details.push(`标为看完时，已看进度将按作品口径记至 ${Math.max(season.watchedEps, limit)} 集。`)
  return { kind: 'confirm', message: title, confirmation: { details, commit: () => saveAssistantCommand(command,
    [db.seasons, db.works, db.logs, db.monthPlans], async () => {
      const latest = await db.seasons.get(season.id)
      const owner = await db.works.get(work.id)
      if (!latest || !owner || owner.deletedAt || JSON.stringify(latest) !== JSON.stringify(season) ||
          owner.updatedAt !== work.updatedAt || owner.type !== work.type) throw new Error('条目已变化，请重新核对预览。')
      switch (args.operation) {
        case 'absolute_progress': {
          const progress = await applyProgress({ seasonId: season.id, toEp: args.value!, source: 'input', watchedAt: date })
          if (!progress || progress.to !== args.value) throw new Error('没有写入所请求的进度。')
          checkContinuation(progress, continuation)
          return { message: `${title} · 已看 ${progress.to} 集${args.date ? ` · ${args.date}` : ''}`, progress }
        }
        case 'status': await setSeasonStatus(season.id, args.status!); break
        case 'resume': {
          if (!await setResumePoint(season.id, args.value == null ? null : { episode: args.value, seconds: args.seconds! })) throw new Error('续看位置不适用：请选择尚未看完且已播出的集数。')
          break
        }
        case 'total': await setTotalEps(season.id, args.value); break
        case 'pin': await setWorkPinned(work.id, args.pin === 'on'); break
        case 'rename_season': await renameSeason(season.id, args.text!); break
        case 'season_position': {
          const current = (await db.seasons.where('workId').equals(work.id).sortBy('order')).map(entry => entry.id)
          if (current.length !== order.length || current.some((id, i) => id !== order[i])) throw new Error('季度顺序已变化，未修改。请重新核对。')
          if (!await moveSeasonTo(season.id, args.value! - 1)) throw new Error('季度顺序未改动')
          return { message: `${title} · 已移到第 ${args.value} 位` }
        }
        case 'remove_month_plan': {
          if (!await db.monthPlans.get([month, season.id])) return { message: `${title} 不在本月计划中。` }
          await removeFromMonthPlan(month, season.id)
          return { message: `${title} · 已移出 ${monthPlanLabel(month)} 补番计划` }
        }
      }
      const actual = await db.seasons.get(season.id)
      const actualDetail = args.operation === 'status' && actual ? `${STATUS_LABEL[actual.status]} · 已看 ${actual.watchedEps} 集`
        : args.operation === 'total' && actual ? `总集数 ${numberOf(actual.totalEps)} · 已看 ${actual.watchedEps} 集`
        : value.replace(' → ', ' 改为 ')
      return { message: `${title} · ${actualDetail}` }
    }) } }
}

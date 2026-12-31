import { db } from '@/db'
import { adjacentMainSeason, applyProgress, completeProgress, continuationLabel, setSeasonStatus, undoLog } from '@/lib/progress'
import { finishTarget, seasonProgressType } from '@/lib/runstate'
import { clearCompletedResume } from '@/lib/resume'
import { manualContinuation } from '@/lib/seasonContinuation'
import { dateKeyOf, parseWatchDate, todayText, watchDateOf } from '@/lib/watchdate'
import { checkTarget, readTarget, taskTarget, type ProgressBefore, type RecordEffect, type RecordIntent,
  type TaskLine, type TaskRef, type TaskTarget } from '@/lib/assistantTaskPlannerSnapshot'
import { STATUS_LABEL, type Season, type SeasonRow } from '@/types'

function beforeOf(s: Season): ProgressBefore {
  const { watchedEps, status, prevStatus, startedAt, lastWatchedAt, finishedAt, resume } = s
  return { watchedEps, status, prevStatus, startedAt, lastWatchedAt, finishedAt, resume }
}

async function following(row: SeasonRow) {
  const siblings = await db.seasons.where('workId').equals(row.work.id).toArray()
  return adjacentMainSeason(row.season.id, siblings, row.work.type)
}

async function evidenceFor(seasonId: string, date: string) {
  const logs = (await db.logs.where('seasonId').equals(seasonId).toArray())
    .filter(log => log.source !== 'reset' && log.source !== 'fix').sort((a, b) => b.at - a.at)
  const related = date ? logs.filter(log => dateKeyOf(watchDateOf(log)).startsWith(date)) : []
  const relevant = related.length ? related : logs.slice(0, 1)
  // 只持久化预览所展示的记录及其版本，不复制整季日志。
  const existing = relevant.map(log => `${dateKeyOf(watchDateOf(log))} · ${log.fromEp} → ${log.toEp} 集`)
  const evidence = JSON.stringify([logs.length, ...relevant.map(log => [log.id, log.updatedAt, log.at, log.watchedAt, log.datePrecision, log.fromEp, log.toEp])])
  return { existing, evidence, sameDate: related.length > 0 }
}

export async function previewRecord(line: TaskLine, row: SeasonRow, intent: RecordIntent) {
  const { season, work } = row
  const { mode, date, value = 0 } = intent
  const from = season.watchedEps
  const limit = finishTarget(season, work.type)
  const total = seasonProgressType(work.type, season) === 'movie' ? 1 : season.totalEps
  const to = mode === 'finish' ? total ?? from : mode === 'absolute' ? value : from + value
  const complete = total != null && to === total && to > from
  const wd = parseWatchDate(date)
  const { existing, evidence, sameDate } = await evidenceFor(season.id, date)
  const next = complete ? await following(row) : undefined
  const linked = next && taskTarget({ ...row, season: next })
  line.preview = { from, to, complete, next: linked, existing, evidence, at: wd?.ts ?? 0 }
  const statusOnly = mode === 'finish' && to === from
  const action = mode === 'finish' ? (total == null ? '总集数未知，只改状态' : '标为看完')
    : mode === 'absolute' ? `记至第 ${to} 集` : `增加 ${value} 集`
  const after = mode === 'finish' || complete ? 'done' : season.status === 'wish' ? 'watching' : season.status
  line.detail = `${action} · ${from} → ${to} 集 · ${STATUS_LABEL[season.status]}${after !== season.status ? ` → ${STATUS_LABEL[after]}` : ''}`
  if (clearCompletedResume(season, to, after, 0).resume === null) line.detail += `；清除第 ${season.resume!.episode} 集的续看点`
  if (complete) {
    line.detail += '，自动看完'
    if (next?.status === 'wish') {
      const label = continuationLabel(next)
      line.detail += manualContinuation() ? `，由你决定是否开始「${label}」，本次不改下一季` : `，联动「${label}」想看 → 在追`
    }
  }
  if (!wd || dateKeyOf(wd) !== date) line.blocked = '请填写有效的本地观看日期。'
  else if (date > todayText()) line.blocked = '不能记录未来的观看日期。'
  else if (statusOnly && wd.precision !== 'day') line.blocked = '只改状态时无法保留月或年精度，请指定具体日期。'
  else if (season.status === 'dropped') line.blocked = '已弃番，请在详情核对状态。'
  else if (season.status === 'done' || (!statusOnly && to <= from)) line.blocked = '已有该进度或已看完，不再补记。若日期有误，请更正已有日志。'
  else if (mode === 'finish' && total == null && limit != null && limit > from) line.blocked = '总集数未知，不能把已播当作末集。请明确记至第几集。'
  else if (limit != null && to > limit) line.blocked = `最多可记 ${limit} 集，请核对已播或总集数。`
  else if ((intent.backfill || date !== todayText()) && sameDate && mode === 'delta') {
    line.selected = false
    line.detail += '；该日期已有记录，确认是额外观看后再勾选'
  }
  if (line.blocked) line.selected = false
}

export function selectionConflict(lines: TaskLine[]) {
  const ids = new Set<string>()
  for (const line of lines) {
    if (!line.target || line.blocked || !line.preview || !line.intent) return '请先核对全部选中行。'
    const id = line.target.seasonId
    if (ids.has(id)) return '同一季度被重复选择，请只保留一行或分开核对。'
    ids.add(id)
  }
  if (lines.some(line => line.preview?.next && ids.has(line.preview.next.seasonId))) {
    return '选中行包含下一季联动，请先单独确认一季，再重新核对其余行。'
  }
}

async function currentTarget(ref: TaskRef) {
  const row = await readTarget(ref)
  if (!row) throw new Error(`「${ref.title}」回读失败，本次未提交。`)
  return taskTarget(row)
}

/** 先统一预检，写完再统一回读，避免同一作品的 updatedAt 被前一行推进。 */
export async function writeRecords(lines: TaskLine[]): Promise<RecordEffect[]> {
  const conflict = selectionConflict(lines)
  if (conflict) throw new Error(conflict)
  const checked = []
  for (const line of lines) {
    const row = await checkTarget(line.target!)
    const fresh = { ...line }
    const manual = manualContinuation()
    await previewRecord(fresh, row, line.intent!)
    if (fresh.blocked || manual !== manualContinuation() || fresh.detail !== line.detail || JSON.stringify(fresh.preview) !== JSON.stringify(line.preview)) {
      throw new Error(`「${line.target!.title}」日期、日志或下一季已变化，请重新核对。`)
    }
    const next = line.preview!.next && await checkTarget(line.preview!.next)
    checked.push({ line, row, next, manual })
  }
  const effects: RecordEffect[] = []
  for (const { line, row, next, manual } of checked) {
    const { from, to, at, complete } = line.preview!
    const { date } = line.intent!
    const backfill = line.intent!.backfill || date !== todayText()
    const target = line.target!
    const effect: RecordEffect = { target, before: beforeOf(row.season), message: '' }
    const seasonId = target.seasonId
    if (to === from) {
      // 原生未知集数的看完只变状态。绝不把已播数猜成总集数或生成虚构日志。
      await setSeasonStatus(seasonId, 'done', 'input')
      // 状态行没有观看日志，直接保留已核对的日精度时间，操作版本仍由原生状态接口生成。
      await db.seasons.update(seasonId, { finishedAt: at })
    } else {
      const wd = parseWatchDate(date)!
      const result = await applyProgress({ seasonId, toEp: to, source: backfill ? 'backfill' : 'input',
        watchedAt: backfill ? at : undefined, datePrecision: wd.precision })
      if (!result || result.from !== from || result.to !== to || result.atEnd !== complete) throw new Error('进度与预览不符，本次未提交。')
      effect.log = await db.logs.get(result.logId)
      if (!effect.log || dateKeyOf(watchDateOf(effect.log)) !== date) throw new Error('观看日期已变化，请重新核对。')
      // 批量确认的联动不能跨越事务，否则下一季可能在延时窗口中被替换。
      if (complete) {
        const completion = await completeProgress(result.logId, undefined, result.continuation)
        if (!completion || completion.next?.id !== next?.season.id ||
          (completion.next?.startedVersion != null) !== (!manual && next?.season.status === 'wish') ||
          !!completion.next?.manual !== (manual && next?.season.status === 'wish')) throw new Error('自动完结接续与预览不符。')
        effect.completion = completion
        if (next && completion.next?.startedVersion != null) effect.linked = { target: taskTarget(next), before: beforeOf(next.season) }
      }
    }
    const actual = await db.seasons.get(seasonId)
    if (!actual || actual.watchedEps !== to || ((complete || from === to) && actual.status !== 'done')) throw new Error('进度回读与预览不符。')
    effect.message = `${target.title} · ${date} · ${from === to ? '仅修改状态' : `${from} → ${to} 集`} · ${STATUS_LABEL[actual.status]}`
    if (effect.linked) effect.message += `；联动「${effect.completion!.next!.label}」转为在追`
    if (effect.completion?.next?.manual) effect.message += '，未改下一季'
    effects.push(effect)
  }
  for (const effect of effects) {
    effect.target = await currentTarget(effect.target)
    if (effect.linked) effect.linked.target = await currentTarget(effect.linked.target)
  }
  return effects
}

async function restoreFields(target: TaskTarget, before: ProgressBefore) {
  const current = (await db.seasons.get(target.seasonId))!
  const version = Math.max(Date.now(), (current.progressAt ?? current.updatedAt) + 1)
  const resume = JSON.stringify(current.resume) !== JSON.stringify(before.resume)
    ? { resume: before.resume ?? null, resumeAt: Math.max(version, (current.resumeAt ?? 0) + 1) } : {}
  // undoLog 负责删除日志和同步墓碑；补回原生撤销未保存的初始状态、三个时间与续看点。
  await db.seasons.update(current.id, { ...before, ...resume, updatedAt: version, progressAt: version })
  await db.works.update(target.workId, { updatedAt: version })
}

export async function reverseRecords(effects: RecordEffect[]) {
  for (const { target, log, linked } of effects) {
    await checkTarget(target)
    if (linked) await checkTarget(linked.target)
    if (log && JSON.stringify(await db.logs.get(log.id)) !== JSON.stringify(log)) throw new Error('观看日志已变化，请到详情核对。')
  }
  for (const { target, before, log, completion, linked } of effects) {
    if (log && !await undoLog(log.id, completion)) throw new Error('进度已变化，未撤销。')
    await restoreFields(target, before)
    if (linked) await restoreFields(linked.target, linked.before)
  }
}

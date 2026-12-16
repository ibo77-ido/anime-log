import { db, updateWorkInfo, type WorkInfoPatch } from '@/db'
import { assistantSeasonTitle } from '@/lib/assistant'
import { assistantCalendarDate } from '@/lib/assistantWork'
import { newAssistantCommand, saveAssistantCommand } from '@/lib/assistantReceipt'
import { unlinkSeasonSource } from '@/lib/libraryIdentity'
import { setLogWatchDate } from '@/lib/progress'
import { watchDateOf } from '@/lib/watchdate'
import { beijingDate } from '@/lib/updateCalendar'
import { SLOT_LABEL } from '@/lib/sourcePrefs'
import { literalTitle } from '../../shared/search-title.mjs'
import type { MetadataEdit, WorkflowSource } from '../../shared/assistant-app-actions.mjs'
import type { ActionReply } from '@/lib/assistantRegistry'
import { REGION_LABEL, TYPE_LABEL, type ProgressLog, type SeasonRow, type SourceLink, type Work } from '@/types'

function displaySource(link: SourceLink) {
  const prefix = link.key.split(':')[0] as keyof typeof SLOT_LABEL
  return `${SLOT_LABEL[prefix] ?? prefix} · ${link.title}${link.start != null ? `（分篇 ${link.start}–${link.end}）` : ''}`
}

export function prepareUnlink(row: SeasonRow, source: WorkflowSource | null, label: string | null): ActionReply {
  const { season, work } = row
  // Old aggregated keys do not say which website produced the result. Do not equate iqiyi with Youku.
  const pool = (season.sourceLinks ?? []).filter(link => !label || literalTitle(label) === literalTitle(link.title))
  const direct = pool.filter(link => !source || link.key.startsWith(`${source}:`) && source !== 'iqiyi')
  const choices = source === 'youku' || source === 'iqiyi' ? pool.filter(link => link.key.startsWith('iqiyi:')) : direct
  const choose = (link: SourceLink): ActionReply => {
    const command = newAssistantCommand()
    return { kind: 'confirm', message: `${assistantSeasonTitle(row)} · 解除关联`, confirmation: {
      details: [displaySource(link), '主来源、已看进度和观看记录保留。'],
      commit: () => saveAssistantCommand(command, [db.works, db.seasons], async () => {
        await unlinkSeasonSource(work.id, season.id, link.key, link, season.sourceLinkAt?.[link.key])
        return { message: `${assistantSeasonTitle(row)} · 已解除「${link.title}」关联` }
      }),
    } }
  }
  if (choices.length === 1 && direct.length === 1) return choose(choices[0])
  return { kind: 'list', message: `${assistantSeasonTitle(row)} · 请选择要解除的关联`, items: choices.map(link => ({ key: link.key,
    title: displaySource(link), detail: source === 'iqiyi' || source === 'youku' ? '旧来源数据不能仅凭平台名区分，请核对条目' : undefined, select: () => choose(link),
  })), empty: '没有找到符合条件的备用来源。主来源不是备用关联，不能在这里解除。' }
}

export function prepareWatchDate(row: SeasonRow, logs: ProgressLog[], previous: string | null, episode: number | null, next: string): ActionReply {
  const at = assistantCalendarDate(next)!
  if (previous) assistantCalendarDate(previous)
  if (next > beijingDate(Date.now())) return { kind: 'text', message: '观看日期不能改到未来。' }
  const selected = logs.filter(log => log.seasonId === row.season.id && log.source !== 'reset' && log.source !== 'fix' &&
    (episode === null || log.toEp === episode) && (previous === null || beijingDate(watchDateOf(log).ts) === previous))
    .sort((a, b) => watchDateOf(b).ts - watchDateOf(a).ts || b.at - a.at)
  const describe = (log: ProgressLog) => `${beijingDate(watchDateOf(log).ts)} · ${log.fromEp} → ${log.toEp} 集`
  const choose = (log: ProgressLog): ActionReply => {
    const command = newAssistantCommand()
    return { kind: 'confirm', message: `${assistantSeasonTitle(row)} · 更正观看日期`, confirmation: {
      details: [`${describe(log)} → ${next}`, '只改现有日志日期，不新增观看集数。'],
      commit: () => saveAssistantCommand(command, [db.works, db.seasons, db.logs], async () => {
        const [current, season, work] = await Promise.all([db.logs.get(log.id), db.seasons.get(log.seasonId), db.works.get(row.work.id)])
        if (!work || work.deletedAt || season?.workId !== work.id || JSON.stringify(current) !== JSON.stringify(log)) throw new Error('观看记录已变化，未修改。请重新核对。')
        await setLogWatchDate(log.id, at, 'day')
        return { message: `${assistantSeasonTitle(row)} · 已将 ${log.fromEp} → ${log.toEp} 集的观看日期改为 ${next}` }
      }),
    } }
  }
  if (selected.length === 1 && (previous !== null || episode !== null)) return choose(selected[0])
  return { kind: 'list', message: '请选择要更正的观看记录', items: selected.slice(0, 15).map(log => ({ key: log.id, title: describe(log), select: () => choose(log) })),
    empty: '没有找到符合原日期或集数的观看记录。若要添加新记录，请使用补记。' }
}

export function prepareMetadataEdit(work: Work, { field, value }: MetadataEdit): ActionReply {
  const command = newAssistantCommand()
  let patch: WorkInfoPatch
  let change: string
  switch (field) {
    case 'title': patch = { title: value! }; change = `名字 · ${work.title} → ${value}`; break
    case 'original': patch = { titleOriginal: value }; change = `原名 · ${work.titleOriginal ?? '未设置'} → ${value ?? '未设置'}`; break
    case 'aliases': {
      const aliases = [...new Set((value ?? '').split(/[,，、]+/).map(name => name.trim()).filter(Boolean))]
      patch = { aliases }
      change = `别名 · ${work.aliases.join('、') || '无'} → ${aliases.join('、') || '无'}`
      break
    }
    case 'type': {
      const type = value as Work['type']
      patch = { type }; change = `类型 · ${TYPE_LABEL[work.type]} → ${TYPE_LABEL[type]}`; break
    }
    case 'origin': {
      const origin = value as NonNullable<Work['origin']> | null
      patch = { origin }; change = `产地 · ${work.origin ? REGION_LABEL[work.origin] : '未标注'} → ${origin ? REGION_LABEL[origin] : '未标注'}`; break
    }
  }
  return { kind: 'confirm', message: `${work.title} · 编辑作品资料`, confirmation: {
    details: [change, '此次修改应用于整部作品。'],
    commit: () => saveAssistantCommand(command, [db.works], async () => {
      const current = await db.works.get(work.id)
      if (!current || current.deletedAt || JSON.stringify(current) !== JSON.stringify(work)) throw new Error('作品资料已变化，请重新核对。')
      await updateWorkInfo(work.id, patch)
      return { message: `${work.title} · ${change}` }
    }),
  } }
}

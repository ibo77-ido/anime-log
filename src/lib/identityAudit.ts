import { primarySourceKey } from '@/lib/source'
import type { Season, Work } from '@/types'

export interface IdentityWarning {
  kind: 'duplicateWorkId' | 'duplicateSeasonId' | 'missingWork' | 'sourceConflict' | 'invalidRange' | 'invalidSourceKey'
  message: string
  workIds: string[]
  seasonIds: string[]
  sourceKey?: string
}

/**
 * 仅检查传入数据的身份一致性，不读写数据库、不查询来源、不判断剧情内容相同。
 * sourceLinks 内嵌于所属季度，并不引用另一条本地季度，因此不检查“目标季度缺失”。
 */
export function identityAudit(works: readonly Work[], seasons: readonly Season[]): IdentityWarning[] {
  const warnings: IdentityWarning[] = []
  const workIds = new Set(works.map(work => work.id))
  const liveWorkIds = new Set(works.filter(work => !work.deletedAt).map(work => work.id))

  for (const [items, kind, label] of [
    [works, 'duplicateWorkId', '作品'],
    [seasons, 'duplicateSeasonId', '季度'],
  ] as const) {
    const counts = new Map<string, number>()
    for (const item of items) counts.set(item.id, (counts.get(item.id) ?? 0) + 1)
    const owners = new Map<string, Set<string>>()
    if (kind === 'duplicateSeasonId') {
      for (const { id, workId } of seasons) {
        if ((counts.get(id) ?? 0) < 2) continue
        const ids = owners.get(id) ?? new Set<string>()
        ids.add(workId)
        owners.set(id, ids)
      }
    }
    for (const [id, count] of counts) {
      if (count < 2) continue
      warnings.push({
        kind, message: `${label} ID「${id}」在输入中出现 ${count} 次，无法唯一定位。`,
        workIds: kind === 'duplicateWorkId' ? [id] : [...(owners.get(id) ?? [])],
        seasonIds: kind === 'duplicateSeasonId' ? [id] : [],
      })
    }
  }

  const sources = new Map<string, { season: Season; count: number }[]>()
  for (const season of seasons) {
    if (!workIds.has(season.workId)) {
      warnings.push({
        kind: 'missingWork', message: `季度「${season.id}」的所属作品「${season.workId}」不存在。`,
        workIds: [season.workId], seasonIds: [season.id],
      })
    }
    // 孤儿与回收站季度也检查关联字段，但不参与在库来源冲突。
    const live = liveWorkIds.has(season.workId)
    const keys = new Map<string, number>()
    const primary = live ? primarySourceKey(season) : null
    if (primary) keys.set(primary, 1)
    for (const [linkIndex, link] of (season.sourceLinks ?? []).entries()) {
      const { key, start, end } = link
      const numeric = typeof key === 'string' ? /^(?:bili|bgm|iqiyi):([1-9][0-9]*)$/.exec(key) : null
      const valid = numeric ? Number.isSafeInteger(Number(numeric[1]))
        : typeof key === 'string' && /^tencent:[A-Za-z0-9]{5,40}$/.test(key)
      if (!valid) {
        warnings.push({
          kind: 'invalidSourceKey',
          message: `季度「${season.id}」第 ${linkIndex + 1} 条关联的来源键「${key ?? ''}」缺失或格式无效。`,
          workIds: [season.workId], seasonIds: [season.id], sourceKey: typeof key === 'string' ? key : undefined,
        })
      } else if (live) {
        keys.set(key, (keys.get(key) ?? 0) + 1)
      }
      if (start === undefined && end === undefined) continue
      if (start === undefined || end === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 1 || end < start || (season.totalEps != null && end > season.totalEps)) {
        warnings.push({
          kind: 'invalidRange',
          message: `季度「${season.id}」第 ${linkIndex + 1} 条关联「${link.key}」的映射范围 ${String(start)}–${String(end)} 无效或超过总集数 ${season.totalEps ?? '未知'}。`,
          workIds: [season.workId], seasonIds: [season.id], sourceKey: link.key,
        })
      }
    }
    for (const [key, count] of keys) {
      const entries = sources.get(key) ?? []
      entries.push({ season, count })
      sources.set(key, entries)
    }
  }

  for (const [key, entries] of sources) {
    const crossSeason = entries.length > 1
    if (!crossSeason && entries[0].count === 1) continue
    warnings.push({
      kind: 'sourceConflict',
      message: `来源键「${key}」${crossSeason ? '被多个季度记录使用' : '在同一季度的主来源或关联中重复出现'}。这是身份数据警告，不证明内容相同，请人工核对。`,
      workIds: [...new Set(entries.map(entry => entry.season.workId))],
      seasonIds: [...new Set(entries.map(entry => entry.season.id))], sourceKey: key,
    })
  }
  return warnings
}

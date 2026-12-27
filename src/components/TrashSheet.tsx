import AskAssistant from '@/components/AskAssistant'
import { useEffect, useRef, useState } from 'react'
import { db, purgeSeason, purgeWork, restoreSeason, restoreWork } from '@/db'
import { useLive } from '@/lib/useLive'

import type { AssistantDestination } from '@/lib/assistantRegistry'

interface Props {
  requested?: Extract<AssistantDestination, { kind: 'trash' }>
  onClose: () => void
  onToast: (message: string) => void
}

/** 删除后保留多久自动清 */
const KEEP_DAYS = 7

function daysLeft(deletedAt: number): number {
  const passed = (Date.now() - deletedAt) / 86400_000
  return Math.max(0, Math.ceil(KEEP_DAYS - passed))
}

/**
 * 回收站。之前只有「删除」没有入口回来——数据其实一直在库里（软删除），
 * 只是没人能看见。这里补上：恢复、彻底删除，并写清还剩几天。
 *
 * 单季删除也走这里：删掉的季连进度日志一起存成快照，
 * 恢复时按原来的 id 写回，看过的集数一条不少。
 */
export default function TrashSheet({ onClose, onToast, requested }: Props) {
  const works = useLive(() => db.works.filter((w) => !!w.deletedAt).toArray())
  const seasons = useLive(() => db.seasonTrash.toArray())
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const control = useRef<HTMLButtonElement>(null)
  const [viewAll, setViewAll] = useState(false)
  const target = viewAll ? undefined : requested?.target
  const matches = (scope: 'work' | 'season', id: string, deletedAt: number | null) => !target || target.scope === scope && target.id === id && target.deletedAt === deletedAt
  const sortedWorks = (works ?? []).filter(w => matches('work', w.id, w.deletedAt)).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
  const sortedSeasons = (seasons ?? []).filter(s => matches('season', s.id, s.deletedAt)).sort((a, b) => b.deletedAt - a.deletedAt)
  const available = !!(sortedWorks.length || sortedSeasons.length)
  useEffect(() => { if (target && available) control.current?.focus({ preventScroll: true }) }, [target, available])

  async function applyTarget(scope: 'work' | 'season', id: string, write: () => Promise<boolean | void>) {
    try {
      return await db.transaction('rw', [db.works, db.seasons, db.seasonTrash, db.logs, db.graves, db.relations, db.personalPlans], async () => {
        const record = scope === 'work' ? await db.works.get(id) : await db.seasonTrash.get(id)
        if (record?.deletedAt == null || target && (target.id !== id || target.scope !== scope || target.deletedAt !== record.deletedAt)) throw new Error('回收站记录已变化，未操作。请重新核对。')
        return (await write()) !== false
      })
    } catch (error) { onToast(error instanceof Error ? error.message : '回收站操作未完成'); return false }
  }
  const restoreW = async (id: string, title: string) => {
    if (!await applyTarget('work', id, () => restoreWork(id))) return
    setConfirmId(null)
    onToast(`已恢复 · ${title}`)
  }

  const purgeW = async (id: string, title: string) => {
    if (confirmId !== id) {
      setConfirmId(id)
      return
    }
    if (!await applyTarget('work', id, () => purgeWork(id))) return
    setConfirmId(null)
    onToast(`已彻底删除 · ${title}`)
  }

  const restoreS = async (id: string, title: string) => {
    if (!await applyTarget('season', id, async () => {
      const result = await restoreSeason(id)
      if (!result.ok) throw new Error(result.reason ?? '未恢复')
    })) return
    setConfirmId(null)
    onToast(`已恢复 · ${title}`)
  }

  const purgeS = async (id: string, title: string) => {
    if (confirmId !== id) {
      setConfirmId(id)
      return
    }
    if (!await applyTarget('season', id, () => purgeSeason(id))) return
    setConfirmId(null)
    onToast(`已彻底删除 · ${title}`)
  }

  return (
    <div className="merge-confirm-mask" onClick={onClose}>
      <div className="merge-confirm trash-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="trash-head">
          <h3>回收站</h3><AskAssistant modal scope={{kind:'native',label:'回收站 · 仅操作说明',ids:[]}} />
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">
          删掉的作品和单季先在这里躺 {KEEP_DAYS} 天，到期自动清除。恢复后回到原来的分类，进度和观看记录都不变。
        </p>

        {target && <p className="merge-confirm-hint">待核对{requested?.operation === 'restore' ? '恢复' : '彻底删除'}：{target.title}。
          <button type="button" className="data-btn" onClick={() => { setConfirmId(null); setViewAll(true) }}>查看完整回收站</button>
        </p>}
        <div className="trash-list">
          {sortedWorks.length > 0 && <p className="trash-sec">作品 · {sortedWorks.length}</p>}
          {sortedWorks.map((w) => (
            <div key={w.id} className="trash-row">
              <div className="trash-info">
                <span className="trash-name">{w.title}</span>
                <span className="trash-meta">
                  还剩 {daysLeft(w.deletedAt ?? Date.now())} 天
                </span>
              </div>
              <button ref={target && requested?.operation === 'restore' ? control : undefined} className="data-btn" onClick={() => restoreW(w.id, w.title)}>
                恢复
              </button>
              <button
                className={`data-btn${confirmId === w.id ? ' danger' : ''}`}
                ref={target && requested?.operation === 'purge' ? control : undefined}
                onClick={() => purgeW(w.id, w.title)}
                onBlur={() => setConfirmId(null)}
              >
                {confirmId === w.id ? '确认删除' : '删除'}
              </button>
            </div>
          ))}

          {sortedSeasons.length > 0 && <p className="trash-sec">单季 · {sortedSeasons.length}</p>}
          {sortedSeasons.map((s) => (
            <div key={s.id} className="trash-row" data-season-trash={s.id}>
              <div className="trash-info">
                <span className="trash-name">{s.title}</span>
                <span className="trash-meta">
                  {s.logs.length ? `带 ${s.logs.length} 条观看记录` : '没有观看记录'} · 还剩{' '}
                  {daysLeft(s.deletedAt)} 天
                </span>
              </div>
              <button ref={target && requested?.operation === 'restore' ? control : undefined} className="data-btn" onClick={() => restoreS(s.id, s.title)}>
                恢复
              </button>
              <button
                className={`data-btn${confirmId === s.id ? ' danger' : ''}`}
                ref={target && requested?.operation === 'purge' ? control : undefined}
                onClick={() => purgeS(s.id, s.title)}
                onBlur={() => setConfirmId(null)}
              >
                {confirmId === s.id ? '确认删除' : '删除'}
              </button>
            </div>
          ))}

          {sortedWorks.length === 0 && sortedSeasons.length === 0 && (
            <p className="merge-empty">{!works || !seasons ? '正在读取回收站…' : target ? '指定条目已变化或不在回收站，未执行操作。' : '回收站是空的。'}</p>
          )}
        </div>

        <p className="trash-warn">
          「删除」是彻底删除，作品、它的季度和进度记录一起消失。单季删掉后作品本身还在，恢复季之后照旧显示。
        </p>
      </div>
    </div>
  )
}

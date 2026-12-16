import { useState } from 'react'
import { TYPE_ORDER } from '@/lib/sort'
import { REGION_LABEL, TYPE_LABEL } from '@/types'
import type { MediaType, Region, Work } from '@/types'
import type { WorkInfoPatch } from '@/db'

interface Props {
  work: Work
  onClose: () => void
  onSave: (patch: WorkInfoPatch) => Promise<void>
}

/**
 * 改条目的名字。之前加错了名字只能删掉重建，进度跟着一起没；
 * 这里只改资料，不动季和进度。
 */
export default function EditSheet({ work, onClose, onSave }: Props) {
  const [title, setTitle] = useState(work.title)
  const [original, setOriginal] = useState(work.titleOriginal ?? '')
  const [aliasText, setAliasText] = useState(work.aliases.join('，'))
  const [type, setType] = useState<MediaType>(work.type)
  const [origin, setOrigin] = useState<Region | null | undefined>(undefined)
  const [saving, setSaving] = useState(false)

  const dirty =
    title.trim() !== work.title ||
    original.trim() !== (work.titleOriginal ?? '') ||
    aliasText !== work.aliases.join('，') ||
    type !== work.type ||
    origin !== undefined

  const save = async () => {
    if (!title.trim() || saving) return
    setSaving(true)
    try {
      await onSave({
        title: title.trim(),
        titleOriginal: original.trim() || null,
        aliases: aliasText.split(/[,，、\s]+/).filter(Boolean),
        type,
        origin,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="merge-confirm-mask" onClick={onClose}>
      <div className="merge-confirm edit-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="trash-head">
          <h3>编辑资料</h3>
          <button className="merge-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="merge-confirm-hint">
          只改资料，不动季度和进度。改完名字如果要重新归组，用组头「⋯」里的合并同系列。
        </p>

        <label className="edit-field">
          <span>名字</span>
          <input
            className="data-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="必填"
            autoFocus
          />
        </label>

        <label className="edit-field">
          <span>原名</span>
          <input
            className="data-input"
            value={original}
            onChange={(e) => setOriginal(e.target.value)}
            placeholder="日文原名，可留空"
          />
        </label>

        <label className="edit-field">
          <span>别名</span>
          <input
            className="data-input"
            value={aliasText}
            onChange={(e) => setAliasText(e.target.value)}
            placeholder="多个用逗号隔开，搜索时也能搜到"
          />
        </label>

        <div className="edit-field">
          <span>类型</span>
          <div className="batch-chips">
            {TYPE_ORDER.map((t) => (
              <button
                key={t}
                className={`batch-chip${type === t ? ' on' : ''}`}
                onClick={() => setType(t)}
              >
                {TYPE_LABEL[t]}
              </button>
            ))}
          </div>
        </div>

        <label className="edit-field">
          <span>产地</span>
          <select className="data-input" value={(origin === undefined ? work.origin : origin) ?? ''}
            onChange={(e) => setOrigin((e.target.value || null) as Region | null)}>
            <option value="">未标注</option>
            {(Object.keys(REGION_LABEL) as Region[]).map((r) => <option key={r} value={r}>{REGION_LABEL[r]}</option>)}
          </select>
        </label>

        <button
          className="imp-go edit-save"
          disabled={!title.trim() || !dirty || saving}
          onClick={save}
        >
          {!dirty ? '没有改动' : saving ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  )
}

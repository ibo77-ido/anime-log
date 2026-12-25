import AskAssistant from './AskAssistant'
import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import AssistantSubscriptions from './AssistantSubscriptions'
import AssistantModelSettings from './AssistantModelSettings'
import ShortcutPanel from './ShortcutSettings'
import DataSheet from './DataSheet'
import type { MoveStart } from './MoveWizard'
import ImportSheet from './ImportSheet'
import type { DataFlow, ShortcutControl } from '../../shared/assistant-app-actions.mjs'
import type { ShortcutMap } from '@/lib/shortcuts'
import type { RegionSuggestion } from '@/lib/backfillRegion'
import type { ParsedRow } from '@/lib/importer'
import type { BiliItem, SeasonRow } from '@/types'

/**
 * 设置面板。
 *
 * 顶栏以前挤着「导入 / 选择 / 数据 / 设置」四个入口，窄屏上正好把搜索框挤走。
 * 现在把它们收成两枚：选择、设置。设置里包含模型配置和原有分区——
 * 快捷键（本地面板）、数据（原「数据与同步」面板）、导入（原「批量导入」面板）。
 * 后两者都以 embedded 方式渲染，不再各自带一层全屏遮罩。
 */
export type SettingsTab = 'shortcuts' | 'data' | 'import' | 'assistant'

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'shortcuts', label: '快捷键' },
  { id: 'data', label: '数据' },
  { id: 'import', label: '导入' },
  { id: 'assistant', label: 'AI 助手' },
]

interface Props {
  rows?: SeasonRow[]
  onOpenCalendar?: (date: string) => void
  dataOperation?: DataFlow
  requestedShortcut?: ShortcutControl
  dataSection?: 'backup' | 'sync' | 'refresh' | 'import'
  tab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
  /** 关闭整块设置。写入库的当口由上层拦掉，这里不管。 */
  onClose: () => void
  shortcuts: ShortcutMap
  onShortcutsChange: (value: ShortcutMap) => void

  onToast: (message: string) => void
  onOpenDoctor: () => void
  onOpenMove: (start: MoveStart) => void
  onOpenHistory: () => void
  onReviewRegion: (suggestions: RegionSuggestion[]) => void

  /** 每次从外部打开导入页就 +1，用来重建面板、重新读草稿 */
  importKey: number
  importWriting: RefObject<boolean>
  onSubmitImport: (list: ParsedRow[]) => void
  onImportDone: (seasons: number, works: number) => void
  inLibrary: (item: BiliItem) => boolean
}

export default function SettingsSheet({
  rows, onOpenCalendar, tab, onTabChange, onClose, dataSection, dataOperation, requestedShortcut,
  shortcuts, onShortcutsChange,
  onToast, onOpenDoctor, onOpenMove, onOpenHistory, onReviewRegion,
  importKey, importWriting, onSubmitImport, onImportDone, inLibrary,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const element = dialog.current!
    const previous = document.activeElement as HTMLElement | null
    element.showModal()
    return () => { element.close(); previous?.focus({ preventScroll: true }) }
  }, [])

  return (
    <dialog
      ref={dialog}
      className="merge-confirm settings-sheet"
      aria-labelledby="settings-title"
      onCancel={(e) => { e.preventDefault(); onClose() }}
    >
      <div className="settings-head">
        <h3 id="settings-title">设置</h3><AskAssistant modal scope={{kind:'native',label:`设置 · ${TABS.find(t=>t.id===tab)?.label ?? '本机'}`,ids:[]}}/>
        <button className="merge-close" aria-label="关闭设置" onClick={onClose}>×</button>
      </div>

      <div className="settings-tabs" role="tablist" aria-label="设置分区">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            role="tab"
            id={`settings-tab-${id}`}
            className="settings-tab"
            aria-selected={tab === id}
            // 只有一个 tabpanel 在 DOM 里（后两页挂载有副作用：读草稿、占全局拖拽），
            // 所以只让当前页声明 aria-controls，避免指向不存在的节点。
            aria-controls={tab === id ? 'settings-panel' : undefined}
            onClick={() => onTabChange(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className="settings-body"
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={`settings-tab-${tab}`}
      >
        {tab === 'shortcuts' && (
          <ShortcutPanel requested={requestedShortcut} shortcuts={shortcuts} onChange={onShortcutsChange} />
        )}

        {tab === 'data' && (
          <DataSheet
            embedded
            section={dataSection}
            operation={dataOperation}
            onClose={onClose}
            onToast={onToast}
            onOpenDoctor={onOpenDoctor}
            onOpenMove={onOpenMove}
            onOpenHistory={onOpenHistory}
            onReviewRegion={onReviewRegion}
          />
        )}

        {tab === 'assistant' && <>
          <AssistantSubscriptions rows={rows} onOpenDoctor={onOpenDoctor} onOpenData={() => onTabChange('data')}
            onOpenCalendar={onOpenCalendar && (date => { onClose(); onOpenCalendar(date) })} />
          <AssistantModelSettings />
        </>}

        {tab === 'import' && (
          <ImportSheet
            key={importKey}
            embedded
            writing={importWriting}
            inLibrary={inLibrary}
            onSubmit={onSubmitImport}
            onClose={onClose}
            onDone={onImportDone}
          />
        )}
      </div>
    </dialog>
  )
}

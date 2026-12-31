import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { BookOpen, Database, FileInput, HardDriveDownload, Keyboard, MonitorSmartphone, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import MediaLaunchSettings from './MediaLaunchSettings'
import { ContinuationSetting } from './SeasonContinuation'
import MediaCatalogSettings from './MediaCatalogSettings'
import AskAssistant from './AskAssistant'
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
import './settingsSheet.css'

const TABS = [
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'data', label: '数据', icon: Database },
  { id: 'import', label: '导入', icon: FileInput },
  { id: 'assistant', label: 'AI 助手', icon: Sparkles },
] as const

export type SettingsTab = (typeof TABS)[number]['id']

const QUICK_LINKS = [
  { id: 'backup', label: '备份搬家', icon: HardDriveDownload },
  { id: 'sync', label: '设备同步', icon: MonitorSmartphone },
  { id: 'shelf', label: '影视书架', icon: BookOpen },
  { id: 'platforms', label: '平台偏好', icon: SlidersHorizontal },
] as const

type DataTarget = (typeof QUICK_LINKS)[number]['id']

// 方向键只移动焦点，按 Enter / 空格才挂载新页，避免路过导入页时读取草稿、注册拖放。
function moveTabFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const count = TABS.length
  let next: number
  switch (event.key) {
    case 'ArrowRight': next = (index + 1) % count; break
    case 'ArrowLeft': next = (index + count - 1) % count; break
    case 'Home': next = 0; break
    case 'End': next = count - 1; break
    default: return
  }
  event.preventDefault()
  document.getElementById(`settings-tab-${TABS[next].id}`)?.focus()
}

interface Props {
  mediaLab: boolean
  onMediaLabChange: (enabled: boolean) => void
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
  mediaLab, onMediaLabChange, rows, onOpenCalendar, tab, onTabChange, onClose, dataSection, dataOperation, requestedShortcut,
  shortcuts, onShortcutsChange,
  onToast, onOpenDoctor, onOpenMove, onOpenHistory, onReviewRegion,
  importKey, importWriting, onSubmitImport, onImportDone, inLibrary,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const shelf = useRef<HTMLElement>(null)
  const platforms = useRef<HTMLDivElement>(null)
  const [target, setTarget] = useState<DataTarget>()

  useLayoutEffect(() => {
    const element = dialog.current!
    const previous = document.activeElement as HTMLElement | null
    element.showModal()
    element.querySelector<HTMLButtonElement>('.settings-tab[aria-selected="true"]')?.focus({ preventScroll: true })
    return () => { element.close(); previous?.focus({ preventScroll: true }) }
  }, [])

  // 备份和同步沿用 DataSheet 的分区定位；书架和平台在它之外，只定位，不切换开关。
  useLayoutEffect(() => {
    if (tab !== 'data') return
    const section = target === 'shelf' ? shelf.current : target === 'platforms' ? platforms.current : null
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: 'start' })
  }, [tab, target])

  function changeTab(id: SettingsTab, destination?: DataTarget) {
    if (tab === 'import' && importWriting.current) return
    setTarget(destination)
    onTabChange(id)
  }

  return (
    <dialog
      ref={dialog}
      className="merge-confirm settings-sheet"
      aria-labelledby="settings-title"
      onCancel={(e) => { e.preventDefault(); onClose() }}
    >
      <div className="settings-head">
        <h3 id="settings-title">设置</h3>
        <AskAssistant modal scope={{ kind: 'native', label: `设置 · ${TABS.find(t => t.id === tab)?.label ?? '本机'}`, ids: [] }} />
        <button type="button" className="merge-close" aria-label="关闭设置" onClick={onClose}><X size={19} aria-hidden="true" /></button>
      </div>

      <div className="settings-tabs" role="tablist" aria-label="设置分区">
        {TABS.map(({ id, label, icon: Icon }, index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`settings-tab-${id}`}
            className="settings-tab"
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            aria-controls={tab === id ? 'settings-panel' : undefined}
            onKeyDown={event => moveTabFocus(event, index)}
            onClick={() => changeTab(id)}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      <div
        key={tab}
        className="settings-body"
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={`settings-tab-${tab}`}
      >
        {tab === 'shortcuts' && <>
          <nav className="settings-links" aria-label="常用数据设置">
            {QUICK_LINKS.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" onClick={() => changeTab('data', id)}>
                <Icon size={18} aria-hidden="true" />{label}
              </button>
            ))}
          </nav>
          <ShortcutPanel requested={requestedShortcut} shortcuts={shortcuts} onChange={onShortcutsChange} />
        </>}

        {tab === 'data' && <>
          <DataSheet
            embedded
            section={target === 'backup' || target === 'sync' ? target : target ? undefined : dataSection}
            operation={target ? undefined : dataOperation}
            onClose={onClose}
            onToast={onToast}
            onOpenDoctor={onOpenDoctor}
            onOpenMove={onOpenMove}
            onOpenHistory={onOpenHistory}
            onReviewRegion={onReviewRegion}
          />
          <section ref={shelf} tabIndex={-1} className="settings-shelf" aria-label="影视与阅读实验室">
            <label>
              <input type="checkbox" checked={mediaLab} onChange={e => onMediaLabChange(e.target.checked)} />
              试用影视书架
            </label>
            <p className="data-sub">在顶栏显示电影、电视剧、纪录片、综艺、小说和漫画入口。来源覆盖与跳转仍在验证；关闭只隐藏入口，不删除收藏或进度。</p>
            {mediaLab && <MediaCatalogSettings />}
          </section>
          <ContinuationSetting />
          <div ref={platforms} tabIndex={-1} className="settings-platforms">
            <MediaLaunchSettings />
          </div>
        </>}

        {tab === 'assistant' && <>
          <AssistantSubscriptions rows={rows} onOpenDoctor={onOpenDoctor} onOpenData={() => changeTab('data')}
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

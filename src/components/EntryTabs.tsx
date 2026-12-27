import { ENTRY_TABS, type EntryTab } from '@/lib/entries'
import { CalendarDays, Compass, LibraryBig, Sparkles, type LucideIcon } from 'lucide-react'

const icons: Record<string, LucideIcon> = {
  home: LibraryBig, weekly: CalendarDays, bangumi: Compass, assistant: Sparkles,
}

interface Props {
  entries?: EntryTab[]
  /** 站内入口当前停在哪个 key；外部入口不参与高亮 */
  activeKey?: string
  onSelect?: (key: string) => void
}

/**
 * 最上方的一级入口条。
 *
 * 站内入口是 tab，外部源站是 tab 形态的链接（带 ↗），
 * 这样加多少个入口都只是横向排开，不会挤坏顶栏。
 */
export default function EntryTabs({ entries = ENTRY_TABS, activeKey = 'home', onSelect }: Props) {
  return (
    <nav className="entry-tabs" aria-label="入口">
      {entries.map((tab) => {
        const Icon = icons[tab.key]
        const active = !tab.href && tab.key === activeKey
        const cls = `entry-tab${active ? ' on' : ''}${tab.href ? ' ext-tab' : ''}`

        if (tab.href) {
          return (
            <a
              key={tab.key}
              className={cls}
              href={tab.href}
              target="_blank"
              rel="noopener noreferrer"
              title={tab.title ?? `打开 ${tab.label}`}
            >
              {tab.label}
              <span className="ext" aria-hidden="true">↗</span>
            </a>
          )
        }

        return (
          <button
            key={tab.key}
            type="button"
            className={cls}
            aria-current={active ? 'page' : undefined}
            onClick={() => onSelect?.(tab.key)}
          >
            {Icon && <Icon size={16} aria-hidden="true" />}
            {tab.label}
          </button>
        )
      })}
    </nav>
  )
}

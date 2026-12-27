import { CalendarDays, Compass, Footprints, LibraryBig, Settings, Sparkles } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { categories, type Area, type Category } from '@/lib/r7'
import './r7Nav.css'

const destinations = {
  home: { label: '作品库', icon: LibraryBig },
  discover: { label: '发现', icon: Compass },
  weekly: { label: '日程', icon: CalendarDays },
  trail: { label: '足迹', icon: Footprints },
} as const

interface NavProps {
  area: Area
  onArea: (area: Area) => void
  onAsk: () => void
  onSettings: () => void
}

export default function R7Nav({ area, onArea, onAsk, onSettings }: NavProps) {
  return (
    <header className="r7-nav" data-area={area}>
      <div className="r7-nav-inner">
        <button type="button" className="r7-brand" onClick={() => onArea('home')} title="返回作品库">
          <img src={`${import.meta.env.BASE_URL}icon-192.png`} width={28} height={28} alt="" />
          番账
        </button>
        <span className="r7-area-title" aria-hidden="true">{destinations[area].label}</span>
        <nav className="r7-destinations" aria-label="主导航">
          {(Object.keys(destinations) as Area[]).map(key => {
            const { label, icon: Icon } = destinations[key]
            return (
              <button key={key} type="button" aria-current={key === area ? 'page' : undefined}
                onClick={() => onArea(key)}>
                <Icon size={18} aria-hidden="true" />
                {label}
              </button>
            )
          })}
        </nav>
        <nav className="r7-nav-tools" aria-label="入口">
          <button type="button" className="r7-ask" aria-label="AI 助手" onClick={onAsk}>
            <Sparkles size={18} aria-hidden="true" />
            <span>AI 助手</span>
          </button>
          <button type="button" aria-label="设置" title="设置" onClick={onSettings}>
            <Settings size={18} aria-hidden="true" />
            <span>设置</span>
          </button>
        </nav>
      </div>
    </header>
  )
}

interface CategoryProps {
  category: Category
  onCategory: (category: Category) => void
}

// 切换筛选可能重查来源。方向键只移焦，确认交给原生按钮的 Enter / 空格。
function moveCategoryFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const items = Array.from(event.currentTarget.querySelectorAll('button'))
  const index = items.findIndex(item => item === event.target)
  if (index < 0) return
  let next: number
  switch (event.key) {
    case 'ArrowLeft': next = (index + items.length - 1) % items.length; break
    case 'ArrowRight': next = (index + 1) % items.length; break
    case 'Home': next = 0; break
    case 'End': next = items.length - 1; break
    default: return
  }
  event.preventDefault()
  items[next].focus()
}

export function CategoryBar({ category, onCategory }: CategoryProps) {
  return (
    <div className="r7-categories" role="group" aria-label="作品分类" onKeyDown={moveCategoryFocus}>
      {(Object.keys(categories) as Category[]).map(key => (
        <button type="button" key={key} aria-pressed={key === category} onClick={() => onCategory(key)}>
          {categories[key]}
        </button>
      ))}
    </div>
  )
}

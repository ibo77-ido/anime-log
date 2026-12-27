import type { CSSProperties } from 'react'
import { STATUS_LABEL } from '@/types'
import type { Status } from '@/types'

/** 动画筛选：4 个状态分类 + 全库（不分状态） */
export type TabKey = Status | 'library'

/**
 * 筛选顺序：全库放正中间。
 * 左右两边是状态（按「在追 → 想看 → 看完 → 弃番」的生命周期排），
 * 中间是跨状态的总览入口——它是「视图」不是「分类」，位置上也单独出来。
 */
export const TAB_ORDER: TabKey[] = ['watching', 'wish', 'library', 'done', 'dropped']

const TAB_LABEL: Record<TabKey, string> = { ...STATUS_LABEL, library: '全库' }

interface Props {
  active: TabKey
  counts: Record<Status, number>
  /** 全库里的作品数 */
  libraryCount: number
  onChange: (t: TabKey) => void
}

export default function TabBar({ active, counts, libraryCount, onChange }: Props) {
  const countOf = (k: TabKey) => (k === 'library' ? libraryCount : counts[k])
  const index = Math.max(0, TAB_ORDER.indexOf(active))

  return (
    <nav className="tabbar" aria-label="收藏状态">
      <div className="tabbar-inner">
        {/* 一整块主色胶囊，靠 transform 平移过去，不是每个 tab 各闪一下 */}
        <span
          className="tab-ind"
          style={{ '--i': index } as CSSProperties}
          aria-hidden="true"
        />
        {TAB_ORDER.map((k) => (
          <button
            key={k}
            className={`tab${active === k ? ' on' : ''}`}
            aria-pressed={active === k}
            onClick={() => onChange(k)}
          >
            <span className="lbl">{TAB_LABEL[k]}</span>
            {/* key 用计数：数字变了才重播那一下弹跳 */}
            <span className="num" key={countOf(k)}>{countOf(k)}</span>
          </button>
        ))}
      </div>
    </nav>
  )
}

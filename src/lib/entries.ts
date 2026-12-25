/**
 * 最上方的一级入口。
 *
 * 这里故意做成数据列表：以后加 B 站、爱奇艺、腾讯视频或别的源站，
 * 只往数组里加一条，不用再改顶栏布局。
 *
 * - 没有 href 的是站内入口，由 App 切换视图；
 * - 有 href 的是外部源站，统一新标签页打开。
 */
export interface EntryTab {
  key: string
  label: string
  href?: string
  title?: string
}

export const ENTRY_TABS: EntryTab[] = [
  { key: 'home', label: '番账' },
  { key: 'weekly', label: '我的周历' },
  { key: 'bangumi', label: 'Bangumi' },
  { key: 'assistant', label: 'AI 助手' },
  // 以后扩展时只加数据，例如：
  // { key: 'bili', label: 'B站', href: 'https://www.bilibili.com/bangumi' },
]

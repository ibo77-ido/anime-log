/**
 * 数据源的熔断状态。
 *
 * 检索最怕的是「某个源挂了，但每次搜索还要等它超时」，用户感受到的就是
 * 「搜索越来越慢、过一阵子干脆用不了」。这里给每个源记一笔失败账：
 * 连续失败达到阈值就跳过它一段时间，冷却结束自动恢复，期间其它源照常工作。
 *
 * 状态存 localStorage：刷新页面不该把「这个源正在冷却」这件事忘掉，
 * 否则用户一直刷新就一直重试，只会让限流更久。
 */

/*
 * 状态只放在内存里，刷新页面就重置。
 * 早期版本落盘过一次，结果改了冷却时长之后，已经写进去的 openUntil 不会跟着变，
 * 用户刷新照样被跳过——看起来像「怎么改都没用」。宁可多试一次，也别留一个看起来永久坏的开关。
 */
export type SourceKey = 'bili' | 'bgm' | 'iqiyi' | 'tencent'

interface HealthState {
  fails: number
  /** 到这个时间点之前都不再请求 */
  openUntil: number
}

/** 连续失败几次开始熔断 */
const THRESHOLD = 3
/** 熔断多久 */
const COOL_MS = 60_000


const states: Record<string, HealthState> = {}


/** 这个源现在能不能用 */
export function sourceUsable(key: SourceKey): boolean {
  const s = states[key]
  if (!s) return true
  return s.openUntil <= Date.now()
}

/** 还要冷却多少毫秒，0 表示可用 */
export function coolingLeft(key: SourceKey): number {
  const s = states[key]
  if (!s || s.openUntil <= Date.now()) return 0
  return s.openUntil - Date.now()
}

export function markSourceOk(key: SourceKey) {
  if (!states[key]) return
  delete states[key]
}

export function markSourceFail(key: SourceKey) {
  const s = states[key] ?? { fails: 0, openUntil: 0 }
  s.fails += 1
  if (s.fails >= THRESHOLD) s.openUntil = Date.now() + COOL_MS
  states[key] = s
}

/** 手动重试：把所有源都放出来 */
export function resetAllSources() {
  for (const k of Object.keys(states)) delete states[k]
}

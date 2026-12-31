import type { SourceUpdate } from '@/lib/mediaSearch'
import './candidateExclusions.css'

// 冲突项只供辨认，没有打开、确认或收藏入口。
export default function CandidateExclusions({ local, updates }: { local?: string[]; updates: SourceUpdate[] }) {
  const reasons = [...new Set([...(local ?? []), ...updates.flatMap(u => u.rejected ?? [])])].slice(0, 6)
  if (!reasons.length) return null
  return <details className="dc-excluded">
    <summary>查看已排除的相似条目及原因</summary>
    {reasons.map(reason => <p key={reason}>{reason}</p>)}
  </details>
}

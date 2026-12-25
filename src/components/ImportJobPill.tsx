import { cancelImportJob, type ImportJobState } from '@/lib/importJob'

interface Props {
  job: ImportJobState | null
}

/**
 * 后台导入的常驻进度条。
 *
 * 面板一点「导入」就关掉，靠这一条告诉用户「还在跑、跑到哪了」；
 * 跑完它自己消失，由 toast 汇报结果。所以它和 toast 不能抢同一个位置。
 */
export default function ImportJobPill({ job }: Props) {
  if (!job) return null
  const percent = job.total > 0 ? Math.min(100, (job.done / job.total) * 100) : 0
  return (
    <div className="impjob" role="status" aria-live="polite">
      <span className="impjob-dot" aria-hidden="true" />
      <span className="impjob-text">
        {job.stage === 'search'
          ? `后台匹配 ${job.done}/${job.total}`
          : job.total > 0 ? `正在写入 ${job.done}/${job.total}` : '正在写入…'}
      </span>
      <span className="impjob-bar" aria-hidden="true">
        <i style={{ width: `${percent}%` }} />
      </span>
      {job.stage === 'search' && (
        <button type="button" className="impjob-cancel" onClick={cancelImportJob}>取消</button>
      )}
    </div>
  )
}

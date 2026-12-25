import { ArrowUpRight, Gauge, Link2, ListChecks } from 'lucide-react'
import { researchName, type DialogueReply, type LookupActivity } from '@/lib/assistantDialogue'
import type { AssistantTurnDetails } from '@/lib/assistantHistory'
import { modelCachePercentage } from '@/lib/assistantModels'

export function LookupActivityList({ activity }: { activity: LookupActivity[] }) {
  return <ol className="assistant-activity">
    {activity.map(step => <li key={step.id}>
      <span>{researchName[step.tool] ?? '资料'}{step.query && ` · ${step.query}`}</span>
      <small>{step.status === 'done' ? (step.prepared === true ? '已准备，未执行写入' : step.prepared === false ? '未形成操作预览' : step.count ? `返回 ${step.count} 条资料` : '没有可用资料')
        : step.status === 'failed' ? '查询失败' : step.status === 'stopped' ? '已中断' : '查询中'}</small>
    </li>)}
  </ol>
}

export default function AssistantTurnMeta({ reply, details }: { reply?: DialogueReply; details: AssistantTurnDetails }) {
  const { usage, activity, reportUsage, usageSupported } = details
  const showUsage = usage.calls > 0 && (reportUsage || usage.reported > 0)
  const percentage = modelCachePercentage(usage)
  const outdated = usageSupported === false && usage.reported === 0
  const showSources = reply && (reply.sources.length > 0 || reply.notes.length > 0)
  if (!showUsage && !showSources && !activity.length) return null
  return <div className="assistant-answer-meta">
    {activity.length > 0 && <details className="assistant-meta-item">
      <summary><ListChecks size={15} aria-hidden="true" />执行过程</summary>
      <div className="assistant-meta-body"><LookupActivityList activity={activity} /></div>
    </details>}
    {showUsage && <details className="assistant-meta-item">
      <summary><Gauge size={15} aria-hidden="true" />{percentage !== null ? `缓存命中 ${percentage}` : outdated ? '后端待更新' : '缓存未报告'}</summary>
      <div className="assistant-meta-body">
        {percentage === null && <p>{outdated ? '当前连接的番账服务未提供用量。请退出并重新启动番账服务，再发一条消息。'
          : usageSupported === null && !usage.reported ? '本轮没有收到模型用量，也未能确认后端是否支持用量统计。' : '本轮未收到缓存命中统计。'}</p>}
        <dl>
          <dt>模型请求</dt><dd>{usage.calls} 次</dd>
          {usage.reported > 0 && <><dt>输入 / 输出</dt><dd>{usage.input.toLocaleString('zh-CN')} / {usage.output.toLocaleString('zh-CN')} tokens</dd></>}
          {usage.cacheReports > 0 && <><dt>命中 / 未命中</dt><dd>{usage.cached.toLocaleString('zh-CN')} / {(usage.cacheInput - usage.cached).toLocaleString('zh-CN')} tokens</dd></>}
        </dl>
        {usage.cacheReports > 0 && usage.cacheReports < usage.calls && <p>缓存比例依据已报告的 {usage.cacheReports} 次请求。</p>}
        {usage.reported < usage.calls && <p>{usage.calls - usage.reported} 次请求没有返回用量。</p>}
      </div>
    </details>}
    {showSources && <details className="assistant-meta-item">
      <summary><Link2 size={15} aria-hidden="true" />{reply.sources.length ? `来源 ${reply.sources.length}` : '检索详情'}</summary>
      <div className="assistant-meta-body">
        {reply.sources.length > 0 && <ul aria-label="引用资料">{reply.sources.map(source => <li key={source.id}>
          {source.url ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<ArrowUpRight size={13} aria-hidden="true" /></a> : <strong>{source.title}</strong>}
          <p>{researchName[source.tool]}{source.detail && ` · ${source.detail}`}</p>
        </li>)}</ul>}
        {reply.notes.length > 0 && <details><summary>检索范围</summary>{[...new Set(reply.notes)].map(note => <p key={note}>{note}</p>)}</details>}
      </div>
    </details>}
  </div>
}

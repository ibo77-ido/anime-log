import { summarizeEpisodes } from '@/lib/episodeSummary'
import { iqiyiPageUrl, sourceIdOf, sourceName, sourceOf, tencentCidOf, youkuDetailPath } from '@/lib/source'
import type { Season } from '@/types'

interface Props {
  season: Season
  outcome: 'refreshing' | 'failed' | null
  onRefresh?: () => void
}

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const countText = (count: number | null) => count == null ? '未知' : `${count} 集`

export default function SeasonDataCard({ season, outcome, onRefresh }: Props) {
  const linked = sourceIdOf(season) != null
  const src = sourceOf(season)
  const youku = src === 'iqiyi' && !!youkuDetailPath(season.pageUrl)
  let name = linked ? sourceName(src) : '手动添加'
  if (youku) name = '优酷 · 平台编号'
  else if (src === 'iqiyi' && tencentCidOf(season.pageUrl)) name = '腾讯视频'
  else if (src === 'iqiyi' && iqiyiPageUrl(season.pageUrl)) name = '爱奇艺'

  const { count, named } = summarizeEpisodes(season.episodes)
  const checkedAt = linked && season.syncedAt ? new Date(season.syncedAt) : null
  const checkedTime = checkedAt && Number.isFinite(checkedAt.getTime()) ? checkedAt : null
  const total = season.sourceTotalEps !== undefined ? season.sourceTotalEps
    : season.totalEpsManual === false ? season.totalEps : null
  const hasSavedData = !!season.syncedAt || count > 0 || season.airedEps != null || season.totalEps != null

  return (
    <section className="season-data-card" aria-label="资料状态">
      <div className="season-data-head">
        <h3>资料状态</h3>
        {onRefresh && <button className="data-btn" onClick={onRefresh} disabled={outcome === 'refreshing'}>
          {outcome === 'refreshing' ? '正在核对…' : '刷新资料'}
        </button>}
      </div>
      <dl>
        <div><dt>来源</dt><dd>{name}</dd></div>
        {season.sourceTypeLabel && <div><dt>来源标签</dt><dd>{season.sourceTypeLabel}</dd></div>}
        <div><dt>上次成功核对</dt><dd>{checkedTime ? <time dateTime={checkedTime.toISOString()}>{dateTime.format(checkedTime)}</time> : linked ? '尚未核对' : '无外部来源'}</dd></div>
        <div><dt>已播</dt><dd>{countText(season.airedEps)}</dd></div>
        <div><dt>来源总集数</dt><dd>{countText(total)}</dd></div>
        {season.totalEps != null && (season.totalEps !== total || season.totalEpsManual === true) && (
          <div><dt>本地总集数</dt><dd>{countText(season.totalEps)}{season.totalEpsManual === true && ' · 手填'}</dd></div>
        )}
        <div><dt>分集标题</dt><dd>{count ? `${count} 条分集 · ${named} 条有标题` : '暂无分集资料'}</dd></div>
      </dl>
      {outcome === 'failed' && <p role="status">本次刷新失败。{hasSavedData && '当前显示已保存的资料。'}</p>}
    </section>
  )
}

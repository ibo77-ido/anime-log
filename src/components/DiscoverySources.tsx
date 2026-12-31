import type { MediaSource } from '../../shared/media-discovery.mjs'
import { kindLabel, type Kind } from '@/lib/discovery'
import { lookupKey, lookupName, lookupPlan, sourceNames, stateNames, type Lookup } from '@/lib/discoverySearch'
import { availableBookBase, availableSources, canRetrySource } from '@/lib/mediaSearch'
import type { useDiscoverySearch } from '@/lib/discoverySession'

type State = ReturnType<typeof useDiscoverySearch>
const available = (kind: Kind): MediaSource[] => kind === 'anime' ? ['bgm'] : availableSources(kind)
export function DiscoverySources({ active, plan, toggle, trial, changeTrial }: Pick<State, 'active' | 'plan' | 'toggle'> & {
  trial: boolean; changeTrial: (value: boolean) => void
}) {
  const names = [...new Set(plan.map(lookupName))]
  return <details className="dc-options">
    <summary>选择来源 · {names.slice(0, 2).join('、') || '未选择'}{names.length > 2 && ' 等 ' + names.length + ' 个'}</summary>
    <p>仅影响本次查找，不改常用来源。只在点击搜索或补查时发送标题、公开别名及核对所需的公开编号。</p>
    {active.map(kind => <fieldset key={kind}>
      <legend>{kindLabel[kind]}</legend>
      {available(kind).map(source => {
        const task = plan.find(t => t.kind === kind && t.source === source)
        return <label key={source}><input type="checkbox" checked={!!task} onChange={() => toggle(kind, source)}/>
          {task ? lookupName(task) : sourceNames[source]}</label>
      })}
    </fieldset>)}
    {active.includes('novel') && <fieldset>
      <legend>本机目录</legend>
      <label><input type="checkbox" checked={trial} onChange={e => changeTrial(e.target.checked)}/>试用本机小说快捷收藏</label>
      <p>选小说并输入完整题名。只支持可回读、作者和年份齐全、版次明确且无同名冲突的本机条目，可随时关闭。</p>
    </fieldset>}
    {plan.some(t => t.mirror) && <p>镜像线路使用 bgmapi.anibt.net，不同时查询官方。</p>}
    {plan.some(t => t.source.startsWith('weread')) && <p>微信读书需要本机个人授权，书目不代表已确认媒介。</p>}
  </details>
}

function Progress({ task, term, retry }: { task: Lookup; term: string; retry: State['retry'] }) {
  const { kind, update, pending, interrupted } = task
  const base = kind === 'anime' ? '' : availableBookBase(kind, term, update)
  const action = interrupted ? '继续查询' : base ? '按主书名补查「' + base + '」' : update && canRetrySource(update) ? '重试' : ''
  const state = pending ? '查询中…' : interrupted ? '已中断' : !update ? '未查询' : stateNames[update.state]
  return <div className="dc-status" data-source={task.source} data-state={pending ? 'pending' : update?.state}>
    <span>{task.extra && '补查 · '}{lookupName(task)} · {state}
      {update?.firstState && '（首次：' + stateNames[update.firstState] + '）'}
      {update?.supplementFailed && (term.includes('作者') ? ' · 署名未核实' : ' · 平台补查未完成')}
      {update?.bookBase && ' · 主书名：' + update.bookBase}
      {!!update?.aliases.length && ' · 另查：' + update.aliases.join('、')}
    </span>
    {!pending && action && <button type="button" aria-label={action + ' · ' + kindLabel[kind] + ' · ' + lookupName(task)} onClick={() => retry(task)}>{action}</button>}
  </div>
}

export function DiscoveryProgress({ active, term, tasks, retry, hasResults }: Pick<State, 'active' | 'term' | 'tasks' | 'retry'> & { hasResults: boolean }) {
  const shown = tasks.filter(t => active.includes(t.kind))
  const failed = shown.some(t => t.interrupted || t.update?.partial || t.update?.supplementFailed)
  const count = shown.filter(t => !t.pending).length
  const hasBase = shown.some(t => t.kind !== 'anime' && !!availableBookBase(t.kind, term, t.update))
  return <div className="dc-progress">
    <div role="status">{count < shown.length ? '检索中' : failed ? '部分来源未完成' : shown.length ? '检索完成' : '该范围暂未查找'} · {count} / {shown.length} 个来源</div>
    <details open={!hasResults && (failed || hasBase)}>
      <summary>来源状态与补查</summary>
      <div className="dc-status-grid">
        {active.map(kind => {
          const group = shown.filter(t => t.kind === kind)
          const extras = available(kind).filter(s => !group.some(t => t.source === s) && ['wikidata', 'wikipedia', 'tvmaze', 'openlibrary'].includes(s))
          return <section key={kind} aria-label={kindLabel[kind] + '来源'}>
            <h4>{kindLabel[kind]}</h4>
            {!group.length && <p>未查询该类来源。</p>}
            {group.map(t => <Progress key={lookupKey(t)} task={t} term={term} retry={retry}/>)}
            {group.length > 0 && !group.some(t => t.pending) && lookupPlan(kind, extras, true).map(t =>
              <button key={t.source} type="button" aria-label={kindLabel[kind] + '补查' + lookupName(t)} onClick={() => retry(t)}>补查 {lookupName(t)}</button>)}
          </section>
        })}
      </div>
    </details>
    {shown.some(t => t.source === 'tvmaze') && <p>节目资料来自 <a href="https://www.tvmaze.com/" target="_blank" rel="noopener noreferrer">TVmaze</a>（CC BY-SA），不代表某一季。</p>}
    {shown.some(t => t.source === 'openlibrary') && <p>Open Library 提供出版书目，体裁和版本需另核对。</p>}
  </div>
}

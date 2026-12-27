import { useEffect, useState } from 'react'
import { ChevronDown, Eye, EyeOff, LockKeyhole, Pencil, SlidersHorizontal, Unlink } from 'lucide-react'
import { bookmarkUrl, listPrivateLinks, loadPlatforms, replacePrivateLink, subscribeLaunch, unlinkPrivateLink, type PrivateLink } from '@/lib/mediaLaunch'
import { mediaLabels } from '@/lib/mediaShelf'
import { LaunchSearch, PlatformRows } from './MediaLaunch'
import './mediaLaunchSettings.css'

function readSettings() {
  return { prefs: loadPlatforms(), ...listPrivateLinks() }
}

// 筛选只看列表中已经展示的信息，不让隐藏的路径和查询参数成为可探测的关键词。
export function filterPrivateLinks(items: PrivateLink[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/)
  return items.map((item, index) => {
    const category = item.kind === 'anime' ? '番剧' : mediaLabels[item.kind]
    const scope = item.id.startsWith('query:') ? `搜索：${item.id.slice(6)}` : item.title || `编号 ${item.id}`
    return { item, index, host: new URL(item.url).hostname, description: `${category} · ${scope}` }
  }).filter(({ item, host, description }) => {
    const text = `${item.name} ${host} ${description}`.toLowerCase()
    return terms.every(term => text.includes(term))
  })
}

type Selection = { item: PrivateLink; mode: 'view' | 'replace' | 'remove' }
function selectedLink(items: PrivateLink[], selected: PrivateLink) {
  if (items.includes(selected)) return selected
  // 跨窗口刷新会产生新对象。只有唯一命中原快照，才延续查看或编辑状态。
  const matches = items.filter(item => item.key === selected.key && item.name === selected.name &&
    item.url === selected.url && item.title === selected.title)
  return matches.length === 1 ? matches[0] : undefined
}

function ReplaceAddress({ item, finish }: { item: PrivateLink; finish: (message: string) => void }) {
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  const target = bookmarkUrl(address)
  function save() {
    try {
      const issue = replacePrivateLink(item.key, item, address)
      if (issue) return setError(issue)
      finish('地址已更换，首选和进度不变。')
    } catch { setError('本机存储不可用，未能更换地址。请重试。') }
  }
  return <div className="mls-replace">
    <input className="mls-address" aria-label="新的私人链接地址" type="url" maxLength={1500} autoFocus
      placeholder="粘贴新的 HTTPS 作品地址" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      value={address} onChange={e => { setAddress(e.target.value); setError('') }}
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); finish('') }
      }} />
    {error ? <p role="alert">{error}</p> : <p>{target ? `请核对新域名：${target.hostname}` : '只更换地址，不检查网站是否可用。请勿粘贴含登录信息的链接。'}</p>}
    <div className="mls-actions">
      <button type="button" onClick={() => finish('')}>取消</button>
      <button type="button" className="mls-save" disabled={!address} onClick={save}>确认更换</button>
    </div>
  </div>
}

export default function MediaLaunchSettings() {
  const [{ prefs, items, incomplete }, setSettings] = useState(readSettings)
  const [message, notify] = useState('')
  const [query, setQuery] = useState('')
  const [selection, select] = useState<Selection>()
  const visible = filterPrivateLinks(items, query)
  const active = selection && selectedLink(items, selection.item)
  function refresh() { setSettings(readSettings()); notify('') }
  function finish(message: string) { select(undefined); notify(message) }
  function filter(query: string) { setQuery(query); finish('') }
  useEffect(() => subscribeLaunch(refresh), [])
  useEffect(() => {
    if (selection && !active) finish('这条链接已变更，请重新核对。')
  }, [active, selection])
  function remove(item: PrivateLink) {
    try {
      if (unlinkPrivateLink(item.key, item)) finish('已解绑，收藏和进度不变。')
      else { refresh(); finish('这条链接已变更，请重新核对。') }
    } catch { notify('本机存储不可用，未能解绑。请重试。') }
  }
  return <section className="ml-settings" aria-label="常用平台与私人链接">
    <h4>去哪看 · 去哪读</h4>
    <details>
      <summary><SlidersHorizontal size={16} aria-hidden="true" />常用平台<ChevronDown size={16} aria-hidden="true" /></summary>
      <p>勾选要显示的平台。置顶只调整同类入口的顺序，本作首选和上次使用仍优先。仅在此浏览器生效。</p>
      <PlatformRows prefs={prefs} notify={notify} />
    </details>
    <details onToggle={e => { if (!e.currentTarget.open) filter('') }}>
      <summary>
        <LockKeyhole size={16} aria-hidden="true" />私人链接 · 仅本机{!incomplete && `（${items.length}）`}
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <p>可管理已删除收藏留下的书签。查找、查看和更换地址不会访问网站，链接不参与备份或同步。</p>
      {incomplete && <p role="alert">部分本机书签无法读取，列表可能不完整。未改动异常数据。</p>}
      {!incomplete && !items.length && <p>此浏览器没有私人链接。</p>}
      {items.length > 0 && <div className="ml-filters">
        <LaunchSearch label="查找私人链接" placeholder="作品、名称、域名或分类" value={query} onChange={filter} />
        {query && <span role="status">{visible.length} / {items.length}</span>}
      </div>}
      {items.length > 0 && !visible.length && <p>没有匹配的私人链接，试试作品名或域名。</p>}
      <ul>{visible.map(({ item, index, host, description }) => {
        const mode = item === active ? selection?.mode : undefined
        const show = mode === 'view'
        return <li key={index}>
          <div className="mls-info">
            <LockKeyhole size={15} aria-hidden="true" /><strong>{item.name}</strong><span>{host}</span>
          </div>
          <p>{description}</p>
          {show && <input className="mls-address" type="text" readOnly value={item.url} autoComplete="off" spellCheck={false} aria-label="私人链接地址" />}
          {mode === 'replace' ? <ReplaceAddress item={item} finish={finish} /> : mode === 'remove' ? <div className="mls-actions">
            <span>仅解绑这条链接？</span>
            <button type="button" onClick={() => finish('')}>取消</button>
            <button type="button" className="mls-remove" onClick={() => remove(item)}>确认解绑</button>
          </div> : <div className="mls-actions">
            <button type="button" aria-expanded={show} onClick={() => select(show ? undefined : { item, mode: 'view' })}>
              {show ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
              {show ? '收起地址' : '查看地址'}
            </button>
            <button type="button" onClick={() => select({ item, mode: 'replace' })}><Pencil size={14} aria-hidden="true" />更换地址</button>
            <button type="button" className="mls-remove" onClick={() => select({ item, mode: 'remove' })}><Unlink size={14} aria-hidden="true" />解绑</button>
          </div>}
        </li>
      })}</ul>
    </details>
    {(incomplete || prefs.unavailable) && <button type="button" onClick={refresh}>重新读取</button>}
    <div role="status">{message}</div>
  </section>
}

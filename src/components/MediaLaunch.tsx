import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, ArrowUpRight, BookOpen, Check, ChevronDown, Clapperboard, Copy, ExternalLink,
  FileText, LockKeyhole, Plus, Search, SlidersHorizontal, Star, X } from 'lucide-react'
import { addPrivateLink, bookmarkUrl, changePlatform, directPlatforms, isReading, launchKey, loadPlatforms, loadWorkLinks,
  ordered, searchLinks, setLaunchChoice, subscribeLaunch, unlinkPrivateLink, type Destination, type LaunchKind, type Preferences } from '@/lib/mediaLaunch'
import { resumeDestination } from '@/lib/mediaResume'
import './mediaLaunch.css'

type Props = { workKey: string; title: string; kind: LaunchKind; edition?: string; links?: Destination[] }
export default function MediaLaunch(props: Props) {
  const [open, setOpen] = useState(false)
  const key = launchKey(props.kind, props.workKey)
  return <><button type="button" className="ml-trigger" aria-haspopup="dialog" onClick={() => setOpen(true)}>
    <ExternalLink size={15} aria-hidden="true" />{isReading(props.kind) ? '去哪读' : '去哪看'}</button>
    {open && createPortal(<Panel {...props} storage={key} key={key} close={() => setOpen(false)} />, document.body)}
  </>
}
const storageError = '本机存储不可用，设置未保存。'

// 私人入口不借用同名站点的标记，也不请求 favicon。
const marks: Record<string, [string, string]> = {
  '哔哩哔哩': ['bili', 'rose'], '腾讯视频': ['腾', 'blue'], '爱奇艺': ['iQ', 'jade'],
  '优酷': ['优', 'blue'], '芒果TV': ['M', 'amber'], '微信读书': ['读', 'blue'],
  '起点中文网': ['起', 'rose'], '晋江文学城': ['晋', 'jade'], '哔哩哔哩漫画': ['漫', 'rose'],
  '腾讯动漫': ['漫', 'amber'], 'TVmaze': ['TV', 'jade'], 'Open Library': ['OL', 'amber'],
  'Bangumi': ['bgm', 'rose'], '维基数据': ['W', 'blue'],
}

function PlatformMark({ name }: { name?: string }) {
  const [mark, tone] = name ? marks[name] ?? [name.slice(0, 1), 'jade'] : ['', 'private']
  // CSS 字标不改变链接文本、搜索入口前缀或复选框名称。
  return <span className="ml-mark" data-tone={tone} data-mark={mark} aria-hidden="true">
    {!name && <LockKeyhole size={17} />}
  </span>
}

export function LaunchSearch({ label, placeholder, value, onChange }: {
  label: string; placeholder: string; value: string; onChange: (value: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return <div className="ml-filter">
    <Search size={16} aria-hidden="true" />
    <input type="search" ref={input} aria-label={label} placeholder={placeholder} value={value}
      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      onChange={e => onChange(e.target.value)} onKeyDown={e => {
        if (e.key === 'Escape' && value && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onChange('')
        }
      }} />
    {value && <button type="button" aria-label={`清空${label}`} onClick={() => { onChange(''); input.current?.focus() }}>
      <X size={16} aria-hidden="true" />
    </button>}
  </div>
}

export function PlatformRows({ prefs, include, notify }: {
  prefs: Preferences; include?: (name: string) => boolean; notify: (message: string) => void
}) {
  const [query, setQuery] = useState('')
  const [hiddenOnly, setHiddenOnly] = useState(false)
  const platforms = prefs.order.filter(name => !include || include(name))
  const longList = platforms.length > 6
  const hiddenCount = platforms.filter(name => prefs.hidden.includes(name)).length
  const needle = query.trim().toLowerCase().replace(/\s+/g, '')
  const visible = longList ? platforms.filter(name => (!hiddenOnly || prefs.hidden.includes(name)) &&
    [name, marks[name]?.[0]].some(text => text?.toLowerCase().replace(/\s+/g, '').includes(needle))) : platforms
  function change(name: string, action: 'show' | 'hide' | 'pin') {
    try {
      changePlatform(name, action)
      if (action === 'show' && hiddenCount === 1) setHiddenOnly(false)
      notify('')
    }
    catch { notify(storageError) }
  }
  return <>
    {prefs.unavailable && <p role="alert">无法读取常用平台，暂时显示默认平台。</p>}
    {longList && <div className="ml-filters">
      <LaunchSearch label="查找平台" placeholder="按平台名查找" value={query} onChange={setQuery} />
      <button type="button" className="ml-hidden-filter" aria-pressed={hiddenOnly} onClick={() => setHiddenOnly(!hiddenOnly)}>
        只看隐藏 · {hiddenCount}
      </button>
    </div>}
    {!visible.length && <p>{!platforms.length ? '暂无可设置的平台。' : hiddenOnly && !hiddenCount ? '没有隐藏的平台。' : '没有匹配的平台。'}</p>}
    {visible.map(name => {
      const hidden = prefs.hidden.includes(name)
      return <div className="ml-row ml-platform" key={name}>
        <label><input type="checkbox" checked={!hidden} disabled={prefs.unavailable}
          onChange={e => change(name, e.target.checked ? 'show' : 'hide')} />
          <PlatformMark name={name} />{name}</label>
        {hidden ? <button type="button" className="ml-restore" disabled={prefs.unavailable} onClick={() => change(name, 'show')}>恢复</button>
          : <button type="button" disabled={prefs.unavailable} onClick={() => change(name, 'pin')}><ArrowUp size={15} aria-hidden="true" />置顶</button>}
      </div>
    })}
  </>
}

function Panel({ kind, title, edition, links = [], storage, close }: Props & { storage: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    // 卸载前正常关闭，浏览器才能把焦点还给原季或原版本的入口。
    return () => node.close()
  }, [])
  const [prefs, setPrefs] = useState(loadPlatforms)
  const [work, setWork] = useState(() => loadWorkLinks(storage))
  const [message, setMessage] = useState<ReactNode>('')
  const [copied, setCopied] = useState<{ href?: string }>()
  const [url, setUrl] = useState(''), [label, setLabel] = useState('')
  useEffect(() => {
    const refresh = () => { setPrefs(loadPlatforms()); setWork(loadWorkLinks(storage)) }
    return subscribeLaunch(refresh)
  }, [storage])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(undefined), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])
  function update(change: () => boolean) {
    try { setMessage(change() ? '' : '本机链接已变化，请重新核对。') }
    catch { setMessage(storageError) }
  }
  const search = searchLinks(kind, title)
  const direct = directPlatforms(links)
  const byLevel = (level: Destination['level']) => ordered(direct.filter(x => x.level === level), prefs, work)
  const reachable = [...byLevel('episode'), ...byLevel('work')]
  const references = byLevel('info')
  const bookmarks = ordered(work.bookmarks.map(b => ({ name: `local:${b.name}`, url: b.url, label: b.name })), prefs, work)
  const searches = ordered(search, prefs, work)
  const heading = isReading(kind) ? '去哪读' : '去哪看'
  const titleName = isReading(kind) ? '书名' : '片名'
  const MediaIcon = isReading(kind) ? BookOpen : Clapperboard
  // 星标是平台偏好，只有和「继续上次」一致的唯一落点才能标成本作首选。
  const { favorite } = work
  const preferred = resumeDestination(links, prefs, work)
  const hidden = favorite && prefs.hidden.includes(favorite)
  const matches = (item: { name: string }) => item.name === favorite
  function favoriteHint() {
    if (prefs.unavailable) return '无法读取平台偏好，请手动选择。'
    if (!favorite || preferred) return ''
    if (hidden) return `首选平台「${favorite}」已隐藏。`
    if (favorite.startsWith('local:')) return bookmarks.some(matches)
      ? '首选私人链接有重名，请核对后手动选择。' : '首选私人链接已不可用，请重新选择。'
    if (reachable.some(matches)) return `${favorite} 有多个落点，请核对版本后手动选择。`
    if (searches.some(matches)) return `首选平台「${favorite}」暂无直达页，可去站内搜索。`
    if (references.some(matches)) return `首选平台「${favorite}」只有资料页，请换个平台。`
    return '本版暂无首选平台的入口，请重新选择。'
  }
  const hint = favoriteHint()

  function copyButton(text: string, href?: string) {
    const copyLabel = href ? `复制链接 ${text}` : '复制标题'
    const checked = copied && copied.href === href
    return <button type="button" className="ml-copy" aria-label={copyLabel} title={href ? copyLabel : `只复制${titleName}`} data-copied={checked}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(href ?? text)
          setMessage('')
          setCopied({ href })
        } catch {
          setCopied(undefined)
          setMessage(href ? '无法访问剪贴板，请在浏览器中手动复制。' :
            <label className="ml-manual">请手动复制{titleName}
              <input readOnly autoFocus value={text} autoComplete="off" spellCheck={false}
                onFocus={e => e.currentTarget.select()} onClick={e => e.currentTarget.select()} />
            </label>)
        }
      }}>
      {checked ? <Check size={17} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      {!href && '复制标题'}
    </button>
  }

  function entry(name: string, href: string, label: string, level: Destination['level'] | 'private' | 'search') {
    const privateLink = level === 'private'
    const fav = favorite === name
    const primary = fav && !!preferred && (privateLink ? preferred.private : !preferred.private && preferred.url === href)
    const state = primary ? '本作首选' : !fav && work.last === name ? (privateLink ? '上次使用' : '上次平台') : ''
    const { hostname: host, pathname, searchParams } = new URL(href)
    const page = level === 'episode' ? '本集' : level === 'work' ? '作品页' : ''
    const duplicate = direct.some(d => d.name === name && d.level === level && d.label === label && d.url !== href)
    const text = duplicate ? `${label} · ${searchParams.get('v') || pathname.split('/').filter(Boolean).at(-1)}` : label
    const caption = <>
      <PlatformMark name={privateLink ? undefined : name} />
      <span className="ml-caption">{page && !text.includes(name) && `${name} · `}{text}
        <small>{page === '作品页' && !text.includes(page) && `${page} · `}{host}{state && <span> · {state}</span>}</small>
      </span>
    </>
    const starLabel = `${fav ? '取消首选' : '设为首选'} ${text}`
    return <div key={href} className="ml-entry" data-level={level} data-favorite={primary}>
      {privateLink ? <button type="button" className="ml-private" onClick={() => {
        if (!window.confirm(`即将打开私人链接：${host}\n请核对域名。这不是番账验证的平台。`)) return
        // 确认框显示期间，另一窗口可能已经换址或解绑。新旧地址都不能代替本次确认。
        const current = loadWorkLinks(storage)
        if (!current.bookmarks.some(b => b.name === label && b.url === href)) {
          setWork(current)
          setMessage('本机链接已变化，请重新核对。')
          return
        }
        window.open(href, '_blank', 'noopener,noreferrer')
        update(() => setLaunchChoice(storage, 'last', name))
      }}>{caption}</button> : <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
        onClick={() => update(() => setLaunchChoice(storage, 'last', name))}>{caption}</a>}
      {copyButton(text, href)}
      <button type="button" aria-label={starLabel} title={starLabel} aria-pressed={fav}
        onClick={() => update(() => setLaunchChoice(storage, 'favorite', fav ? undefined : name))}>
        <Star size={18} fill={primary ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>
      {privateLink && <button type="button" className="ml-unlink" onClick={() => update(() => unlinkPrivateLink(storage, { name: text, url: href }))}>解绑</button>}
    </div>
  }
  return <dialog className="ml-dialog" ref={dialog} aria-label={heading}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close() }} onKeyDown={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) close() }}>
    <div className="ml-panel">
      <div className="ml-row ml-bar">
        <span><MediaIcon size={17} aria-hidden="true" />{heading}</span>
        {copyButton(title.trim())}
        <button type="button" onClick={close} aria-label="关闭平台选择"><X size={19} aria-hidden="true" /></button>
      </div>
      <header className="ml-work">
        <strong>{title}</strong>
        {edition && <small>{edition}</small>}
        <p>星标选择本作的首选平台。打开网页不会改变进度。</p>
        {hint && <div className="ml-hint">
          <span>{hint}</span>
          {favorite && hidden && <button type="button" onClick={() => {
            try { changePlatform(favorite, 'show'); setMessage('已在常用平台中恢复显示') }
            catch { setMessage(storageError) }
          }}>恢复显示</button>}
          {favorite && !hidden && !prefs.unavailable && ![...direct, ...bookmarks, ...searches].some(matches) &&
            <button type="button" onClick={() => update(() => setLaunchChoice(storage, 'favorite'))}>取消首选</button>}
        </div>}
      </header>
      {reachable.length > 0 && <section className="ml-group ml-direct">
        <h4><ArrowUpRight size={16} aria-hidden="true" />可直达</h4>
        {reachable.map(l => entry(l.name, l.url, l.label, l.level))}
      </section>}
      {references.length > 0 && <section className="ml-group">
        <h4><FileText size={15} aria-hidden="true" />作品资料 · 仅供查阅</h4>
        {references.map(l => entry(l.name, l.url, l.label, l.level))}
      </section>}
      {bookmarks.length > 0 && <section className="ml-group">
        <h4><LockKeyhole size={15} aria-hidden="true" />我的链接 · 仅本机</h4>
        {bookmarks.map(b => entry(b.name, b.url, b.label, 'private'))}
      </section>}
      <section className="ml-group">
        <h4><Search size={15} aria-hidden="true" />去平台搜索 · 不代表已收录</h4>
        {searches.map(p => entry(p.name, p.url, `搜索${p.name}`, 'search'))}
        {!searches.length && <p>{search.length ? '搜索平台已隐藏，可在下方「常用平台」中勾选。' : '当前标题无法用于站内搜索。'}</p>}
      </section>
      <details>
        <summary><Plus size={17} aria-hidden="true" />添加本作私人链接<ChevronDown aria-hidden="true" size={16} /></summary>
        <p>只保存在此设备和浏览器。不自动访问或同步。请使用公开 HTTPS 作品页，不要粘贴含登录信息的链接。</p>
        <input aria-label="自定义平台名" placeholder="平台名称" maxLength={36} autoComplete="off" spellCheck={false} value={label} onChange={e => setLabel(e.target.value)} />
        <input aria-label="私人作品链接" type="url" maxLength={1500} placeholder="https://…" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          value={url} onChange={e => setUrl(e.target.value)} />
        <button className="ml-save" type="button" onClick={() => {
          const target = bookmarkUrl(url.trim()), name = label.trim()
          if (!target || !name) return setMessage('请填写名称和有效 HTTPS 作品地址，去掉签名、跟踪参数或跳转包装。')
          try {
            const error = addPrivateLink(storage, { name, url: target.href, title })
            if (error) return setMessage(error)
            setUrl(''); setLabel(''); setMessage('已存到本机')
          } catch { setMessage(storageError) }
        }}>保存私人链接</button>
      </details>
      <details>
        <summary><SlidersHorizontal size={16} aria-hidden="true" />常用平台 · 排序和隐藏<ChevronDown aria-hidden="true" size={16} /></summary>
        <PlatformRows prefs={prefs} notify={setMessage} include={name => search.some(p => p.name === name) || direct.some(p => p.name === name)} />
      </details>
    </div>
    <p role="status">{message || (copied && (copied.href ? '链接已复制' : `已复制${titleName}`))}</p>
  </dialog>
}

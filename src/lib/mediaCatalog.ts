import { authorKeys, filterCandidate, mediaQuery, publicQueryIssue, queryIssue } from './mediaQuery'
import Dexie, { type Table } from 'dexie'
import { mediaKinds, mediaTerms, mediaTitleKey, novelTitlePrefixes, rankMedia, volumeIndexPrefixes, type MediaHit, type MediaKind } from '../../shared/media-discovery.mjs'

type Entry = { revision: string; terms: string[]; hit: MediaHit; id: string }
type Manifest = { id: 'active'; revision: string; count: number; authors?: boolean; counts?: Partial<Record<MediaKind, number>> }
// 目录是可丢弃并重建的本机索引，绝不加入主库、搬家包或同步。
class MediaIndex extends Dexie {
  entries!: Table<Entry,string>
  manifest!: Table<Manifest,string>
  constructor() {
    super('anime-log-media-catalog')
    this.version(1).stores({entries:'id, revision, *terms',manifest:'id'})
  }
}
const index = new MediaIndex()
// 目录和收藏位于两个独立数据库。只在替换指针与确认收藏期间跨标签互斥，分批导入仍可并行。
export async function withCatalogLock<T>(mode: LockMode, run: () => Promise<T>): Promise<T> {
  if (typeof window === 'undefined' || !navigator.locks) return run()
  return await navigator.locks.request('anime-log:media-catalog', { mode }, run)
}
export const activeCatalog = () => index.manifest.get('active')
const invalid = '目录格式不符或文件不完整，请使用番账生成的离线目录。'
function entry(row: MediaHit, revision: string): Entry {
  const { kind, sourceId, title, aliases, originalTitle, author, year, region, edition = '' } = row
  if (!mediaKinds.includes(kind) || typeof sourceId !== 'string' || !/^[1-9]\d{0,25}$/.test(sourceId) ||
    !Array.isArray(aliases) || aliases.length>16 || ![title,originalTitle,author,year,region,edition,...aliases].every(s =>
      typeof s === 'string' && s.length<=180 && !/[\x00-\x1f]|:\/\//.test(s)) || !mediaTitleKey(title) || year!.length>12) throw Error(invalid)
  const names = [title,originalTitle!,...aliases].map(mediaTitleKey).filter(Boolean)
  const terms = [...new Set(names.map(n=>`${revision}:${kind}:${n}`))]
  // 每行一个按类型排列的游标。无需为每个字串建倒排索引，也不改变旧目录表结构。
  terms.push(revision + ':byKind:' + kind + ':' + sourceId)
  // 与题名前缀分开，不改 v1 表结构。旧批次无作者键，重新导入前只查收藏。
  if (kind === 'novel' || kind === 'manga') {
    for (const key of authorKeys(author)) terms.push(revision + ':author:' + kind + ':' + key)
  }
  const hit: MediaHit = {kind,sourceId,title,aliases,originalTitle,author,year,region,...(edition && { edition }),source:'bgm',sourceType:'subject',
    platform:'本机离线目录',level:'info',pageUrl:`https://bgm.tv/subject/${sourceId}`}
  return { revision, id:`${revision}:${sourceId}`, terms,hit }
}
export async function importCatalog(file: Blob, progress: (n:number)=>void = () => {}) {
  // 批次号在每一项的主键、索引与词条中重复。用 22 个字符保留 128 位随机值。
  const revision = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).slice(0, 22)
  const old = await activeCatalog()
  const reader=file.stream().pipeThrough(new TextDecoderStream('utf-8',{fatal:true})).getReader()
  let buffer='', count=0, started=false, ended=false
  const batch:Entry[]=[]
  const counts: Partial<Record<MediaKind, number>> = {}
  async function flush() {
    if(!batch.length) return
    await index.entries.bulkAdd(batch)
    batch.length=0; progress(count)
  }
  try {
    for (;;) {
      const {value,done} = await reader.read()
      const lines=(buffer+(value ?? '')).split(/\r?\n/)
      buffer=done?'':lines.pop()!
      if(buffer.length>32000) throw Error(invalid)
      for (const line of lines) {
        if (!started && line==='番账离线目录 v1') { started=true; continue }
        if (ended && !line) continue
        if (!started || ended || line.length>32000) throw Error(invalid)
        if (count && line===`总计 ${count}`) { ended=true; continue }
        const row = entry(JSON.parse(line), revision)
        counts[row.hit.kind] = (counts[row.hit.kind] ?? 0) + 1
        batch.push(row); count++
        if(batch.length===500) await flush()
      }
      if(done) break
    }
    if(!ended) throw Error(invalid)
    await flush()
    await withCatalogLock('exclusive', () => index.transaction('rw',index.entries,index.manifest,async()=>{
      if((await activeCatalog())?.revision!==old?.revision) throw Error('目录已由其他窗口更改，请刷新。')
      if(old) await index.entries.where('revision').equals(old.revision).delete()
      await index.manifest.put({id:'active',revision,count,counts,authors:true})
    }))
    return count
  } catch(e) {
    await index.entries.where('revision').equals(revision).delete()
    throw Error(e instanceof Error && e.name==='QuotaExceededError'?'本机空间不足，未替换目录。':invalid)
  } finally { await reader.cancel().catch(()=>{}) }
}
export async function clearCatalog() {
  await withCatalogLock('exclusive', () => index.transaction('rw',index.entries,index.manifest,async()=>{
    const old=await activeCatalog()
    if(old) await index.entries.where('revision').equals(old.revision).delete()
    await index.manifest.delete('active')
  }))
}
// 回读用户选中的目录批次和编号。旧 v1 行没有批次字段，查询时用所属索引行补齐。
export async function readCatalogHit(hit: MediaHit, unique = false) {
  return index.transaction('r', index.entries, index.manifest, async () => {
    const current = await activeCatalog()
    if (!current || hit.catalogRevision !== current.revision) return
    const stored = await index.entries.get(current.revision + ':' + hit.sourceId)
    if (!stored || stored.hit.kind !== hit.kind) return
    if (unique) {
      // 不受作者、年份过滤或前十截断影响。另一个编号把此题名列作别名时也交回人工核对。
      const term = current.revision + ':' + hit.kind + ':' + mediaTitleKey(stored.hit.title)
      const other = await index.entries.where('terms').equals(term).filter(row => row.id !== stored.id).first()
      if (other) throw Error('目录内同名多版，请逐条核对。')
    }
    return catalogHit(stored)
  })
}
function catalogHit(row: Entry): MediaHit {
  return { ...row.hit, catalogRevision: row.revision }
}
export async function localMatches(kind: MediaKind, raw: string, rejected?: Set<string>) {
  if (queryIssue(raw)) return []
  const criteria = mediaQuery(kind, raw)
  const { title: query, author } = criteria
  const matches = filterCandidate(criteria, rejected)
  if(!mediaTitleKey(query) && !author) return []
  return index.transaction('r',index.entries,index.manifest,async()=>{
    const current=await activeCatalog()
    if(!current) return []
    if (!query) {
      if (!current.authors) return []
      const term = current.revision + ':author:' + kind + ':' + mediaTitleKey(author)
      const entries = await index.entries.where('terms').equals(term).filter(row => matches(row.hit)).limit(10).toArray()
      return entries.map(catalogHit)
    }
    const prefix = current.revision + ':' + kind + ':'
    const prefixes = [...volumeIndexPrefixes(kind, query), ...novelTitlePrefixes(kind, query)]
    if (prefixes.length) {
      // 兼容旧目录。只扫同一书名的卷标或编号段，先核对题名和作者再截取，避免长系列漏掉后卷。
      const rows = await index.entries.where('terms').startsWithAnyOf(prefixes.map(v => prefix + v))
        .distinct().filter(({ hit }) => matches(hit) && rankMedia([hit], kind, query).length > 0).limit(60).toArray()
      return rankMedia(rows.map(catalogHit), kind, query).slice(0, 10)
    }
    const pool: MediaHit[] = []
    const seen = new Set<string>()
    for (const name of mediaTerms(kind,query,true)) {
      const key = mediaTitleKey(name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const term = prefix + key
      // 原词有衍生作品时仍要查精确译名；只对原词开放前缀，不能用别名的衍生作品补位。
      const terms = index.entries.where('terms')
      const scan = name === query ? terms.startsWith(term) : terms.equals(term)
      const rows = await scan.distinct().filter(row => matches(row.hit)).limit(60).toArray()
      for (const row of rows) {
        const hit = catalogHit(row)
        pool.push(name === query ? hit : { ...hit, aliases: [...(hit.aliases ?? []),query] })
      }
    }
    return rankMedia(pool,kind,query).slice(0,10)
  })
}

// 只受用户主动操作触发。保留点号、斜杠、数字和卷标的原有严格查法。
export function canSearchInside(kind: MediaKind, raw: string) {
  if (publicQueryIssue(kind, raw)) return false
  return /^\p{L}{3,}$/u.test(mediaTitleKey(mediaQuery(kind, raw).title))
}

export async function searchInsideTitles(kind: MediaKind, raw: string, revision: string, signal: AbortSignal,
  progress?: (checked: number, total: number) => void): Promise<MediaHit[]> {
  signal.throwIfAborted()
  if (!canSearchInside(kind, raw)) return []
  const { title, matches } = mediaQuery(kind, raw)
  const needle = mediaTitleKey(title)
  const manifest = await activeCatalog()
  const stale = '目录已变化，请刷新本机目录后重新查找。'
  if (!manifest || manifest.revision !== revision) throw Error(stale)
  // 老目录按旧主键分批，先限定批次和类别再比题名。新目录仅读当前类别。
  const scoped = !!manifest.counts
  const total = scoped ? manifest.counts?.[kind] ?? 0 : manifest.count
  const prefix = revision + (scoped ? ':byKind:' + kind + ':' : ':')
  const upper = prefix + '\uffff'
  let after = prefix, checked = 0
  let best: MediaHit[] = []
  while (checked < total) {
    signal.throwIfAborted()
    const rows = await index.transaction('r', index.manifest, index.entries, async () => {
      if ((await activeCatalog())?.revision !== revision) throw Error(stale)
      return index.entries.where(scoped ? 'terms' : 'id').between(after, upper, false, false).limit(384).toArray()
    })
    signal.throwIfAborted()
    if (!rows.length) throw Error('本机目录不完整，请重新导入。')
    const last = rows[rows.length - 1]
    after = scoped ? prefix + last.hit.sourceId : last.id
    const batch = rows.filter(({ hit }) => hit.kind === kind && matches(hit) &&
      [hit.title, hit.originalTitle, ...(hit.aliases ?? [])].some(name => name && mediaTitleKey(name).includes(needle)))
    if (batch.length) best = rankMedia([...best, ...batch.map(catalogHit)], kind, title).slice(0, 10)
    checked += rows.length
    progress?.(checked, total)
    // 不持有跨批事务，允许取消、输入以及其它窗口替换目录。
    if (checked < total) await new Promise(resolve => setTimeout(resolve, 0))
  }
  if ((await activeCatalog())?.revision !== revision) throw Error(stale)
  signal.throwIfAborted()
  return best
}

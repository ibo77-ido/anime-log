import { mediaQuery } from './mediaQuery'
import Dexie, { type Table } from 'dexie'
import { mediaKinds, mediaTerms, mediaTitleKey, novelTitlePrefixes, rankMedia, volumeIndexPrefixes, type MediaHit, type MediaKind } from '../../shared/media-discovery.mjs'

type Entry = { revision: string; terms: string[]; hit: MediaHit; id: string }
type Manifest = { id: 'active'; revision: string; count: number }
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
export const activeCatalog = () => index.manifest.get('active')
const invalid = '目录格式不符或文件不完整，请使用番账生成的离线目录。'
function entry(row: MediaHit, revision: string): Entry {
  const { kind, sourceId, title, aliases, originalTitle, author, year, region } = row
  if (!mediaKinds.includes(kind) || typeof sourceId !== 'string' || !/^[1-9]\d{0,25}$/.test(sourceId) ||
    !Array.isArray(aliases) || aliases.length>16 || ![title,originalTitle,author,year,region,...aliases].every(s =>
      typeof s === 'string' && s.length<=180 && !/[\x00-\x1f]|:\/\//.test(s)) || !mediaTitleKey(title) || year!.length>12) throw Error(invalid)
  const names = [title,originalTitle!,...aliases].map(mediaTitleKey).filter(Boolean)
  const terms = [...new Set(names.map(n=>`${revision}:${kind}:${n}`))]
  const hit: MediaHit = {kind,sourceId,title,aliases,originalTitle,author,year,region,source:'bgm',sourceType:'subject',
    platform:'本机离线目录',level:'info',pageUrl:`https://bgm.tv/subject/${sourceId}`}
  return { revision, id:`${revision}:${sourceId}`, terms,hit }
}
export async function importCatalog(file: Blob, progress: (n:number)=>void = () => {}) {
  const revision=crypto.randomUUID(), old=await activeCatalog()
  const reader=file.stream().pipeThrough(new TextDecoderStream('utf-8',{fatal:true})).getReader()
  let buffer='', count=0, started=false, ended=false
  const batch:Entry[]=[]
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
        batch.push(entry(JSON.parse(line),revision)); count++
        if(batch.length===500) await flush()
      }
      if(done) break
    }
    if(!ended) throw Error(invalid)
    await flush()
    await index.transaction('rw',index.entries,index.manifest,async()=>{
      if((await activeCatalog())?.revision!==old?.revision) throw Error('目录已由其他窗口更改，请刷新。')
      if(old) await index.entries.where('revision').equals(old.revision).delete()
      await index.manifest.put({id:'active',revision,count})
    })
    return count
  } catch(e) {
    await index.entries.where('revision').equals(revision).delete()
    throw Error(e instanceof Error && e.name==='QuotaExceededError'?'本机空间不足，未替换目录。':invalid)
  } finally { await reader.cancel().catch(()=>{}) }
}
export async function clearCatalog() {
  await index.transaction('rw',index.entries,index.manifest,async()=>{
    const old=await activeCatalog()
    if(old) await index.entries.where('revision').equals(old.revision).delete()
    await index.manifest.delete('active')
  })
}
export async function localMatches(kind:MediaKind,raw:string) {
  const {title:query,matches} = mediaQuery(kind,raw)
  if(!mediaTitleKey(query)) return []
  return index.transaction('r',index.entries,index.manifest,async()=>{
    const current=await activeCatalog()
    if(!current) return []
    const prefix = current.revision + ':' + kind + ':'
    const prefixes = [...volumeIndexPrefixes(kind, query), ...novelTitlePrefixes(kind, query)]
    if (prefixes.length) {
      // 兼容旧目录。只扫同一书名的卷标或编号段，先核对题名和作者再截取，避免长系列漏掉后卷。
      const rows = await index.entries.where('terms').startsWithAnyOf(prefixes.map(v => prefix + v))
        .distinct().filter(({ hit }) => matches(hit) && rankMedia([hit], kind, query).length > 0).limit(60).toArray()
      return rankMedia(rows.map(row => row.hit), kind, query).slice(0, 10)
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
      for (const {hit} of rows) {
        pool.push(name === query ? hit : { ...hit, aliases: [...(hit.aliases ?? []),query] })
      }
    }
    return rankMedia(pool,kind,query).slice(0,10)
  })
}

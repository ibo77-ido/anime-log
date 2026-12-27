// 只消费用户选择的本地归档，不下载、不分发，也不改旧番库使用的动画目录。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { mediaKinds, parseBangumiMedia } from '../shared/media-discovery.mjs'
import { toSimplified } from '../server/search-script.mjs'

// 数字平台来自 bangumi/common 的 subject_platforms.yml；只接收已知媒介组合。
const formats = { 1:{1001:'漫画',1002:'小说'}, 2:{3:'剧场版'}, 6:{1:'日剧',2:'欧美剧',3:'华语剧',6001:'电视剧',6002:'电影',6004:'综艺'} }
export function extractMedia(s) {
  if (!formats[s?.type] || s.nsfw || !Number.isSafeInteger(s.id) || s.id < 1) return
  const platform = formats[s.type][s.platform] || s.platform
  const title = (s.name_cn || s.name || '').trim()
  if (!title || !Number.isInteger(s.type) || typeof platform !== 'string') return
  const info = typeof s.infobox === 'string' ? s.infobox : ''
  const infobox = []
  for(const [,key,raw] of info.matchAll(/^\|\s*(别名|中文名|原作|作者|其他名称|国家\/地区|地区|作画)\s*=\s*(\{[^}]*\}|[^\r\n]*)/gm)) {
    const values = raw.startsWith('{') ? [...raw.matchAll(/\[([^\[\]\r\n]+)\]/g)].map(m=>m[1]) : [raw]
    for(const value of values) if(!value.includes('://')) infobox.push({key,value})
  }
  const names = [s.name,s.name_cn,...infobox.filter(f=>f.key==='别名').map(f=>f.value)]
  for(const name of names) if(name && !/[\u3040-\u30ff]/u.test(name) && toSimplified(name)!==name) infobox.push({key:'别名',value:toSimplified(name)})
  const tags = [...(s.tags || []), ...(s.meta_tags || [])].map(t=>typeof t==='string'?{name:t}:t)
  const item = {id:s.id,type:s.type,name:s.name,name_cn:s.name_cn,platform,tags,date:s.date,infobox}
  for (const kind of mediaKinds) {
    const [hit] = parseBangumiMedia({data:[item]},kind,title)
    if(!hit) continue
    const {sourceId,originalTitle,aliases,year,author,region}=hit
    const record = { kind,sourceId,title:hit.title,originalTitle,aliases,year,author,region }
    if (!JSON.stringify(record).includes('://')) return record
  }
}
if (import.meta.main) {
  const [archive,output]=process.argv.slice(2)
  if (!archive || !output) throw Error('用法：node scripts/import-media-catalog.mjs 本地归档.zip 新目录.ndjson')
  const file=await open(output,'wx')
  let count=0, chunk=''
  try {
    await file.writeFile('番账离线目录 v1\n')
    const tar=spawn('tar',['-xOf',resolve(archive),'subject.jsonlines'],{windowsHide:true,stdio:['ignore','pipe','inherit']})
    const finished=once(tar,'close')
    try {
      for await (const line of createInterface({input:tar.stdout,crlfDelay:Infinity})) {
        if(!line) continue
        const row=extractMedia(JSON.parse(line))
        if(!row) continue
        chunk+=JSON.stringify(row)+'\n';count++
        if(count%1000===0) {await file.writeFile(chunk);chunk=''}
      }
      if((await finished)[0]!==0||!count) throw Error('未读到完整可用的条目，输出文件不可导入')
      await file.writeFile(chunk+`总计 ${count}\n`)
      console.log('已导出本机目录：',count,'条。请在设置 → 数据 → 试用影视书架中导入。')
    } finally { if(tar.exitCode===null && !tar.signalCode) tar.kill() }
  } finally {await file.close()}
}

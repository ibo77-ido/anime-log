import { useEffect, useState } from 'react'
import { activeCatalog, clearCatalog, importCatalog } from '@/lib/mediaCatalog'

export default function MediaCatalogSettings() {
  const [count, setCount] = useState(0), [busy, setBusy] = useState(false), [message, notify] = useState('')
  useEffect(() => { void activeCatalog().then(c=>setCount(c?.count ?? 0)).catch(()=>notify('无法读取此设备目录。')) }, [])
  async function change(file?: File) {
    if (busy || (!file && !window.confirm('仅清空本机离线目录？不会移除收藏、书签或进度。'))) return
    setBusy(true); notify('')
    try {
      if(file) setCount(await importCatalog(file,n=>notify(`已索引 ${n} 条…`)))
      else { await clearCatalog(); setCount(0) }
      notify(file?'目录已更新，可断网按标题或别名查找。':'已清空目录。')
    } catch(e) { notify(e instanceof Error?e.message:'目录读写失败。') }
    finally {setBusy(false)}
  }
  return <details style={{marginTop:12}}>
    <summary>本机离线目录 · {count} 条</summary>
    <p className="data-sub">选择由本地 Bangumi 归档转换的番账目录（.ndjson），成功后替换旧目录。仅在此浏览器使用，不上传或同步。</p>
    <input type="file" aria-label="导入本机离线目录" disabled={busy} accept=".ndjson" style={{maxWidth:'100%'}} onChange={e=>{
      const file=e.currentTarget.files?.[0]; e.currentTarget.value=''; if(file) void change(file)
    }} />
    {count>0 && <button type="button" className="data-btn" disabled={busy} onClick={()=>void change()}>清空离线目录</button>}
    <p role="status">{message}</p>
  </details>
}

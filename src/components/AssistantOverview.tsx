import { useState } from 'react'
import { ChevronRight, History, Lightbulb, ChartNoAxesColumn, RotateCw, ChevronUp, Eye, EyeOff } from 'lucide-react'
import AssistantFollowUp from './AssistantFollowUp'
import type { SeasonRow } from '@/types'
import { coverSrc } from '@/lib/cover'
import { displayLabel } from '@/lib/series'
import { watchBrief } from '@/lib/assistant'

export type Workspace = '总览' | '对话' | '任务' | '记忆' | '待定箱'
const cards = ['上次记到','作品动态','随便看看'] as const
type Card = typeof cards[number]
const key = 'anime-log-assistant-overview-v1'
function layout():{order:Card[];hidden:Card[]} {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (data?.order?.length === 3 && cards.every(c => data.order.includes(c)) && Array.isArray(data.hidden)) return data
  } catch { /* local preferences are optional */ }
  return {order:[...cards],hidden:[]}
}
const ideas = [['只有 40 分钟，','今晚看点什么？','今晚只有40分钟，推荐一部'],['从想看里，','随机挑一部？','从想看里随机抽一部'],['换个角度，','看看本月回顾？','本月回顾'],['想来点短篇？','找一部适合下饭的','筛出适合下饭的短篇']]
export function ResumeCard({row,onOpen}:{row:SeasonRow;onOpen:(row:SeasonRow)=>void}) {
  const { work,season }=row
  const cover=coverSrc(season.coverUrl ?? work.coverUrl,season.source)
  const point=season.resume
  const time=point ? `${Math.floor(point.seconds/60)}:${String(point.seconds%60).padStart(2,'0')}` : ''
  const at=point ? season.resumeAt : season.lastWatchedAt
  return <button className="ai-resume" onClick={() => onOpen(row)}>
    {cover && <img src={cover} alt="" onError={e=>{e.currentTarget.hidden=true}} />}
    <span><strong>{work.title}</strong><span>{displayLabel(season)} · 第 {point?.episode ?? season.watchedEps} 集 {time}</span>
    {at ? <small>{new Date(at).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small> : null}</span><ChevronRight size={19}/>
  </button>
}
interface Props {
  messages:boolean; rows:SeasonRow[]; onOpen:(row:SeasonRow)=>void; onHistory:()=>void; onCalendar:(date:string)=>void; onSettings:()=>void
  onAsk:(text:string)=>void; onTab:(tab:Workspace)=>void; onSearch:()=>void
}
export default function AssistantOverview({messages,rows,onOpen,onHistory,onCalendar,onSettings,onAsk,onTab,onSearch}:Props) {
  const [{order,hidden},setLayout]=useState(layout)
  const [shuffleCount, setShuffleCount] = useState(0)
  const idea = shuffleCount % ideas.length
  const [warn,setWarn]=useState(false)
  const recent=watchBrief(rows)[0]?.row
  function save(next:ReturnType<typeof layout>) {
    setLayout(next)
    try {localStorage.setItem(key,JSON.stringify(next))} catch { setWarn(true) }
  }
  return <div className="ai-overview">
    {order.filter(card=>!hidden.includes(card)).map(card=>card==='上次记到' ? <section key={card}>
      <div className="ai-title"><h3><History/>{card}</h3><button onClick={onHistory}>全部记录 <ChevronRight/></button></div>
      {recent ? <ResumeCard row={recent} onOpen={onOpen}/> : <button className="ai-empty" onClick={onSearch}><span>{rows.length?'暂时没有续看点或观看记录':'还没有收录作品'}</span>记第一部 <ChevronRight size={16}/></button>}
    </section> : card==='作品动态' ? messages && <AssistantFollowUp onOpenSettings={onSettings} key={card} rows={rows} onOpenCalendar={onCalendar}/> : <section key={card}>
      <div className="ai-title">
        <h3><Lightbulb/>{card}</h3>
        <button className="ai-shuffle" onClick={() => setShuffleCount(count => count + 1)}>
          <RotateCw aria-hidden="true" style={{ transform: `rotate(${shuffleCount}turn)` }} /> 换一换
        </button>
      </div>
      <button className="ai-idea" onClick={() => onAsk(ideas[idea][2])} aria-live="polite" aria-atomic="true" data-shuffled={shuffleCount > 0}>
        <strong key={idea}>{ideas[idea][0]}<br/>{ideas[idea][1]}</strong>
        <span>{idea === 2 ? '生成回顾' : '帮我挑一部'} →</span>
        <svg viewBox="0 0 164 110" preserveAspectRatio="xMaxYMax meet" aria-hidden="true"><circle cx="110" cy="66" r="60" fill="currentColor" opacity=".08"/><path fill="#f8cc62" d="M125 20a24 24 0 1 0 21 34 26 26 0 0 1-21-34"/><path fill="#469384" d="M3 110 73 77l42 12 14-20 35 13v28"/><path fill="#126e5e" d="M15 110h149V41l-17 35h7l-15 20-12-37-15 33h6l-7 16"/><path fill="#ecaa53" d="m46 100 28-39h30l25 39"/><path fill="#fff4c2" stroke="#765733" strokeWidth="3" d="M47 100h51L73 63z"/><path fill="#624624" d="M63 99h20l-10-18"/><path fill="#fff" d="m65 30 2 6 5 2-5 2-2 6-2-6-5-2 5-2zM32 65l1 4 4 1-4 1-1 4-1-4-4-1 4-1z"/></svg>
      </button>
    </section>)}
    <details className="ai-more"><summary><ChartNoAxesColumn size={16}/>更多分析 <ChevronRight size={15}/></summary>
      <div>{['观看回顾','本周观看安排','按我的时间估算','番库体检','设备状态'].map(t=><button key={t} onClick={()=>onAsk(t)}>{t}</button>)}
        <button onClick={()=>onTab('任务')}>最近操作</button><button onClick={()=>onTab('待定箱')}>待定箱</button><button onClick={onSettings}>订阅与模型</button>
      </div>
      <details><summary>自定义总览</summary>{order.map((card,i)=><div className="ai-title" key={card}>{card}<button disabled={i===0} onClick={()=>{const next=[...order];next.splice(i,1); next.splice(i-1,0,card);save({order:next,hidden})}}><ChevronUp/>上移</button><button onClick={()=>save({order,hidden:hidden.includes(card)?hidden.filter(c=>c!==card):[...hidden,card]})}>{hidden.includes(card)?<><Eye/>显示</>:<><EyeOff/>隐藏</>}</button></div>)}<button onClick={()=>save({order:[...cards],hidden:[]})}>恢复默认</button>{warn && <small>布局仅对本次打开有效。</small>}</details>
      <small>本机数据 · 截至 {new Date().toLocaleString('zh-CN')}</small>
    </details>
  </div>
}

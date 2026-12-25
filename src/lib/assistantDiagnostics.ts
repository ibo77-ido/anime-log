import { diagnose } from './doctor'
import { getSyncState, readLastSync, syncReady } from './sync'
import { readModelSettings } from './assistantModels'
import type { ActionReply, AssistantDestination } from './assistantRegistry'
import type { PageScope } from './assistantContext'
import type { SeasonRow } from '@/types'
import { primarySourceKey } from './source'

type Feature = Extract<AssistantDestination,{kind:'feature'}>['feature']
export function explainApp(text:string, rows:SeasonRow[], scope:PageScope, open:(dest:AssistantDestination)=>void):ActionReply | null {
  const help=(message:string,detail:string,feature:Feature,label:string):ActionReply => ({kind:'list',message,items:[{key:feature,title:detail}],link:{label,open:()=>open({kind:'feature',feature})}})
  if (/提醒|订阅|汇总.*动态/.test(text)) {
    return /积压|没看|未看|多久|落后|催我|没追|没完成/.test(text) ? {kind:'text',message:'不能用观看进度触发消息。可以主动问「按已播未看从多到少列出」，或只订阅作品动态。'} : help('在设置里核对订阅','只按可核实的作品、资料和设备事件展示；本次没有更改任何规则。','assistant_settings','管理订阅')
  }
  if (/设备状态|为什么.*不同步|不同步|同步.*(?:失败|怎么|不一致)|手机.*电脑.*不一样/.test(text)) {
    const state=getSyncState(); const last=state.lastAt ?? readLastSync()
    return help(state.running?'正在同步':state.error?'最近同步有错误':syncReady()?'已配置快照同步':'没有配置口令同步',`${last?`最近成功：${new Date(last).toLocaleString('zh-CN')}`:'无可核对的成功记录'}。配对不表示快照已经同步；无法读取对端，请在两端核对最近一次同步。`,'sync','查看同步与配对')
  }
  if (/备份.*(?:成功|保存|在哪)|怎么.*(?:换电脑|搬家|备份)/.test(text)) return help('无法确认文件是否已保存','下载操作不等于文件落盘。请自行核对文件并在恢复前预览条目数量。','backup','打开备份与恢复')
  if (/模型.*(?:失败|不可用|连不上|怎么)|为什么.*模型/.test(text)) return help('当前模型连接',`当前为${({off:'本地规则',cloud:'云端模型',custom:'自选本机模型',default:'默认本机模型'})[readModelSettings().mode]}。没有实时测试不能判定原因；请在本机分别检查文字和图片能力。`,'assistant_settings','测试模型与连接')
  if (/找不到|不显示|没显示|封面.*(?:空|缺)|为什么.*周历/.test(text)) {
    const cover=text.includes('封面'); const calendar=text.includes('周历')
    const missing=rows.filter(({season:s,work:w})=>cover ? !(s.coverUrl||w.coverUrl) : calendar ? !s.airingWeekday && !primarySourceKey(s) : false)
    return help(`${scope.label} · 核对 ${rows.length} 季`,cover||calendar ? `${missing.length} 季缺少${cover?'封面地址':'手动星期和主来源'}。已有地址或来源不等于实际可用，请检查来源状态和日期。` : `当前筛选：${scope.filters ?? scope.label}。作品也可能在其他状态、合并的系列、未提交的草稿或回收站。可切到全库清除关键词重新核对。`,calendar?'calendar':cover?'doctor':'library',calendar?'查看周历':cover?'打开体检':'查看全库')
  }
  if (/体检|查重|重复项|重复的|资料缺失/.test(text)) {
    const works=[...new Map(rows.map(row=>[row.work.id,row.work])).values()]
    const scan=diagnose(works,rows.map(r=>r.season))
    const issues=scan.issues.filter(issue=>!(/查重|重复/.test(text))||['dupSeries','dupSeason','dupLabel'].includes(issue.kind))
    const affected=new Set(issues.flatMap(i=>i.workIds))
    return {kind:'list',message:`核对 ${works.length} 部 / ${rows.length} 季 · ${issues.length} 类问题，涉及 ${affected.size} 部`,empty:'本地检查未发现匹配项。未联网核验来源。',
      items:issues.map(issue=>({key:issue.kind,title:`${['over','doneShort','badEpNo'].includes(issue.kind)?'记录一致性': ['noCover','noTotal','weakSource','noSeasonId'].includes(issue.kind)?'资料补全':'身份与系列'} · ${issue.label}`,detail:`${issue.sample.join('、')} · ${issue.fixable?'可到体检页核对修正':'需要人工核对'}`})), link:{label:'打开全库体检，核对后处理',open:()=>open({kind:'feature',feature:'doctor'})}}
  }
  return null
}

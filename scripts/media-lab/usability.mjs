// 12 人、每人 3 个真实目标、每目标交叉测试两种方法。仅离线汇总，不记录人名、标题或地址。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const groups = ['追剧','综艺纪录片','网文','漫画']
const trial = () => ({ result:null, ms:null, helped:null, wrongOpens:null })
export function protocol() {
  return groups.flatMap((group,g)=>Array.from({length:3},(_,n)=>({
    id:`P${String(g*3+n+1).padStart(2,'0')}`,group,nonAnimePrimary:null,day:null,returnWithinWeek:null,
    tasks:Array.from({length:3},(_,i)=>({slot:i+1,first:(g+n+i)%2?'番账':'原方法',original:trial(),app:trial()})),
  })))
}
const median = values => {
  if (!values.length) return null
  const sorted = [...values].sort((a,b)=>a-b)
  return (sorted[(values.length-1)>>1]+sorted[values.length>>1])/2
}
function fields(value,example) {
  assert(value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(example).length && Object.keys(example).every(k=>Object.hasOwn(value,k)), '仅接受匿名表格的原有字段')
}
function observation(a) {
  fields(a,trial())
  assert(['correct','wrong','notFound','unavailable','abandoned'].includes(a.result),'缺少或无法识别结果')
  assert(Number.isSafeInteger(a.ms) && a.ms>0 && typeof a.helped==='boolean','缺少正整数毫秒或是否接受过指导')
  assert(Number.isSafeInteger(a.wrongOpens) && a.wrongOpens>=Number(a.result==='wrong'),'缺少错跳次数或与结果矛盾')
  return a.result==='correct' && !a.helped
}
export function evaluateTrial(records,today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())) {
  const plan=protocol()
  assert(Array.isArray(records) && records.length===plan.length,'需四组各三人')
  const participants=plan.map((person,i)=>{
    const r=records[i]
    fields(r,person)
    assert(r.id===person.id && r.group===person.group && r.nonAnimePrimary===true,'参与者编号、分组或非追番条件不符')
    const start=Date.parse(r.day)
    assert(Number.isFinite(start) && new Date(start).toISOString().slice(0,10)===r.day && r.day<=today,'请填有效的实际测试日期 YYYY-MM-DD')
    assert(r.returnWithinWeek===null || (typeof r.returnWithinWeek==='boolean' && Date.parse(today)-start>=7*86400000),'满 7 天后才登记复用结果')
    assert(Array.isArray(r.tasks) && r.tasks.length===3,'每人必须完整登记三个目标，不可剔除失败')
    let success=0,baseline=0,wrong=0,baselineWrong=0
    const differences=[]
    for (const [j,task] of r.tasks.entries()) {
      fields(task,person.tasks[j])
      assert(task.slot===j+1 && task.first===person.tasks[j].first,'目标顺序或起步方法与交叉计划不符')
      const app=observation(task.app),original=observation(task.original)
      if (app) success++
      if (original) baseline++
      wrong+=task.app.wrongOpens;baselineWrong+=task.original.wrongOpens
      if (app && original) differences.push(task.app.ms-task.original.ms)
    }
    return { group:r.group,success,baseline,wrong,baselineWrong,pairs:differences.length,delta:median(differences),returned:r.returnWithinWeek }
  })
  const total=(key,rows=participants)=>rows.reduce((n,p)=>n+p[key],0)
  const qualified=participants.filter(p=>p.success>=2).length
  const paired=participants.filter(p=>p.pairs>=2)
  const deltaMs=median(paired.map(p=>p.delta))
  const pending=participants.filter(p=>p.returned===null).length
  return { qualified,success:total('success'),originalSuccess:total('baseline'),wrongOpens:total('wrong'),originalWrongOpens:total('baselineWrong'),
    matchedParticipants:paired.length,pairedMedianDeltaMs:deltaMs,returned:participants.filter(p=>p.returned===true).length,pending,
    byGroup:groups.map(group=>{const rows=participants.filter(p=>p.group===group);return {group,success:total('success',rows),wrongOpens:total('wrong',rows)}}),
    usabilityOnly:!pending && qualified>=9 && paired.length>=9 && deltaMs!==null && deltaMs<0 }
}
if (import.meta.main) {
  const {values:{blank,run}} = parseArgs({options:{blank:{type:'string'},run:{type:'string'}}})
  try {
    assert(!!blank !== !!run && !/^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(blank||run),'用法：--blank 空白表.json 或 --run 匿名结果.json')
    if (blank) writeFileSync(blank,JSON.stringify(protocol(),null,2)+'\n',{flag:'wx'})
    else {
      const report=evaluateTrial(JSON.parse(readFileSync(run,'utf8').replace(/^\uFEFF/,'')))
      console.log(JSON.stringify(report,null,2))
      if (!report.usabilityOnly) process.exitCode=1
    }
  } catch(e) {console.error(e.code==='ERR_ASSERTION'?e.message:'匿名表无法读取或保存，原件未修改');process.exitCode=2}
}

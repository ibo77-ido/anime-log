import assert from 'node:assert/strict'
import test from 'node:test'
import { protocol, evaluateTrial } from './usability.mjs'
const evaluate = data=>evaluateTrial(data,'2026-12-25')
function sample() {
  return protocol().map(r=>({...r,day:'2026-12-18',nonAnimePrimary:true,returnWithinWeek:false,tasks:r.tasks.map(t=>{
    const original={result:'correct',ms:2000,helped:false,wrongOpens:0}
    return {...t,original,app:{...original,ms:1400}}
  })}))
}
test('交替起步且两种方法均覆盖 18 项，空表及多余身份字段、错误顺序或不完整不能得分',()=>{
  assert.equal(protocol().flatMap(r=>r.tasks).filter(t=>t.first==='番账').length,18)
  assert.throws(()=>evaluate(protocol()))
  for (const change of [r=>r.pop(),r=>r[1].id=r[0].id,r=>r[2].day='2026-12-19',r=>r[1].title='不应收集',r=>r[3].tasks.reverse(),
    r=>r[0].tasks.pop(),r=>r[0].tasks[0].app.result='wrong',r=>r[2].tasks[1].original.ms=0,r=>r[0].nonAnimePrimary=false]) {
    const data=sample();change(data);assert.throws(()=>evaluate(data))
  }
})
test('按人统计无提示成功；错跳、无配对用时及未满周分别计，未复用不冒充未登记',()=>{
  const data=sample()
  for (const row of data.slice(0,3)) for(const t of row.tasks) t.app.helped=true
  data[3].tasks[1].app={result:'wrong',ms:10,wrongOpens:2,helped:false}
  const result=evaluate(data)
  assert.equal(result.qualified,9); assert.equal(result.wrongOpens,2); assert.equal(result.pairedMedianDeltaMs,-600)
  assert.equal(result.usabilityOnly,true);assert.equal(result.returned,0)
  data[4].returnWithinWeek=null;assert.equal(evaluate(data).usabilityOnly,false)
  data[4].returnWithinWeek=true;data[3].tasks[0].app.helped=true;assert.equal(evaluate(data).usabilityOnly,false)
  const slow=sample();for (const r of slow) for (const t of r.tasks) t.app.ms=2000
  assert.equal(evaluate(slow).usabilityOnly,false)
  const unpaired=sample();for (const r of unpaired) for (const t of r.tasks) t.original.result='abandoned'
  assert.equal(evaluate(unpaired).usabilityOnly,false)
})

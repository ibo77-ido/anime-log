import test from 'node:test'
import assert from 'node:assert/strict'
import { freezeLinks, scoreLinks } from './link-audit.mjs'

// 合成目标只验证门槛，不作覆盖证明，不发网络请求。
const labels = Array.from({length:50},(_,i) => ({id:`m${i}`, kind:'电影',region:'测试区',target:`独立电影${i}`,evidence:`核对${i}`,
  pages:[{level:'work',url:`https://v.qq.com/x/cover/sample${i}.html`}]}))
const {digest} = freezeLinks(labels)
const rows = labels.map(({id,pages})=>({id,links:[{...pages[0],origin:'builtin',landing:'correct',review:'实际落点相符'}]}))
const score = list => scoreLinks(labels,{digest,rows:list})
test('跳转覆盖与落点准确率独立判分：未推荐保留分母，未查不能漏记',()=>{
  const recommended = n => rows.map((r,i)=>i<n?r:{...r,links:[]})
  assert.equal(score(recommended(40)).linkOnly,true)
  assert.equal(score(recommended(39)).linkOnly,false)
  assert.equal(score(recommended(0)).linkOnly,false)
  assert.equal(score(rows.slice(0,49)).linkOnly,false)
  assert.throws(()=>score([...rows,rows[0]]))
  assert.throws(()=>scoreLinks(labels,{digest:'old',rows}))
  assert.throws(()=>freezeLinks(labels.slice(0,49)))
  assert.throws(()=>freezeLinks([...labels,labels[0]]))
})
test('先导片、登陆墙、未复核和错作不算正确，98%临界按整数比较',()=>{
  const patch = (i,x) => ({id:rows[i].id,links:[{...rows[i].links[0],...x}]})
  for (const bad of [{landing:'trailer'},{landing:'login'},{landing:'unverified'},{review:''},{url:rows[2].links[0].url}]) {
    const result = score([patch(0,bad),...rows.slice(1)])
    assert.equal(result.correct,49); assert.equal(result.linkOnly,true)
    assert.equal(score([patch(0,bad),patch(1,{landing:'wrong'}),...rows.slice(2)]).linkOnly,false)
  }
  for(const bad of [{origin:'private'},{level:'info',url:'https://bgm.tv/subject/1'},{url:'https://v.qq.com/x/search/?q=test'},
    {url:'https://www.qidian.com/book/12/'},{url:'https://example.org/'}]) assert.throws(()=>score([patch(0,bad),...rows.slice(1)]))
})

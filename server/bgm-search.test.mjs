import { regionOfArea, regionOfBangumi } from './region.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { bangumiScriptQuery, enrichBangumiMatches, mergeBangumiPages, rankBangumiPage, recoverBangumiScript, recoverBangumiSeason, searchBangumiScripts, searchBangumiTypo, searchWithBangumiSeason } from './bgm-search.mjs'
import { createBangumiMeta } from './bgm-meta.mjs'
import { createRequestShare } from './request-share.mjs'

function subject(id, name, alias) {
  return { id, name, infobox: alias ? [{ key: '别名', value: [{ v: alias }] }] : [] }
}

test('同一检索共享执行，其他模式和关键词隔离，单个请求取消不影响其他等待者', async () => {
  const share = createRequestShare()
  const first = new AbortController(), peer = new AbortController()
  const pending = Promise.withResolvers()
  let upstreamSignal, loads = 0
  const load = (signal) => { loads++; upstreamSignal = signal; return pending.promise }
  const a = share('normal:银河邮局', first.signal, load)
  const b = share('normal:银河邮局', peer.signal, load)
  const typo = share('typo:银河邮局', undefined, async () => ['补查候选'])
  const other = share('normal:银河邮局第二季', undefined, async () => ['第二季'])
  await Promise.resolve()
  assert.equal(loads, 1)
  first.abort()
  assert.equal(await a, null)
  assert.equal(upstreamSignal.aborted, false)
  pending.resolve(['正片候选'])
  assert.deepEqual(await b, ['正片候选'])
  assert.deepEqual(await typo, ['补查候选'])
  assert.deepEqual(await other, ['第二季'])
})

test('最后一个调用方取消底层请求，旧请求的迟到结果不影响新请求', async () => {
  const share = createRequestShare(), first = new AbortController()
  const old = Promise.withResolvers(), next = Promise.withResolvers()
  let oldSignal
  const a = share('normal:银河邮局', first.signal, (signal) => { oldSignal = signal; return old.promise })
  await Promise.resolve()
  first.abort()
  assert.equal(await a, null)
  assert.equal(oldSignal.aborted, true)
  const b = share('normal:银河邮局', undefined, () => next.promise)
  old.resolve(['旧候选'])
  await new Promise(resolve => setImmediate(resolve))
  const c = share('normal:银河邮局', undefined, () => assert.fail('新请求应仍可共享'))
  next.resolve(['新候选'])
  assert.deepEqual(await Promise.all([b, c]), [['新候选'], ['新候选']])
})

test('请求结束后不缓存失败、空页或有结果的检索，已取消请求不启动上游', async () => {
  const share = createRequestShare(), load = (result) => () => result
  await assert.rejects(share('normal:银河邮局', undefined, async () => { throw Error('上游超时') }), /上游超时/)
  assert.deepEqual(await share('normal:银河邮局', undefined, load([])), [])
  assert.deepEqual(await share('normal:银河邮局', undefined, load([1])), [1])
  assert.deepEqual(await share('normal:银河邮局', undefined, load([2])), [2])
  assert.equal(await share('normal:银河邮局', AbortSignal.abort(), () => assert.fail('不应查上游')), null)
})

test('错字补查首段无命中时换另一段，并核对完整片名和续作标记', async () => {
  const wrong = { ...subject(1, '银河邮局奇遇'), type: 2 }
  const correct = { ...subject(2, '银河邮局奇遇!!'), type: 2 }
  const requests = []
  const result = await searchBangumiTypo('银河邮局奇雨！！', async (term) => {
    requests.push(term)
    return requests.length === 1 ? [wrong] : [wrong, correct]
  })
  assert.equal(requests.length, 2)
  assert.equal(requests[1], '银河邮!!')
  assert.deepEqual(result, [correct])
})

test('错字补查首段已命中、上游出错或耗尽预算时不再补查', async () => {
  const exact = { ...subject(2, '银河邮局奇遇'), type: 2 }
  let requests = 0
  const lookup = async () => { requests++; return [exact] }
  assert.deepEqual(await searchBangumiTypo('银河邮局奇雨', lookup), [exact])
  assert.equal(requests, 1)

  assert.deepEqual(await searchBangumiTypo('银河邮局奇雨', async () => { requests++; return null }), [])
  assert.equal(requests, 2)

  const controller = new AbortController()
  assert.deepEqual(await searchBangumiTypo('银河邮局奇雨', async () => {
    requests++
    controller.abort()
    return []
  }, controller.signal), [])
  assert.equal(requests, 3)
})

test('优先查询唯一成词的同音纠正，严格核对完整标题和续作标记', async () => {
  for (const [input, correction] of [['歌据少女！！', '歌剧少女!!'], ['银禾列车？？', '银河列车??']]) {
    const safe = { ...subject(101, correction), type: 2, nsfw: false }
    const wrong = { ...subject(102, correction.slice(0, -2) + '?'), type: 2, nsfw: false }
    const noisy = { ...subject(103, '陌生动画!!'), type: 2, nsfw: false }
    const terms = []
    const lookup = async (term) => {
      terms.push(term)
      return term === correction ? [wrong, noisy, safe] : [wrong, noisy]
    }
    assert.deepEqual(await searchBangumiTypo(input, lookup), [safe])
    assert.deepEqual(terms, [correction])
    assert.deepEqual(await searchBangumiTypo(input, async (term) =>
      term === correction ? [safe, { ...safe, id: 104 }] : []), [])
    const fallbackTerms = []
    assert.deepEqual(await searchBangumiTypo(input, async term => {
      fallbackTerms.push(term)
      return term === correction ? [wrong] : []
    }), [])
    assert.equal(fallbackTerms[0], correction)
    assert.equal(fallbackTerms.length, 3)
  }
})

test('已有完整分词的标题不会追加同音补查', async () => {
  let requests = 0
  const items = await searchBangumiTypo('孤独摇滚！！', async () => { requests++; return [] })
  assert.deepEqual(items, [])
  assert.equal(requests, 2)
})

test('带编号的错字只探测一次，拒绝异号、掉号和把数字猜成季号', async () => {
  const q = '星际邮轴局2'
  const exact = { ...subject(12, '星际邮轮局2'), type: 2 }
  const list = [exact, ...['星际邮轮局3', '星际邮轮局', '星际邮轮局 第二季'].map((name, i) => ({ ...subject(i + 1, name), type: 2 }))]
  const terms = []
  assert.deepEqual(await searchBangumiTypo(q, async (term) => { terms.push(term); return list }), [exact])
  assert.deepEqual(await searchBangumiTypo(q, async (term) => { terms.push(term); return list.slice(1) }), [])
  assert.deepEqual(terms, ['邮轴局2', '邮轴局2'])
  assert.deepEqual(await searchBangumiTypo('星际邮轴局2025', assert.fail), [])
})

test('繁体查询只用完整的来源名称补查，保留原候选及来源', async () => {
  const original = [{ subject: subject(1, '港口来信'), origin: '原' }]
  const unrelated = { subject: subject(2, '邮局奇闻'), origin: '补' }
  const verified = { subject: subject(3, '银河邮局 第二季', '银河信箱 第二季'), origin: '补' }
  const wrong = { subject: subject(4, '银河邮局 第三季', '银河信箱 第二季'), origin: '补' }
  const queries = []
  const lookup = async (q) => { queries.push(q); return [unrelated, wrong, verified, verified] }
  const raw = '銀河信箱 第二季'
  const folded = bangumiScriptQuery(raw)
  assert.equal(folded, '银河信箱 第二季')
  assert.deepEqual(await recoverBangumiScript(raw, folded, original, lookup), [verified, ...original])
  assert.deepEqual(await recoverBangumiScript(raw, folded, [verified, ...original], lookup), [verified, ...original])
  assert.deepEqual(queries, [folded])
})

test('简体查询和含假名的原标题不转换，无法核对或别名冲突不补候选', async () => {
  assert.equal(bangumiScriptQuery('银河邮局'), '银河邮局')
  assert.equal(bangumiScriptQuery('銀河の郵便局'), '銀河の郵便局')
  const original = [{ subject: subject(1, '完全不相关'), origin: '原' }]
  const a = { subject: subject(2, '银河旅馆', '星空邮局'), origin: '补' }
  const b = { subject: subject(3, '银河酒店', '星空邮局'), origin: '补' }
  const raw = '星空郵局'
  const folded = bangumiScriptQuery(raw)
  assert.deepEqual(await recoverBangumiScript(raw, folded, original, async () => [a, b]), original)
  assert.deepEqual(await recoverBangumiScript(raw, folded, original, async () => []), original)
  const exact = [{ subject: subject(4, raw), origin: '原' }]
  assert.deepEqual(await recoverBangumiScript(raw, folded, exact, assert.fail), exact)
})

test('主镜像未找到完整繁体名称时提前补查，仍等待原候选且只保留核验过的补查结果', async () => {
  const early = Promise.withResolvers(), lastPage = Promise.withResolvers()
  const original = [{ subject: subject(1, '港口来信'), origin: '主' }]
  const verified = { subject: subject(2, '银河邮局', '星空邮局'), origin: '主' }
  const other = { subject: subject(3, '无关信件'), origin: '备' }
  let requests = 0
  const done = searchBangumiScripts('星空郵局', '星空邮局', async (onPrimary) => {
    onPrimary(original)
    return lastPage.promise
  }, async (query) => {
    requests++
    early.resolve(query)
    return [other, verified]
  })
  assert.equal(await early.promise, '星空邮局')
  lastPage.resolve([...original, other])
  assert.deepEqual(await done, [verified, ...original, other])
  assert.equal(requests, 1)
})

test('原词返回可信候选时取消多余的简体查询，首批已知完整别名则不提前查', async () => {
  const original = [{ subject: subject(1, '银河邮局', '星空邮局'), origin: '备' }]
  const weak = [{ subject: subject(3, '港口来信'), origin: '主' }]
  let signal
  const out = await searchBangumiScripts('星空郵局', '星空邮局', async (onPrimary) => {
    onPrimary(weak)
    return original
  }, (_q, active) => {
    signal = active
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }))
  })
  assert.equal(out, original)
  assert.equal(signal.aborted, true)
  assert.equal(await searchBangumiScripts('星空郵局', '星空邮局', async (onPrimary) => {
    onPrimary(original)
    return original
  }, assert.fail), original)
})

test('提前查询的网络失败不吞掉原有补查机会，但成功的空页不重复请求', async () => {
  const original = [{ subject: subject(1, '港口来信'), origin: '主' }]
  const verified = { subject: subject(2, '银河邮局', '星空邮局'), origin: '主' }
  const find = async (onPrimary) => { onPrimary(original); return original }
  let calls = 0
  const recovered = await searchBangumiScripts('星空郵局', '星空邮局', find, async () => ++calls === 1 ? null : [verified])
  assert.deepEqual(recovered, [verified, ...original])
  assert.equal(calls, 2)
  calls = 0
  assert.equal(await searchBangumiScripts('星空郵局', '星空邮局', find, async () => { calls++; return [] }), original)
  assert.equal(calls, 1)
})

test('原词响应全部失败时仍可用字形等价词补回唯一已核对的条目', async () => {
  const verified = { subject: subject(2, '银河邮局', '星空邮局'), origin: '主' }
  const weak = { subject: subject(3, '星空邮局的故事'), origin: '主' }
  const ambiguous = { subject: subject(4, '星空邮局'), origin: '主' }
  const find = async () => undefined
  const attempt = (lookup, signal) => searchBangumiScripts('星空郵局', '星空邮局', find, lookup, signal)
  let calls = 0
  assert.deepEqual(await attempt(async (query) => {
    assert.equal(query, '星空邮局')
    calls++
    return [weak, verified]
  }), [verified])
  assert.equal(calls, 1)
  assert.equal(await attempt(async () => [weak]), undefined)
  assert.equal(await attempt(async () => [verified, ambiguous]), undefined)
  assert.equal(await attempt(assert.fail, AbortSignal.abort()), undefined)
})

test('完整登记别名优先于模糊候选，不丢掉其它候选', () => {
  const correct = subject(2, '排球少年 第二季', 'Haikyuu!! 2nd Season')
  const first = subject(1, '排球少年')
  assert.deepEqual(rankBangumiPage('Haikyuu!! 2nd Season', [first, correct]), {
    matches: [correct, first], titleHit: false, uniqueAlias: true, uniqueScope: false,
  })
})

test('别名冲突不做提前确认，精确正名排在别名前', () => {
  const a = subject(1, '不同作品甲', '同名')
  const b = subject(2, '不同作品乙', '同名')
  const exact = subject(3, '同名')
  assert.equal(rankBangumiPage('同名', [a, b]).uniqueAlias, false)
  assert.deepEqual(rankBangumiPage('同名', [a, b, exact]), {
    matches: [exact, a, b], titleHit: true, uniqueAlias: false, uniqueScope: false,
  })
  assert.equal(rankBangumiPage('银河邮局 第二季', [subject(4, '银河邮局 第三季', '银河邮局 第二季')]).uniqueAlias, false)
})

test('简繁异体的登记别名参与排序，保留正名优先并拒绝错季和错编号', () => {
  const q = '银河档案 第二季'
  const original = subject(10, q)
  const approximate = subject(11, '银河档案 第二季的来信')
  const registered = subject(12, '流星邮局 第二季', '銀河檔案 第二季')
  const wrongSeason = subject(13, '流星邮局 第三季', '銀河檔案 第二季')
  const wrongCode = subject(14, '流星邮局 第二季', '銀河檔案2 第二季')
  const ranking = rankBangumiPage(q, [wrongSeason, approximate, wrongCode, registered, original])
  assert.deepEqual(ranking.matches.slice(0, 2), [original, registered])
  const similar = rankBangumiPage(q, [wrongSeason, approximate, wrongCode, registered])
  assert.equal(similar.matches[0], registered)
  assert.equal(similar.titleHit, false)
  assert.equal(similar.uniqueAlias, false)
  const originalJP = subject(15, '其他', '銀河の檔案')
  assert.equal(rankBangumiPage('银河の档案', [approximate, originalJP]).matches[0], approximate)
})

test('只搜季号时，分篇的整季别名与翻译原名只提供候选，不能拦住整季结果', () => {
  const query = '银河邮局 Season 2'
  const part = { ...subject(1, query, query), name_cn: '银河邮局 第二季 后半' }
  const whole = subject(2, '银河邮局 第二季')
  assert.deepEqual(rankBangumiPage(query, [part]), {
    matches: [part], titleHit: false, uniqueAlias: false, uniqueScope: false,
  })
  assert.deepEqual(rankBangumiPage(query, [part, whole]).matches, [whole, part])
  assert.equal(rankBangumiPage(part.name_cn, [part]).titleHit, true)
})

test('续作标点不同不应该让 Bangumi 把原名提前判成已命中', () => {
  const main = subject(235612, '工作细胞')
  const followup = subject(278815, '工作细胞！！')
  assert.equal(rankBangumiPage('工作细胞', [followup]).titleHit, false)
  assert.deepEqual(rankBangumiPage('工作细胞', [followup, main]).matches, [main, followup])
})

test('唯一的完整分篇或双语证据可结束主镜像回退，歧义候选不早停', () => {
  const keyword = '银河邮局 第二季后半'
  const back = subject(9, '银河邮局 第二季 后半部分')
  const front = subject(8, '银河邮局 第二季 前半部分')
  assert.equal(rankBangumiPage(keyword, [front, back]).uniqueScope, true)
  assert.equal(rankBangumiPage(keyword, [back, { ...back, id: 10 }]).uniqueScope, false)
  assert.equal(rankBangumiPage(keyword, [front]).uniqueScope, false)
  const movie = subject(3, '银河邮局 冬日来信', '银河邮局 Winter Post')
  const other = subject(4, '银河邮局 夏日来信', '银河邮局 Winter Post')
  const ranked = rankBangumiPage('银河邮局 Winter Post（冬日来信）', [other, movie])
  assert.equal(ranked.uniqueScope, true)
  assert.equal(ranked.titleHit, false)
  assert.equal(ranked.matches[0], movie)
})

test('数字别名只在正名带同一明确季号时构成证据，不将片名编号解释成季', () => {
  const main = subject(1, '银河邮局100')
  const correct = subject(3, '银河邮局100 第三季', 'Galaxy Post 100 Ⅲ')
  const movie = subject(4, '银河邮局100 3', 'Galaxy Post 100 Ⅲ')
  const ranked = rankBangumiPage('Galaxy Post 100 Third Season', [main, movie, correct])
  assert.equal(ranked.matches[0], correct)
  assert.equal(ranked.uniqueScope, true)
  assert.equal(rankBangumiPage('Galaxy Post 100 Third Season', [movie]).uniqueScope, false)
  assert.equal(rankBangumiPage('Galaxy Post 100 Second Season', [correct]).uniqueScope, false)
  assert.equal(rankBangumiPage('Galaxy Post 100 Third Season Part 2', [correct]).uniqueScope, false)
  assert.equal(rankBangumiPage('银河邮局 第三季', [subject(5, '邮局 第三季', '银河邮局3')]).uniqueScope, true)
})

test('分段与季度分别核验，原名和登记别名一致才接受含混的期号', () => {
  const correct = { ...subject(2, '銀河郵便局 第2クール', '银河邮局 第四季 第二期'), name_cn: '银河邮局 远星篇 第二期' }
  const wrong = subject(3, '银河邮局 第三季 第2部分', '银河邮局 Season 4 Part 2')
  const whole = subject(4, '银河邮局 第四季')
  for (const q of ['银河邮局 第四季 第二期', '银河邮局 第四季 Cour 2']) {
    const found = rankBangumiPage(q, [wrong, whole, correct])
    assert.equal(found.matches[0], correct)
    assert.equal(found.uniqueAlias || found.uniqueScope, true)
    assert.equal(rankBangumiPage(q, [{ ...correct, name: '銀河郵便局 第2期' }]).uniqueScope, false)
  }
  const part = subject(5, '银河邮局 第四季 第2部分')
  assert.equal(rankBangumiPage('银河邮局 S4 Part 2', [wrong, whole, part]).matches[0], part)
  assert.equal(rankBangumiPage(correct.name_cn, [whole, correct]).titleHit, true)
})

test('原名证明相同编号的跨写法分段，不能借别名推测其他分段', () => {
  const query = 'Galaxy Mail S2 Cour 2'
  const correct = { ...subject(2, 'Galaxy Mail Season 2 第2クール'), name_cn: '银河邮局 第二季 第2部分' }
  const wrong = { ...correct, id: 3, name_cn: '银河邮局 第二季 第1部分' }
  const aliasOnly = { ...subject(4, '银河邮局 第二季 第2部分', 'Galaxy Mail Season 2 第2クール'), name_cn: '银河邮局 第二季 第2部分' }
  const full = subject(1, 'Galaxy Mail Season 2')
  const ranked = rankBangumiPage(query, [full, wrong, aliasOnly, correct])
  assert.equal(ranked.matches[0], correct)
  assert.equal(ranked.titleHit, false)
  assert.equal(ranked.uniqueScope, true)
  assert.equal(rankBangumiPage(query, [wrong, aliasOnly]).uniqueScope, false)
  assert.equal(rankBangumiPage('Galaxy Mail S2 Cour 3', [correct]).uniqueScope, false)
})

test('两站确认未公布集数后不重复查，缓存到期后能读到新公布的集数', async (t) => {
  const now = t.mock.method(Date, 'now', () => 0)
  const calls = []
  const lookup = createBangumiMeta(['主', '备'], async (origin, id) => {
    calls.push(origin)
    return { ...tv(id, '银河邮局'), tags: [], images: { common: 'cover' }, eps: Date.now() ? 13 : 0 }
  })
  assert.equal((await lookup(1, { totalEps: true })).totalEps, null)
  assert.equal((await lookup(1, { totalEps: true })).totalEps, null)
  assert.deepEqual(calls, ['主', '备'])
  now.mock.mockImplementation(() => 10 * 60_000)
  assert.equal((await lookup(1, { totalEps: true })).totalEps, 13)
  assert.deepEqual(calls, ['主', '备', '主'])
})

test('只复用可核验的镜像响应，失败或错 ID 可重试并补齐集数和别名', async () => {
  const calls = []
  const lookup = createBangumiMeta(['主', '备'], async (origin, id) => {
    calls.push(origin)
    if (origin === '主') return { ...tv(id, '银河邮局'), tags: [{ name: '标签' }], eps: 0 }
    if (calls.length === 2) return { ...tv(id + 1, '错条目'), eps: 99 }
    return { ...tv(id, '银河邮局', 'Galaxy Post'), eps: 13 }
  })
  assert.equal((await lookup(1, { totalEps: true })).totalEps, null)
  const resolved = await lookup(1, { totalEps: true })
  assert.equal(resolved.totalEps, 13)
  assert.deepEqual(resolved.tags, ['标签'])
  assert.deepEqual(resolved.catalogAliases, ['Galaxy Post'])
  assert.deepEqual(calls, ['主', '备', '备'])
})

test('并发详情共享同源同条目，但各自的缺失字段决定是否查备用源', async () => {
  const calls = []
  const main = Promise.withResolvers()
  const lookup = createBangumiMeta(['主', '备'], async (origin, id) => {
    calls.push([origin, id])
    return origin === '主' ? main.promise : { ...tv(id, '银河邮局', '星空邮局'), tags: [], eps: 13 }
  })
  const ordinary = lookup(1)
  const full = lookup(1, { totalEps: true })
  main.resolve({ ...tv(1, '银河邮局'), tags: [], eps: 0 })
  assert.equal((await ordinary).totalEps, null)
  const detail = await full
  assert.equal(detail.totalEps, 13)
  assert.deepEqual(detail.catalogAliases, ['星空邮局'])
  assert.deepEqual(calls, [['主', 1], ['备', 1]])
})

test('一个详情等待者取消不影响同条目；无人等待时取消底层请求，随后可重查', async () => {
  const calls = []
  const lookup = createBangumiMeta(['主'], async (_origin, id, signal) => {
    const done = Promise.withResolvers()
    calls.push({ id, signal, done })
    signal?.addEventListener('abort', () => done.resolve(null), { once: true })
    return done.promise
  })
  const earlier = new AbortController(), later = new AbortController()
  const one = lookup(1, {}, earlier.signal)
  const two = lookup(1, {}, later.signal)
  await Promise.resolve()
  earlier.abort()
  assert.equal((await one).failed, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].signal.aborted, false)
  calls[0].done.resolve({ ...tv(1, '银河邮局'), tags: [], eps: 12 })
  assert.equal((await two).totalEps, 12)

  const last = new AbortController()
  const abandoned = lookup(2, {}, last.signal)
  await Promise.resolve()
  last.abort()
  assert.equal((await abandoned).failed, true)
  assert.equal(calls[1].signal.aborted, true)
  const retried = lookup(2)
  await Promise.resolve()
  calls[2].done.resolve({ ...tv(2, '星河邮局'), tags: [], eps: 24 })
  assert.equal((await retried).totalEps, 24)
  assert.deepEqual(calls.map(({ id }) => id), [1, 2, 2])
})

test('没有精确命中时给备用接口留候选位，同 ID 不重复且来源准确', () => {
  const first = subject(1, '无关候选')
  const backup = subject(3, '候选正名')
  const primary = { origin: 'primary', priority: 0,
    matches: [first, subject(2, '其它候选'), subject(4, '第四条')] }
  const other = { origin: 'backup', priority: 2, matches: [first, backup] }
  const expected = [
    { subject: first, origin: 'primary' },
    { subject: primary.matches[1], origin: 'primary' },
    { subject: backup, origin: 'backup' },
  ]
  assert.deepEqual(mergeBangumiPages([other, primary], 3), expected)
  assert.deepEqual(mergeBangumiPages([primary, other], 3), expected)
  assert.deepEqual(mergeBangumiPages([], 3), [])
})

test('镜像同 ID 的备用资料可补缺字段，但不覆盖原字段、候选顺序或来源', () => {
  const selected = { ...subject(1, '银河邮局'), eps_count: 12 }
  const unrelated = { ...subject(2, '银河邮局'), eps_count: 8, tags: [{ name: '另一个条目' }] }
  const alternate = { ...subject(1, 'Galaxy Post', '星空邮局'), eps: 99, images: { medium: 'cover' }, tags: [{ name: '剧场版' }], platform: 'Movie' }
  const primary = { origin: '主', priority: 0, matches: [selected] }
  const backup = { origin: '备', priority: 1, matches: [unrelated, alternate] }
  const [found] = mergeBangumiPages([primary, backup], 1)
  assert.equal(found.origin, '主')
  assert.deepEqual(found.subject, { ...selected, images: alternate.images, tags: alternate.tags, platform: 'Movie', infobox: alternate.infobox })
  assert.equal(selected.images, undefined)
  assert.deepEqual(mergeBangumiPages([primary, backup], 2).map(x => [x.subject.id, x.origin]), [[1, '主'], [2, '备']])
})

test('合并前保护一处文字错字的候选，但不把它当成精确匹配', () => {
  const keyword = '玻璃飞行日志2'
  const near = subject(9, '玻璃飞行日记2')
  const wrongNumber = subject(10, '玻璃飞行日记3')
  const unrelated = subject(1, '玻璃城')
  const primary = rankBangumiPage(keyword, [unrelated, wrongNumber, near])
  const other = rankBangumiPage(keyword, [subject(2, '玻璃花园'), subject(3, '玻璃雕塑')])
  assert.equal(primary.titleHit, false)
  assert.equal(primary.uniqueAlias, false)
  assert.deepEqual(primary.matches, [near, unrelated, wrongNumber])
  const items = mergeBangumiPages([
    { origin: 'primary', priority: 0, matches: primary.matches },
    { origin: 'backup', priority: 1, matches: other.matches },
  ], 3)
  assert.ok(items.some(({ subject }) => subject.id === near.id))
  assert.ok(!items.some(({ subject }) => subject.id === wrongNumber.id))
})

const tv = (id, name, alias) => ({ ...subject(id, name, alias), platform: 'TV', type: 2, nsfw: false })
const page = (...items) => items.map((item) => ({ subject: item, origin: 'mirror' }))

test('等待镜像时先查关系页，但续集详情等最终锚点确认后再查', async () => {
  const root = page(tv(1, '银河邮局'))
  const next = tv(2, '银河邮局 远星篇', '银河邮局 第2季')
  const finalPage = Promise.withResolvers()
  const calls = []
  const searched = searchWithBangumiSeason('银河邮局 第二季', (weak) => {
    weak(root)
    return finalPage.promise
  }, async (_origin, route) => {
    calls.push(route)
    return route.endsWith('/1/subjects') ? [{ type: 2, relation: '续集', id: 2 }] : next
  })
  assert.deepEqual(calls, ['/v0/subjects/1/subjects'])
  finalPage.resolve(root)
  const { result, related } = await searched
  assert.equal(result, root)
  assert.deepEqual(await related, { subject: next, origin: 'mirror' })
  assert.deepEqual(calls, ['/v0/subjects/1/subjects', '/v0/subjects/2'])
})

test('备用镜像提供整季或使锚点有歧义时，取消提前查的关系页', async () => {
  const root = page(tv(1, '银河邮局'))
  for (const final of [page(tv(2, '银河邮局 第二季')), page(tv(1, '银河邮局'), tv(3, '银河邮局'))]) {
    let earlySignal
    const { result, related } = await searchWithBangumiSeason('银河邮局 第二季', async (weak) => {
      weak(root)
      return final
    }, async (_origin, route, signal) => {
      assert.equal(route, '/v0/subjects/1/subjects')
      earlySignal = signal
      return []
    })
    assert.equal(result, final)
    assert.equal(await related, null)
    assert.equal(earlySignal.aborted, true)
  }
})

test('提前关系页没成功时保留原查找机会，锚点来源变化不复用旧镜像关系页', async () => {
  const initial = page(tv(1, '银河邮局'))
  for (const sameOrigin of [true, false]) {
    const calls = []
    const final = sameOrigin ? initial : initial.map(entry => ({ ...entry, origin: 'backup' }))
    const { related } = await searchWithBangumiSeason('银河邮局 第二季', async (weak) => {
      weak(initial)
      return final
    }, async (origin, route) => {
      calls.push([origin, route])
      return calls.length === 1 ? null : []
    })
    assert.equal(await related, undefined)
    assert.deepEqual(calls, [['mirror', '/v0/subjects/1/subjects'], [final[0].origin, '/v0/subjects/1/subjects']])
  }
})

test('续集核对等待期间先补全确定保留的候选，补回的续集与尾项处理不变', async () => {
  const rows = page(...Array.from({ length: 12 }, (_, i) => tv(i + 1, `候选 ${i + 1}`)))
  const [related] = page(tv(13, '银河邮局 第二季'))
  const pending = Promise.withResolvers()
  const calls = []
  const result = enrichBangumiMatches(rows, pending.promise, async ({ subject: { id } }, recovered) => {
    calls.push(id)
    return { id, recovered: !!recovered }
  })
  assert.deepEqual(calls, rows.slice(0, -1).map(x => x.subject.id))
  pending.resolve(related)
  const items = await result
  assert.deepEqual(items, [{ id: 13, recovered: true }, ...calls.slice(0, -1).map(id => ({ id, recovered: false }))])
  assert.equal(calls.includes(12), false)
})

test('没有补回续集时保留原结果，并且立即开始最后一项的补全', async () => {
  const rows = page(...Array.from({ length: 12 }, (_, i) => tv(i + 1, `候选 ${i + 1}`)))
  const pending = Promise.withResolvers(), first = Promise.withResolvers(), last = Promise.withResolvers()
  const result = enrichBangumiMatches(rows, pending.promise, async ({ subject: { id } }) => {
    if (id === 1) await first.promise
    if (id === 12) last.resolve()
    return id
  })
  pending.resolve(undefined)
  await last.promise
  first.resolve()
  assert.deepEqual(await result, rows.map(x => x.subject.id))
})

test('只沿已证实别名对应的上一季关系补候选，并核对续集自己的季号', async () => {
  const root = tv(1, '银河邮局', 'Galaxy Mail!')
  const next = tv(2, '银河邮局！！', '银河邮局 第2期')
  const calls = []
  const fetchSubject = async (origin, route) => {
    calls.push([origin, route])
    return route === '/v0/subjects/1/subjects' ? [
      { id: 3, type: 2, relation: '相同世界观' },
      { id: 4, type: 2, relation: '总集篇' },
      { id: 2, type: 2, relation: '续集' },
    ] : next
  }
  assert.deepEqual(await recoverBangumiSeason('Galaxy Mail 2nd Season', page(root), fetchSubject), { subject: next, origin: 'mirror' })
  assert.deepEqual(calls, [['mirror', '/v0/subjects/1/subjects'], ['mirror', '/v0/subjects/2']])
})

test('有正确结果、别名冲突、错季、前后篇和普通搜索均不追加关系请求', async () => {
  const root = tv(1, '银河邮局', 'Galaxy Mail!')
  const correct = tv(2, '银河邮局 第二季', 'Galaxy Mail Season 2')
  const other = tv(3, '星际邮局', 'Galaxy Mail')
  const forbidden = () => assert.fail('不应该请求关系')
  for (const [q, items] of [
    ['Galaxy Mail S2', page(root, correct)], ['Galaxy Mail S2', page(root, other)],
    ['Galaxy Mail', page(root)], ['Galaxy Mail S3', page(root)],
    ['Galaxy Mail S2 Part 2', page(root)], ['Galaxy Male S2', page(root)],
  ]) assert.equal(await recoverBangumiSeason(q, items, forbidden), undefined)
})

test('续集无明确季号、有多个续集、资料不符或电影时不猜结果', async () => {
  const root = tv(1, '银河邮局', 'Galaxy Mail!')
  const connection = { id: 2, type: 2, relation: '续集' }
  for (const [relations, details] of [
    [[connection], tv(2, '银河邮局新篇')],
    [[connection, { ...connection, id: 3 }], null],
    [[connection], tv(3, '银河邮局 第二季')],
    [[connection], { ...tv(2, '银河邮局 第二季'), nsfw: true }],
    [[connection], { ...tv(2, '银河邮局 第二季'), platform: '剧场版' }],
    [[connection], tv(2, '银河邮局 第三季', '银河邮局 第二季')],
  ]) {
    const fetchSubject = async (_origin, route) => route.endsWith('/subjects/1/subjects') ? relations : details
    assert.equal(await recoverBangumiSeason('Galaxy Mail S2', page(root), fetchSubject), undefined)
  }
})

test('产地优先结构化地区，标签冲突、配音或原名语言不能单独判产地', () => {
  assert.equal(regionOfArea([{ name: '未知' }, { name: '中國大陸' }]), 'cn')
  assert.equal(regionOfArea([{ name: '未知' }]), null)
  assert.equal(regionOfArea([{ name: '日本' }, { name: '中国大陆' }]), null)
  assert.equal(regionOfBangumi({ name: 'あいう', tags: ['日语版'] }), null)
  assert.equal(regionOfBangumi({ tags: [{ name: '日漫' }, { name: '国漫' }] }), null)
  assert.equal(regionOfBangumi({ tags: ['国产'], infobox: [{ key: '制作地区', value: [{ v: '日本' }] }] }), 'jp')
  assert.equal(regionOfBangumi({ meta_tags: ['韩国动画'] }), 'other')
})

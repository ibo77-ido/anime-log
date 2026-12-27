import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { captures } from './snapshot.mjs'
import { parseArgs } from 'node:util'
import { parseIqiyiSearch } from '../../server/external.mjs'
import { cases, kinds } from './cases.mjs'

// 小样本实验：只提出需要用户选定的作品，不推导集数、版本绑定或播放权限。
const movie = ['电影', '剧场版']
const drama = ['华语剧', '日剧', '韩剧', '欧美剧', '英剧', '美剧', '泰剧']
const templateKind = new Map([[101, ['电视剧', '纪录片']], [102, ['综艺']], [103, ['电影']]])
const key = title => title.normalize('NFKC').replace(/\s/g, '').toLowerCase()
const season = /第[一二三四五六七八九十百零〇两\d]+季$/u
function match(query, name, kind) {
  const q = key(query), t = key(name)
  if (t === q) return 2
  if (!['电视剧', '纪录片', '综艺'].includes(kind) || season.test(q)) return 0
  return t.replace(season, '') === q ? 1 : 0
}

// 排序代码不接收目标 ID、人工命中列、复测或示范页。不同来源的同名项不自动归并。
export function rankCandidates(kind, query, bg, iq) {
  const pool = []
  for (const [index, [id, title, platform, year]] of (bg?.items ?? []).entries()) {
    const allowed = kind === '电影' ? movie.includes(platform) : kind === '电视剧' ? drama.includes(platform) : platform === kind
    if (allowed) pool.push({ ref: `bgm:subject:${id}`, title, year, rank: index + 1 })
  }
  for (const { template, rank, albumInfo: a } of iq?.templates ?? []) {
    if (!templateKind.get(template)?.includes(kind) || a.channel?.split(',')[0] !== kind || !/^[1-9]\d*$/.test(a.qipuId)) continue
    pool.push({ ref: `iqiyi:card:${a.qipuId}`, title: a.title.trim(), year: a.year?.value ?? null, rank })
  }
  const seen = new Set()
  return pool.map(item => ({ ...item, grade: match(query, item.title, kind) }))
    .filter(item => item.grade > 0).sort((a, b) => b.grade - a.grade || a.rank - b.rank)
    .filter(({ ref }) => !seen.has(ref) && seen.add(ref))
}

// 仅比较历史标注，绝不访问录制里的 URL，也不将这一小份对照表用作产品链接库。
const reviewed = new Map([
  ['2871452922685814', ['qq', '电视剧', '三体', 'https://v.qq.com/x/cover/mzc002007knmh3g/i0045u918s5.html', 'A', '2023 国剧第 1 集']],
  ['7938734582606614', ['qq', '电视剧', '庆余年第二季', 'https://v.qq.com/x/cover/mzc002002kqssyu/q4100dpkd26.html', 'A', '第二季第 1 集']],
  ['215671214', ['imgo', '综艺', '向往的生活第2季', 'https://www.mgtv.com/h/322865.html', 'B', '第二季作品页']],
  ['7872154817247414', ['youku', '综艺', '圆桌派第6季', 'https://v.youku.com/v_show/id_XNjIyNjE2NTY5Mg==.html', 'A', '第六季 2022-11-03 期']],
  ['6514088037089914', ['qq', '综艺', '脱口秀大会第4季', 'https://v.qq.com/x/cover/mzc00200ysmkqeo/a0040ugh0ip.html', 'reject', '先导片，不是正片']],
])
export function landing(kind, a) {
  if (!a.pageUrl) return { state: 'missing' }
  const record = reviewed.get(a.qipuId)
  if (!record) return { state: 'unknown' }
  const [siteId, expectedKind, title, url, state, note] = record
  const wrapper = 'https://www.iqiyi.com/common/redirect.html?url=' + encodeURIComponent(url)
  if (a.siteId !== siteId || kind !== expectedKind || a.title.trim() !== title ||
    (a.pageUrl !== url && !(a.siteId === 'qq' && a.pageUrl === wrapper))) return { state: 'conflict' }
  return { state, note }
}

export function replay() {
  assert.equal(captures.length, cases.length)
  return cases.map((label, index) => {
    const { id, query, kind, bgRank, bgId, iqRank, iqTitle } = label
    const r = captures[index]
    assert.deepEqual([r.id, r.query], [id, query])
    assert.equal(!!r.bg.error, label.status !== '200')
    assert.equal(!!r.retry, !!label.retry)
    if (r.retry) assert.equal(!!r.retry.error, label.retry !== '200')
    const successful = r.retry ?? r.bg
    if (bgRank) assert.equal(successful.items[bgRank - 1][0], bgId, query)
    const target = r.iq?.templates.find(t => t.rank === iqRank)?.albumInfo
    assert.equal(target?.title.trim() ?? '', iqTitle, query)
    const legacy = r.iq && parseIqiyiSearch({ data: r.iq }, query)
    const kept = r.iq ? !!target && legacy.some(item => String(item.seasonId) === target.qipuId) : null
    const expected = [bgId && `bgm:subject:${bgId}`, target && `iqiyi:card:${target.qipuId}`].filter(Boolean)
    const position = list => list.findIndex(item => expected.includes(item.ref)) + 1 || null
    const primary = rankCandidates(kind, query, r.bg, r.iq)
    const raw = !!target || label.book
    const first = raw || (!!bgId && !r.bg.error), eventual = raw || !!bgId
    assert.deepEqual([first, eventual], [label.first, label.eventual], query)
    const alias = r.alias && rankCandidates(kind, r.alias.query, r.alias, null)
    return { id, kind, query, bg: r.bg.error ?? 'ok', bgMs: r.bg.ms ?? null,
      retry: r.retry ? r.retry.error ?? 'ok' : null, retryMs: r.retry?.ms ?? null, bgRankAfterRetry: bgRank || null,
      iqMs: r.iq?.ms ?? null, iqRank: iqRank || null, kept, bookManual: r.iq ? null : label.book,
      first, eventual, firstRank: position(primary), retryRank: position(rankCandidates(kind, query, successful, r.iq)),
      bgOnlyRank: position(rankCandidates(kind, query, r.bg, null)), iqOnlyRank: r.iq ? position(rankCandidates(kind, query, null, r.iq)) : null,
      firstResults: primary, landing: target ? landing(kind, target) : null, note: label.note,
      aliasCheck: alias && { query: r.alias.query, ms: r.alias.ms, rank: alias.findIndex(i => i.ref === 'bgm:subject:3510') + 1 || null } }
  })
}
export function summarize(rows) {
  const top = rank => rank > 0 && rank <= 5
  return [...kinds, '合计'].map(kind => {
    const group = rows.filter(row => row.kind === kind || kind === '合计')
    const count = fn => group.filter(fn).length
    const iq = group.some(row => row.kept !== null)
    return { 品类: kind, 样本: group.length, 首查人工: count(r => r.first), 含复测人工: count(r => r.eventual),
      爱奇艺目标: iq ? count(r => r.iqRank) : null, 旧解析保留: iq ? count(r => r.kept) : null,
      实验首查前五: count(r => top(r.firstRank)), 实验含复测前五: count(r => top(r.retryRank)),
      仅首查BGM: count(r => top(r.bgOnlyRank)), 仅爱奇艺: iq ? count(r => top(r.iqOnlyRank)) : null }
  })
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  const rows = replay(), summary = summarize(rows)
  const scope = '历史开发集；实验只用结构化候选，不含微信读书人工项、别名或外查链接。非正式检索或跳转验收。'
  console.log(scope)
  console.table(summary)
  console.log('爱奇艺目标落点人工证据：', Object.fromEntries(['missing', 'unknown', 'reject', 'conflict', 'A', 'B'].map(state =>
    [state, rows.filter(r => r.landing?.state === state).length])))
  console.log('另列别名：', rows.find(r => r.aliasCheck)?.aliasCheck)
  if (values.out) writeFileSync(values.out, JSON.stringify({ scope, summary, rows }, null, 2) + '\n', { flag: 'wx' })
}

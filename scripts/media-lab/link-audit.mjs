// 离线验收：先独立核准目标和地区可用的官方页，再记录本次产品实际提供的所有内置直达及落地页复查结果。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { officialUrl } from '../../shared/media-shelf.mjs'
import { kinds } from './cases.mjs'

const note = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 240 && !value.includes('://')
function destination(page, kind) {
  if (!page || !['work','episode'].includes(page.level) || !officialUrl(page)) return false
  const host = new URL(page.url).hostname
  if (host === 'weread.qq.com') return kind === '漫画' || kind === '小说'
  if (kind === '漫画') return ['ac.qq.com', 'manga.bilibili.com'].includes(host)
  if (kind === '小说') return host === 'www.qidian.com'
  return ['www.bilibili.com','www.iqiyi.com','v.qq.com','www.mgtv.com'].includes(host)
}
export function freezeLinks(labels) {
  assert(Array.isArray(labels) && labels.length >= 50, '每类至少需要 50 个有官方网页的独立目标')
  const { kind, region } = labels[0]
  assert(kinds.includes(kind) && note(region), '分类或地区缺失')
  const ids = new Set(), targets = new Set(), urls = new Set()
  for (const row of labels) {
    const { id, target, evidence, pages } = row
    assert(row.kind === kind && row.region === region && note(id) && note(target) && note(evidence), '缺身份、地区或官方页独立核对依据')
    const key = target.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
    assert(!ids.has(id) && !targets.has(key), '编号或目标重复')
    ids.add(id); targets.add(key)
    // 不支持的站点也必须留在分母：以独立核对编号 evidence 证明存在官方页，pages 留空。
    assert(Array.isArray(pages), '缺少已核对入口列表')
    for (const page of pages) {
      assert(destination(page, kind) && !urls.has(page.url), '不是本类受支持的官方直达或跨目标重复')
      urls.add(page.url)
    }
  }
  return { kind, region, count: labels.length, digest: createHash('sha256').update(JSON.stringify(labels)).digest('hex') }
}
export function scoreLinks(labels, run) {
  const frozen = freezeLinks(labels)
  assert(run?.digest === frozen.digest && Array.isArray(run.rows), '样本指纹不一致或没有结果')
  const pending = new Map(labels.map(r => [r.id,r.pages]))
  let covered = 0, correct = 0, total = 0
  const failed = []
  for (const { id, links } of run.rows) {
    assert(pending.has(id) && Array.isArray(links), '目标重复、未知或缺少直达列表')
    const allowed = pending.get(id), seen = new Set()
    let hit = false
    for (const link of links) {
      assert(destination(link, frozen.kind) && link.origin === 'builtin' && !seen.has(link.url), '非正式内置直达或重复推荐')
      seen.add(link.url)
      assert(['correct','wrong','blocked','login','unavailable','unverified','trailer'].includes(link.landing), '缺少落地复核结果')
      total++
      if (link.landing === 'correct' && note(link.review) && allowed.some(p => p.url === link.url && p.level === link.level)) {
        hit = true; correct++
      } else failed.push(id)
    }
    if (hit) covered++
    pending.delete(id)
  }
  return { ...frozen, covered, correct, total, failed, missing: [...pending.keys()],
    linkOnly: pending.size === 0 && covered * 100 >= frozen.count * 80 && total > 0 && correct * 100 >= total * 98 }
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { labels: { type:'string' }, run: { type:'string' } } })
  assert(values.labels, '用法：node scripts/media-lab/link-audit.mjs --labels 目标.json [--run 跳转.json]')
  const read = path => JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''))
  const labels = read(values.labels)
  const result = values.run ? scoreLinks(labels,read(values.run)) : freezeLinks(labels)
  console.log(JSON.stringify(result,null,2))
  if (result.linkOnly === false) process.exitCode = 1
}

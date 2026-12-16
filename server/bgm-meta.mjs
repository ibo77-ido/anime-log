import { regionOfBangumi } from './region.mjs'
import { readCatalogAliases } from '../shared/search-title.mjs'
import { createRequestShare } from './request-share.mjs'

export const bgmCover = (j) => j.images?.large || j.images?.medium || j.images?.common || null
export const bgmCount = (n) => Number.isSafeInteger(n) && n > 0 ? n : null
export const bgmTagNames = (j) => [...new Set([
  ...(Array.isArray(j.meta_tags) ? j.meta_tags : []), ...(Array.isArray(j.tags) ? j.tags.map((t) => t?.name) : []),
])].filter((tag) => typeof tag === 'string' && tag)

export function createBangumiMeta(origins, fetchSubject) {
  const cache = new Map()
  const share = createRequestShare()

  async function readRecord(origin, id, signal) {
    if (signal?.aborted) return null
    const key = `${origin}/${id}`
    const cached = cache.get(key)
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached

    return share(key, signal, async (sharedSignal) => {
      const j = await fetchSubject(origin, id, sharedSignal)
      if (sharedSignal.aborted || Number(j?.id) !== Number(id) || !(j.name_cn || j.name)) return null
      const record = { at: Date.now(), data: {
        title: String(j.name_cn || j.name), tags: Array.isArray(j.tags) ? bgmTagNames(j) : null,
        cover: bgmCover(j), totalEps: bgmCount(j.eps), platform: j.platform?.trim() || null,
        catalogAliases: readCatalogAliases(j.infobox), region: regionOfBangumi(j),
      } }
      cache.delete(key)
      if (cache.size >= 4096) cache.delete(cache.keys().next().value)
      cache.set(key, record)
      return record
    })
  }

  return async (id, missing = {}, signal) => {
    const out = { title: '', tags: [], cover: null, totalEps: null, platform: null, catalogAliases: [], region: null, failed: true }
    for (const origin of origins) {
      const record = await readRecord(origin, id, signal)
      if (!record) continue
      const { title, tags, cover, totalEps, platform, catalogAliases, region } = record.data
      out.title ||= title
      out.cover ??= cover
      out.totalEps ??= totalEps
      out.platform ??= platform
      out.region ??= region
      if (!out.catalogAliases.length) out.catalogAliases = catalogAliases
      if (out.failed && tags) {
        out.tags = tags
        out.failed = false
      }
      if (!out.failed && (!missing.cover || out.cover) && (!missing.totalEps || out.totalEps) && (!missing.region || out.region)) break
    }
    return out
  }
}

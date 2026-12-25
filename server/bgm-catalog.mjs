import { readFileSync } from 'node:fs'

function searchKey(title) {
  return title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

export function loadBgmCatalog(file) {
  if (!file) return null
  const { archive, subjects } = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(subjects) || !subjects.length) throw new Error('Bangumi 离线索引无效，请重新生成')
  const byId = new Map(subjects.map((s) => [s.id, s]))
  const records = subjects.map((s) => ({
    subject: s,
    keys: [...new Set([s.name, s.name_cn, ...s.aliases].map(searchKey).filter(Boolean))],
  }))
  let byPopularity
  return {
    archive,
    get: (id) => byId.get(Number(id)),
    browse(tags, firstPage = []) {
      byPopularity ??= [...byId.values()].sort((a, b) => b.popularity - a.popularity || a.id - b.id)
      const items = new Map(firstPage.map(subject => [Number(subject.id), subject]))
      for (const subject of byPopularity) {
        if (!items.has(subject.id) && tags.every(tag => subject.tags.includes(tag))) items.set(subject.id, subject)
      }
      return [...items.values()]
    },
    search(keyword) {
      const key = searchKey(keyword)
      if (!key) return []
      const hits = []
      for (const { subject, keys } of records) {
        const score = keys.includes(key) ? 3 : keys.some((k) => k.startsWith(key)) ? 2 : keys.some((k) => k.includes(key)) ? 1 : 0
        if (score) hits.push({ subject, score })
      }
      return hits.sort((a, b) => b.score - a.score || b.subject.popularity - a.subject.popularity)
        .slice(0, 12).map(({ subject }) => subject)
    },
  }
}

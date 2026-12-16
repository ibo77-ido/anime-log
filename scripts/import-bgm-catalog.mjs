import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

const [, , archive, output = 'data/bangumi-catalog.json'] = process.argv
if (!archive) throw new Error('用法：node scripts/import-bgm-catalog.mjs <Bangumi Archive ZIP> [索引输出路径]')

async function* records(entry) {
  const tar = spawn('tar', ['-xOf', path.resolve(archive), `${entry}.jsonlines`], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  const finished = once(tar, 'close')
  try {
    for await (const line of createInterface({ input: tar.stdout, crlfDelay: Infinity })) {
      if (line) yield JSON.parse(line)
    }
    const [code] = await finished
    if (code !== 0) throw new Error(`读取归档失败：${entry}`)
  } finally {
    if (tar.exitCode === null && tar.signalCode === null) tar.kill()
  }
}

const subjects = new Map()
for await (const s of records('subject')) {
  if (s.type !== 2 || s.nsfw || !s.name) continue
  const info = s.infobox || ''
  const alias = info.match(/^\|\s*别名\s*=\s*(\{[^}]*\}|[^\r\n]*)/m)?.[1]?.trim()
  const aliases = alias?.startsWith('{')
    ? [...alias.matchAll(/\[([^\[\]\r\n]+)\]/g)].map((m) => m[1].trim())
    : alias ? [alias] : []
  const count = Number(info.match(/^\|\s*(?:话数|話数|集数|集數)\s*=\s*([0-9]+)\s*$/m)?.[1]) || null
  const tags = [...new Set([...(s.meta_tags ?? []), ...(s.tags ?? []).map((t) => t.name)])].filter(Boolean)
  subjects.set(s.id, {
    id: s.id, name: s.name, name_cn: s.name_cn || '', aliases,
    air_date: s.date || '', tags, count, popularity: (s.favorite?.done ?? 0) + (s.favorite?.doing ?? 0), eps: [],
  })
}
if (!subjects.size) throw new Error('归档没有可索引的动画条目')

for await (const e of records('episode')) {
  const subject = subjects.get(e.subject_id)
  if (!subject || e.type !== 0 || !Number.isFinite(e.sort) || e.sort <= 0) continue
  subject.eps.push({ sort: e.sort, name_cn: e.name_cn || e.name || '', airdate: e.airdate || '' })
}

let episodeCount = 0
for (const s of subjects.values()) {
  s.eps.sort((a, b) => a.sort - b.sort)
  episodeCount += s.eps.length
  s.eps_count = s.count ?? (s.eps.length || null)
  delete s.count
}

await mkdir(path.dirname(path.resolve(output)), { recursive: true })
await writeFile(`${output}.tmp`, JSON.stringify({ archive: path.basename(archive), subjects: [...subjects.values()] }))
await rename(`${output}.tmp`, output)
console.log(`已建立 Bangumi 离线索引：${subjects.size} 条动画、${episodeCount} 条正片分集 → ${path.resolve(output)}`)

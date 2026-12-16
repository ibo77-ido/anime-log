const BASE = 'http://127.0.0.1:5274'
const kws = ['日在校园', '鬼灭之刃']

async function one(name, path) {
  const t0 = Date.now()
  try {
    const r = await fetch(BASE + path, { signal: AbortSignal.timeout(20000) })
    const j = await r.json()
    return {
      name,
      ms: Date.now() - t0,
      ok: !!j.ok,
      count: j.count ?? (j.items?.length ?? 0),
      error: j.error || '',
      sample: (j.items || []).slice(0, 2).map((x) => x.title).join(' / '),
    }
  } catch (e) {
    return { name, ms: Date.now() - t0, ok: false, count: 0, error: e.message }
  }
}

for (const kw of kws) {
  const q = encodeURIComponent(kw)
  console.log(`\n=== 搜「${kw}」（三个源同时发，和前端一致）===`)
  const results = await Promise.all([
    one('B 站', `/api/bili/search?kw=${q}`),
    one('Bangumi', `/api/bgm/search?kw=${q}`),
    one('爱奇艺', `/api/iqiyi/search?kw=${q}`),
  ])
  for (const r of results) {
    const flag = r.ok ? '✅' : '❌'
    console.log(
      `  ${flag} ${r.name.padEnd(8)} ${String(r.ms).padStart(5)}ms  ${String(r.count).padStart(2)} 条` +
        (r.sample ? `  ${r.sample}` : '') +
        (r.error ? `  [${r.error.slice(0, 40)}]` : ''),
    )
  }
  const total = results.reduce((n, r) => n + r.count, 0)
  console.log(`  -> 合并后共 ${total} 条，最慢 ${Math.max(...results.map((r) => r.ms))}ms`)
}

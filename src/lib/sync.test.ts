import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { hasPendingPush, pullAndMerge, pushNow, readLastSync, setSyncKey, syncNow, syncSignature } from '@/lib/sync'
import type { Work, Season, ProgressLog } from '@/types'

/**
 * 双端同步的并发回归。
 *
 * 这里锁的是四个真会丢数据的场景：
 *   1. 推之前不拉 —— A 没见过 B 的新记录，一次推送把 B 整份盖掉；
 *   2. 空云端 + 本地有库 —— 拉回 null 之后谁也不推，云端一直是空的；
 *   3. 只改了观看日期 —— 指纹没算日志，这次改动永远上不去；
 *   4. 拉完到推之间另一台推过 —— 没版本号，后到的旧快照直接覆盖。
 */

const KEY = 'test-key'

const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
})

function work(id: string, updatedAt: number): Work {
  return {
    id,
    title: id,
    titleOriginal: null,
    aliases: [],
    type: 'tv',
    coverUrl: null,
    coverSeed: id,
    biliSeasonId: null,
    bgmId: null,
    pinned: false,
    deletedAt: null,
    yearSeason: null,
    createdAt: updatedAt,
    updatedAt,
  }
}

function season(
  id: string,
  workId: string,
  updatedAt: number,
  watchedEps = 0
): Season {
  return {
    id,
    workId,
    label: '第 1 季',
    order: 1,
    totalEps: 12,
    airedEps: 12,
    watchedEps,
    status: 'watching',
    prevStatus: null,
    startedAt: null,
    finishedAt: null,
    lastWatchedAt: null,
    updatedAt,
    biliSeasonId: null,
    sourceId: null,
    source: 'bili',
    episodes: null,
    kind: 'main',
  }
}

function log(id: string, seasonId: string, at: number): ProgressLog {
  return { id, seasonId, fromEp: 0, toEp: 1, at, source: 'tap', updatedAt: at }
}

function json(payload: unknown, status = 200) {
  return {
    status,
    json: async () => payload,
  } as unknown as Response
}

interface FakeServer {
  data: any
  rev: number
  calls: string[]
  conflictOnce: boolean
  pullFails: boolean
}

/** 一个够用就好的「云端」：读文件、版本号、冲突一次 */
function installServer(initial: any = null, rev = 0): FakeServer {
  const s: FakeServer = {
    data: initial,
    rev,
    calls: [],
    conflictOnce: false,
    pullFails: false,
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (String(url).includes('/api/sync/pull')) {
      s.calls.push('pull')
      if (s.pullFails) throw new Error('断网了')
      return json({ ok: true, data: s.data, at: s.data?.savedAt ?? null, rev: s.rev })
    }
    s.calls.push('push')
    if (s.conflictOnce) {
      s.conflictOnce = false
      s.rev += 1
      return json({ ok: false, error: '云端已被另一台设备更新', code: 'conflict', rev: s.rev }, 409)
    }
    if ((Number(body.baseRev) || 0) !== s.rev) {
      return json({ ok: false, error: '云端已被另一台设备更新', code: 'conflict', rev: s.rev }, 409)
    }
    s.rev += 1
    s.data = { ...body.data, savedAt: Date.now(), rev: s.rev }
    return json({ ok: true, at: s.data.savedAt, rev: s.rev })
  })
  return s
}

beforeEach(async () => {
  await db.works.clear()
  await db.seasons.clear()
  await db.logs.clear()
  await db.graves.clear()
  store.clear()
  store.set('anime-log-sync-key', KEY)
  vi.unstubAllGlobals()
})

describe('推之前必须先并远端', () => {
  it('本地没见过的那条季不会被盖掉', async () => {
    await db.works.put(work('w1', 100))
    await db.seasons.put(season('s1', 'w1', 100, 1))

    // 另一台设备后来加了 s2，已经推到云端
    const server = installServer(
      {
        app: 'anime-log',
        version: 1,
        exportedAt: 200,
        works: [work('w1', 100)],
        seasons: [season('s1', 'w1', 100, 1), season('s2', 'w1', 500, 2)],
        logs: [],
        graves: [],
      },
      1
    )

    await pushNow()

    expect(server.calls[0]).toBe('pull')
    expect(server.calls).toContain('push')
    expect(server.data.seasons.map((x: Season) => x.id).sort()).toEqual(['s1', 's2'])
  })

  it('拉不到就干脆不推，不拿旧快照覆盖云端', async () => {
    await db.works.put(work('w1', 100))
    const server = installServer(null, 0)
    server.pullFails = true

    await expect(pushNow()).rejects.toThrow(/先合并云端失败/)
    expect(server.calls).toEqual(['pull'])
    expect(server.data).toBeNull()
  })
})

describe('第一次给空云端配同步', () => {
  it('本地已有的库会被推上去，不用等下一次改动', async () => {
    await db.works.put(work('w1', 100))
    await db.seasons.put(season('s1', 'w1', 100, 3))
    const server = installServer(null, 0)

    expect(await hasPendingPush()).toBe(true)
    await pushNow()

    expect(server.data.works).toHaveLength(1)
    expect(server.data.seasons[0].id).toBe('s1')
    expect(await hasPendingPush()).toBe(false)
  })
})

describe('只改观看日期也要算一次改动', () => {
  it('日志的 updatedAt 进了指纹', async () => {
    await db.works.put(work('w1', 100))
    await db.seasons.put(season('s1', 'w1', 100, 1))
    await db.logs.put(log('l1', 's1', 100))
    const server = installServer(null, 0)

    await pushNow()
    expect(server.data.logs).toHaveLength(1)
    expect(await hasPendingPush()).toBe(false)

    const before = await syncSignature()
    await db.logs.update('l1', { watchedAt: 999, updatedAt: 999 })
    expect(await syncSignature()).not.toBe(before)
    expect(await hasPendingPush()).toBe(true)
  })
})

describe('拉完到推之间被另一台抢先', () => {
  it('连续 409 保留上次成功时间，不把来源快照的保存时间当成同步成功', async () => {
    const calls: string[] = []
    store.set('anime-log-sync-last', '111')
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url.split('/').at(-1)!)
      if (url.endsWith('/pull')) return json({ ok: true, at: 222, rev: calls.length, data: {
        app: 'anime-log', version: 1, works: [work('remote', 222)], seasons: [], logs: [],
      } })
      return json({ ok: false, code: 'conflict', error: '冲突' }, 409)
    })
    await db.works.put(work('local', 222))
    await expect(syncNow()).rejects.toThrow('冲突')
    expect(calls).toEqual(['pull', 'push', 'pull', 'push', 'pull', 'push'])
    expect(await db.works.toCollection().primaryKeys()).toEqual(['local', 'remote'])
    expect(readLastSync()).toBe(111)
    expect(await hasPendingPush()).toBe(true)
  })

  it('自动同步会保留时间早于旧版增量水位的新记录', async () => {
    const snapshot = {
      app: 'anime-log', version: 1, exportedAt: 1000,
      works: [work('remote-newer-clock', 1000)], seasons: [], logs: [],
    }
    const server = installServer(snapshot, 1)
    store.set('anime-log-sync-mark', JSON.stringify({ pull: 1000, push: 1000 }))
    await db.works.put(work('local-older-clock', 100))
    await pushNow()
    expect(server.data.works.map((w: Work) => w.id).sort()).toEqual(['local-older-clock', 'remote-newer-clock'])
  })

  it('手动全量同步遇到冲突时，也要拉回时间早于增量水位的新记录', async () => {
    const snapshot = {
      app: 'anime-log', version: 1, exportedAt: 1000,
      works: [work('newer-clock', 1000)], seasons: [], logs: [],
    }
    const slowDevice = work('older-clock', 100)
    let rev = 1
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      if (url.endsWith('/pull')) {
        const works = rev === 1 ? snapshot.works : [...snapshot.works, slowDevice]
        return json({ ok: true, rev, data: { ...snapshot, works: works.filter((w) => w.updatedAt > body.since) } })
      }
      if (rev === 1) {
        rev += 1
        return json({ ok: false, code: 'conflict' }, 409)
      }
      expect(body.data.works.map((w: Work) => w.id)).toContain(slowDevice.id)
      return json({ ok: true, rev: 3 })
    })
    await syncNow()
    expect(await db.works.get(slowDevice.id)).toBeDefined()
  })

  it('切换口令后不合入旧口令的迟到响应', async () => {
    let reply!: (r: Response) => void
    let requested!: () => void
    const started = new Promise<void>((resolve) => { requested = resolve })
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
      reply = resolve
      requested()
    })))
    const pending = pullAndMerge()
    await started
    setSyncKey('different-key')
    reply(json({ ok: true, rev: 5, data: {
      app: 'anime-log', version: 1, works: [work('old-key-work', 100)], seasons: [], logs: [],
    } }))

    await expect(pending).rejects.toThrow('同步口令已变更')
    expect(await db.works.get('old-key-work')).toBeUndefined()
    expect(await hasPendingPush()).toBe(true)
  })

  it('收到 409 会重拉再推，最终两边都在', async () => {
    await db.works.put(work('w1', 100))
    await db.seasons.put(season('s1', 'w1', 100, 1))
    const server = installServer(null, 0)
    server.conflictOnce = true

    await pushNow()

    expect(server.calls.filter((c) => c === 'pull')).toHaveLength(2)
    expect(server.calls.filter((c) => c === 'push')).toHaveLength(2)
    expect(server.data.seasons.map((x: Season) => x.id)).toEqual(['s1'])
    // 推成功之后本地记的是最新版本号，下一次不用再白撞一次
    expect(await hasPendingPush()).toBe(false)
  })
})

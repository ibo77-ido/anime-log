import { liveQuery } from 'dexie'
import { buildSnapshot, mergedEmpty, mergeSnapshot, type MergeResult, type Snapshot } from '@/lib/backup'
import { hashString } from '@/lib/text'

const KEY_STORE = 'anime-log-sync-key'
const LAST_STORE = 'anime-log-sync-last'
/** 上一次成功推上去的那份库长什么样（指纹）。用来判断「还有没有没上传的改动」 */
const PUSHED_STORE = 'anime-log-sync-pushed'
let syncGeneration = 0

export const MIN_KEY_LEN = 4

export interface SyncState {
  running: boolean
  lastAt: number | null
  error: string | null
}

let state: SyncState = { running: false, lastAt: null, error: null }
const listeners = new Set<(s: SyncState) => void>()

function emit(patch: Partial<SyncState>) {
  state = { ...state, ...patch }
  for (const fn of listeners) fn(state)
}

export function getSyncState(): SyncState {
  return state
}

export function onSyncChange(fn: (s: SyncState) => void): () => void {
  listeners.add(fn)
  fn(state)
  return () => listeners.delete(fn)
}

export function getSyncKey(): string {
  try {
    return localStorage.getItem(KEY_STORE) ?? ''
  } catch {
    return ''
  }
}

export function syncReady(): boolean {
  return getSyncKey().trim().length >= MIN_KEY_LEN
}

export function setSyncKey(key: string | null): void {
  const clean = (key ?? '').trim()
  const k = clean.length >= MIN_KEY_LEN ? clean : ''
  const before = getSyncKey()
  try {
    if (k) localStorage.setItem(KEY_STORE, k)
    else localStorage.removeItem(KEY_STORE)
  } catch {
    /* 隐私模式下 localStorage 可能抛错，忽略 */
  }
  // 换口令就是换一份云端，不能复用之前的版本和推送记录。
  if (before !== k) {
    syncGeneration += 1
    lastRev = 0
    try {
      localStorage.removeItem(PUSHED_STORE)
      localStorage.removeItem(LAST_STORE)
    } catch { /* ignore */ }
    emit({ lastAt: null, running: false })
  }
  emit({ error: null })
}

function checkKey(key: string, generation: number): void {
  if (generation !== syncGeneration || key !== getSyncKey()) throw new Error('同步口令已变更')
}

export function readLastSync(): number | null {
  try {
    const raw = localStorage.getItem(LAST_STORE)
    return raw ? Number(raw) || null : null
  } catch {
    return null
  }
}

function writeLastSync(at: number) {
  try {
    localStorage.setItem(LAST_STORE, String(at))
  } catch {
    /* ignore */
  }
  emit({ lastAt: at })
}

function readPushedSig(): string | null {
  try {
    return localStorage.getItem(PUSHED_STORE)
  } catch {
    return null
  }
}

function writePushedSig(sig: string) {
  try {
    localStorage.setItem(PUSHED_STORE, sig)
  } catch {
    /* ignore */
  }
}

/** 合并写入期间不去推送，否则会把自己的合并结果再写回去，来回打转 */
let applying = false

/** 云端那份的版本号。推送时带上它，服务端据此判断「你读的是不是最新那份」 */
let lastRev = 0

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    throw new Error(`服务没响应（HTTP ${res.status}）`)
  }
  if (!json?.ok) {
    const err: any = new Error(json?.error || `同步失败（HTTP ${res.status}）`)
    // 409 = 期间另一台设备推过，需要重拉再推；调用方靠这两个字段重试
    err.code = json?.code
    err.rev = json?.rev
    throw err
  }
  return json
}

export interface PullResult {
  snapshotVersion?: number
  pulled: boolean
  merge: MergeResult | null
  at: number | null
  /** 云端版本号；没同步过是 0 */
  rev: number
}

export interface PullOptions {
  /**
   * 后台轮询用：不点亮「同步中」，失败也不改错误提示。
   * 每 45 秒闪一下「同步中」、或者网络一断就把提示条刷红，都太吵。
   */
  silent?: boolean
  /** 手动同步忽略版本缓存，强制重读云端。 */
  full?: boolean
}

/** 正在进行的拉取。轮询和手动同步撞车时共用同一个，不交错写库 */
let pulling: { promise: Promise<PullResult>; generation: number; full: boolean } | null = null

export function pullAndMerge(key = getSyncKey(), opts: PullOptions = {}): Promise<PullResult> {
  if (key.trim().length < MIN_KEY_LEN) return Promise.reject(new Error('口令至少 4 位'))
  if (key !== getSyncKey()) return Promise.reject(new Error('同步口令已变更'))
  const generation = syncGeneration
  const prior = pulling
  if (prior?.generation === generation && (!opts.full || prior.full)) return prior.promise
  const p = (prior ? prior.promise.catch(() => null) : Promise.resolve()).then(() => {
    checkKey(key, generation)
    return doPull(key, opts, generation)
  }).finally(() => {
    if (pulling?.promise === p) pulling = null
  })
  pulling = { promise: p, generation, full: opts.full === true }
  return p
}

async function doPull(key: string, opts: PullOptions, generation: number): Promise<PullResult> {
  if (!opts.silent) emit({ running: true, error: null })
  try {
    // 云端版本变了就拉全量。用记录时间过滤会漏掉时钟偏慢的设备刚写入的条目。
    const json = await post('/api/sync/pull', { key, since: 0, rev: opts.full ? undefined : lastRev })
    checkKey(key, generation)
    const rev = Number(json.rev) || 0
    if (!json.data) {
      lastRev = rev
      return { pulled: false, merge: null, at: json.at ?? null, rev, snapshotVersion: json.snapshotVersion }
    }

    /*
     * 必须 try/finally 复位：合并中途抛错（快照损坏、解码失败）时
     * 如果 applying 就这么留在 true，之后每次 schedulePush 都会被
     * 「正在合并」挡掉，自动同步从此彻底不工作，而且一句错都不报。
     */
    applying = true
    try {
      const merge = await mergeSnapshot(json.data)
      checkKey(key, generation)
      lastRev = rev
      if (!mergedEmpty(merge) && json.at) writeLastSync(json.at)
      return { pulled: true, merge, at: json.at ?? null, rev, snapshotVersion: json.snapshotVersion }
    } finally {
      applying = false
    }
  } catch (e: any) {
    if (generation === syncGeneration && !opts.silent) emit({ error: String(e?.message || e) })
    throw e
  } finally {
    if (generation === syncGeneration && !opts.silent) emit({ running: false })
  }
}

/**
 * 同一时刻只推一个。
 *
 * 防抖那次（1.5 秒后）和用户点「立即同步」很容易撞在一起，两个快照的
 * 到达顺序没有保证，旧的可能盖掉新的——表现是另一台设备上少了一集。
 * 所以在推的期间到了新请求就排在后面；等它开始时 `buildSnapshot()` 读的是
 * 那一刻的库，等于顺带把两次改动合并成了一推。
 */
let pushing: Promise<{ merge: MergeResult | null; at: number }> | null = null

function queuePush(key: string, full: boolean): Promise<{ merge: MergeResult | null; at: number }> {
  if (key.trim().length < MIN_KEY_LEN) return Promise.reject(new Error('口令至少 4 位'))

  const generation = syncGeneration
  const prev = pushing ?? Promise.resolve()
  const next = prev.catch(() => {}).then(() => {
    checkKey(key, generation)
    return doPush(key, full, generation)
  })
  pushing = next
  return next.finally(() => {
    if (pushing === next) pushing = null
  })
}

export async function pushNow(): Promise<number> {
  return (await queuePush(getSyncKey(), false)).at
}

/**
 * 推之前必须先并一次远端。
 *
 * 原来的 doPush 是「拿本地库拼一份快照直接盖上去」。两台设备都开着时，
 * A 没拉过 B 刚加的那十集，只要 A 动一下手指（liveQuery 触发防抖推送），
 * B 的记录就被整份盖掉了——B 关着机的话，那十集再也回不来。
 * 现在顺序固定成：拉 → 按条合并 → 推。推上去的是两边并完的结果。
 *
 * 推送被打回 409（拉和推之间另一台又推过）时重来一轮：重拉拿到新版本号，
 * 再推一次。最多三轮，避免两台机器同时狂改时打成死结。
 */
async function doPush(key: string, full: boolean, generation: number) {
  emit({ running: true, error: null })
  try {
    let pulled: PullResult
    try {
      pulled = await pullAndMerge(key, { silent: true, full })
    } catch (e: any) {
      throw new Error(`先合并云端失败，这次没推：${String(e?.message || e)}`)
    }
    let baseRev = pulled.rev

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const snapshot = await buildSnapshot()
      const sig = signatureOf(snapshot)
      checkKey(key, generation)
      if (!full && baseRev && sig === readPushedSig()) {
        return { merge: pulled.merge, at: pulled.at ?? readLastSync() ?? Date.now() }
      }
      try {
        if (snapshot.journal && pulled.snapshotVersion !== 2) throw new Error('请先升级本地同步服务，以免新版个人记录丢失')
        const json = await post('/api/sync/push', { key, data: snapshot, baseRev, since: 0 })
        checkKey(key, generation)
        const at = json.at ?? Date.now()
        writeLastSync(at)
        writePushedSig(sig)
        return { merge: pulled.merge, at }
      } catch (e: any) {
        if (e?.code !== 'conflict' || attempt >= 2) throw e
        checkKey(key, generation)
        pulled = await pullAndMerge(key, { silent: true, full: true })
        baseRev = pulled.rev
      }
    }
    throw new Error('云端一直被别的设备抢先更新，稍后再试')
  } catch (e: any) {
    if (generation === syncGeneration) emit({ error: String(e?.message || e) })
    throw e
  } finally {
    if (generation === syncGeneration) emit({ running: false })
  }
}

/** 双向跑一遍：先拉（别人可能改过），再推（把自己的改动带上）。手动同步走整份，稳妥优先 */
export function syncNow(): Promise<{ merge: MergeResult | null; at: number }> {
  return queuePush(getSyncKey(), true)
}

/* ---------- 自动推送 ---------- */

/** 对实际内容算指纹，不依赖最大更新时间。 */
export async function syncSignature(): Promise<string> {
  return signatureOf(await buildSnapshot())
}

function signatureOf({ works, seasons, logs, graves, mediaShelf = [], journal }: Snapshot): string {
  const content = JSON.stringify([works, seasons, logs, graves, mediaShelf, journal])
  return `${content.length}/${hashString(content)}`
}

/** 库里还有没推上去的改动吗（最后一次成功推送之后再动过） */
export async function hasPendingPush(): Promise<boolean> {
  if (!syncReady()) return false
  return (await syncSignature()) !== readPushedSig()
}

let timer: number | null = null
let stopper: (() => void) | null = null

export function schedulePush(delay = 1500): void {
  if (!syncReady()) return
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    if (!syncReady()) return
    /*
     * 正好有人在拉：这时候推是把「合并到一半」的库写回去。
     * 原来这里直接 return，于是合并窗口内做的改动既不推也没人记得，
     * 要等下一次改动才捎带上去——表现是「另一台少了一集」，还查不出来。
     */
    if (applying) {
      schedulePush(800)
      return
    }
    pushNow().catch(() => {
      /* 失败已记在 state.error，界面会显示 */
    })
  }, delay)
}

/** 后台拉取的间隔。只在前台标签页跑；回到前台时立刻补一次 */
const POLL_MS = 45_000

/**
 * 轮询一次：先拉，拉完如果还有没上传的改动就补推一次。
 *
 * 「补推」这一步是必需的：离线时改的东西，签名在改的那一刻就变了，
 * 但那时推失败；联网后如果只拉不推，本地比云端新的那些记录永远上不去
 * （拉是逐条比新旧，本地新的不会被云端覆盖，可也不会自己长脚跑到云端）。
 */
function pollOnce() {
  if (document.visibilityState !== 'visible') return
  if (!syncReady()) return
  const generation = syncGeneration
  pullAndMerge(undefined, { silent: true })
    .then(async () => {
      if (await hasPendingPush() && generation === syncGeneration) await pushNow()
    })
    .catch(() => {
      /* 静默：网络断了不该每分钟刷一次红条 */
    })
}

/**
 * 开启自动同步：
 * 1. 首次拉一次（把别的设备记的带过来），并把本地没上传过的推上去
 * 2. 之后本地一有改动，防抖 1.5 秒推上去
 * 3. 前台每隔一会儿静默拉一次，拉完补推没上传的改动
 */
export function startAutoSync(): () => void {
  stopAutoSync()
  if (!syncReady()) return () => {}

  /*
   * 首次拉完必须检查一次「有没有没上传的」。
   * 原来是拉完就完事，第一次给空服务器配同步时：拉回来 null、库没变化、
   * liveQuery 的第一次回调又被跳过——本地几百部作品一条都推不上去，
   * 用户以为同步开了，其实云端一直是空的。
   */
  const generation = syncGeneration
  pullAndMerge()
    .then(async () => {
      if (await hasPendingPush() && generation === syncGeneration) await pushNow()
    })
    .catch(() => {
      /* 网络不通不阻塞使用，界面显示错误即可 */
    })

  let first = true
  const sub = liveQuery(syncSignature).subscribe({
    next: () => {
      if (first) {
        first = false
        return
      }
      schedulePush()
    },
    error: () => {},
  })

  const poll = window.setInterval(pollOnce, POLL_MS)
  // 切回前台立刻对齐一次，不用等下一个 45 秒
  document.addEventListener('visibilitychange', pollOnce)

  stopper = () => {
    sub.unsubscribe()
    window.clearInterval(poll)
    document.removeEventListener('visibilitychange', pollOnce)
  }
  return stopAutoSync
}

export function stopAutoSync(): void {
  if (timer) {
    window.clearTimeout(timer)
    timer = null
  }
  stopper?.()
  stopper = null
}

/** 改了口令 / 开关同步后重新起 */
export function restartAutoSync(): void {
  stopAutoSync()
  if (syncReady()) startAutoSync()
}

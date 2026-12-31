import { buildSnapshot, mergeSnapshot, type MergeResult, type Snapshot } from '@/lib/backup'
import { hashString } from '@/lib/text'
import { db } from '@/db'

/**
 * 设备同步：两台设备见面，各自把对方的库并进自己的，谁也不覆盖谁。
 *
 * 这里刻意不发明新的合并规则——`mergeSnapshot` 已经是逐条比较的收敛式合并
 * （作品看 updatedAt 和产地轴、季度拆元数据/进度/续看三条轴、删除靠墓碑），
 * 单机备份恢复用的就是它。设备同步要做的只是把「另一个库」送进去。
 *
 * 传输走本机会合服务 /api/peer：房间只在内存里，15 分钟作废，
 * 服务端在内存里转发快照，不落盘、不参与合并。
 *
 * 一致性靠两道闸：
 *   1. 双方各并一次之后，重新算库指纹互相比对；
 *   2. 不一致就再来一轮，两轮后仍不一致就如实说「各自保留了不同版本」，
 *      绝不显示成「已同步」。
 */

const MAX_PAYLOAD = 12 * 1024 * 1024
const WAIT_SNAPSHOT = 180_000
const WAIT_SIGNATURE = 90_000
const ROUNDS = 2

export type PeerPhase =
  | 'creating'
  | 'waiting'
  | 'joining'
  | 'connecting'
  | 'files'
  | 'exchanging'
  | 'merging'
  | 'verifying'
  | 'done'
  | 'error'

export type PeerMode = 'library' | 'files'
export interface PeerFile { name: string; bytes: number; base64: string }
export const MAX_PEER_FILE_BYTES = 8 * 1024 * 1024

const PEER_HISTORY = 'anime-log-peer-history'
type PeerOutcome = 'verified' | 'different' | 'failed'
export interface PeerHistory {
  attemptedAt: number
  succeededAt: number | null
  outcome: PeerOutcome
}

export function readPeerHistory(): PeerHistory | null {
  try {
    const data = JSON.parse(localStorage.getItem(PEER_HISTORY) ?? 'null')
    const stamp = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000
    if (!data || !stamp(data.attemptedAt) || !['verified', 'different', 'failed'].includes(data.outcome)) return null
    return { attemptedAt: data.attemptedAt, succeededAt: stamp(data.succeededAt) ? data.succeededAt : null, outcome: data.outcome }
  } catch { return null }
}

// 只留库同步的时间与结果。文件互传、配对码、设备地址和错误正文不进入历史。
export function recordPeerAttempt(attemptedAt: number, outcome: PeerOutcome): PeerHistory {
  const previous = readPeerHistory()
  const succeededAt = outcome === 'verified' ? Date.now() : previous?.succeededAt ?? null
  const history = { attemptedAt, outcome, succeededAt }
  try { localStorage.setItem(PEER_HISTORY, JSON.stringify(history)) } catch { /* 受限环境只显示本次会话 */ }
  return history
}

export function peerHistoryLabel(history: PeerHistory | null) {
  const time = (at?: number | null) => at ? new Date(at).toLocaleString('zh-CN') : '暂无记录'
  const outcome = { verified: '已核对一致', different: '仍有差异', failed: '失败' }
  return `设备同步 · 最近成功 ${time(history?.succeededAt)} · 最近尝试 ${time(history?.attemptedAt)}${history ? '（' + outcome[history.outcome] + '）' : ''}`
}

export interface PeerProgress {
  phase: PeerPhase
  /** 给用户看的一句话，别用内部术语 */
  message: string
  /** 中断前是否已经开始传输，任一端都有可能已写入 */
  mayHaveChanged?: boolean
  /** 本端这轮并进了多少 */
  result?: MergeResult | null
  /** 两端的库指纹是否已经一致 */
  verified?: boolean
  /** 第几轮 */
  round?: number
  /**
   * 同步前后本设备"在库里的作品数"。
   *
   * 有它才能一眼看出这次到底动了什么：原本 3 部变成 5 部是补进来两部；
   * 原本 0 部变成 40 部，说明这台设备刚连上的是一个空库——多半是扫了一个
   * 和平常用地址不同的二维码，数据落在另一个站点下。数字比"已同步"诚实。
   */
  before?: number
  after?: number
}

export interface PeerRoom {
  code: string
  token: string
  /** 二维码 data URL；生成失败时是空串，靠手输配对码兜底 */
  image: string
  joinUrl: string
  expiresAt: number
  invites?: PeerInvite[]
}

export interface PeerInvite {
  kind: 'public' | 'lan'
  url: string
  image: string
  temporary: boolean
  origin?: string
}

export function readPeerCode(hash: string): string | null {
  return /^#peer=(\d{6})(?:&via=[^&]+)?$/.exec(hash)?.[1] ?? null
}

export const hostedPwa = import.meta.env.MODE === 'mobile-pwa'

export function readPeerOrigin(hash: string): string | undefined {
  if (!hostedPwa) return undefined
  const origin = new URLSearchParams(hash.slice(1)).get('via')
  return origin && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(origin) ? origin : undefined
}

interface Msg {
  seq: number
  type: string
  data: any
}

/** 收到彻底删除的作品可在本地回收站留副本，但不能算还在番库里。 */
export function peerFingerprint({ works, seasons, logs, graves = [], mediaShelf = [], journal }: Snapshot): string {
  const purged = new Set(graves.filter((g) => !g.kind || g.kind === 'work').map((g) => g.id))
  const recycled = new Set(works.filter((w) => w.deletedAt && purged.has(w.id)).map((w) => w.id))
  const recycledSeasons = new Set(seasons.filter((s) => recycled.has(s.workId)).map((s) => s.id))
  const effective = [
    works.filter((w) => !recycled.has(w.id)),
    seasons.filter((s) => !recycledSeasons.has(s.id)),
    logs.filter((l) => !recycledSeasons.has(l.seasonId)),
    graves.map(({ id, at, kind = 'work' }) => ({ id, at, kind })),
    [...mediaShelf],
    ...(journal ? [[...journal.relations], [...journal.recordEvents], [...journal.recordStates], [...journal.personalPlans]] : []),
  ]
  // 表的记录顺序和字段写入顺序不影响内容。仅排序上面新建的数组，保留每条真实记录。
  for (const rows of effective) rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const content = JSON.stringify(effective, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]]))
      : value,
  )
  return `${content.length}/${hashString(content)}`
}

async function post(path: string, body: unknown, signal?: AbortSignal, origin = ''): Promise<any> {
  let res: Response
  try {
    res = await fetch(origin + path, {
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(15_000),
    })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new Error('连不上同步服务，请确认电脑上的番账还在运行，并检查局域网或公网地址。', { cause: e })
  }
  let json: any = null
  try {
    json = await res.json()
  } catch {
    throw new Error(`会合服务没有响应（HTTP ${res.status}）`)
  }
  if (!json?.ok) throw new Error(json?.error || `请求失败（HTTP ${res.status}）`)
  return json
}

async function get(path: string, signal?: AbortSignal, origin = ''): Promise<any> {
  const timeout = AbortSignal.timeout(35_000)
  const res = await fetch(origin + path, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    throw new Error(`会合服务没有响应（HTTP ${res.status}）`)
  }
  if (!json?.ok) {
    const err: any = new Error(json?.error || `请求失败（HTTP ${res.status}）`)
    err.status = res.status
    throw err
  }
  return json
}

function deviceName(): string {
  try {
    const ua = navigator.userAgent
    if (/iPhone/i.test(ua)) return 'iPhone'
    if (/iPad/i.test(ua)) return 'iPad'
    if (/Android/i.test(ua)) return 'Android 设备'
    if (/Macintosh/i.test(ua)) return 'Mac'
    if (/Windows/i.test(ua)) return 'Windows 电脑'
  } catch { /* ignore */ }
  return '这台设备'
}

/** 发起：拿到配对码和二维码。不写任何盘。 */
export async function createRoom(mode: PeerMode = 'library'): Promise<PeerRoom> {
  const json = await post('/api/peer/room', { name: deviceName(), mode })
  return {
    code: String(json.code),
    token: String(json.token),
    image: String(json.image || ''),
    joinUrl: String(json.joinUrl || ''),
    expiresAt: Number(json.expiresAt) || Date.now() + 15 * 60_000,
    invites: Array.isArray(json.invites) ? json.invites : undefined,
  }
}

export async function roomInvites(token: string, signal: AbortSignal): Promise<PeerInvite[]> {
  const json = await post('/api/peer/invites', { token }, signal)
  return Array.isArray(json.invites) ? json.invites : []
}

/**
 * 公网入口的就绪状态。
 *
 * 只有这两种情况值得区分：
 *   · wanted 且 ready —— 二维码就是公网地址，外面的手机扫了能开
 *   · wanted 但没 ready —— 此时二维码只剩局域网地址，在校园网/公司网下
 *     手机根本连不上。不提示的话，用户会扫到一张注定打不开的码。
 */
export async function tunnelState(): Promise<{ wanted: boolean; ready: boolean; url: string }> {
  try {
    const json = await get('/api/peer/tunnel', AbortSignal.timeout(4000))
    return { wanted: Boolean(json.wanted), ready: Boolean(json.ready), url: String(json.url || '') }
  } catch {
    return { wanted: false, ready: false, url: '' }
  }
}

/** 加入：只带配对码，不需要知道对方在哪——会合服务在同一台电脑上 */
export async function joinRoom(code: string, origin?: string): Promise<{ token: string; host: string; mode: PeerMode; expiresAt: number }> {
  const clean = code.replace(/\D/g, '').slice(0, 6)
  if (clean.length !== 6) throw new Error('配对码是 6 位数字')
  const json = await post('/api/peer/join', { code: clean, name: deviceName() }, undefined, origin)
  return {
    token: String(json.token),
    host: String(json.host || ''),
    mode: (json.mode === 'files' ? 'files' : 'library') as PeerMode,
    expiresAt: Number(json.expiresAt) || Date.now() + 15 * 60_000,
  }
}

/**
 * 一次同步会话。发起方和加入方跑的是同一套逻辑：
 * 都发自己的快照、都并对方的、都比指纹。谁先谁后由消息队列决定。
 */
export class PeerSession {
  private token: string
  private abort = new AbortController()
  private inbox: Msg[] = []
  private cursor = 0
  private stopped = false
  private mayHaveChanged = false
  private fileReceiver?: (file: PeerFile) => void
  private onProgress: (p: PeerProgress) => void

  constructor(token: string, onProgress: (p: PeerProgress) => void, private origin = '') {
    this.token = token
    this.onProgress = onProgress
  }

  private emit(patch: PeerProgress) {
    if (!this.stopped) this.onProgress(patch)
  }

  private async say(type: string, data: unknown) {
    await post('/api/peer/say', { token: this.token, type, data }, this.abort.signal, this.origin)
  }

  /** 后台收消息。长轮询挂 20 秒，被 abort 时安静退出 */
  private async pump() {
    while (!this.abort.signal.aborted && !this.stopped) {
      try {
        const json = await get(
          `/api/peer/recv?token=${encodeURIComponent(this.token)}&after=${this.cursor}&wait=20000`,
          this.abort.signal,
          this.origin,
        )
        if (this.stopped) return
        for (const m of json.messages as Msg[]) {
          if (m.seq > this.cursor) this.cursor = m.seq
          if (m.type === 'peer-left') {
            this.fail('对方离开了，这次同步没做完')
            return
          }
          if (m.type === 'file' && this.fileReceiver) this.fileReceiver(m.data as PeerFile)
          else this.inbox.push(m)
        }
      } catch (e: any) {
        if (this.abort.signal.aborted || this.stopped) return
        if (e?.status === 404) {
          this.fail('连接已失效，重新发起一次')
          return
        }
        // 网络抖动：歇一下再挂上去，别把一次同步判死
        await new Promise((r) => setTimeout(r, 600))
      }
    }
  }

  private fail(message: string) {
    if (this.stopped) return
    this.stop()
    this.onProgress({ phase: 'error', message, mayHaveChanged: this.mayHaveChanged })
  }

  /** 等一条符合条件的消息；超时返回 null */
  private async waitFor(pred: (m: Msg) => boolean, timeout: number): Promise<Msg | null> {
    const deadline = Date.now() + timeout
    while (!this.stopped) {
      const idx = this.inbox.findIndex(pred)
      if (idx >= 0) return this.inbox.splice(idx, 1)[0]
      if (Date.now() > deadline) return null
      await new Promise((r) => setTimeout(r, 150))
    }
    return null
  }

  async sendFile(file: File) {
    if (file.size > MAX_PEER_FILE_BYTES) throw new Error('单个文件最大 8 MiB')
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(new Error('无法读取这个文件'))
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
      reader.readAsDataURL(file)
    })
    await this.say('file', { name: file.name, bytes: file.size, base64 })
  }

  async run(host: boolean, expiresAt: number, receiveFile?: (file: PeerFile) => void): Promise<void> {
    this.fileReceiver = receiveFile
    void this.pump()
    try {
      if (host) {
        this.emit({ phase: 'waiting', message: '等另一台设备加入…' })
        const joined = await this.waitFor((m) => m.type === 'peer-joined', expiresAt - Date.now())
        if (!joined) return this.fail('配对码已过期，请重新发起')
        const name = String(joined.data?.name || '另一台设备')
        this.emit({ phase: 'connecting', message: `${name} 已加入，开始同步…` })
        /*
         * 自动放行。
         *
         * 以前这一步要人点一次「确认同步」。但发起方本来就是主动点了「发起」、
         * 正等着对面进来的那个人；再让他确认一次，等于把「扫码即同步」硬生生
         * 断成两步。房间的边界没变：只收两台、6 位码、15 分钟作废、猜错限流。
         */
        await this.say('__accept', null)
      } else {
        this.emit({ phase: 'connecting', message: '已连上发起设备，等它放行…' })
      }
      const approved = await this.waitFor((m) => m.type === 'peer-approved', expiresAt - Date.now())
      if (!approved) return this.fail('等不到确认，配对码已过期')
      if (receiveFile) {
        this.emit({ phase: 'files', message: '已连接，两端都可选择并发送文件。' })
      } else await this.exchange()
    } catch (e) {
      this.fail(e instanceof Error ? e.message : '读写番库时出错')
    }
  }

  private async exchange(): Promise<void> {
    const before = await db.works.filter((w) => !w.deletedAt).count()
    let result: MergeResult | null = null
    let verified = false
    let round = 0

    for (round = 1; round <= ROUNDS; round += 1) {
      result = await this.exchangeRound(round, result)
      if (this.stopped) return
      const ok = await this.verifyRound(round, result)
      if (this.stopped) return
      if (ok) {
        verified = true
        break
      }
      // 指纹不一致：合并结果理论上该收敛，再来一轮把边缘差异并掉
    }

    if (this.stopped) return
    const counts = result ?? { addedWorks: 0, updatedWorks: 0, addedSeasons: 0, updatedSeasons: 0, addedLogs: 0, conflicts: 0 }
    const total = counts.addedWorks + counts.updatedWorks + counts.addedSeasons + counts.updatedSeasons + counts.addedLogs +
      (counts.addedMediaShelf ?? 0) + (counts.updatedMediaShelf ?? 0)
    // 告知服务端本端已完成，仍保留对方尚未读取的回执。
    const after = await db.works.filter((w) => !w.deletedAt).count().catch(() => before)
    if (this.stopped) return
    this.stop('__done')
    const summary = verified
      ? total
        ? `番库新增 ${counts.addedWorks} 部 / ${counts.addedSeasons} 季 / ${counts.addedLogs} 条记录，影视书架新增 ${counts.addedMediaShelf ?? 0} 条、更新 ${counts.updatedMediaShelf ?? 0} 条`
        : '已核对，两端的番库一致。'
      : '已合并，但仍有差异，未标记为同步成功。'
    const duplicates = counts.identityConflicts
    const warning = duplicates?.length
      ? ` 有 ${duplicates.length} 个来源条目关联了多个季度（${duplicates.slice(0, 3).map(d => `${d.title} · ${d.key}`).join('、')}）。记录均已保留，统计可能重复，请人工核对。`
      : ''
    this.onProgress({
      phase: 'done',
      message: summary + warning,
      result: counts,
      verified,
      round: Math.min(round, ROUNDS),
      before,
      after,
    })
  }

  private async exchangeRound(round: number, carry: MergeResult | null): Promise<MergeResult | null> {
    this.emit({ phase: 'exchanging', message: round > 1 ? '再交换一次，把边缘差异并掉…' : '交换两边的番库…', round })
    const snap: Snapshot = await buildSnapshot()
    if (this.stopped) return carry
    const size = new TextEncoder().encode(JSON.stringify(snap)).byteLength
    if (size > MAX_PAYLOAD) {
      this.fail(`番库太大（${(size / 1048576).toFixed(1)} MB），这次请改用备份文件`)
      return carry
    }
    this.mayHaveChanged = true
    await this.say('snap', { round, snapshot: snap })
    if (this.stopped) return carry

    const msg = await this.waitFor((m) => m.type === 'snap' && m.data?.round === round, WAIT_SNAPSHOT)
    if (!msg) {
      if (!this.stopped) this.fail('对方迟迟没有把数据送过来，检查两台设备是否还连着')
      return carry
    }

    this.emit({ phase: 'merging', message: '逐条比对，把缺的补进来…', round })
    const result = await mergeSnapshot(msg.data.snapshot)
    const merged: MergeResult = carry
      ? {
          addedWorks: carry.addedWorks + result.addedWorks,
          updatedWorks: carry.updatedWorks + result.updatedWorks,
          addedSeasons: carry.addedSeasons + result.addedSeasons,
          updatedSeasons: carry.updatedSeasons + result.updatedSeasons,
          addedLogs: carry.addedLogs + result.addedLogs,
          addedMediaShelf: (carry.addedMediaShelf ?? 0) + (result.addedMediaShelf ?? 0),
          updatedMediaShelf: (carry.updatedMediaShelf ?? 0) + (result.updatedMediaShelf ?? 0),
          conflicts: (carry.conflicts ?? 0) + (result.conflicts ?? 0),
          // 来源冲突是本轮合并后的完整清单，不跨轮累加。
          identityConflicts: result.identityConflicts,
        }
      : result
    this.emit({ phase: 'merging', message: '合并完了，核对两端是否一致…', result: merged, round })
    return merged
  }

  private async verifyRound(round: number, result: MergeResult | null): Promise<boolean> {
    this.emit({ phase: 'verifying', message: '核对两端是否一致…', round, result })
    const sig = peerFingerprint(await buildSnapshot())
    if (this.stopped) return false
    await this.say('sig', { round, sig })
    if (this.stopped) return false
    const msg = await this.waitFor((m) => m.type === 'sig' && m.data?.round === round, WAIT_SIGNATURE)
    if (!msg) {
      if (!this.stopped) this.fail('对方没有回执，这次同步可能只完成了一半')
      return false
    }
    return msg.data.sig === sig
  }

  stop(notice: '__leave' | '__done' = '__leave') {
    if (this.stopped) return
    this.stopped = true
    this.abort.abort()
    this.inbox = []
    void post('/api/peer/say', { token: this.token, type: notice, data: null }, undefined, this.origin).catch(() => {})
  }
}

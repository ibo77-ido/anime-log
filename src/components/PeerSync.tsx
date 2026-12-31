import { useEffect, useRef, useState } from 'react'
import {
  createRoom,
  joinRoom,
  PeerSession,
  readPeerCode,
  readPeerOrigin,
  readPeerHistory,
  recordPeerAttempt,
  peerHistoryLabel,
  hostedPwa,
  roomInvites,
  type PeerInvite,
  type PeerMode,
  type PeerFile,
  type PeerPhase,
  type PeerProgress,
  type PeerRoom,
} from '@/lib/peer'

/**
 * 「设备同步」区块。
 *
 * 两台设备各自离线记账，见面时一方发起、另一方加进来，然后互相补齐。
 * 发起方不是主库：它的库和对方的库地位相同，合并规则里没有任何「以谁为准」。
 *
 * 两条入口都做成「不用再点一下」：
 *   · 扫码进来 —— hash 里带着配对码，挂载即开始，同步、合并、核对一气跑完
 *   · 手输配对码 —— 满 6 位就自动连，不必再去点「加入」
 */
const PHASE_LABEL: Record<PeerPhase, string> = {
  creating: '正在发起…',
  waiting: '等待加入',
  joining: '正在加入…',
  connecting: '连接中',
  files: '文件互传',
  exchanging: '交换数据',
  merging: '合并',
  verifying: '核对',
  done: '已完成',
  error: '没成功',
}

export default function PeerSync({ onToast, requested }: { onToast: (message: string) => void; requested?: 'create' | 'join' }) {
  const [room, setRoom] = useState<PeerRoom | null>(null)
  const [files, setFiles] = useState<PeerFile[]>([])
  const [fileStatus, setFileStatus] = useState('')
  const [sending, setSending] = useState(false)
  const [inviteOrigin, setInviteOrigin] = useState<string>()
  const [joinCode, setJoinCode] = useState('')
  const [wantJoin, setWantJoin] = useState(requested === 'join')
  useEffect(() => { if (requested) setWantJoin(requested === 'join') }, [requested])
  const [progress, setProgress] = useState<PeerProgress | null>(null)
  const [history, setHistory] = useState(readPeerHistory)
  const [left, setLeft] = useState(0)
  const [invites, setInvites] = useState<PeerInvite[]>([])
  const [network, setNetwork] = useState<PeerInvite['kind'] | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const session = useRef<PeerSession | null>(null)
  const request = useRef<object | null>(null)
  const lastAttempt = useRef('')
  const phase = progress?.phase
  const waitingRoom = !!room && phase === 'waiting'

  const reset = (retryCode = false) => {
    request.current = null
    session.current?.stop()
    session.current = null
    setFiles([])
    setFileStatus('')
    setRoom(null)
    setInvites([])
    setNetwork(null)
    setProgress(null)
    if (!retryCode) { setJoinCode(''); setInviteOrigin(undefined) }
    setWantJoin(retryCode)
  }

  const start = async (host: boolean, codeOverride?: string, mode: PeerMode = 'library') => {
    if (session.current || request.current) return
    const code = (codeOverride ?? joinCode).replace(/\D/g, '')
    if (!host && code.length !== 6) { onToast('配对码是 6 位数字'); return }
    const pending = {}
    const attemptedAt = Date.now()
    request.current = pending
    setProgress(host ? { phase: 'creating', message: '正在创建配对码…' } : { phase: 'joining', message: '正在连接…' })
    try {
      const r = await (host ? createRoom(mode) : joinRoom(code, inviteOrigin))
      const filesMode = ('mode' in r ? r.mode : mode) === 'files'
      const s = new PeerSession(r.token, update => {
        if (!filesMode && (update.phase === 'done' || update.phase === 'error')) {
          setHistory(recordPeerAttempt(attemptedAt, update.phase === 'error' ? 'failed' : update.verified ? 'verified' : 'different'))
        }
        setProgress(update)
      }, host ? undefined : inviteOrigin)
      if (request.current !== pending) { s.stop(); return }
      if ('code' in r) {
        setRoom(r)
        setInvites(r.invites ?? [])
      }
      session.current = s
      void s.run(host, r.expiresAt, filesMode ? file => setFiles(current => [...current, file]) : undefined)
    } catch (e: any) {
      if (request.current === pending) {
        if (mode === 'library') setHistory(recordPeerAttempt(attemptedAt, 'failed'))
        setProgress({ phase: 'error', message: String(e?.message || e) })
      }
    } finally {
      if (request.current === pending) request.current = null
    }
  }
  const takeInvite = useRef<(code: string, origin?: string) => void>(() => {})
  takeInvite.current = (code, origin) => {
    if (request.current || (session.current && phase !== 'done' && phase !== 'error')) {
      onToast('当前同步还在进行，请完成或取消后再扫码。')
      return
    }
    reset()
    setJoinCode(code)
    lastAttempt.current = code
    if (hostedPwa) {
      setInviteOrigin(origin)
      setWantJoin(true)
    } else void start(false, code)
    panel.current?.scrollIntoView({ block: 'center' })
  }

  /**
   * 扫二维码进来的：地址里带 #peer=123456。
   * 直接开始，不摆输入框、不等人点「加入」——扫码的意义就是不用再操作一次。
   * 同时听 hashchange：在已经打开的页面里再扫一次，只变 hash 不会重载。
   */
  useEffect(() => {
    const take = () => {
      const code = readPeerCode(window.location.hash)
      const origin = readPeerOrigin(window.location.hash)
      if (!code || (hostedPwa && !origin)) return
      // 只认一次：把地址栏擦干净，刷新不该再自动连一遍
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      takeInvite.current(code, origin)
    }
    // 开发模式的 StrictMode 会立即卸载一次，不能抢先消耗二维码。
    const initial = window.setTimeout(take, 0)
    window.addEventListener('hashchange', take)
    return () => { window.clearTimeout(initial); window.removeEventListener('hashchange', take) }
  }, [])

  /** 手输配对码：满 6 位自动连，不用再点按钮 */
  useEffect(() => {
    if (hostedPwa) return
    if (joinCode.length !== 6) { lastAttempt.current = ''; return }
    if (progress || session.current || request.current) return
    if (lastAttempt.current === joinCode) return
    lastAttempt.current = joinCode
    void start(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinCode])

  /** 关掉设置、切到别的 tab 时必须断：否则后台还在长轮询，房间也一直占着 */
  useEffect(() => () => {
    request.current = null
    session.current?.stop()
    session.current = null
  }, [])

  // 配对码的有效期倒计时
  useEffect(() => {
    if (!room) return
    const tick = () => setLeft(Math.max(0, Math.ceil((room.expiresAt - Date.now()) / 60_000)))
    tick()
    const t = window.setInterval(tick, 5000)
    return () => window.clearInterval(t)
  }, [room])

  useEffect(() => {
    if (!waitingRoom || !room || !room.invites) return
    const controller = new AbortController()
    const refresh = () => roomInvites(room.token, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]))
      .then((current) => { if (!controller.signal.aborted) setInvites(current) })
      .catch(() => {})
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => { window.clearInterval(timer); controller.abort() }
  }, [room, waitingRoom])

  const running = !!phase && phase !== 'done' && phase !== 'error'
  const publicInvite = invites.find((i) => i.kind === 'public') ?? null
  const qr = invites.find(i => i.kind === network) ?? publicInvite ?? invites[0]
    ?? (room?.invites === undefined ? { image: room?.image, url: room?.joinUrl, kind: 'lan', temporary: false } : null)
  const busyRun = running && !waitingRoom
  const canCancel = phase === 'creating' || phase === 'joining' || phase === 'connecting'

  return (
    <div className="peer-sync" ref={panel}>
      <p className="data-sub">{peerHistoryLabel(history)}</p>
      {!progress && (
        hostedPwa && !inviteOrigin ? (
          <p className="data-sub">在 Windows 番账发起同步，用手机扫电脑上的公网二维码。页面会先显示电脑地址，请核对后加入。</p>
        ) : wantJoin ? (
          <div className="peer-join">
            <input
              className="data-input peer-code-input"
              inputMode="numeric"
              autoComplete="off"
              placeholder="输入另一台显示的 6 位配对码"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              aria-label="六位配对码"
              data-workflow-control="pair_join"
            />
            <button className="data-btn primary" disabled={joinCode.length !== 6} onClick={() => void start(false)}>
              加入
            </button>
            <button className="data-btn" onClick={() => { setWantJoin(false); setJoinCode('') }}>取消</button>
            <p className="data-sub peer-join-hint">{inviteOrigin ? `确认这是你自己的电脑后再加入：${new URL(inviteOrigin).hostname}。加入后会进入对方发起的模式。` : '输满 6 位就开始连接，不用再点「加入」。'}</p>
          </div>
        ) : (
          <>
            <div className="data-row">
              <span className="data-label">
                两台设备互相补齐
                <i className="data-sub">
                  各记各的，连接后双向合并。会合服务临时转发番库，不写入服务器文件；两台设备都不是主库。
                </i>
              </span>
              <span className="data-actions">
                <button className="data-btn primary" data-workflow-control="pair_create" onClick={() => void start(true)}>发起</button>
                <button className="data-btn" onClick={() => void start(true, undefined, 'files')}>传文件</button>
                <button className="data-btn" onClick={() => setWantJoin(true)}>加入</button>
              </span>
            </div>
            <p className="data-sub peer-offline-hint">
              手机要离线重开，请先用固定的 HTTPS 地址在线打开一次。普通局域网 HTTP 地址不能离线重开。
              公网入口只用于设备配对，不提供在线检索或旧口令备份。
            </p>
          </>
        )
      )}

      {waitingRoom && room && (
        <div className="peer-room">
          <div className="peer-code" aria-label={`配对码 ${room.code}`}>
            {room.code.split('').map((d, i) => <span key={i}>{d}</span>)}
          </div>
          {invites.length > 1 && (
            <div className="data-actions" aria-label="扫码网络">
              {invites.map((i) => <button key={i.kind} className={`data-btn${qr?.kind === i.kind ? ' primary' : ''}`}
                aria-pressed={qr?.kind === i.kind} onClick={() => setNetwork(i.kind)}>{i.kind === 'public' ? '公网' : '局域网'}</button>)}
            </div>
          )}
          {qr?.image
            ? <img className="peer-qr" src={qr.image} alt={qr.kind === 'public' ? '公网配对二维码' : '局域网配对二维码'} />
            : null}
          {qr?.url && <span className="data-sub" style={{ overflowWrap: 'anywhere' }}>{new URL('origin' in qr && typeof qr.origin === 'string' ? qr.origin : qr.url).host}</span>}
          {!publicInvite && <p className="data-sub" role="status">公网入口尚未就绪。同一 Wi-Fi 可先扫局域网码；公网地址就绪后会自动显示切换按钮。</p>}
          {qr?.temporary && <p className="data-sub">电脑的公网地址重开可能变化，请扫电脑上的最新公网二维码。</p>}
          <p className="data-sub">
            {qr?.image
              ? '请用自己的另一台设备扫码。公网 PWA 会再次提示确认，局域网网页扫码后直接开始。'
              : '还没有可连接的二维码。请确认电脑应用仍在运行，使用同一 Wi-Fi 或等待公网入口就绪。'}
          </p>
          <p className="data-sub peer-expire">配对码还有约 {left} 分钟有效 · 对方加入后自动开始，不需要再确认</p>
          <button className="data-btn" onClick={() => reset()}>取消</button>
        </div>
      )}

      {phase === 'files' && (
        <div className="peer-room">
          <b>文件互传</b>
          <p className="data-sub">两端都可以发送。单个文件最大 8 MiB，同一次配对最多传 8 个文件。请先下载收到的文件，再结束连接。</p>
          <label className="data-sub">选择要发送的文件
            <input type="file" disabled={sending} onChange={async event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              const active = session.current
              if (!file || !active) return
              setSending(true)
              setFileStatus(`正在发送 ${file.name}…`)
              try {
                await active.sendFile(file)
                if (session.current === active) setFileStatus(`已发送 ${file.name}`)
              } catch (error) {
                if (session.current === active) setFileStatus(error instanceof Error ? error.message : '发送失败')
              } finally { setSending(false) }
            }} />
          </label>
          {fileStatus && <p className="data-sub" role="status">{fileStatus}</p>}
          {files.map((file, i) => <button className="data-btn" key={i} onClick={() => {
            const bytes = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0))
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
            const link = document.createElement('a')
            link.href = url
            link.download = file.name
            link.click()
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
          }}>下载 {file.name}（{file.bytes} 字节）</button>)}
          <button className="data-btn" onClick={() => reset()}>结束连接</button>
        </div>
      )}

      {busyRun && phase !== 'files' && (
        <div className="peer-run" role="status">
          <span className="peer-phase">{PHASE_LABEL[phase]}</span>
          <span className="peer-note">{progress?.message}</span>
          {canCancel && (
            <span className="data-actions">
              <button className="data-btn" onClick={() => reset()}>取消</button>
            </span>
          )}
        </div>
      )}

      {phase === 'done' && (
        <div className={progress?.verified ? 'peer-done' : 'peer-done peer-warn'} role="status">
          <b>{progress?.verified ? '两端已经一致' : '合并完成，有差异被保留'}</b>
          <span>{progress?.message}</span>
          {typeof progress?.before === 'number' && typeof progress?.after === 'number' && (
            <i className="data-sub">本设备在库作品：{progress.before} 部 → {progress.after} 部</i>
          )}
          {!!progress?.result?.conflicts && (
            <i className="data-sub">
              检测到一边删除、另一边随后编辑的记录，建议检查两边的记录再决定保留哪一份。
            </i>
          )}
          {progress?.verified && <i className="data-sub">本地回收站保留的副本不算作差异。</i>}
          {!progress?.verified && (
            <i className="data-sub">
              请检查两边的记录或重新同步；未确认一致前，请保留两份本地库。
            </i>
          )}
          <button className="data-btn" onClick={() => reset()}>完成</button>
        </div>
      )}

      {phase === 'error' && (
        <div className="peer-done peer-warn" role="alert">
          <b>这次没同步成</b>
          <span>{progress?.message}</span>
          <i className="data-sub">{progress?.mayHaveChanged
            ? '至少一台设备可能已写入部分结果，重新同步会继续比对。'
            : '本次尚未发送这台设备的番库，可以重新配对。'}</i>
          <button className="data-btn" onClick={() => reset(!!joinCode)}>{joinCode ? '返回配对' : '知道了'}</button>
        </div>
      )}
    </div>
  )
}

import { afterEach, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { buildSnapshot, mergeSnapshot, type Snapshot } from '@/lib/backup'
import { PeerSession, peerFingerprint, peerHistoryLabel, readPeerHistory, recordPeerAttempt, type PeerProgress } from '@/lib/peer'
import type { Season, Work } from '@/types'

vi.mock('@/lib/backup', () => ({ buildSnapshot: vi.fn(), mergeSnapshot: vi.fn() }))

const snap: Snapshot = { app: 'anime-log', version: 1, exportedAt: 0, works: [], seasons: [], logs: [] }

it('没有成功时间时不借用打开时间，失败与未核对一致也不更新最近成功', () => {
  let stored: string | null = null
  vi.stubGlobal('localStorage', { getItem: () => stored, setItem: (_: string, value: string) => { stored = value } })
  expect(readPeerHistory()).toBeNull()
  expect(peerHistoryLabel(null)).toContain('最近成功 暂无记录')
  recordPeerAttempt(10, 'failed')
  expect(readPeerHistory()).toEqual({ attemptedAt: 10, succeededAt: null, outcome: 'failed' })
  vi.useFakeTimers().setSystemTime(30)
  recordPeerAttempt(20, 'verified')
  expect(readPeerHistory()).toEqual({ attemptedAt: 20, succeededAt: 30, outcome: 'verified' })
  recordPeerAttempt(40, 'different')
  expect(readPeerHistory()).toEqual({ attemptedAt: 40, succeededAt: 30, outcome: 'different' })
  recordPeerAttempt(50, 'failed')
  expect(JSON.parse(stored!)).toEqual({ attemptedAt: 50, succeededAt: 30, outcome: 'failed' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('相同内容不受快照时间或字段顺序影响，内容有改动则产生不同指纹', () => {
  const a = { ...snap, graves: [{ id: 'w1', at: 123, kind: 'work' as const }] }
  const b = { ...snap, exportedAt: 987, graves: [{ kind: 'work' as const, at: 123, id: 'w1' }] }
  expect(peerFingerprint(a)).toBe(peerFingerprint(b))
  expect(peerFingerprint(a)).not.toBe(peerFingerprint({ ...b, graves: [{ id: 'w1', at: 456 }] }))
  const media = { id: 'media_test01', kind: 'novel' as const, title: '测试', year: '', author: '', edition: '', region: '', sourceRef: '',
    position: { unit: '章' as const, number: 2, volume: '', chapter: '', page: 0, part: '', done: false }, progressAt: 12, updatedAt: 12,
    deletedAt: 0, restoredAt: 0, links: [], linksAt: 0 }
  expect(peerFingerprint({ ...snap, mediaShelf: [media] })).not.toBe(peerFingerprint(snap))
})

it('已彻底删除的作品可保留本地回收站副本，但另一端保留的活跃编辑依然是差异', () => {
  const empty = { ...snap, graves: [{ id: 'w1', at: 123 }] }
  const withTrash: Snapshot = {
    ...empty,
    works: [{ id: 'w1', deletedAt: 123 } as Work],
    seasons: [{ id: 's1', workId: 'w1' } as Season],
    logs: [{ id: 'l1', seasonId: 's1', fromEp: 0, toEp: 1, at: 40, source: 'tap' }],
  }
  expect(peerFingerprint(empty)).toBe(peerFingerprint(withTrash))
  expect(peerFingerprint(empty)).not.toBe(peerFingerprint({ ...withTrash, works: [{ ...withTrash.works[0], deletedAt: null }] }))
})

it.each(['读库失败', '合并失败', '回执发送失败', '两端都到达完成'])('%s时，正确报告本端结果并清理会话', async (mode) => {
  vi.useFakeTimers()
  vi.mocked(buildSnapshot).mockImplementation(async () => {
    if (mode === '读库失败') throw new Error(mode)
    return snap
  })
  vi.mocked(mergeSnapshot).mockImplementation(async () => {
    if (mode === '合并失败') throw new Error(mode)
    return { addedWorks: 0, updatedWorks: 0, addedSeasons: 0, updatedSeasons: 0, addedLogs: 0 }
  })
  const sent: string[] = []
  let delivered = false
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (path.startsWith('/api/peer/recv')) {
      if (delivered) return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', reject, { once: true }))
      delivered = true
      return Response.json({ ok: true, messages: [
        { seq: 1, type: 'peer-approved' },
        { seq: 2, type: 'snap', data: { round: 1, snapshot: snap } },
        { seq: 3, type: 'sig', data: { round: 1, sig: peerFingerprint(snap) } },
      ] })
    }
    const { type } = JSON.parse(String(init.body))
    sent.push(type)
    if (mode === '回执发送失败' && type === 'sig') throw new Error(mode)
    return Response.json({ ok: true })
  }))

  const phases: PeerProgress[] = []
  const session = new PeerSession('test-token', (p) => phases.push(p))
  const running = session.run(false, Date.now() + 10_000)
  await vi.advanceTimersByTimeAsync(1000)
  await running
  session.stop() // UI 点完成或关闭时也会再次调用 stop。

  if (mode === '两端都到达完成') {
    expect(phases.at(-1)).toMatchObject({ phase: 'done', verified: true })
    expect(sent).toEqual(['snap', 'sig', '__done'])
  } else {
    /*
     * 网络层失败会被 post() 包成一句人话（「连不上同步服务…」），
     * 库里读写失败则原样透出。两种都要能报出来，但文案不是同一份。
     */
    const expectedMessage = mode === '回执发送失败'
      ? '连不上同步服务，请确认电脑上的番账还在运行，并检查局域网或公网地址。'
      : mode
    expect(phases.at(-1)).toMatchObject({ phase: 'error', message: expectedMessage, mayHaveChanged: mode !== '读库失败' })
    expect(sent.at(-1)).toBe('__leave')
  }
})

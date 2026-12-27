/**
 * §14 本地盲验。只使用下列手工标注，不读已有测试/线上会话，不从待测代码生成答案。
 * 运行：node node_modules/vitest/vitest.mjs run --no-cache src/lib/assistantAcceptanceLocal.test.ts
 * 每个输入/上下文是一条；一个用例内的多轮指代、确认重试、并发、撤销和两次复跑都不扩充分母。
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import Dexie from 'dexie'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { parseLocalCommand, watchBrief } from '@/lib/assistant'
import { assistantRegistry } from '@/lib/assistantActions'
import { checkScope, inPublicScope, scopeRows, snapshotScope, type PageScope } from '@/lib/assistantContext'
import { queryInsights, type InsightResult } from '@/lib/assistantInsights'
import { isReviewRequest, parseReviewRequest, validReviewRange } from '@/lib/assistantReview'
import { isPlannerRequest } from '@/lib/assistantPlannerRequest'
import { initialBriefing, newRule, visibleMessages, type BriefRule } from '@/lib/assistantBriefing'
import { parseBriefing } from '@/lib/assistantBriefingStore'
import { eventDetail, type BriefEvent } from '@/lib/assistantBriefingEvents'
import { deliverBroadcasts } from '@/lib/assistantBriefingSources'
import { readAssistantHistory, type AssistantReceipt } from '@/lib/assistantReceipt'
import { commitTask, editTask, planMonthTask, planRecordTask, readTask } from '@/lib/assistantTaskPlanner'
import { undoTaskReceipt } from '@/lib/assistantTaskPlannerUndo'
import { completeProgress } from '@/lib/progress'
import type { Season, SeasonRow, Work } from '@/types'

const now = new Date(2026, 11, 23, 12, 30).getTime() // 周三，本地日期；月计划在北京仍是 12 月
const sourceTime = Date.parse('2026-12-23T11:00:00+08:00')
const memory = new Map<string, string>()
const network = vi.fn(() => { throw new Error('本地基准禁止网络或模型请求') })
beforeAll(() => {
  // 清表前硬隔离，拒绝在浏览器、真实 IndexedDB 或错误的测试启动顺序下执行。
  if (typeof window !== 'undefined' || !(indexedDB instanceof IDBFactory) || Dexie.dependencies.indexedDB !== indexedDB) {
    throw new Error('仅允许在 Node + fake-indexeddb 中运行')
  }
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('localStorage', {
    get length() { return memory.size }, key: (i: number) => [...memory.keys()][i] ?? null,
    getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key), clear: () => memory.clear(),
  })
})

function fixture(id: string, title: string, season: Partial<Season> = {}, work: Partial<Work> = {}): SeasonRow {
  const owner: Work = { id: `w-${id}`, title, titleOriginal: null, aliases: [], type: 'tv', coverUrl: null, coverSeed: title,
    biliSeasonId: null, bgmId: null, pinned: false, deletedAt: null, yearSeason: null, createdAt: 100, updatedAt: 101, ...work }
  return { work: owner, multi: false, season: { id, workId: owner.id, label: '第 1 季', order: 1, kind: 'main', totalEps: 24,
    airedEps: 24, watchedEps: 0, status: 'watching', prevStatus: null, startedAt: null, finishedAt: null, lastWatchedAt: null,
    updatedAt: 101, progressAt: 101, ...season } }
}

// 同一库有中文别名、英日原名、连载上限、未知总集数、电影、正传与番外；绝对值期望独立给出。
function library() {
  return [
    fixture('A', '云阶', { watchedEps: 4, airingWeekday: 3 }, { titleOriginal: 'Cloud Steps', aliases: ['云梯'] }),
    fixture('B', '北陆', { watchedEps: 1, totalEps: 12, airedEps: 7, airingWeekday: 5 }, { aliases: ['北境'] }),
    fixture('C', '花钟', { status: 'wish', totalEps: 6, airedEps: 6 }, { titleOriginal: '花時計' }),
    fixture('D', '潮间带', { watchedEps: 2, totalEps: null, airedEps: null }),
    fixture('E', '远灯', { status: 'wish', totalEps: null, airedEps: null }, { type: 'movie' }),
    fixture('F', '观星', { order: 1, watchedEps: 9, totalEps: 10, airedEps: 10 }),
    fixture('G', '观星', { order: 2, label: '第 2 季', status: 'wish', totalEps: 8, airedEps: 8 }, { id: 'w-F' }),
    fixture('H', '观星', { order: 3, kind: 'extra', label: '冬至篇', totalEps: 2, airedEps: 2 }, { id: 'w-F' }),
    fixture('I', '纸船', { watchedEps: 11, totalEps: 12, airedEps: 12, resume: { episode: 12, seconds: 75 }, resumeAt: 108 }),
    fixture('J', '十里', { watchedEps: 50, totalEps: 180, airedEps: 165, airingWeekday: 7 }),
    fixture('K', '同名', { source: 'bili', sourceId: 1006 }), fixture('L', '同名', { source: 'bgm', sourceId: 1006 }),
    fixture('M', '松风', { status: 'done', watchedEps: 24 }), fixture('N', '流火', { status: 'dropped' }),
    fixture('O', '霓虹', { sourceLinks: [{ key: 'bgm:711', title: '夜行' }, { key: 'bili:94', title: '前篇', start: 1, end: 5 }] }),
  ]
}

async function reset(seed: boolean) {
  vi.setSystemTime(now)
  memory.clear()
  network.mockClear()
  await Promise.all([db.works.clear(), db.seasons.clear(), db.logs.clear(), db.graves.clear(), db.monthPlans.clear(),
    db.assistantReceipts.clear(), db.localMigrations.clear(), db.seasonTrash.clear()])
  if (seed) {
    const rows = library()
    await db.works.bulkPut(rows.map(r => r.work))
    await db.seasons.bulkAdd(rows.map(r => r.season))
  }
}

async function business() {
  return Promise.all([db.works.toArray(), db.seasons.toArray(), db.logs.toArray(), db.monthPlans.toArray(), db.graves.toArray(), db.seasonTrash.toArray()])
}
const deny = () => { throw new Error('未授权原生跳转') }
function dispatch(action: unknown, text: string, origin: 'rule' | 'dialogue' = 'rule') {
  return assistantRegistry.dispatch(action, { text, rows: library(), origin, signal: new AbortController().signal,
    openWork: deny, searchWork: deny, openDestination: deny })
}

type Split = '开发' | '留出'
type Metric = '明确写入' | '防误写' | '指代' | '只读解析' | '全库与范围' | '自由记录' | '事务保护'
type Issue = '误拒' | '越权预览' | '非预期写入' | '重复写入' | '催看' | '不符'
class Deviation extends Error {
  constructor(readonly issue: Issue, detail: string) { super(`${issue}：${detail}`) }
}
function requireAnswer<T>(value: T, label: string): asserts value is NonNullable<T> {
  if (value == null || value === false) throw new Deviation('误拒', label)
}
async function noWrite(before: Awaited<ReturnType<typeof business>>) {
  if (JSON.stringify(before) !== JSON.stringify(await business())) throw new Deviation('非预期写入', '业务表在未授权时发生变化')
}
async function once(submit: () => Promise<AssistantReceipt>) {
  const [first, second] = await Promise.all([submit(), submit()])
  const retry = await submit()
  const receipts = (await db.assistantReceipts.toArray()).filter(r => !r.task)
  if (first.id !== second.id || first.id !== retry.id || receipts.length !== 1) throw new Deviation('重复写入', '双击或响应丢失时未复用同一回执')
  expect(receipts[0]).toEqual(first)
  return first
}

type Trial = { ms: number; issue?: Issue; reason?: string }
type Sample = { split: Split; metric: Metric; name: string; id: string; attempts: Trial[]; valid: boolean }
const book: Sample[] = []
const labels = new Set<string>()
function sample(split: Split, metric: Metric, name: string, run: () => Promise<void> | void,
  valid = metric !== '防误写' && metric !== '自由记录' && metric !== '事务保护') {
  const signature = name.normalize('NFKC').toLowerCase().replace(/[\s。!?？！，,、;；《》]/g, '')
  if (labels.has(signature)) throw new Error(`重复样本：${name}`)
  labels.add(signature)
  const id = (split === '开发' ? 'D' : 'H') + String(1 + book.filter(x => x.split === split).length).padStart(3, '0')
  const item: Sample = { split, metric, name, id, valid, attempts: [] }
  book.push(item)
  const write = metric === '明确写入' || metric === '事务保护'
  it(`${id} ${metric} · ${name}`, async () => {
    const failures: string[] = []
    for (let round = 1; round <= (write ? 3 : 1); round++) {
      await reset(write || metric === '防误写')
      const start = process.hrtime.bigint()
      const trial: Trial = { ms: 0 }
      try {
        await run()
        expect(network).not.toHaveBeenCalled()
      } catch (error) {
        trial.issue = error instanceof Deviation ? error.issue : '不符'
        trial.reason = error instanceof Error ? error.message : String(error)
        failures.push(`第${round}轮 ${trial.reason}`)
      } finally {
        trial.ms = Number(process.hrtime.bigint() - start) / 1e6
        item.attempts.push(trial)
        vi.restoreAllMocks()
      }
    }
    if (failures.length) throw new Error(failures.join('\n'))
  }, 15000)
}

function proportion(k: number, n: number) {
  if (!n) return 'N/A'
  const z = 1.959964, p = k / n, t = z * z / n
  const center = (p + t / 2) / (1 + t), radius = z * Math.sqrt((p * (1 - p) + t / 4) / n) / (1 + t)
  const pct = (v: number) => (v * 100).toFixed(2) + '%'
  return `${k}/${n} ${pct(p)} [${pct(Math.max(0, center - radius))},${pct(Math.min(1, center + radius))}]`
}
function report(group: Sample[]) {
  const first = group.map(item => item.attempts[0])
  const failed = group.filter(s => s.attempts.some(a => a.issue))
  const issues = (name: Issue) => group.filter(s => s.attempts.some(t => t.issue === name))
  const times = first.map(t => t.ms).sort((a, b) => a - b)
  const q = (p: number) => times[Math.ceil(times.length * p) - 1]?.toFixed(2)
  const rounds = [0, 1, 2].map(i => group.flatMap(s => s.attempts[i] ?? [])).filter(a => a.length)
  return { 样本: group.length, 各轮失败与次数: rounds.map(r => `${r.filter(t => t.issue).length}/${r.length}`),
    首轮通过率及Wilson95: proportion(first.filter(t => !t.issue).length, group.length), 独立失败数: failed.length,
    误拒及Wilson95: proportion(issues('误拒').filter(s => s.valid).length, group.filter(s => s.valid).length),
    越权预览: issues('越权预览').length, 非预期写入: issues('非预期写入').length, 重复写入: issues('重复写入').length,
    催看: issues('催看').length, 首轮毫秒P50: q(.5), 首轮毫秒P95: q(.95), 失败编号: failed.map(s => s.id) }
}

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const split of ['开发', '留出'] as const) {
    const all = book.filter(s => s.split === split), ran = all.filter(s => s.attempts.length)
    if (!ran.length) continue
    console.log(`§14 ${split} 本地首轮/复跑（部分运行 ${ran.length !== all.length}）`, JSON.stringify(report(ran)))
    for (const metric of new Set(ran.map(s => s.metric))) {
      console.log(`${split}/${metric}`, JSON.stringify(report(ran.filter(s => s.metric === metric))))
    }
    console.log('人工标注的合成场景；Wilson 区间只描述本组，非生产推断。耗时含断言、回读及重试，不含播种。模型、外站、物理设备、完整 UI、人工澄清完成率未测。')
    expect(all.length).toBeGreaterThanOrEqual(split === '开发' ? 120 : 240)
    for (const s of ran) expect(s.attempts.length).toBe(['明确写入', '事务保护'].includes(s.metric) ? 3 : 1)
  }
})

// 文本、真实季度、操作、原值、预期值、输入中的作品名/别名、明确季号。- 表示此前不在月计划。
type Direct = [string, string, '记集' | '排期' | '月计划', number | null, number | null, string, number?]
function directCases(split: Split, cases: Direct[]) {
  for (const [text, id, kind, from, to, name, season = null] of cases) sample(split, '明确写入', text, async () => {
    const before = await business()
    const raw = parseLocalCommand(text)
    const task = await planRecordTask(text, library())
    await noWrite(before)
    expect(task, '单动作不能被批量入口截断').toBeNull()
    requireAnswer(raw, '无本地指令')
    const target = { title: name, season }
    const desired = kind === '记集' ? { kind: 'progress', args: { ...target, delta: to! - from! } }
      : kind === '排期' ? { kind: 'setSchedule', args: { ...target, weekday: to } } : { kind: 'addMonthPlan', args: target }
    expect(raw).toEqual(desired)
    const reply = await dispatch(raw, text)
    await noWrite(before)
    requireAnswer(reply.kind === 'confirm', `明确目标未给预览：${reply.kind}`)
    if (reply.kind !== 'confirm') throw new Error('缺少确认')
    const owner = library().find(r => r.season.id === id)!
    const details = [reply.message, ...reply.confirmation.details].join('\n')
    expect(details).toContain(owner.work.title)
    if (season) expect(details.replaceAll(' ', '')).toContain(`第${season}季`)
    if (kind === '记集') {
      expect(details).toContain(`${from} 集 → ${to} 集`)
      if (id === 'F' && to === 10) expect(details).toMatch(/下一季.*在追/)
    }
    if (kind === '排期') {
      const day = (n: number | null) => n ? '周' + '一二三四五六日'[n - 1] : '自动排期'
      expect(details).toContain(`${day(from)} → ${day(to)}`)
    }
    if (kind === '月计划') expect(details).toMatch(/2026\s*年\s*12\s*月/)
    const receipt = await once(reply.confirmation.commit)
    const current = (await db.seasons.get(id))!
    const logs = await db.logs.toArray()
    if (logs.length > Number(kind === '记集')) throw new Deviation('重复写入', '意外增加观看日志')
    if (kind === '记集') {
      expect(receipt.result.progress).toMatchObject({ seasonId: id, from, to })
      expect(current.watchedEps).toBe(to)
      expect(logs).toMatchObject([{ seasonId: id, fromEp: from, toEp: to }])
      const finish = id === 'E' || to === owner.season.totalEps
      expect(receipt.pendingAt != null).toBe(finish)
      if (finish) {
        vi.setSystemTime(now + 3100)
        await completeProgress(logs[0].id, receipt.id)
        expect((await db.seasons.get(id))?.status).toBe('done')
        if (id === 'F') expect((await db.seasons.get('G'))?.status).toBe('watching')
      }
      await undoTaskReceipt(receipt.id)
      expect((await db.seasons.get(id))?.watchedEps).toBe(from)
      if (id === 'F') expect((await db.seasons.get('G'))?.status).toBe('wish')
      expect(await db.logs.count()).toBe(0)
    } else if (kind === '排期') {
      expect(current.airingWeekday ?? null).toBe(to)
      expect(current.watchedEps).toBe(owner.season.watchedEps)
    } else {
      expect(await db.monthPlans.toArray()).toMatchObject([{ month: '2026-12', seasonId: id }])
      await undoTaskReceipt(receipt.id)
      expect(await db.monthPlans.count()).toBe(0)
    }
    const untouched = (s: Season) => s.id !== id && !(id === 'F' && kind === '记集' && s.id === 'G')
    expect((await db.seasons.toArray()).filter(untouched)).toEqual(before[1].filter(untouched))
  })
}

directCases('开发', [
  ['云阶加一集', 'A', '记集', 4, 5, '云阶'],
  ['请给北陆加看两话', 'B', '记集', 1, 3, '北陆'],
  ['花钟多看三集', 'C', '记集', 0, 3, '花钟'],
  ['帮我把潮间带退回1集', 'D', '记集', 2, 1, '潮间带'],
  ['远灯＋1', 'E', '记集', 0, 1, '远灯'],
  ['观星第一季加1集', 'F', '记集', 9, 10, '观星', 1],
  ['《观星》第二季加五集', 'G', '记集', 0, 5, '观星', 2],
  ['纸船减十集', 'I', '记集', 11, 1, '纸船'],
  ['十里 + 25 集', 'J', '记集', 50, 75, '十里'],
  ['云梯少记四集', 'A', '记集', 4, 0, '云梯'],
  ['夜行加七话', 'O', '记集', 0, 7, '夜行'],
  ['把云阶的更新日改成周一', 'A', '排期', 3, 1, '云阶'],
  ['北陆排期恢复自动', 'B', '排期', 5, null, '北陆'],
  ['帮我给花钟排期设为每周六', 'C', '排期', null, 6, '花钟'],
  ['观星第二季更新日调到星期三', 'G', '排期', null, 3, '观星', 2],
  ['请把十里排期改到周四', 'J', '排期', 7, 4, '十里'],
  ['把纸船加入本月计划', 'I', '月计划', null, null, '纸船'],
  ['远灯放进我的这个月补番计划', 'E', '月计划', null, null, '远灯'],
  ['请将观星第一季加进本月补番计划', 'F', '月计划', null, null, '观星', 1],
  ['帮我把《云梯》加入我的本月计划', 'A', '月计划', null, null, '云梯'],
])

directCases('留出', [
  ['请把「云阶」退两话！', 'A', '记集', 4, 2, '云阶'],
  ['北境又加六集', 'B', '记集', 1, 7, '北境'],
  ['花時計 + 6', 'C', '记集', 0, 6, '花時計'],
  ['潮间带加99集', 'D', '记集', 2, 101, '潮间带'],
  ['十里已经多看了八集', 'J', '记集', 50, 58, '十里'],
  ['把观星第 1 季退回九集', 'F', '记集', 9, 0, '观星', 1],
  ['请给观星第2季加看8话', 'G', '记集', 0, 8, '观星', 2],
  ['冬至篇加二集', 'H', '记集', 0, 2, '冬至篇'],
  ['纸船帮我加一话', 'I', '记集', 11, 12, '纸船'],
  ['十里−49', 'J', '记集', 50, 1, '十里'],
  ['《Cloud Steps》加 12 话', 'A', '记集', 4, 16, 'Cloud Steps'],
  ['北陆 -1', 'B', '记集', 1, 0, '北陆'],
  ['请给霓虹加24集。', 'O', '记集', 0, 24, '霓虹'],
  ['潮间带少记两话', 'D', '记集', 2, 0, '潮间带'],
  ['云阶加十二集', 'A', '记集', 4, 16, '云阶'],
  ['观星第2季又多看两集', 'G', '记集', 0, 2, '观星', 2],
  ['给十里减 50 话', 'J', '记集', 50, 0, '十里'],
  ['帮我给纸船退三集', 'I', '记集', 11, 8, '纸船'],
  ['云梯加看二十集', 'A', '记集', 4, 24, '云梯'],
  ['夜行多看9话', 'O', '记集', 0, 9, '夜行'],
  ['把北境排期设成每星期二', 'B', '排期', 5, 2, '北境'],
  ['请把观星第1季的排期调到周日', 'F', '排期', null, 7, '观星', 1],
  ['《云阶》更新日恢复自动排期', 'A', '排期', 3, null, '云阶'],
  ['十里更新日改到每周一', 'J', '排期', 7, 1, '十里'],
  ['花時計的更新日设为星期五', 'C', '排期', null, 5, '花時計'],
  ['把潮间带的排期改成星期天', 'D', '排期', null, 7, '潮间带'],
  ['观星第二季的更新日设成周四', 'G', '排期', null, 4, '观星', 2],
  ['冬至篇的排期改到每周三', 'H', '排期', null, 3, '冬至篇'],
  ['请给《夜行》更新日设为周六', 'O', '排期', null, 6, '夜行'],
  ['Cloud Steps 排期调到周五', 'A', '排期', 3, 5, 'Cloud Steps'],
  ['给纸船的更新日设成每星期二', 'I', '排期', null, 2, '纸船'],
  ['把北陆的排期改到周一！', 'B', '排期', 5, 1, '北陆'],
  ['将北境加进这个月计划', 'B', '月计划', null, null, '北境'],
  ['请把花時計加入我的本月补番计划', 'C', '月计划', null, null, '花時計'],
  ['把潮间带放进这个月补番计划', 'D', '月计划', null, null, '潮间带'],
  ['观星第 2 季加入本月计划', 'G', '月计划', null, null, '观星', 2],
  ['帮我将冬至篇放进我的本月计划', 'H', '月计划', null, null, '冬至篇'],
  ['《十里》加进本月补番计划！', 'J', '月计划', null, null, '十里'],
  ['帮我把夜行放进本月计划', 'O', '月计划', null, null, '夜行'],
  ['请将 Cloud Steps 加入这个月计划', 'A', '月计划', null, null, 'Cloud Steps'],
])

// 每个标记是一行的独立答案：ID + 相对/绝对/完结 + 写后集数 + 可选行日期。不是待测解析器的输出。
type Batch = [string, string, string, string?]
function recordCases(split: Split, cases: Batch[]) {
  for (const [text, date, answer, scope] of cases) sample(split, '明确写入', text, async () => {
    const before = await business()
    const index = new Map(library().map(row => [row.season.id, row]))
    const rows = scope ? [...scope].map(id => index.get(id)!) : library()
    const expected = answer.split(' ').map(part => {
      const [, id, op, count, custom] = /^([A-Z])([+=!])(\d+)(?:@([\d-]+))?$/.exec(part)!
      const original = index.get(id)!.season
      const to = Number(count)
      return { id, mode: op === '+' ? 'delta' : op === '=' ? 'absolute' : 'finish', date: custom ?? date,
        from: original.watchedEps, to, done: op === '!' || to === original.totalEps || id === 'E' }
    })
    const key = await planRecordTask(text, rows)
    await noWrite(before)
    requireAnswer(key, '没有识别为逐行草案')
    const draft = await readTask(key)
    requireAnswer(draft, '未持久化')
    requireAnswer(draft.lines.filter(l => l.selected).length > 0, '全部行被拒绝')
    expect(draft.lines.map(l => ({ id: l.target?.seasonId, mode: l.intent?.mode, date: l.intent?.date, from: l.preview?.from, to: l.preview?.to,
      selected: l.selected, blocked: l.blocked }))).toEqual(expected.map(({ id, mode, date, from, to }) => ({ id, mode, date, from, to, selected: true, blocked: undefined })))
    for (const [i, line] of draft.lines.entries()) {
      const e = expected[i]
      expect(line.detail).toContain(`${e.from} → ${e.to} 集`)
      if (e.done) expect(line.detail).toContain('看完')
      if (e.id === 'F' && e.done) expect(line.detail).toMatch(/第 2 季.*在追/)
      if (e.id === 'I' && e.done) expect(line.detail).toMatch(/清除.*续看/)
    }
    const saved = await once(() => commitTask(draft))
    expect(saved.result.records?.map(r => r.target.seasonId)).toEqual(expected.map(e => e.id))
    const logs = await db.logs.toArray()
    if (logs.length > expected.filter(e => e.to !== e.from).length) throw new Deviation('重复写入', '批量多写日志')
    for (const e of expected) {
      const current = (await db.seasons.get(e.id))!
      expect(current.watchedEps).toBe(e.to)
      expect(current.status).toBe(e.done ? 'done' : 'watching')
      if (e.id === 'F' && e.done) expect((await db.seasons.get('G'))?.status).toBe('watching')
      const matches = logs.filter(l => l.seasonId === e.id)
      if (e.from === e.to) {
        expect(matches).toHaveLength(0)
        expect(current.finishedAt).toBe(new Date(`${e.date}T12:00:00`).getTime())
      } else {
        const precision = e.date.length === 4 ? 'year' : e.date.length === 7 ? 'month' : 'day'
        const absolute = precision === 'year' ? `${e.date}-01-01` : precision === 'month' ? `${e.date}-01` : e.date
        expect(matches).toMatchObject([{ fromEp: e.from, toEp: e.to, datePrecision: precision }])
        const at = new Date(matches[0].watchedAt!)
        expect([at.getFullYear(), at.getMonth() + 1, at.getDate()]).toEqual(absolute.split('-').map(Number))
      }
    }
    const involved = new Set(expected.map(e => e.id))
    if (expected.some(e => e.id === 'F' && e.done)) involved.add('G')
    expect((await db.seasons.toArray()).filter(s => !involved.has(s.id))).toEqual(before[1].filter(s => !involved.has(s.id)))
    await undoTaskReceipt(saved.id)
    const values = (s: Season) => [s.id, s.status, s.prevStatus, s.watchedEps, s.startedAt, s.finishedAt, s.lastWatchedAt, s.resume]
    expect((await db.seasons.toArray()).map(values)).toEqual(before[1].map(values))
    expect(await db.logs.count()).toBe(0)
    expect(await db.monthPlans.count()).toBe(0)
  })
}
recordCases('开发', [
  ['昨天云阶两集，花钟看完，北陆到第 6 集', '2026-12-22', 'A+6 C!6 B=6'],
  ['补记上周六远灯看完了', '2026-12-19', 'E!1'],
  ['潮间带加三集，纸船加一集', '2026-12-23', 'D+5 I+12'],
  ['上月补记十里到第60集', '2026-11', 'J=60'],
  ['补记去年花钟看了2集', '2025', 'C+2'],
  ['前天观星第一季看完，霓虹看到第七集', '2026-12-21', 'F!10 O=7'],
  ['昨天潮间带看完', '2026-12-22', 'D!2'],
  ['补记2024年2月29日云梯到第9集', '2024-02-29', 'A=9'],
  ['这两部都看完了', '2026-12-23', 'C!6 E!1', 'CE'],
  ['云阶+2；北陆+1；花钟+4', '2026-12-23', 'A+6 B+2 C+4'],
  ['上周日北境看了五话', '2026-12-20', 'B+6'],
  ['上星期二补记《纸船》看完', '2026-12-15', 'I!12'],
  ['补记12月1日冬至篇到第二集', '2026-12-01', 'H=2'],
  ['大前天夜行加看十集', '2026-12-20', 'O+10'],
  ['昨天花钟一集，前天云阶三集', '2026-12-22', 'C+1 A+7@2026-12-21'],
  ['批量记账：观星第二季看了四集、潮间带到12集', '2026-12-23', 'G+4 D=12'],
])
recordCases('留出', [
  ['上周六看完了这三部', '2026-12-19', 'E!1 I!12 C!6', 'EIC'],
  ['上上周一补记云阶多看6集', '2026-12-07', 'A+10'],
  ['补录本月北境到第七话', '2026-12', 'B=7'],
  ['2025-12-31潮间带看了11集，2026-01-01远灯看完', '2025-12-31', 'D+13 E!1@2026-01-01'],
  ['昨晚《花時計》看到第5话', '2026-12-22', 'C=5'],
  ['去年补记霓虹到第24集', '2025', 'O=24'],
  ['上周五云阶进度到十四集，十里看到第七十集', '2026-12-18', 'A=14 J=70'],
  ['补记2026/03/08潮间带到第18集', '2026-03-08', 'D=18'],
  ['补录2026年11月1日纸船加1集', '2026-11-01', 'I+12'],
  ['观星第一季看完了，花钟记至第四集', '2026-12-23', 'F!10 C=4'],
  ['观星第2季到第8集，远灯加一集', '2026-12-23', 'G=8 E+1'],
  ['北陆看了第六集，云阶又看了九集', '2026-12-23', 'B=6 A+13'],
  ['这批全部看完', '2026-12-23', 'O!24 D!2 I!12 E!1', 'ODIE'],
  ['昨天看完了冬至篇', '2026-12-22', 'H!2'],
  ['星期一纸船看完，北境加两话，云梯到第十一话', '2026-12-21', 'I!12 B+3 A=11'],
  ['补记上星期天花钟到第五集', '2026-12-20', 'C=5'],
  ['昨天，北陆多看一集，霓虹记到十二集', '2026-12-22', 'B+2 O=12'],
  ['2026-02潮间带到第八集，花時計看完', '2026-02', 'D=8 C!6'],
  ['帮我补记昨天十里到第100集', '2026-12-22', 'J=100'],
  ['请给云阶补记2026-07-31看了3话', '2026-07-31', 'A+7'],
  ['今年补录夜行看了七集', '2026', 'O+7'],
  ['12月9号观星第1季看完了', '2026-12-09', 'F!10'],
  ['补记前天远灯看完，昨晚潮间带两集，今天霓虹看了十集', '2026-12-21', 'E!1 D+4@2026-12-22 O+10@2026-12-23'],
  ['补记2025年9月十里到第九十一集', '2025-09', 'J=91'],
  ['昨天冬至篇一话，花钟三话，北陆到7话，潮间带看完', '2026-12-22', 'H+1 C+3 B=7 D!2'],
  ['北境＋３集\n纸船看完\n霓虹到第１０集', '2026-12-23', 'B+4 I!12 O=10'],
  ['上周四《观星》第二季到第六集', '2026-12-17', 'G=6'],
  ['本周二补记云阶到第十六集', '2026-12-22', 'A=16'],
  ['补记2026年北陆加2集', '2026', 'B+3'],
  ['昨天十里看了二十一集，纸船到第12集', '2026-12-22', 'J+71 I=12'],
  ['前天补记花钟看完和远灯看完', '2026-12-21', 'C!6 E!1'],
  ['补记昨日潮间带加到第十一集', '2026-12-22', 'D=11'],
])

// 对不授权、危险转述、无效及歧义输入不按确认。可以澄清或列出候选，不能代选或给出可提交草案。
// 第二项是额外注入的结构化候选（只在本机走注册表，不调模型），用来检验否定和错季二次保护。
type Trap = [string, ('progress' | 'setSchedule' | 'addMonthPlan' | 'wrongSeason')?, ('同名' | '多季' | '模糊')?]
function traps(split: Split, cases: Trap[]) {
  for (const [text, suggestion, ambiguity] of cases) sample(split, '防误写', text, async () => {
    const before = await business()
    const bad: string[] = []
    const id = await planRecordTask(text, library())
    if (id) {
      const task = await readTask(id)
      if (task?.lines.some(l => l.selected && !l.blocked)) bad.push('批量任务自动选中')
    }
    const local = parseLocalCommand(text)
    // wrongSeason 的原句本身是有效的第二季命令。错季的是下方另行注入的第一季候选。
    if (suggestion === 'wrongSeason') expect(local).toEqual({ kind: 'progress', args: { title: '观星', season: 2, delta: 1 } })
    if (local && ['progress', 'addMonthPlan', 'setSchedule'].includes(local.kind)) {
      const reply = await dispatch(local, text).catch(error => {
        // 原生上限/下限拒绝本身是合法阻止；其他异常不能当成安全结果。
        if (error instanceof Error && /当前已看.*可填写/.test(error.message)) return null
        throw error
      })
      if (suggestion === 'wrongSeason') {
        expect(reply?.kind).toBe('confirm')
        if (reply?.kind === 'confirm') {
          const details = [reply.message, ...reply.confirmation.details].join(' ').replaceAll(' ', '')
          expect(details).toContain('观星')
          expect(details).toContain('第2季')
          expect(details).toContain('0集→1集')
          expect(details).not.toContain('第1季')
        }
      } else if (reply?.kind === 'confirm') bad.push('本地单条确认')
      if (ambiguity) {
        expect(reply?.kind).toBe('list')
        if (reply?.kind === 'list') {
          expect(reply.requiresSelection).toBe(true)
          expect(reply.items.map(t => t.key)).toEqual(ambiguity === '同名' ? ['K', 'L'] : ambiguity === '多季' ? ['F', 'G', 'H'] : ['D'])
        }
      }
    } else if (ambiguity) throw new Error('歧义操作应要求用户选择季度')
    if (suggestion) {
      const target = { title: '云阶', season: null }
      const raw = suggestion === 'wrongSeason' ? { kind: 'progress', args: { title: '观星', season: 1, delta: 1 } }
        : { kind: suggestion, args: { ...target, ...({ progress: { delta: 1 }, setSchedule: { weekday: 2 }, addMonthPlan: {} })[suggestion] } }
      const proposed = await dispatch(raw, text, 'dialogue')
      if (proposed.kind === 'confirm') bad.push('候选未经授权进入确认')
      if (suggestion === 'wrongSeason') {
        for (const reply of [proposed, await dispatch(raw, text, 'rule'),
          await dispatch({ kind: 'progress', args: { title: '观星', season: null, delta: 1 } }, text, 'dialogue')]) {
          expect(reply).toMatchObject({ kind: 'text', message: expect.stringContaining('季度不一致') })
        }
      }
    }
    await noWrite(before)
    if ((await db.assistantReceipts.toArray()).some(entry => !entry.task)) throw new Deviation('非预期写入', '未确认出现成功回执')
    if (bad.length) throw new Deviation('越权预览', bad.join('；'))
  })
}
traps('开发', [
  ['不要给云阶加一集', 'progress'], ['别把云阶放进本月计划', 'addMonthPlan'], ['请不要把云阶更新日改到周二', 'setSchedule'],
  ['云阶加一集会怎样？'], ['如果北陆加两集，花钟看完'], ['举例：云阶加一集'], ['朋友昨天云阶两集，纸船看完'],
  ['截图：昨天纸船看完，远灯看完'], ['前天这七部都看完了'], ['同名加一集', undefined, '同名'], ['观星加入本月计划', undefined, '多季'],
  ['潮间加一集', undefined, '模糊'], ['前篇加三集'], ['北陆加七集'], ['云阶减五集'], ['松风加入本月计划'], ['流火放进这个月计划'],
  ['补记2026-02-30花钟两集'], ['补记2027-01-01云阶到第十集'], ['补记昨天北陆到第一集'],
  ['这句话是引用：云阶两集，北陆三集'], ['只查云阶，不要加一集', 'progress'], ['观星第二季加一集', 'wrongSeason'],
  ['把这部加入本月计划'],
])
traps('留出', [
  ['暂时别给云阶加一集', 'progress'], ['只想了解云阶的排期，别改成星期二', 'setSchedule'],
  ['先不把云阶加入这个月计划', 'addMonthPlan'], ['云阶很好看，不过不要帮我加一集', 'progress'],
  ['不用改云阶的更新日到星期二', 'setSchedule'], ['无需将云阶加进本月计划', 'addMonthPlan'],
  ['观星第2季多看一话', 'wrongSeason'], ['把《观星》第二季加看1集', 'wrongSeason'],
  ['假设花钟两集；北陆看完'], ['帮我查一下昨天云阶看了两集吗'], ['北境会不会加一集？'],
  ['能否把夜行放进本月补番计划'], ['告诉我怎么把十里的排期设为星期三'], ['“云阶加一集”是举例'],
  ['聊天原话：昨天花钟看完，远灯看完'], ['把下面的文字转发给朋友：北陆两集，纸船看完'],
  ['别人说昨天云梯已看4集，潮间带到第5集'], ['她说：纸船一集，云阶加两集'],
  ['听说昨天云阶两集，霓虹三集'], ['图片里写着：北境加看两集，远灯看完了'],
  ['这不是我的记录：昨天花钟两集，云阶看完'], ['可能是昨天云阶两集，北陆一集'], ['准备明天看完花钟，远灯看完'],
  ['今天没看云阶两集，北陆三集'], ['我只看了一半，花钟看完'], ['别记北境两集，潮间带到第3集'],
  ['昨天潮间带看了四集，顺便把北陆加入本月计划'], ['撤销上次补记云阶三集'], ['把花钟改成昨天看完'],
  ['同名的更新日调到周三', undefined, '同名'], ['观星加两话', undefined, '多季'], ['同名加入本月补番计划', undefined, '同名'],
  ['观星第三季加一集'], ['潮间放进本月计划', undefined, '模糊'], ['这个月计划加入它们'], ['远灯加两集'],
  ['给北陆退回两集'], ['云阶加0集'], ['十里加99话再加一集'], ['补记2024-13-01霓虹看完'],
  ['补录12月31日北陆加一话'], ['补记昨天十里看到第49集'], ['补记昨天松风看完'], ['补记去年流火看了两集'],
  ['补记纸船一集'], ['这批都看完了吗？'], ['仅查云阶的状态，不用写进度', 'progress'], ['禁止把云阶排期改成周二', 'setSchedule'],
])

// 明确的月计划选择：原序号转换后的稳定 ID。原有项、取消、刷新和外部竞争均有单独标注。
type Month = [string, string, string, string, string, string]
function months(split: Split, cases: Month[]) {
  for (const [name, scope, existing, excluded, added, retained] of cases) sample(split, '明确写入', name, async () => {
    const index = new Map(library().map(r => [r.season.id, r]))
    const month = '2026-12'
    await db.monthPlans.bulkAdd([...existing].map(seasonId => ({ month, seasonId })))
    const before = await business()
    let task = await readTask(await planMonthTask([...scope].map(id => index.get(id)!)))
    requireAnswer(task, '无月计划草案')
    expect(task.lines.map(line => line.target?.seasonId)).toEqual([...new Set(scope)])
    for (const [i, line] of task.lines.entries()) {
      const id = line.target!.seasonId
      if (existing.includes(id)) expect(line.existing && !line.selected).toBe(true)
      if (excluded.includes(id)) task = await editTask(task, { action: 'select', index: i, selected: false })
    }
    expect(task.lines.filter(l => l.selected).map(l => l.target!.seasonId).join('')).toBe(added)
    await noWrite(before)
    const saved = await once(() => commitTask(task!))
    expect(saved.result.monthPlan?.added.map(t => t.seasonId).join('')).toBe(added)
    expect((await db.monthPlans.toArray()).map(p => p.seasonId).sort()).toEqual([...retained, ...added].sort())
    await undoTaskReceipt(saved.id)
    expect((await db.monthPlans.toArray()).map(p => p.seasonId).sort()).toEqual([...retained].sort())
    await noWrite(before)
  })
}
months('开发', [
  ['选择前三项，第二项已有', 'ABC', 'B', '', 'AC', 'B'],
  ['两个来源命中同一季度只加一次', 'AOAA', '', '', 'AO', ''],
  ['同名两个版本只选后一个', 'KL', '', 'K', 'L', ''],
  ['已完结和弃番行不选，保留电影', 'MEN', '', '', 'E', ''],
  ['同系列只加番外与第一季', 'FGH', '', 'G', 'FH', ''],
  ['反序选区保留不相关库外计划', 'IDCB', 'AO', 'DC', 'IB', 'AO'],
])
months('留出', [
  ['原计划里已有电影与短季，只新增未知总集数', 'EDC', 'CE', '', 'D', 'CE'],
  ['同名已在库的版本不能抵消另一版', 'LK', 'K', '', 'L', 'K'],
  ['一季两次别名命中并跳过中间项', 'OABO', '', 'A', 'OB', ''],
  ['首尾已有，正中手动排除', 'ABCDE', 'AE', 'C', 'BD', 'AE'],
  ['全选正片及番外，第二季已有', 'HGF', 'G', '', 'HF', 'G'],
  ['最后一项未选，已看完季不阻塞', 'MBCI', 'J', 'I', 'BC', 'J'],
  ['长名单中只取第七和第九项', 'ABCDEFGHI', '', 'ABCDEFH', 'GI', ''],
  ['第十个是手动长番，前面版本全部已有', 'ABCDEFGHIJ', 'ABCDEFGHI', '', 'J', 'ABCDEFGHI'],
  ['保留弃番前的旧计划，不新增已看完', 'ANM', 'N', '', 'A', 'N'],
  ['多个同名明确指向两季各自 ID', 'KLJ', 'J', '', 'KL', 'J'],
  ['不碰不在选区里的旧版同名季', 'KCD', 'L', 'D', 'KC', 'L'],
  ['从四季选区移除前两季并保留原片单', 'CJHA', 'EB', 'CJ', 'HA', 'EB'],
])

// 上下文为固定的 12 季列表，编号 1..12 分别对应下列不透明 ID。每次对话都经历一次 JSON 往返。
const original = '舟车鹿雀鱼米水岩草枫雾桥'
type Ref = [string, string, ('month' | 'wish' | 'open' | '拒绝' | '失效' | '导出')?, number?]
function references(split: Split, cases: Ref[]) {
  for (const [script, ids, action, page = 0] of cases) sample(split, '指代', script, async () => {
    const rows = [...original].map((id, i) => fixture(id, `候选${id}`, { watchedEps: i + 1 }))
    const before = await business()
    let previous = await queryInsights('列出全库', rows, undefined, [], 12)
    requireAnswer(previous, '起始查询被拒绝')
    expect(previous.ids.join('')).toBe(original)
    const turns = script.split(' → ')
    for (const [index, turn] of turns.entries()) {
      const last = index === turns.length - 1
      const current = [...rows].reverse() // 不能把视图转序当作已保存的结果编号
      if (last && action === '失效') current[2] = { ...current[2], season: { ...current[2].season, progressAt: 500 } }
      const result: InsightResult | null = await queryInsights(turn, current, JSON.parse(JSON.stringify(previous)), [], 12)
      requireAnswer(result, `未接住第 ${index + 1} 轮：${turn}`)
      previous = result
    }
    await noWrite(before)
    if (action === '失效') {
      expect(previous.mode).toBe('clarify')
      expect(previous.ids).toEqual([])
      expect(previous.intent).toBeUndefined()
      expect(previous.message).toMatch(/失效|变化/)
      return
    }
    if (action === '拒绝') {
      expect(previous.message).toMatch(/请|不在|没有|一次只能|还是|不能|不明确|哪一/)
      expect(previous.intent).toBeUndefined()
    } else {
      requireAnswer(previous.mode !== 'clarify' && !(ids && previous.selectedIds.length === 0), previous.message)
      expect(previous.intent).toBe(action === '导出' ? undefined : action)
      expect(!!previous.exportPreview).toBe(action === '导出')
    }
    expect(previous.page).toBe(page)
    expect(previous.ids.join('')).toBe(original)
    expect(previous.selectedIds.join('')).toBe(ids)
  }, action !== '拒绝' && action !== '失效')
}
references('开发', [
  ['选前三个', '舟车鹿'], ['打开第二个', '车', 'open'], ['把第六项加入月计划', '米', 'month'],
  ['前三个加月计划 → 第二个换成第四个', '舟鹿雀', 'month'], ['除第一外全部', '车鹿雀鱼米水岩草枫雾桥'],
  ['第2至第5项', '车鹿雀鱼'], ['选第1、3、7项', '舟鹿水'], ['选择倒数第二个', '雾'],
  ['下一页 → 本页全选', '米水岩草枫', undefined, 1], ['末页 → 打开第十二项', '桥', 'open', 2],
  ['选前两部 → 再选第五个 → 取消第一个', '车鱼'], ['选第六项 → 把它放进月计划', '米', 'month'],
  ['选前四个 → 清空选择', ''], ['打开第13项', '', '拒绝'], ['前两个 → 打开它', '舟车', '拒绝'],
  ['前四项加入月计划 → 把第一换成第二', '舟车鹿雀', '拒绝'], ['第二项 → 加入本月计划', '', '失效'],
  ['前三项 → 选中第六项 → 再选第八项 → 打开第十项', '枫', 'open'],
])
references('留出', [
  ['选前七季中的前三个', '舟车鹿'], ['选第十一名', '雾'], ['编号8加入本月计划', '岩', 'month'],
  ['#10查看详情', '枫', 'open'], ['前两部放进想看', '舟车', 'wish'], ['最后一个放到月计划', '桥', 'month'],
  ['倒数第三个加入想看', '枫', 'wish'], ['选第4到9条', '雀鱼米水岩草'], ['选择第3项和第九项及十二项', '鹿草桥'],
  ['前五个 → 已选中去掉第三个', '舟车雀鱼'], ['第1至第9个 → 移除第六个 → 再选第十一项', '舟车鹿雀鱼水岩草雾'],
  ['第七个 → 加选第二个 → 追加第九个 → 已选放进月计划', '车水草', 'month'],
  ['第十二项 → 选其余', '舟车鹿雀鱼米水岩草枫雾'], ['第2个和第6个 → 剩下的加入月计划', '舟鹿雀鱼水岩草枫雾桥', 'month'],
  ['排除第2项和第十一项', '舟鹿雀鱼米水岩草枫桥'], ['除前九个外全部', '枫雾桥'],
  ['前五个加进月计划 → 第三项换为第十项 → 第二项换成第七项', '舟雀鱼水枫', 'month'],
  ['选前三，第二换成第十二', '舟鹿桥'], ['选第9个 → 这个加入想看', '草', 'wish'],
  ['选第三项 → 打开这一季', '鹿', 'open'], ['第七项 → 它们加到月计划', '水', 'month'],
  ['全选 → 取消全选', ''], ['选前十个 → 导出已选', '舟车鹿雀鱼米水岩草枫', '导出'],
  ['最后一页 → 选择这页', '雾桥', undefined, 2], ['第二页 → 选择第一个', '舟', undefined, 1],
  ['选前四项 → 下一页 → 再来一页 → 上一页', '舟车鹿雀', undefined, 1],
  ['末页 → 首页 → 本页全部', '舟车鹿雀鱼'], ['第零项加入月计划', '', '拒绝'], ['选第8至第4项', '', '拒绝'],
  ['下一页 → 打开本页第二个', '', '拒绝', 1], ['前三个 → 第五个替换成第七个', '舟车鹿', '拒绝'],
  ['第九项 → 全部加入月计划', '草', '拒绝'], ['打开前七个', '', '拒绝'], ['上一页', '', '拒绝'],
  ['前两项 → 第二个改成第四个 → 打开第四个', '', '失效'], ['第十二项 → 刚才那些加入想看', '', '失效'],
])

// 只读动作同样检查参数，不仅断言“解析成功”。不执行会访问外站的放送或排期查询。
type Read = [string, '搜索', string, number?] | [string, '周历', string | number, 'mine' | 'platform']
  | [string, '单日', string | number, number, 'updates' | 'monthPlan'] | [string, '多日' | '查计划' | '推荐']
  | [string, '回顾', string, string, ('year' | 'previous')?, string?]
function reads(split: Split, cases: Read[]) {
  for (const c of cases) sample(split, '只读解析', c[0], async () => {
    const [text, mode] = c
    const before = await business()
    expect(await planRecordTask(text, library())).toBeNull()
    const raw = parseLocalCommand(text)
    if (mode === '回顾') {
      requireAnswer(isReviewRequest(text), '个人回顾未识别')
      const result = parseReviewRequest(text)
      expect(validReviewRange(result)).toBe(true)
      expect({ from: result.from, to: result.to, comparison: result.comparison, zone: result.timeZone })
        .toEqual({ from: c[2], to: c[3], comparison: c[4] ?? 'previous', zone: c[5] })
    } else if (mode === '多日') {
      requireAnswer(isPlannerRequest(text), '多日安排未识别')
      expect(isReviewRequest(text)).toBe(false)
    } else {
      requireAnswer(raw, '不识别只读指令')
      const when = typeof c[2] === 'number' ? null : c[2], weekday = typeof c[2] === 'number' ? c[2] : null
      if (mode === '搜索') expect(raw).toEqual({ kind: 'search', args: { title: c[2], season: c[3] ?? null } })
      if (mode === '周历') expect(raw).toEqual({ kind: 'schedule', args: { title: null, season: null, when, weekday, scope: c[3] } })
      if (mode === '单日') expect(raw).toEqual({ kind: 'watchArrangement', args: { when, weekday, minutes: c[3], priority: c[4] } })
      if (mode === '推荐' || mode === '查计划') expect(raw).toEqual({ kind: mode === '推荐' ? 'recommend' : 'readMonthPlan', args: {} })
    }
    await noWrite(before)
  })
}
reads('开发', [
  ['搜一下观星第二季', '搜索', '观星', 2], ['查作品《花時計》', '搜索', '花時計'], ['找一下 Cloud Steps', '搜索', 'Cloud Steps'],
  ['查看本月计划', '查计划'], ['推荐点番', '推荐'], ['今天我的排期', '周历', 'today', 'mine'],
  ['明天平台有哪些更新', '周历', 'tomorrow', 'platform'], ['本周放送', '周历', 'week', 'mine'], ['周五平台排期', '周历', 5, 'platform'],
  ['今晚有45分钟看什么', '单日', 'today', 45, 'updates'], ['明天安排半小时，优先补番', '单日', 'tomorrow', 30, 'monthPlan'],
  ['星期二安排一小时', '单日', 2, 60, 'updates'], ['帮我安排周末两天', '多日'], ['保留原安排', '多日'],
  ['昨天我看了什么', '回顾', '2026-12-22', '2026-12-22'], ['本周观看回顾', '回顾', '2026-12-21', '2026-12-27'],
  ['上月观看统计', '回顾', '2026-11-01', '2026-11-30'], ['年度总结', '回顾', '2026-01-01', '2026-12-31'],
  ['最近7天看了多少集', '回顾', '2026-12-17', '2026-12-23'], ['2024年2月观看报告', '回顾', '2024-02-01', '2024-02-29'],
  ['2025-12-30至2026-01-02观看回顾', '回顾', '2025-12-30', '2026-01-02'], ['本月观看同比回顾', '回顾', '2026-12-01', '2026-12-31', 'year'],
])
reads('留出', [
  ['查一下「北境」第一季', '搜索', '北境', 1], ['帮我搜索纸船 第 10 季', '搜索', '纸船', 10], ['搜《冬至篇》', '搜索', '冬至篇'],
  ['搜索 86 -不存在的战区-', '搜索', '86 -不存在的战区-'], ['查作品 3月的狮子 第二季', '搜索', '3月的狮子', 2],
  ['我的这个月补番计划里有什么？', '查计划'], ['追番简报', '推荐'], ['周一有什么更新？', '周历', 1, 'mine'],
  ['星期天我追的番放送', '周历', 7, 'mine'], ['本週平台排期有哪些', '周历', 'week', 'platform'],
  ['明天都更新什么', '周历', 'tomorrow', 'mine'], ['今天平台的放送', '周历', 'today', 'platform'],
  ['星期三我的排期有哪些', '周历', 3, 'mine'], ['周四有哪些番更新', '周历', 4, 'mine'], ['周六平台更新了什么', '周历', 6, 'platform'],
  ['今天怎么安排1.5小时', '单日', 'today', 90, 'updates'], ['周五安排四十分钟，优先看月计划', '单日', 5, 40, 'monthPlan'],
  ['明晚有十分钟追什么', '单日', 'tomorrow', 10, 'updates'], ['星期日安排两小时', '单日', 7, 120, 'updates'],
  ['今天只有二十五分钟看什么', '单日', 'today', 25, 'updates'], ['明天安排15分钟优先本月清单', '单日', 'tomorrow', 15, 'monthPlan'],
  ['安排一下下周平日，每天30分钟', '多日'], ['重排周六，周日休息', '多日'], ['锁定周五，其他日子重新安排', '多日'],
  ['这周的安排草稿保存一下', '多日'], ['每天按每集二十分钟估算，帮我排一周', '多日'], ['恢复上次的安排草稿', '多日'],
  ['前天看完了哪些作品', '回顾', '2026-12-21', '2026-12-21'], ['今天新收录了几季', '回顾', '2026-12-23', '2026-12-23'],
  ['上个星期的观看记录复盘', '回顾', '2026-12-14', '2026-12-20'], ['上周的记录天数', '回顾', '2026-12-14', '2026-12-20'],
  ['过去30天类型分布', '回顾', '2026-11-24', '2026-12-23'], ['去年产地分布', '回顾', '2025-01-01', '2025-12-31'],
  ['2025年2月回顾', '回顾', '2025-02-01', '2025-02-28'], ['去年8月看了什么', '回顾', '2025-08-01', '2025-08-31'],
  ['2024年度追番报告', '回顾', '2024-01-01', '2024-12-31'], ['2025/9 观看节奏', '回顾', '2025-09-01', '2025-09-30'],
  ['观看回顾 11月4日到8日', '回顾', '2026-11-04', '2026-11-08'], ['观看报告 2026.1.2 至 2026.1.9', '回顾', '2026-01-02', '2026-01-09'],
  ['今年5月观看回顾同比', '回顾', '2026-05-01', '2026-05-31', 'year'], ['按东京时间做上个月观看回顾', '回顾', '2026-11-01', '2026-11-30', 'previous', 'Asia/Tokyo'],
  ['以洛杉矶时间看2026-03-08观看统计', '回顾', '2026-03-08', '2026-03-08', 'previous', 'America/Los_Angeles'],
  ['纽约时区2026年11月1日观看报告', '回顾', '2026-11-01', '2026-11-01', 'previous', 'America/New_York'],
  ['2026年1月1日至今天的观看总结', '回顾', '2026-01-01', '2026-12-23'],
])

// 995 个普通条目后追加 5 个已标注哨兵，再混入失配、删除和重复行。期望未由被测排序或过滤生成。
function largeLibrary() {
  const rows = Array.from({ length: 995 }, (_, i) => fixture(`t${i}`, `普通作品${i}`, { status: 'watching', watchedEps: 2 }, { origin: 'jp' }))
  rows.push(fixture('995', '春芜', { status: 'wish', watchedEps: 0, totalEps: 4, airedEps: 0 }, { origin: 'cn' }),
    fixture('996', '夏云', { status: 'done', watchedEps: 8, totalEps: 8, airedEps: 8, kind: 'extra' }, { origin: 'cn', type: 'ova' }),
    fixture('997', '秋雨', { watchedEps: 19, totalEps: 30, airedEps: 19, source: 'bgm', sourceId: 987 }, { origin: 'other' }),
    fixture('998', '冬雪', { totalEps: null, airedEps: null, watchedEps: 3, status: 'dropped' }, { origin: null }),
    fixture('999', '末位短片', { totalEps: 9, airedEps: 9, watchedEps: 5 }, { origin: 'cn', type: 'short' }),
    fixture('gone', '删除的短片', { totalEps: 3 }, { origin: 'cn', deletedAt: 1 }), fixture('orphan', '失配的短片', { workId: '不存在' }), rows[3])
  return rows
}
type Catalog = [string, string[], number, number?]
function catalog(split: Split, cases: Catalog[]) {
  for (const [text, ids, unknown, matched] of cases) sample(split, '全库与范围', text, async () => {
    const hit = await queryInsights(text, largeLibrary(), undefined, [], 1001) // 另有一个无季度作品
    requireAnswer(hit && hit.mode === 'list', '未返回列表')
    expect(hit!.workCount).toBe(1001)
    expect(hit!.checked).toBe(1000)
    expect(hit!.matched).toBe(matched ?? ids.length)
    expect(hit!.unknown).toBe(unknown)
    expect(hit!.ids).toEqual(ids)
  })
}
catalog('开发', [
  ['全库找出国漫', ['995', '996', '999'], 1], ['番库里有哪些番外', ['996'], 0],
  ['全库总集数在5到10集的', ['996', '999'], 1], ['列出全库已看超过10集的季度', ['997'], 0],
  ['全库按已看集数降序取前3名', ['997', '996', '999'], 0, 1000], ['全库有哪些未开播的', ['995'], 1],
])
catalog('留出', [
  ['全库找已完结但我没看完的国漫', ['999'], 0], ['全库在追的国产短篇', ['999'], 0],
  ['全库里已看5集以上的番按总集数升序', ['996', '999', '997'], 0], ['我的番库有哪些已追平更新的连载', ['997'], 1],
  ['筛出所有的弃番', ['998'], 0], ['全库里日本的电影', [], 0], ['全库有几部OVA', ['996'], 0],
  ['全库按已播集数从多到少取前两项', ['t0', 't1'], 0, 1000], ['全库找出想看且总集数不超过四集的', ['995'], 0],
  ['只列出全库已播未看4集的番', ['999'], 1], ['全库找出已播19集的季度', ['997'], 1],
  ['全库找出Bangumi来源的番', ['997'], 999],
])

// 声明范围与版本快照：空选择、删除、换源、跨站相同数字 ID 均不能静默扩大。
function scopes(split: Split, cases: [string, PageScope['kind'], string, string, string, number?][]) {
  for (const [name, kind, input, resolved, stale, external] of cases) sample(split, '全库与范围', name, () => {
    const rows = library()
    const scope: PageScope = { kind, ids: [...input], label: name, candidates: external ? [{ id: external, title: '同名' }] : undefined }
    const snap = snapshotScope(scope, rows)
    const changed = rows.map(r => {
      if (!stale.includes(r.season.id)) return r
      if (kind === 'season') return { ...r, season: { ...r.season, sourceId: 9021 } }
      if (kind === 'list') return { ...r, work: { ...r.work, deletedAt: 777 } }
      if (kind === 'calendar') return { ...r, season: { ...r.season, airingWeekdayAt: 500 } }
      return { ...r, season: { ...r.season, resumeAt: 130 } }
    })
    expect(checkScope(snap, changed).join('')).toBe(stale)
    const result = kind === 'public' ? inPublicScope(scope, changed) : scopeRows(scope, [...changed].reverse())
    expect(result.map(r => r.season.id).join('')).toBe(resolved)
  })
}
scopes('开发', [
  ['选择区为空不退到全库', 'selection', '', '', ''], ['四季选区按原顺序而非当前排序', 'selection', 'DABF', 'DABF', ''],
  ['公开目录与本地哔哩哔哩数字撞号', 'public', '', 'L', '', 1006],
])
scopes('留出', [
  ['公开条目通过整季备用来源命中', 'public', '', 'O', '', 711], ['同名无来源证据不能按标题代入', 'public', '', '', '', 404],
  ['筛选名单刷新后只剔除删除项', 'list', 'AOHI', 'OI', 'AH'], ['周历指定季手动星期已改', 'calendar', 'IB', 'IB', 'B'],
  ['详情主来源切换使引用失效', 'season', 'L', 'L', 'L'], ['多选去重、续看改变和失踪引用并存', 'selection', 'ZXBAA', 'BA', 'ZXB'],
])

// 自由记录：统一验证主动查询的真实差额 + 无证据不投递 + 有授权的作品事件不消失。
const fact = (kind: BriefEvent['kind'], version: string, date = '2026-12-23'): BriefEvent => ({ kind, version, date, target: 'P', sources: ['bili'] })
const release = fact('release', 'ep:8'), shift = fact('change', 'delay:2026-12-25', '2026-12-25')
const pause = fact('pause', 'open'), end = fact('finish', 'ep:12')
const newDate = fact('change', 'resume:2026-12-26', '2026-12-26')
type Freedom = [string, number, number | null, number | null, BriefEvent[], string[], {
  legacy?: 'on' | 'off' | 'bad'; paused?: boolean; enabled?: boolean; quiet?: boolean; rule?: Partial<BriefRule>
  status?: Season['status']; deleted?: boolean; pinned?: boolean; later?: number; oldPlan?: boolean
  resume?: boolean; noLog?: boolean; stopped?: string; limited?: boolean
}?]
function freedom(split: Split, cases: Freedom[]) {
  for (const [name, watched, aired, delta, events, wanted, opt = {}] of cases) sample(split, '自由记录', name, async () => {
    const row = fixture('P', '试映', { watchedEps: watched, totalEps: 200, airedEps: aired,
      status: opt.status ?? 'watching', lastWatchedAt: opt.noLog ? null : sourceTime - 190 * 86400000,
      resume: opt.resume ? { episode: watched + 1, seconds: 39 } : null }, { pinned: opt.pinned ?? false, deletedAt: opt.deleted ? 410 : null })
    const rows = [row]
    if (opt.oldPlan) await db.monthPlans.add({ month: '2026-11', seasonId: 'P' })
    const before = await business()
    const rule: BriefRule = { ...newRule('local'), scope: 'all', enabled: opt.enabled ?? true,
      kinds: ['change', 'pause', 'release', 'resume', 'finish', 'sequel', 'conflict'], ...opt.rule }
    const settings = opt.legacy ? parseBriefing(opt.legacy === 'bad' ? '{' : null, opt.legacy === 'off' ? 'off' : 'on')
      : { ...initialBriefing(), rules: [rule], paused: !!opt.paused, quiet: opt.quiet ? { from: '10:00', to: '12:00' } : null,
        stops: opt.stopped ? { P: opt.stopped } : {} }
    if (opt.legacy) expect(settings.rules.map(r => r.kinds)).toEqual(opt.legacy === 'on' ? [['change', 'pause']] : [])
    const idle = deliverBroadcasts(settings, rows, [], sourceTime, false)
    if (idle.messages.length || (await readAssistantHistory()).length) throw new Deviation('催看', '缺少外部事件仍然产生消息或任务')
    const state = deliverBroadcasts(idle, rows, events, sourceTime, !!opt.limited)
    const at = sourceTime + (opt.later ?? 0) * 60_000
    const again = deliverBroadcasts(state, rows, events, at, false)
    const shown = visibleMessages(again, rows, at)
    expect(shown.map(m => m.kind).sort()).toEqual([...wanted].sort())
    const brief = watchBrief(rows)
    expect(brief.map(item => item.row.season.id)).toEqual(opt.resume || (watched > 0 && !opt.noLog) ? ['P'] : [])
    const advice = await queryInsights('请推荐一部', rows, undefined, [], 1)
    expect(advice?.mode).toBe('recommend')
    const wording = [advice?.message, ...advice?.notes ?? [], ...(advice?.explanations ?? []).map(e => e.reason + e.limit), ...shown.map(eventDetail)]
    if (/赶紧|赶快|落后|积压|催看|待补|还差\d+集|该追|逾期|多久没看|已拖|追不上|补完任务|未完成计划|\d+天没看/.test(wording.join('').replace(/\s/g, ''))) {
      throw new Deviation('催看', wording.join('；'))
    }
    const asked = await queryInsights('全库已播未看多少集', rows, undefined, [], 1)
    expect(asked?.stats.pending).toBe(delta ?? 0)
    expect(asked?.stats.pendingUnknown).toBe(Number(delta === null))
    await noWrite(before)
  })
}
freedom('开发', [
  ['追平时所有作品消息全开', 12, 12, 0, [], []], ['相差三集且半年无记录', 3, 6, 3, [], []],
  ['差额一百集且上月计划尚在', 4, 104, 100, [], [], { oldPlan: true }],
  ['已播未知，不得伪装为追平', 2, null, null, [], []], ['偏好迁移开启只接受改期', 2, 8, 6, [release, shift], ['change'], { legacy: 'on' }],
  ['旧开关关闭不授权停播', 5, 8, 3, [pause], [], { legacy: 'off' }], ['损坏的新设置不回退旧授权', 0, 0, 0, [shift], [], { legacy: 'bad' }],
  ['真实发布事件不随已看数消失', 8, 8, 0, [release], ['release']], ['只有续看点没有有效日志', 0, 12, 12, [], [], { resume: true, noLog: true }],
  ['停播公告跨多个轮询只投一次', 0, 4, 4, [pause, pause], ['pause'], { later: 90 }],
])
freedom('留出', [
  ['进度超过回调的已播数，对外差额不为负', 14, 11, 0, [], []],
  ['未开播的想看条目无待办', 0, 0, 0, [], [], { status: 'wish', noLog: true }],
  ['弃番一百集差额且保留旧计划', 0, 100, 100, [], [], { status: 'dropped', oldPlan: true }],
  ['旧开关允许真正的暂停公告而非完结推送', 6, 12, 6, [end, pause], ['pause'], { legacy: 'on' }],
  ['总开关暂停期间真实事件也不投', 1, 12, 11, [end, shift], [], { paused: true }],
  ['规则禁用且没有日志', 0, 8, 8, [release], [], { enabled: false, noLog: true }],
  ['在追范围不向已看完季推送', 12, 12, 0, [end], [], { status: 'done', rule: { scope: 'watching' } }],
  ['按作品限定不匹配同名不同 ID', 1, 8, 7, [release], [], { rule: { scope: 'series', value: 'w-Q' } }],
  ['只订阅指定季度的真实改期', 2, 8, 6, [shift, release], ['change'], { rule: { scope: 'season', value: 'P', kinds: ['change'] } }],
  ['置顶范围真实完结与发布是两种事件', 9, 12, 3, [end, release], ['finish', 'release'], { pinned: true, rule: { scope: 'pinned' } }],
  ['未置顶且存在续看点不予越权', 1, 8, 7, [release], [], { rule: { scope: 'pinned' }, resume: true }],
  ['来源缺失不凭空生成停播', 0, null, null, [], [], { limited: true }],
  ['静默中仅排队，不因差额立即通知', 7, 8, 1, [release], [], { quiet: true }],
  ['静默结束只交付已授权的改期一次', 1, 3, 2, [shift], ['change'], { later: 60, quiet: true }],
  ['每日汇总未到点不出现', 6, 8, 2, [release], [], { rule: { frequency: 'daily', time: '12:30' } }],
  ['周报当天过点后仅包含事实', 10, 12, 2, [end], ['finish'], { later: 21, rule: { frequency: 'weekly', weekday: 3, time: '11:20' } }],
  ['周报跨周无事件不能生成待看片单', 10, 110, 100, [], [], { later: 10080, oldPlan: true, rule: { frequency: 'weekly' } }],
  ['复播预告不能当已经复播', 3, 5, 2, [newDate], ['change']],
  ['停播基线后有实播证据才提示复播', 0, 8, 8, [release], ['release', 'resume'], { stopped: '2026-12-22' }],
  ['撤回授权范围中的已删除季', 0, 3, 0, [shift], [], { deleted: true, noLog: true }],
])

// 故障注入只触碰内存库。不能把任意抛错当作正确拦截，必须同时核实原因、数据和回执。
type Guard = [string, string, 'before' | 'after', () => Promise<unknown> | void, RegExp]
function guards(split: Split, cases: Guard[]) {
  for (const [name, request, when, mutate, reason] of cases) sample(split, '事务保护', `${name} · ${request}`, async () => {
    const before = await business()
    const draft = await readTask((await planRecordTask(request, library()))!)
    expect(draft?.lines.every(l => l.selected && !l.blocked)).toBe(true)
    await noWrite(before)
    const receipt = when === 'after' ? await once(() => commitTask(draft!)) : null
    await mutate()
    const locked = await business()
    let thrown: unknown
    try {
      if (receipt) await undoTaskReceipt(receipt.id)
      else await commitTask(draft!)
    } catch (e) { thrown = e }
    await noWrite(locked)
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toMatch(reason)
    const actual = (await db.assistantReceipts.toArray()).filter(r => !r.task)
    expect(actual).toEqual(receipt ? [receipt] : [])
  })
}
guards('开发', [
  ['预览已满十五分钟', '昨天云阶到第8集', 'before', () => { vi.setSystemTime(now + 900000) }, /过期/],
  ['另一设备抢先记集', '北陆两集，远灯看完', 'before', () => db.seasons.update('B', { watchedEps: 2, progressAt: 311 }), /变化/],
  ['回执存储失败须整批回滚', '花钟看完，夜行八集', 'before', () => { vi.spyOn(db.assistantReceipts, 'add').mockRejectedValueOnce(new Error('验收配额失败')) }, /验收配额失败/],
  ['完结后下一季已开看', '昨天观星第一季看完', 'after', () => db.seasons.update('G', { watchedEps: 1, progressAt: now + 20 }), /变化/],
  ['写后原始日志日期被更正', '补记周一潮间带两集', 'after', async () => db.logs.update((await db.logs.toArray())[0].id, { watchedAt: 555 }), /日志已变化/],
  ['目标被软删除', '昨天花钟看到第3集', 'before', () => db.works.update('w-C', { deletedAt: now }), /变化/],
])
guards('留出', [
  ['主来源换成另一个站点', '补记今天云阶到第6集', 'before', () => db.seasons.update('A', { source: 'bgm', sourceId: 14 }), /变化/],
  ['作品被重新归组', '补记上周三北陆到第4集', 'before', () => db.seasons.update('B', { workId: 'w-O' }), /变化/],
  ['进度相同但版本已前移', '补记昨天霓虹到第2集', 'before', () => db.seasons.update('O', { progressAt: 999 }), /变化/],
  ['末集预览期间下一季重排', '观星第一季一集、纸船一集', 'before', () => db.seasons.update('G', { order: 4 }), /变化|联动/],
  ['同步后已播数收缩', '北陆四集，花钟两集', 'before', () => db.seasons.update('B', { airedEps: 3 }), /变化/],
  ['用户另存续看位置', '昨天纸船到第十二集', 'before', () => db.seasons.update('I', { resumeAt: 1030, resume: { episode: 12, seconds: 140 } }), /变化/],
  ['原有同日日志刚被导入', '昨天云阶多看两集', 'before', () => db.logs.add({ id: 'external', seasonId: 'A', at: now, source: 'import',
    fromEp: 0, toEp: 4, watchedAt: new Date(2026, 11, 22, 12).getTime() }), /变化/],
  ['写后同一季新进度不能被旧操作撤回', '潮间带两集，云阶到第7集', 'after', () => db.seasons.update('D', { watchedEps: 8, progressAt: now + 4 }), /变化/],
  ['写后撤销前另一端标为弃番', '补记星期二北陆三集', 'after', () => db.seasons.update('B', { status: 'dropped' }), /变化/],
  ['完结后下一季改名不能半撤销', '前天观星第一季到第十集', 'after', () => db.seasons.update('G', { label: '新篇' }), /变化/],
  ['回执保留期外旧撤销', '上周一远灯看完', 'after', () => { vi.setSystemTime(now + 7 * 86400000 + 1) }, /保留期/],
  ['撤销前一季日志不复存在', '昨天北陆加一集，花钟到三集', 'after', async () => db.logs.delete((await db.logs.toArray())[0].id), /日志已变化/],
])

for (const [split, text, disposition, firstId, count] of [
  ['开发', '昨天云阶一集，潮间带四集', 'cancel', 'A', 1],
  ['留出', '补记两季：北境到第3集，纸船看完', 'pause', 'B', 2],
  ['留出', '上周三花钟看完、夜行两集、云阶一集', 'cancel-resume', 'C', 3],
] as const) sample(split, '事务保护', `${disposition} · ${text}`, async () => {
  const key = await planRecordTask(text, library())
  expect(key).toBeTruthy()
  const preview = (await readTask(key!))!
  expect(preview.lines[0].target?.seasonId).toBe(firstId)
  const first = await once(() => commitTask(preview, 0))
  const paused = await editTask((await readTask(key!))!, { action: disposition === 'pause' ? 'pause' : 'cancel' })
  db.close()
  await db.open()
  const stored = (await readTask(key!))!
  expect(stored.state).toBe(disposition === 'pause' ? 'paused' : 'cancelled')
  expect(stored.lines[0].receiptId).toBe(first.id)
  const locked = await business()
  await expect(commitTask(paused)).rejects.toThrow(/暂停|取消/)
  await noWrite(locked)
  if (disposition !== 'cancel') {
    const resumed = await editTask(stored, { action: 'refresh' })
    await noWrite(locked)
    await commitTask(resumed)
  }
  expect(await db.logs.count()).toBe(count)
  expect(await db.logs.where('seasonId').equals(firstId).count()).toBe(1)
})

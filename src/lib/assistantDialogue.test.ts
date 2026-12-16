import { describe, expect, it, vi } from 'vitest'
import { runDialogue, readDialogueLibrary, boundedDialogueBody, requestDialogue, type DialogueIO, type DialogueInput } from '@/lib/assistantDialogue'
import type { SeasonRow } from '@/types'
import type { ToolObservation } from '../../shared/assistant-tools.mjs'

const signal = () => new AbortController().signal
const step = (kind: string, args: Record<string, unknown>) => ({ model: '测试模型', next: { kind, args } })
const libraryRow = (id: string, season: Partial<SeasonRow['season']> = {}): SeasonRow => ({
  work: { id: `work-${id}`, title: id === 'r8' ? '同名作品' : '本机独有名称', ...{ note: '私人笔记' },
    titleOriginal: null, aliases: [], type: 'tv', coverUrl: null, coverSeed: id, biliSeasonId: null, bgmId: null,
    pinned: false, deletedAt: null, yearSeason: null, createdAt: 0, updatedAt: 0 },
  season: { id, workId: `work-${id}`, label: '第 1 季', order: 1, totalEps: 12, airedEps: 12, watchedEps: 7, status: 'wish',
    prevStatus: null, startedAt: null, finishedAt: null, lastWatchedAt: null, updatedAt: 0, pageUrl: 'https://private.test/', ...season },
  multi: false,
})

describe('模型优先的通用只读工具', () => {
  it('保留口语偏好和追加线索，能换词查目录再查分集，只显示实际来源', async () => {
    const history = [{ question: '我要找小时候看过的一部作品。', answer: '记得什么类型吗？', private: false }]
    const question = '像是太空，列车上再次遇见了老朋友，别剧透其他的。'
    const next = vi.fn<DialogueIO['next']>()
      .mockResolvedValueOnce(step('catalog', { keyword: '列车 再会' }))
      .mockResolvedValueOnce(step('browse', { tags: '科幻,太空' }))
      .mockResolvedValueOnce(step('episodes', { subject: 200, offset: 0, clues: '列车,再会' }))
      .mockResolvedValueOnce(step('answer', { message: '作品甲第 8 集的简介有这段 [S2] [S999]。', sources: 'S2,S999' }))
    const lookup = vi.fn<DialogueIO['lookup']>()
      .mockResolvedValueOnce({ facts: [], note: '第一组词没匹配' })
      .mockResolvedValueOnce({ facts: [{ title: '作品甲', detail: '太空列车', subject: 200, url: 'https://bgm.tv/subject/200' }] })
      .mockResolvedValueOnce({ facts: [{ title: '第 8 集', detail: '列车上与朋友再会', url: 'https://bgm.tv/ep/300' }] })
    const { reply, engine } = await runDialogue(question, history, signal(), { next, lookup })
    expect(engine).toBe('测试模型')
    expect(reply.sources).toMatchObject([{ id: 'S2', url: 'https://bgm.tv/ep/300' }])
    expect(reply.message).not.toContain('S999')
    expect(next.mock.calls[0][0]).toMatchObject({ text: question, history: [{ question: history[0].question, answer: history[0].answer }] })
    expect(lookup).toHaveBeenCalledTimes(3)
    expect(next.mock.calls[1][0].observations[0].lookup).toBe('列车 再会')
  })

  it('可先查公开资料再比较番库，但不把本机结果送入公开关键词检索', async () => {
    const history = [{ question: '我在追的有哪些？', answer: '私有番库信息', private: true }]
    const next = vi.fn<DialogueIO['next']>()
      .mockResolvedValueOnce(step('browse', { tags: '喜剧' }))
      .mockResolvedValueOnce(step('compare_library', { status: 'wish', sources: 'S1' }))
      .mockResolvedValueOnce(step('web', { query: '不应出站的番库详情' }))
    const lookup = vi.fn<DialogueIO['lookup']>()
      .mockResolvedValueOnce({ facts: [{ title: '公开标题', detail: '公开资料', subject: 11, receipt: 'current-turn' }] })
      .mockImplementationOnce((call, abort, observations) => readDialogueLibrary(call, [libraryRow('p1', { source: 'bgm', sourceId: 11 })], abort, Date.now(), observations))
    await expect(runDialogue('从我想看里面挑个好笑的', history, signal(), { next, lookup })).rejects.toThrow('不能把此上下文')
    expect(next.mock.calls[0][0].history[0].answer).toBeNull()
    expect(next.mock.calls[2][0].history[0].answer).toBeNull()
    expect(next.mock.calls[2][0].observations[1]).toMatchObject({ tool: 'compare_library', scope: 'private', facts: [
      { title: '公开标题', detail: '[S1] · 已核对同条目：想看' },
    ] })
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('按公开条目核对整季关联，不合并分篇、同名或歧义条目，不发送本机详情', async () => {
    const rows = [
      libraryRow('r1', { source: 'bgm', sourceId: 21 }),
      libraryRow('r2', { source: 'bili', sourceId: 22, sourceLinks: [{ key: 'bgm:22', title: '内部关联名' }] }),
      libraryRow('r3', { sourceLinks: [{ key: 'bgm:23', title: '部分集数', start: 1, end: 4 }] }),
      libraryRow('r4', { status: 'watching', source: 'bgm', sourceId: 24 }),
      libraryRow('r5', { source: 'bgm', sourceId: 25 }),
      libraryRow('r6', { sourceLinks: [{ key: 'bgm:25', title: '重复项' }] }),
      libraryRow('r7', { source: 'bili', sourceId: 26 }),
      libraryRow('r8', { source: 'bgm', sourceId: 999 }),
    ]
    const observations: ToolObservation[] = [{ tool: 'browse', scope: 'public', facts: Array.from({ length: 7 }, (_, i) => ({
      id: `S${i + 1}`, title: i >= 5 ? '同名作品' : `公开候选 ${i + 1}`, detail: '目录资料', subject: 21 + i,
      receipt: i < 6 ? `public-${i + 1}` : undefined,
    })) }]
    const lookup = (sources: string) => readDialogueLibrary({ kind: 'compare_library', args: { sources, status: 'wish' } }, rows, signal(), Date.now(), observations)
    const result = await lookup('S1,S2,S3,S4,S5,S6')
    expect(result.facts.map(x => x.detail)).toEqual([
      '[S1] · 已核对同条目：想看', '[S2] · 已核对同条目：想看', '[S3] · 未匹配到可确认的本机条目',
      '[S4] · 未匹配到可确认的本机条目', '[S5] · 存在多条本机匹配，不能确认哪一季记录', '[S6] · 未匹配到可确认的本机条目',
    ])
    expect(result.facts[5].title).toBe('同名作品')
    expect(result.note).toContain('未确认不代表没收藏')
    expect(JSON.stringify(result)).not.toMatch(/私人笔记|private\.test|内部关联名|本机独有名称|已看|r[1-8]/)
    expect((await lookup('S7')).facts).toEqual([])
  })

  it('相同工具不重复执行，重复后直接收束到答案，未授权工具不会调用', async () => {
    const call = step('catalog', { keyword: '未知' })
    const lookup = vi.fn<DialogueIO['lookup']>().mockResolvedValue({ facts: [], note: '没有匹配' })
    const next = vi.fn<DialogueIO['next']>(async ({ final }) => final ? step('answer', { message: '记得大概哪年看的吗？', sources: null }) : call)
    const { reply } = await runDialogue('我只记得有个海边小镇', [], signal(), { next, lookup })
    expect(reply.message).toContain('哪年')
    expect(next).toHaveBeenCalledTimes(3)
    expect(lookup).toHaveBeenCalledTimes(1)
    await expect(runDialogue('帮我查一下', [], signal(), { next: async () => step('progress', { title: '番剧', delta: 1 }), lookup })).rejects.toThrow('只读对话')
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('不同查询仍可组合，达到工具上限后只允许作答', async () => {
    const next = vi.fn<DialogueIO['next']>().mockImplementation(async input => input.final
      ? step('answer', { message: '没有可靠匹配。', sources: null }) : step('catalog', { keyword: `线索${input.observations.length}` }))
    const lookup = vi.fn<DialogueIO['lookup']>().mockResolvedValue({ facts: [] })
    await runDialogue('试试这些线索', [], signal(), { next, lookup })
    expect(lookup).toHaveBeenCalledTimes(5)
    expect(next).toHaveBeenCalledTimes(6)
    expect(next.mock.calls[5][0].final).toBe(true)
  })

  it('未知条目不能直接查分集，停止后不能继续调用工具', async () => {
    const lookup = vi.fn<DialogueIO['lookup']>()
    await expect(runDialogue('查剧情', [], signal(), { next: async () => step('episodes', { subject: 123 }), lookup })).rejects.toThrow('尚未从公开目录确认')
    const controller = new AbortController()
    await expect(runDialogue('查样本', [], controller.signal, { next: async () => { controller.abort(); return step('catalog', {}) }, lookup })).rejects.toThrow()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('番库投影不透传备注、标识或作品 URL', async () => {
    const rows = [{ work: { id: 'internal', title: '样本', note: '私人笔记' }, season: { status: 'wish', totalEps: 12, watchedEps: 0, order: 1, pageUrl: 'https://private.test/' }, multi: false }]
    const result = await readDialogueLibrary({ kind: 'library', args: { title: null, status: 'wish', view: 'titles' } }, rows as never, signal(), Date.now())
    expect(result.facts).toEqual([{ title: '样本', detail: '想看 · 全 12 集' }])
    const progress = await readDialogueLibrary({ kind: 'library', args: { title: null, status: 'wish', view: 'progress' } }, rows as never, signal(), Date.now())
    expect(progress.facts[0].detail).toContain('已看 0 集')
  })

  it('长中文上下文不超过 HTTP 限额，公用证据只传回执', () => {
    const sample = '候'.repeat(600)
    const input: DialogueInput = { text: sample, history: Array.from({ length: 4 }, () => ({ question: sample, answer: sample })), final: true,
      observations: Array.from({ length: 5 }, (_, group) => ({ tool: 'library', scope: 'private', note: sample.slice(0, 310),
        facts: Array.from({ length: 8 }, (_, i) => ({ id: `S${group * 8 + i + 1}`, title: sample.slice(0, 160), detail: sample.slice(0, 440) })) })) }
    const settings = { mode: 'cloud' as const, connection: { base: 'http://localhost:8020/v1', model: '', profile: 'standard' as const, streaming: true } }
    expect(new TextEncoder().encode(JSON.stringify(input)).byteLength).toBeGreaterThan(64 * 1024)
    expect(new TextEncoder().encode(boundedDialogueBody(input, settings)).byteLength).toBeLessThan(64 * 1024)
    input.observations[0] = { tool: 'catalog', scope: 'public', facts: [{ id: 'S1', title: '真实标题', detail: '公共资料', receipt: 'issued' }] }
    expect(JSON.parse(boundedDialogueBody(input, settings)).observations[0].facts).toEqual([{ id: 'S1', receipt: 'issued' }])
  })
})

it('截图不会随查证步骤重复发送，且续聊只发送用户截图提取的片名', async () => {
  const image = 'data:image/png;base64,fixture'
  const next = vi.fn<DialogueIO['next']>().mockImplementation(async input => input.observations.length
    ? step('find_works', { works: [{ title: '图中第一部' }, { title: '图中第二部' }] })
    : step('catalog', { keyword: '图中第一部' }))
  const result = await runDialogue('找找截图里的番', [], signal(), { next,
    lookup: async () => ({ facts: [{ title: '公开标题', detail: '样本' }] }),
    appAction: async () => ({ kind: 'collection', rows: [], collect: false, message: '内部匹配版本，不能传回' }),
  }, image)
  expect(next.mock.calls.map(([input]) => input.image)).toEqual([image, undefined])
  expect(result.userTitles).toEqual(['图中第一部', '图中第二部'])
  expect(result.usedPrivate).toBe(true)
  const followup = vi.fn<DialogueIO['next']>().mockResolvedValue(step('answer', { message: '好的', sources: null }))
  await runDialogue('截图的第二部呢？', [{ question: '找找截图里的番', answer: result.reply.message, private: true, userTitles: result.userTitles }], signal(), { next: followup, lookup: async () => ({ facts: [] }) })
  expect(followup.mock.calls[0][0].history[0].answer).toContain('图中第一部、图中第二部')
  expect(JSON.stringify(followup.mock.calls[0][0])).not.toContain('内部匹配版本')
})

it('多图沿用单轮处理，只随首个模型步骤传输且保留添加顺序', async () => {
  const images = ['data:image/png;base64,first', 'data:image/gif;base64,second']
  const next = vi.fn<DialogueIO['next']>().mockImplementation(async input => input.observations.length
    ? step('answer', { message: '查完了。', sources: null }) : step('catalog', { keyword: '线索' }))
  await runDialogue('看这两张图', [], signal(), { next, lookup: async () => ({ facts: [{ title: '线索', detail: '样本' }] }) }, images)
  expect(next.mock.calls.map(([input]) => input.images)).toEqual([images, undefined])
  expect(next.mock.calls.every(([input]) => input.image === undefined)).toBe(true)
  const settings = { mode: 'cloud' as const, connection: { base: 'http://localhost:8020/v1', model: '', profile: 'standard' as const, streaming: true } }
  expect(JSON.parse(boundedDialogueBody(next.mock.calls[0][0], settings)).images).toEqual(images)
})


it('文本附件仅随首个模型步骤发送，历史问题仍不包含文件正文', async () => {
  const document = { name: '追番清单.md', mime: 'text/markdown', text: '# 清单\n迷宫饭' }
  const next = vi.fn<DialogueIO['next']>()
    .mockResolvedValueOnce(step('catalog', { keyword: '迷宫饭' }))
    .mockResolvedValueOnce(step('answer', { message: '找到了。', sources: null }))
  const result = await runDialogue('看看这个清单', [], signal(), {
    next,
    lookup: async () => ({ facts: [{ title: '迷宫饭', detail: '公开资料' }] }),
  }, undefined, [document])
  expect(result.reply.message).toBe('找到了。')
  expect(next.mock.calls.map(([input]) => input.documents)).toEqual([[document], undefined])
  const settings = { mode: 'cloud' as const, connection: { base: 'http://localhost:8020/v1', model: '', profile: 'standard' as const, streaming: true } }
  const wire = JSON.parse(boundedDialogueBody(next.mock.calls[0][0], settings))
  expect(wire.documents).toEqual([document])
})


it('对附件请求体按 JSON 转义后的实际字节数限额，超限时在发送前给出提示', () => {
  const settings = { mode: 'cloud' as const, connection: { base: 'http://localhost:8020/v1', model: '', profile: 'standard' as const, streaming: true } }
  const ordinary = Array.from({ length: 4 }, (_, i) => ({ name: `part-${i}.txt`, mime: 'text/plain', text: 'x'.repeat(10_000) }))
  const body = boundedDialogueBody({ text: '总结附件', documents: ordinary, history: [], observations: [], final: true }, settings)
  expect(new TextEncoder().encode(body).byteLength).toBeLessThan(60 * 1024)

  const tsv = Array.from({ length: 3 }, (_, i) => ({ name: `part-${i}.tsv`, mime: 'text/tab-separated-values', text: '\t'.repeat(13_200) }))
  expect(() => boundedDialogueBody({ text: '分析表格', documents: tsv, history: [], observations: [], final: true }, settings))
    .toThrow(/JSON 编码后超过请求上限/)
})

it('附件请求返回 422 时不自动重复上传图片或文件', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, error: '结构无效' }), {
    status: 422, headers: { 'Content-Type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetchMock)
  const settings = { mode: 'cloud' as const, connection: { base: 'https://api.example.invalid/v1', model: 'fixture', profile: 'standard' as const, streaming: true } }
  try {
    await expect(requestDialogue({ text: '分析附件', documents: [{ name: 'notes.txt', mime: 'text/plain', text: '附件内容' }], rows: [], history: [], settings,
      signal: signal(), onProgress: () => {}, onLookup: () => {} })).rejects.toThrow(/不会自动重试/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  } finally { vi.unstubAllGlobals() }
})


it('小型对话也只回传公开证据回执，不把公开内容重复发送给模型', () => {
  const settings = { mode: 'cloud' as const, connection: { base: 'http://localhost:8020/v1', model: '', profile: 'standard' as const, streaming: true } }
  const input: DialogueInput = { text: '对照一下', history: [], final: false,
    observations: [{ tool: 'browse', scope: 'public', facts: [{ id: 'S1', title: '公开标题', detail: '公开简介', subject: 42, receipt: 'receipt-1' }] }] }
  expect(JSON.parse(boundedDialogueBody(input, settings)).observations[0].facts).toEqual([{ id: 'S1', receipt: 'receipt-1' }])
})


it('混合图片与文本附件时不把文档提取内容写入可续聊标题', async () => {
  const image = 'data:image/png;base64,fixture'
  const document = { name: 'titles.txt', mime: 'text/plain', text: '这是一个不能进入后续对话的长段附件正文标题内容。' }
  const next = vi.fn<DialogueIO['next']>().mockResolvedValue(step('collect_works', { works: [{ title: document.text }] }))
  const result = await runDialogue('按图片和文件收录', [], signal(), {
    next, lookup: async () => ({ facts: [] }),
    appAction: async () => ({ kind: 'collection', rows: [], collect: false, message: '已准备收录核对。' }),
  }, image, [document])
  expect(result.userTitles).toBeUndefined()
})

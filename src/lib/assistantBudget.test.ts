import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boundedDialogueBody, requestDialogue } from './assistantDialogue'
import { assistantBudgetState, clearBudgetReport, defaultAssistantBudget, maxModelCalls, readAssistantBudget,
  readAssistantSwitches, readBudgetReport, saveAssistantBudget, subscribeAssistantBudget } from './assistantBudget'
import { assistantModelSelection, checkModelConnection, readModelSettings, saveModelSettings, type ModelSettings } from './assistantModels'
import { WATCH_DATE_CONTRACT } from '../../shared/assistant-app-actions.mjs'

const values = new Map<string, string>()
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem(key: string, value: string) { values.set(key, value) },
  removeItem(key: string) { values.delete(key) },
}
const settings: ModelSettings = { mode: 'default', connection: { base: 'http://localhost:8020/v1', model: '测试', profile: 'standard', streaming: false } }
const cloud: ModelSettings = { ...settings, mode: 'cloud' }
const received = { input: 90, output: 10, cached: 30 }
const answer = { kind: 'answer', args: { message: '好的', sources: null } }
const lookup = { kind: 'library', args: { title: null, status: null, view: 'titles' } }
const catalog = { kind: 'catalog', args: { keyword: '找一部' } }
const response = (next: unknown, usage?: unknown) => Response.json({ ok: true, next, usage, model: '样本' })
const invalid = () => Response.json({ ok: false, error: '格式无效', usage: received }, { status: 422 })
const send = vi.fn<typeof fetch>()
const submit = (options: Partial<Parameters<typeof requestDialogue>[0]> = {}) => requestDialogue({
  text: '本轮独有问题', rows: [], history: [], settings, signal: new AbortController().signal, onLookup: vi.fn(), onProgress: vi.fn(), ...options,
})
const body = (i = 0) => JSON.parse(String(send.mock.calls[i][1]?.body))

beforeEach(() => {
  values.clear()
  send.mockReset()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', send)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('本机授权与预算持久化', () => {
  it('五个独立开关只变更指定域，订阅可取消，快照稳定，拒绝无效上限', () => {
    const changes = vi.fn(), stop = subscribeAssistantBudget(changes)
    const before = readAssistantSwitches()
    expect(readAssistantSwitches()).toBe(before)
    const limits = defaultAssistantBudget()
    limits.switches.memory = false
    limits.switches.messages = false
    limits.maxSeconds = 30
    saveAssistantBudget(limits)
    expect(readAssistantSwitches()).toEqual({ ...before, memory: false, messages: false })
    expect(readAssistantBudget()).toEqual(limits)
    stop()
    saveAssistantBudget(limits)
    expect(changes).toHaveBeenCalledTimes(1)
    for (const patch of [{ maxCalls: 0 }, { maxCalls: maxModelCalls + 1 }, { cloudCalls: -1 }, { maxSeconds: 121 }, { maxTokens: 1.5 }]) {
      expect(() => saveAssistantBudget({ ...limits, ...patch })).toThrow()
    }
    expect(readAssistantBudget()).toEqual(limits)
  })
  it('保存只复制允许的模型字段，既不透传配置密钥，也不因连接损坏自动换商', () => {
    const unsafe = { ...settings, mode: 'custom' as const, apiKey: '不要保存', connection: { ...settings.connection, token: '不要外发' } }
    saveModelSettings(unsafe)
    expect([...values.values()].join()).not.toMatch(/不要保存|不要外发|apiKey|token/)
    expect(readModelSettings()).toEqual({ mode: 'custom', connection: settings.connection })
    expect(assistantModelSelection(unsafe)).toEqual({ modelConfig: settings.connection })
    expect(() => saveModelSettings({ ...unsafe, connection: { ...settings.connection, base: 'http://user:pass@localhost/v1' } })).toThrow()
    values.set([...values.keys()][0], 'broken')
    expect(readModelSettings().mode).toBe('off')
  })
  it('权限损坏时停止外发，配额失败不会误报成功', async () => {
    saveAssistantBudget(defaultAssistantBudget())
    values.set([...values.keys()][0], 'broken')
    expect(assistantBudgetState().error).toContain('无法读取')
    expect(readAssistantSwitches().queries).toBe(false)
    await expect(submit()).rejects.toThrow('无法读取')
    expect(send).not.toHaveBeenCalled()
    vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(() => saveAssistantBudget(defaultAssistantBudget())).toThrow('未保存')
  })
  it('模型关闭、云端额度为零、附件禁用或含凭证时，首个请求也不发出', async () => {
    await expect(submit({ settings: { ...settings, mode: 'off' } })).rejects.toThrow('关闭')
    for (const secret of ['API Key: example', '口令是测试', 'Bearer private', '配对码 123456', 'sk-1234567890abc']) {
      await expect(submit({ text: secret })).rejects.toThrow('凭证')
    }
    await expect(submit({ documents: [{ name: '测试.txt', mime: 'text/plain', text: 'Authorization: demo' }] })).rejects.toThrow('凭证')
    const limits = defaultAssistantBudget()
    limits.cloudCalls = 0
    limits.privacy.attachments = false
    saveAssistantBudget(limits)
    await expect(submit({ settings: cloud })).rejects.toThrow('云端请求上限')
    await expect(checkModelConnection('test', cloud, new AbortController().signal)).rejects.toThrow('云端请求上限')
    await expect(submit({ image: 'fake' })).rejects.toThrow('附件发送已关闭')
    expect(send).not.toHaveBeenCalled()
    expect(readBudgetReport()).toBeNull()
  })
  it('不提交历史、凭证、整份本机设置与未声明的扩展字段；未知用量不推算费用', async () => {
    const limits = defaultAssistantBudget()
    limits.privacy.history = false
    saveAssistantBudget(limits)
    send.mockResolvedValueOnce(response(answer))
    await submit({ settings: cloud, history: [{ question: '过去的问题', answer: '过去的答复', private: false }] })
    expect(body()).toMatchObject({ engine: 'cloud', history: [], watchDateContract: WATCH_DATE_CONTRACT })
    expect(JSON.stringify(body())).not.toMatch(/过去的|modelConfig|cloudCalls|maxSeconds|switches|localhost|token/i)
    const extra = { text: '你好', observations: [], final: true, history: [], apiKey: '不允许的扩展字段' }
    expect(boundedDialogueBody(extra, cloud)).not.toContain('不允许的扩展字段')
    expect(readBudgetReport()).toMatchObject({ mode: 'cloud', outcome: '完成', usage: { calls: 1, reported: 0, cacheReports: 0 } })
    expect([...values.values()].join()).not.toMatch(/本轮独有问题|过去的|费用|price|cost|测试模型/)
    clearBudgetReport()
    expect(readBudgetReport()).toBeNull()
  })
})

describe('实际对话请求与停止线', () => {
  it('先查证后整理，固定服务商与本轮日期；两个模型请求和一次公开请求分开计数', async () => {
    saveAssistantBudget({ ...defaultAssistantBudget(), cloudCalls: 2 })
    send.mockResolvedValueOnce(response(catalog, received))
      .mockResolvedValueOnce(Response.json({ ok: true, facts: [{ title: '样本', detail: '摘要', receipt: 'issued' }] }))
      .mockResolvedValueOnce(response(answer, { input: 60, output: 20 }))
    const usage = vi.fn()
    await submit({ settings: cloud, onUsage: usage })
    expect(send.mock.calls.map(([url]) => url)).toEqual(['/api/assistant/step', '/api/assistant/research', '/api/assistant/step'])
    expect(body(2)).toMatchObject({ engine: 'cloud', personalDate: body().personalDate, turnId: body().turnId,
      observations: [{ facts: [{ id: 'S1', receipt: 'issued' }] }] })
    expect(Object.keys(body(1)).sort()).toEqual(['args', 'kind', 'turnId'])
    expect(usage).toHaveBeenCalledTimes(2)
    expect(readBudgetReport()?.usage).toEqual({ calls: 2, reported: 2, input: 150, output: 30, cacheInput: 90, cached: 30, cacheReports: 1 })
  })
  it('格式纠错也计次，达到上限不发第二次，未扣减 5 次查证以外的预算', async () => {
    saveAssistantBudget({ ...defaultAssistantBudget(), maxCalls: 1 })
    send.mockResolvedValueOnce(invalid())
    await expect(submit()).rejects.toThrow('请求上限')
    expect(send).toHaveBeenCalledTimes(1)
    expect(readBudgetReport()).toMatchObject({ outcome: '达到预算', usage: { calls: 1, reported: 1, input: 90, output: 10 } })
    saveAssistantBudget({ ...defaultAssistantBudget(), maxCalls: 2 })
    send.mockResolvedValueOnce(invalid()).mockResolvedValueOnce(response(answer))
    await submit()
    expect(body(2).correction).toBe('格式无效')
    expect(readBudgetReport()?.usage).toMatchObject({ calls: 2, reported: 1 })
  })
  it('计入流式 422 的用量；缺少用量时不能假定用量为零追加请求', async () => {
    saveAssistantBudget({ ...defaultAssistantBudget(), maxTokens: 100 })
    send.mockResolvedValueOnce(new Response(JSON.stringify({ type: 'error', status: 422, error: '格式无效', usage: received }) + '\n',
      { headers: { 'Content-Type': 'application/x-ndjson' } }))
    await expect(submit()).rejects.toThrow('Token 预算')
    expect(send).toHaveBeenCalledTimes(1)
    expect(readBudgetReport()?.usage).toMatchObject({ calls: 1, reported: 1, cached: 30 })
    send.mockResolvedValueOnce(response(catalog))
    await expect(submit()).rejects.toThrow('未报告完整用量')
    expect(send).toHaveBeenCalledTimes(2)
    expect(readBudgetReport()?.usage).toMatchObject({ calls: 1, reported: 0 })
  })
  it('未授权云端追加时不联网查证，服务不可用也不自动改用其他模型', async () => {
    send.mockResolvedValueOnce(response(catalog, received))
    await expect(submit({ settings: cloud })).rejects.toThrow('云端请求上限')
    send.mockResolvedValueOnce(Response.json({ ok: false, error: '云端模型未就绪' }, { status: 503 }))
    await expect(submit({ settings: cloud })).rejects.toThrow('未就绪')
    expect(send).toHaveBeenCalledTimes(2)
    expect([body().engine, body(1).engine]).toEqual(['cloud', 'cloud'])
    expect(readBudgetReport()?.outcome).toBe('失败')
  })
  it('旧服务忽略开关时也在本机拒绝联网、私库、组合写入和模型查询', async () => {
    const limits = defaultAssistantBudget()
    limits.privacy.research = false
    limits.privacy.library = false
    limits.switches.writes = false
    saveAssistantBudget(limits)
    const action = vi.fn()
    const write = { kind: 'progress', args: { title: '甲', season: 1, delta: 1 } }
    for (const next of [catalog, lookup, { kind: 'watchArrangement', args: {} }, { kind: 'app_sequence', args: { steps: [write, write] } }]) {
      send.mockResolvedValueOnce(response(next))
      await expect(submit({ appAction: action })).rejects.toThrow('关闭')
    }
    limits.switches.queries = false
    saveAssistantBudget(limits)
    send.mockResolvedValueOnce(response(lookup))
    await expect(submit()).rejects.toThrow('查询工具已关闭')
    expect(body(4).appActions).toBe(false)
    expect(send).toHaveBeenCalledTimes(5)
    expect(action).not.toHaveBeenCalled()
  })
  it('达到时长、手动停止或变更设置会中止在途请求，不再发起后续工具', async () => {
    saveAssistantBudget({ ...defaultAssistantBudget(), maxSeconds: 3 })
    const clock = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(clock.signal)
    send.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))
    const first = submit()
    expect(timeout).toHaveBeenCalledWith(3000)
    clock.abort()
    await expect(first).rejects.toThrow('3 秒')
    expect(readBudgetReport()?.outcome).toBe('达到预算')
    const controller = new AbortController()
    const second = submit({ signal: controller.signal })
    controller.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    const third = submit()
    saveAssistantBudget(defaultAssistantBudget())
    await expect(third).rejects.toThrow('设置已改变')
    expect(send).toHaveBeenCalledTimes(3)
    expect(readBudgetReport()?.outcome).toBe('已停止')
  })
  it('个人日期按设备日历跨年，旧服务的日期写入仅交接，不让模型填写契约', async () => {
    const wire = JSON.parse(boundedDialogueBody({ text: '昨天', observations: [], history: [], final: false }, settings,
      undefined, defaultAssistantBudget(), new Date(2027, 0, 1, 0, 30)))
    expect(wire.personalDate).toEqual({ today: '2027-01-01', yesterday: '2026-12-31' })
    const action = vi.fn().mockResolvedValue({ kind: 'text', message: '核对' })
    const call = { kind: 'edit_watch_date', args: { title: '甲', season: 1, previous: null, episode: 7, next: '昨天' } }
    send.mockResolvedValueOnce(response(call)).mockResolvedValueOnce(response({ ...call, watchDateContract: WATCH_DATE_CONTRACT }))
    await submit({ appAction: action })
    await submit({ appAction: action })
    expect(action.mock.calls[0][0]).toEqual({ kind: 'open_work_editor', args: { title: '甲', season: 1, editor: 'history_date' } })
    expect(action.mock.calls[1][0]).toEqual(call)
  })
})

import { describe, expect, it } from 'vitest'
import { addModelUsage, emptyTurnUsage, formatModelCache, parseModelUsage, readAssistantResponse } from '@/lib/assistantModels'

describe('云端输入缓存用量', () => {
  it('按已知 token 加权，区分 0 命中和没有提供字段', () => {
    const zero = parseModelUsage({ input: 200, output: 15, cached: 0 })
    const hit = parseModelUsage({ input: 800, output: 20, cached: 640 })
    const unknown = parseModelUsage({ input: 400, output: 25 })
    expect(formatModelCache(addModelUsage(emptyTurnUsage, zero))).toContain('0%')
    expect(formatModelCache(addModelUsage(emptyTurnUsage, unknown))).toBe('缓存命中率未报告')
    expect(parseModelUsage({ input: 200, output: 0, cached: 201 })?.cached).toBeNull()
    const summary = [zero, hit, unknown, null].reduce(addModelUsage, emptyTurnUsage)
    expect(summary).toEqual({ calls: 4, reported: 3, input: 1400, output: 60, cacheInput: 1000, cached: 640, cacheReports: 2 })
    expect(formatModelCache(summary)).toBe('输入缓存命中 64%（640 / 1,000） · 部分调用')
  })

  it('流式校验错误仍保留该次模型用量', async () => {
    const usage = { input: 300, output: 50, cached: 128 }
    const response = new Response(`${JSON.stringify({ type: 'error', status: 422, error: '结构错误', usage })}\n`,
      { headers: { 'Content-Type': 'application/x-ndjson' } })
    await expect(readAssistantResponse(response)).rejects.toMatchObject({ status: 422, usage })
  })
})

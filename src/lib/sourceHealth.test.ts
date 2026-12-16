import { beforeEach, describe, expect, it } from 'vitest'
import {
  coolingLeft,
  markSourceFail,
  markSourceOk,
  resetAllSources,
  sourceUsable,
} from '@/lib/sourceHealth'

describe('数据源熔断', () => {
  beforeEach(() => resetAllSources())

  it('默认所有源都可用', () => {
    expect(sourceUsable('bili')).toBe(true)
    expect(sourceUsable('bgm')).toBe(true)
    expect(sourceUsable('iqiyi')).toBe(true)
  })

  it('失败两次不熔断，连续三次才熔断', () => {
    markSourceFail('bili')
    markSourceFail('bili')
    expect(sourceUsable('bili')).toBe(true)
    markSourceFail('bili')
    expect(sourceUsable('bili')).toBe(false)
    expect(coolingLeft('bili')).toBeGreaterThan(0)
  })

  it('成功一次就清零，不会因为偶尔抖动就长期跳过', () => {
    markSourceFail('bili')
    markSourceFail('bili')
    markSourceFail('bili')
    expect(sourceUsable('bili')).toBe(false)
    markSourceOk('bili')
    expect(sourceUsable('bili')).toBe(true)
    expect(coolingLeft('bili')).toBe(0)
  })

  it('一个源熔断不影响其它源', () => {
    markSourceFail('bili')
    markSourceFail('bili')
    markSourceFail('bili')
    expect(sourceUsable('bili')).toBe(false)
    expect(sourceUsable('bgm')).toBe(true)
    expect(sourceUsable('iqiyi')).toBe(true)
  })

  it('手动重置能立刻全部放出来', () => {
    markSourceFail('bgm')
    markSourceFail('bgm')
    markSourceFail('bgm')
    expect(sourceUsable('bgm')).toBe(false)
    resetAllSources()
    expect(sourceUsable('bgm')).toBe(true)
  })
})

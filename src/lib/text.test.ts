import { describe, expect, it } from 'vitest'
import { normalizeTitle, seriesKey, solidChars, stripPunct, toHalfWidth } from '@/lib/text'

describe('标题归一化', () => {
  it('全角字母数字转半角，全角空格变普通空格', () => {
    expect(toHalfWidth('ＡＢＣ　１２３')).toBe('ABC 123')
  })

  it('删标点与符号，但不动字和数字', () => {
    expect(stripPunct('斩·赤红之瞳！')).toBe('斩赤红之瞳')
    expect(stripPunct('Re:从零开始的异世界生活')).toBe('Re从零开始的异世界生活')
    expect(stripPunct('★魔法少女★2')).toBe('魔法少女2')
  })

  it('solidChars 连空格一起清掉，假名长音符保留', () => {
    expect(solidChars('鬼灭之刃 柱训练篇')).toBe('鬼灭之刃柱训练篇')
    expect(solidChars('ココロ♡コネクト')).toBe('ココロコネクト')
    expect(solidChars('ストレッチ')).toBe('ストレッチ')
  })

  it('normalizeTitle 收掉多余空白', () => {
    expect(normalizeTitle('  葬送的   芙莉莲  ')).toBe('葬送的 芙莉莲')
  })

  it('系列名：剥掉季、剧场版、配音版、结尾 XX篇', () => {
    expect(seriesKey('葬送的芙莉莲 第二季')).toBe('葬送的芙莉莲')
    expect(seriesKey('鬼灭之刃 柱训练篇')).toBe('鬼灭之刃')
    expect(seriesKey('鬼灭之刃 剧场版 无限列车篇')).toBe('鬼灭之刃')
    expect(seriesKey('某番（中配版）')).toBe('某番')
    // 外站聚合条目最常见的两个后缀：不剥的话永远归不到正片系列里
    expect(seriesKey('沧元图 动画版')).toBe('沧元图')
    expect(seriesKey('沧元图 动态漫画')).toBe('沧元图')
    expect(seriesKey('【我推的孩子】第二季')).toBe('我推的孩子')
  })

  it('系列名：书名号是标题本体，不能当备注剥掉', () => {
    expect(seriesKey('【我推的孩子】')).toBe('我推的孩子')
  })

  it('系列名：英文季标记也认', () => {
    expect(seriesKey('Attack on Titan Season 2')).toBe('AttackonTitan')
    expect(seriesKey('SPY×FAMILY S2')).toBe('SPYFAMILY')
  })
})

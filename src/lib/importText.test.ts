import { describe, expect, it } from 'vitest'
import { parseImportText, splitSpaceNames } from '@/lib/importText'

describe('导入文本解析', () => {
  it('逐行解析列表并保留明确标记的进度', () => {
    expect(parseImportText('# 注释\n\n1. 芙莉莲 已看 12 集\n2、迷宫饭').map(({ title, watchedEps }) => [title, watchedEps]))
      .toEqual([['芙莉莲', 12], ['迷宫饭', null]])
  })

  it('解析 CSV 标题、进度和表头', () => {
    expect(parseImportText('番名,已看集数\n"世界顶尖的暗杀者,转生为异世界贵族",8').map(({ title, watchedEps }) => [title, watchedEps]))
      .toEqual([['世界顶尖的暗杀者,转生为异世界贵族', 8]])
  })

  it('继续拆分原有三项空格列表和带进度的两项列表', () => {
    expect(parseImportText('鬼灭之刃 迷宫饭 间谍过家家').map(({ title }) => title))
      .toEqual(['鬼灭之刃', '迷宫饭', '间谍过家家'])
    expect(parseImportText('鬼灭之刃 迷宫饭 12').map(({ title, watchedEps }) => [title, watchedEps]))
      .toEqual([['鬼灭之刃', null], ['迷宫饭', 12]])
  })

  it('不把单行中文主副标题、季号或篇章拆开', () => {
    const titles = ['雾山五行 犀川幻紫林', '罪恶王冠 失落的圣诞节', '鬼灭之刃 柱训练篇', '葬送的芙莉莲 第二季']
    expect(titles.map((title) => parseImportText(title)[0]?.title)).toEqual(titles)
    expect(splitSpaceNames('雾山五行 犀川幻紫林')).toEqual(['雾山五行 犀川幻紫林'])
  })

  it('保留全角空格作为既有列表分隔符', () => {
    expect(parseImportText('芙莉莲　迷宫饭，鬼灭之刃').map(({ title }) => title))
      .toEqual(['芙莉莲', '迷宫饭', '鬼灭之刃'])
  })
  it('格式明确为逐行列表时保留整行标题，明确分隔符仍可拆分', () => {
    expect(parseImportText('雾山五行 犀川幻紫林', 'list').map(({ title }) => title))
      .toEqual(['雾山五行 犀川幻紫林'])
    expect(parseImportText('芙莉莲、迷宫饭|鬼灭之刃').map(({ title }) => title))
      .toEqual(['芙莉莲', '迷宫饭', '鬼灭之刃'])
  })

  it('同名重复行保留一条，并用后续非空进度更新', () => {
    expect(parseImportText('芙莉莲 已看 3 集\n芙莉莲\n芙莉莲 已看 8 集', 'list'))
      .toMatchObject([{ title: '芙莉莲', watchedEps: 8 }])
  })

  it('保留续作数字、英文标题空格和标点版本差异', () => {
    expect(parseImportText('命运石之门 0').map(({ title }) => title)).toEqual(['命运石之门 0'])
    expect(parseImportText('Bocchi the Rock').map(({ title }) => title)).toEqual(['Bocchi the Rock'])
    expect(parseImportText('工作细胞\n工作细胞！！\n工作细胞!!', 'list').map(({ title }) => title))
      .toEqual(['工作细胞', '工作细胞！！'])
  })
})

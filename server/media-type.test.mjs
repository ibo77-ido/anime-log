import assert from 'node:assert/strict'
import test from 'node:test'
import { mediaTypeOf } from './media-type.mjs'
import { biliSeasonMetadata, isStandalone } from './media-classification.mjs'

test('来源标签统一映射到番库分类，保留未知标签的兜底入口', () => {
  const examples = [
    ['电影', '八仙', 'movie'], ['劇場版', '八仙', 'movie'], ['ＭＯＶＩＥ', '八仙', 'movie'],
    ['动漫', '完美世界剧场版 火之灰烬', 'movie'], ['OVA', '某剧场版的前传', 'ova'],
    ['短篇動畫', '示例', 'short'], ['电视剧', '八仙过海', 'tv'], ['國創', '八仙过海', 'tv'],
    ['漫剧', '八仙除恶记', 'comic'], ['动态漫画', '某动画', 'comic'], ['動態漫畫', '某动画', 'comic'],
    ['WEB', '光阴之外', 'tv'], ['教育', '剧场版解说', 'other'], ['实验动画专辑', '示例', 'other'], [null, '示例', 'tv'],
  ]
  for (const [label, title, expected] of examples) assert.equal(mediaTypeOf(label, title), expected, label)
})


test('可靠正片类型不被离线 OVA 标签单独推翻，正式名称和可靠番外类型仍有效', () => {
  assert.equal(isStandalone('示例作品', ['OVA'], 'TV'), false)
  assert.equal(isStandalone('示例作品', ['OVA', '动作'], 'WEB'), false)
  assert.equal(isStandalone('示例作品', ['OVA']), false)
  assert.equal(isStandalone('示例作品 OVA', ['OVA'], 'TV'), true)
  assert.equal(isStandalone('示例作品 番外篇', [], 'WEB'), true)
  assert.equal(isStandalone('示例作品', [], 'OVA'), true)
  assert.equal(isStandalone('示例作品', [], 'SP'), true)
  assert.equal(isStandalone('示例作品', ['番外']), true)
})

test('按 B 站关联季度 ID 保留系列正式名、季度来源类型和 standalone', () => {
  const seasons = [
    { season_id: 1588, season_title: 'TV' },
    { season_id: 3781, season_title: 'OVA' },
    { season_id: 1589, season_title: 'SP' },
  ]
  const metadata = (id, title) => biliSeasonMetadata({
    title,
    series: { series_title: '示例系列' },
    seasons,
  }, id)

  assert.deepEqual(metadata(1588, '示例系列'), {
    seriesTitle: '示例系列', sourceTypeLabel: 'TV', standalone: false,
  })
  assert.deepEqual(metadata(3781, '示例系列 番外短篇'), {
    seriesTitle: '示例系列', sourceTypeLabel: 'OVA', standalone: true,
  })
  assert.deepEqual(metadata(1589, '示例系列 SP'), {
    seriesTitle: '示例系列', sourceTypeLabel: 'SP', standalone: true,
  })
})

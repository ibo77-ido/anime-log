import assert from 'node:assert/strict'
import test from 'node:test'
import { parseIqiyiSchedule, parseTencentDay, parseYoukuSchedule } from './domestic-schedule.mjs'

test('爱奇艺以追番表的星期和专辑 ID 为准，不用当前集数充当预告集次', () => {
  const album = { entity_id: 1123, display_name: '作品', channel_id: 4, dq_updatestatus: '更新至8集' }
  const data = parseIqiyiSchedule({ code: 0, items: [{ title: '追番表', video: [
    { block_id: 'jmd_Thur', card_source: 'resource', data: [album, { ...album, entity_id: 1124, is_episode: true }] },
    { block_id: 'jmd_Fri', card_source: 'cartoon_zhuifan', data: [] },
  ] }] })
  assert.deepEqual(data.weekdays, [4, 5])
  assert.equal(data.items.length, 1)
  assert.equal(data.items[0].episode, undefined)
  assert.equal(data.items[0].published, undefined)
})

test('腾讯区分免费与会员分集，过时刻且已播覆盖才可确认发布', () => {
  const base = { title: '作品', cid: 'abcdef1', is_trailer: '0', pay_time: '18:00', pay_episode: '9',
    free_time: '10:00', free_episode: '8', episode_updated: '更新至9集' }
  const card = { type: 'channel_play_schedule', children_list: { list: { cards: [{ params: base }, { params: { ...base, is_trailer: '1' } }] } } }
  const items = parseTencentDay(card, '2026-12-12', Date.parse('2026-12-12T12:00:00+08:00'))
  assert.deepEqual(items.map(({ tier, episode, published }) => [tier, episode, published]), [
    ['会员', '第 9 集', false], ['免费', '第 8 集', true],
  ])
})

test('优酷跨年日期、多日安排和同名不同专辑分别保留', () => {
  const a = { title: 'undefined 相同标题', action_type: 'JUMP_TO_SHOW', action_value: 'accf556677889900' }
  const b = { ...a, action_value: 'bccf556677889900' }
  const html = `<script>window.__INITIAL_DATA__ = ${JSON.stringify({ moduleList: [{ components: [{
    typeName: 'KU_FLIX_MULTI_TAB_A', title: '每日更新', tabList: [{ date: '12.31' }, { date: '1.1' }], itemList: [[a, b], [a]],
  }] }], field: null }).replace('"field":null', '"field":undefined')};</script>`
  const result = parseYoukuSchedule(html, '2026-12-31')
  assert.deepEqual(result.dates, ['2026-12-31', '2027-01-01'])
  assert.deepEqual(result.items.map((item) => [item.id, item.title]), [[a.action_value, a.title], [b.action_value, b.title], [a.action_value, a.title]])
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { parseBiliTimeline } from './bili-timeline.mjs'

const at = (date) => Date.parse(date) / 1000
const date = (value, episodes) => ({ date_ts: at(`${value}T00:00:00+08:00`), episodes })

test('B 站国创保留北京时间、同日多更、连更集次和明确发布状态', () => {
  const base = { season_id: 35, title: '同一个季度', pub_ts: at('2026-12-18T10:00:00+08:00'), episode_id: 101 }
  const first = { ...base, pub_index: '第39话~第40话', published: 0, cover: 'http://i0.hdslb.com/bfs/bangumi/a.jpg', square_cover: 'https://i0.hdslb.com/bfs/bangumi/b.jpg' }
  const second = { ...base, episode_id: 102, pub_index: '第41话', published: 1, cover: 'https://outside.test/invalid.jpg', square_cover: '//i2.hdslb.com/bfs/bangumi/c.jpg' }
  const delayed = { ...base, episode_id: 103, pub_index: '第42话', delay: 1, delay_reason: '调整播出日', published: 1 }
  const result = parseBiliTimeline({ code: 0, result: [date('2026-12-18', [first, first, second, delayed]), date('2026-12-19', [])] })
  assert.deepEqual(result.dates, ['2026-12-18', '2026-12-19'])
  assert.deepEqual(result.items.map((item) => item.cover), [
    'https://i0.hdslb.com/bfs/bangumi/a.jpg', 'https://i2.hdslb.com/bfs/bangumi/c.jpg', null,
  ])
  assert.deepEqual(result.items.map(({ time, episode, published, delayReason }) => [time, episode, published, delayReason]), [
    ['10:00', '第39话~第40话', false, ''], ['10:00', '第41话', true, ''], ['10:00', '第42话', false, '调整播出日'],
  ])
})

test('拒绝失败响应和没有有效日期的响应，不把数据故障当成空日历', () => {
  assert.throws(() => parseBiliTimeline({ code: -404, result: [] }), /未返回有效数据/)
  assert.throws(() => parseBiliTimeline({ code: 0, result: [null, { date_ts: 0, episodes: [] }] }), /没有有效日期/)
})

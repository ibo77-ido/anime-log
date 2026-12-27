import assert from 'node:assert/strict'
import test from 'node:test'
import { readBiliEpisodes } from './bili-episodes.mjs'

const now = Date.parse('2026-12-19T14:00:00Z')
const live = (no, time = now - 1000) => ({ title: String(no), long_title: `正片${no}`, section_type: 0, status: 13, pub_time: time / 1000 })

test('B 站主选集里的同号预告不能覆盖正片，未到时间的正片不计入已播', () => {
  const result = readBiliEpisodes({ total: 30, episodes: [live(1), live(2),
    { ...live(3), long_title: '第3集预告', section_type: 1, badge: '预告' }, live(3),
    { ...live(4), badge: '预告' }, live(4, now + 3600000), { ...live(5), badge: '预约' },
  ] }, now)
  assert.equal(result.airedEps, 3)
  assert.equal(result.totalEps, 30)
  assert.deepEqual(result.episodes.map(({ no, title }) => [no, title]), [[1, '正片1'], [2, '正片2'], [3, '正片3'], [4, '正片4']])
})

test('B 站已播用最新正片集号，不把列表窗口长度当成集号', () => {
  const result = readBiliEpisodes({ total: 200, episodes: [live(1114), live(1116),
    { title: '1117', section_type: 0, status: 1 }, { title: '花絮', section_type: 1 },
  ] }, now)
  assert.equal(result.airedEps, 1116)
  assert.equal(result.totalEps, null)
})

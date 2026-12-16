import test from 'node:test'
import assert from 'node:assert/strict'
import { parseYoukuShow, youkuVideoId } from './youku.mjs'

const row = (stage, title, showId = 'A', isZp = true) => ({ stage, title, episodeInfo: { isZp }, action: { extra: { showId } } })
const html = (extra, components = []) => '<script>{"episodeTotal":999}</script>更新至999话' +
  '<script>window.__INITIAL_DATA__ =' + JSON.stringify({
    pageMap: { extra: { showId: 'A', videoId: 'XABC==', ...extra } }, moduleList: [{ components }],
  }) + ';</script>'

test('只读同条目的结构化集数和已播正片，不吃推荐、预告或空重复项', () => {
  const show = parseYoukuShow(html({ episodeTotal: 78, episodeLast: 50 }, [
    { type: 10013, itemList: [row(27, '第二阶段'), row(51, '未播'), row(2, '预告', 'A', false), row(2, '别的剧', 'B'), row(1, '标题'), row(1, '')] },
    { type: 10322, itemList: [row(2, '推荐标题')] },
  ]), 'XABC==')
  assert.equal(show.totalEps, 78)
  assert.equal(show.airedEps, 50)
  assert.deepEqual(show.episodes, [{ no: 1, title: '标题' }, { no: 27, title: '第二阶段' }])
})

test('冲突总数保持未知，错误条目与无结构化数据不解析', () => {
  assert.equal(parseYoukuShow(html({ episodeTotal: 26, episodeLast: 50 }), 'XABC==').totalEps, null)
  assert.equal(parseYoukuShow(html({}), 'XOTHER=='), null)
  assert.equal(parseYoukuShow('更新至50/78话', 'XABC=='), null)
  assert.equal(youkuVideoId('/v_show/id_XABC==.html'), 'XABC==')
  assert.equal(youkuVideoId('/not-a-video'), null)
})

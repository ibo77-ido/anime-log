import test from 'node:test'
import assert from 'node:assert/strict'
import { completeYoukuShow, parseYoukuShow, youkuVideoId } from './youku.mjs'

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

const before = Date.parse('2026-12-19T09:54:58+08:00')
const after = before + 1000
const play = (no, title, videoId, showId = 'A', isZp = true) => ({
  ...row(no, title, showId, isZp), action: { type: 'JUMP_TO_VIDEO', value: videoId, extra: { showId } },
})
const published = (no, videoId) => ({
  episodeTotal: 78, episodeLast: 52, videoId, showVideoStage: no, videoType: '正片', videoPublishTime: '2026-12-19 09:54:59',
  isNewReservation: true, streamTypes: ['hd'], duration: 1322.32,
})

test('集数摘要卡在 52 时，核对同专辑播放页，刷新到已上线的提前看第 53 集', async () => {
  const catalogue = Array.from({ length: 52 }, (_, i) => row(i + 1, `正片 ${i + 1}`))
  const main = parseYoukuShow(html({ episodeTotal: 78, episodeLast: 52 }, [{ type: 10013, itemList: [
    ...catalogue, play(53, '鬼坊', 'XNEW=='), play(54, '未上线的正片', 'XFUTURE=='),
    play(55, '预告', 'XTRAILER==', 'A', false), play(56, '其他季', 'XOTHER==', 'B'),
  ] }]), 'XABC==', after)
  assert.equal(main.episodes.length, 52) // 不依赖旧目录有缺页才发起核验
  const fetched = []
  const result = await completeYoukuShow(main, async (id) => {
    fetched.push(id)
    const extra = id === 'XNEW==' ? published(53, id) : { ...published(54, id), videoPublishTime: '2026-12-20 10:00:00' }
    return parseYoukuShow(html(extra), id, after)
  })
  assert.deepEqual(fetched, ['XFUTURE==', 'XNEW=='])
  assert.equal(result.airedEps, 53)
  assert.equal(result.totalEps, 78)
  assert.equal(result.episodes.length, 53)
  assert.deepEqual(result.episodes.at(-1), { no: 53, title: '鬼坊' })
  assert.ok(!('pendingEpisodes' in result))
})

test('尚未上线、预约、预告或跨专辑的播放页都不抬高集数', async () => {
  const extra = published(53, 'XNEW==')
  assert.equal(parseYoukuShow(html(extra), 'XNEW==', before).airedEps, 52)
  assert.equal(parseYoukuShow(html({ ...extra, streamTypes: [] }), 'XNEW==', after).airedEps, 52)
  assert.equal(parseYoukuShow(html({ ...extra, videoType: '预告' }), 'XNEW==', after).airedEps, 52)
  const main = parseYoukuShow(html({ episodeLast: 52 }, [{ type: 10013, itemList: [play(53, '待核验', 'XNEW==')] }]), 'XABC==', after)
  for (const page of [null, parseYoukuShow(html({ ...extra, showId: 'B' }), 'XNEW==', after)]) {
    const result = await completeYoukuShow(main, async () => page)
    assert.equal(result.airedEps, 52)
    assert.deepEqual(result.episodes, [])
  }
})

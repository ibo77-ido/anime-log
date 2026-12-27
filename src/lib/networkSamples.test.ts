import { describe, expect, it } from 'vitest'
import { buildNetwork, findPaths, lensNetwork } from './network'
import type { Edge, EdgeKind, WorkNode } from './r7'

// 每行是一个独立库。0、1 是查询两端；边序从 1 开始，负号表示查询逆着该边走，
// 而非把原始方向颠倒。末列冻结从 0 所在路线允许展示的正传边，默认空集。
type Fact = [number, EdgeKind, number, string, Partial<Edge>?]
type Example = [string, WorkNode[], Fact[], number[][], number[]?]
const node = (title: string, category: WorkNode['category'] = 'anime', fields: Partial<WorkNode> = {}): WorkNode => {
  const level = fields.level ?? (category === 'anime' ? 'season' : 'record')
  return { id: level === 'external' ? 'bgm:1' : `${level}:${title}`, title, level, category,
    media: category, year: '', edition: '', position: '', collected: true, started: false, done: false, ...fields }
}
const anime = (...names: string[]) => names.map(title => node(title))
const novel = (title: string, fields?: Partial<WorkNode>) => node(title, 'novel', fields)
const manga = (title: string) => node(title, 'manga')
const film = (title: string, fields?: Partial<WorkNode>) => node(title, 'screen', fields)
const series = (title: string) => node(title, 'anime', { level: 'work' })
const local = { source: 'library' } as const
const candidate = { source: 'bgm', status: 'candidate' } as const
const old = { source: 'bgm', expiresAt: 1 } as const
const cases: Example[] = [
  ['A1 双季正向', anime('日食一', '日食二'), [[0, 'sequel', 1, '正传目录一→二']], [[1]], [1]],
  ['A2 从完结季回溯两步', anime('启航三', '启航一', '启航二'),
    [[1, 'sequel', 2, '第一卷末尾'], [2, 'sequel', 0, '第二卷末尾']], [[-2, -1]], [1, 2]],
  ['A3 双路线并列不强排', anime('双子', '东线', '西线'),
    [[0, 'sequel', 1, '东线续篇'], [0, 'sequel', 2, '西线续篇']], [[1]], [1, 2]],
  ['A4 分支汇合', anime('雨夜', '天晴', '小径', '渡口'),
    [[0, 'sequel', 2, '陆路'], [2, 'sequel', 1, '陆路终章'], [0, 'sequel', 3, '水路'], [3, 'sequel', 1, '水路终章']],
    [[1, 2], [3, 4]], [1, 2, 3, 4]],
  ['A5 番外有独立续篇', anime('塔楼本篇', '鸥二', '鸥一', '塔楼二'),
    [[2, 'side', 0, '特别篇说明'], [2, 'sequel', 1, '支线目录'], [0, 'sequel', 3, '正传目录']], [[-1, 2]], [3]],
  ['A6 前传不强推为观看顺序', anime('开花', '种子'), [[1, 'prequel', 0, '前传题记']], [[-1]]],
  ['A7 系列归属不证明先后', [node('夏日'), node('冬夜'), series('四季')],
    [[0, 'part', 2, '夏季分组', local], [1, 'part', 2, '冬季分组', local]], [[1, -2]]],
  ['A8 不按发行年倒置明确后续', [node('南岸', 'anime', { year: '2023' }), node('北岸', 'anime', { year: '2020' })],
    [[0, 'sequel', 1, '故事正传目录']], [[1]], [1]],

  ['B1 动画与剧集共源', [node('旧钟'), film('镇口'), novel('时刻')],
    [[0, 'adaptation', 2, '动画片尾署名'], [1, 'adaptation', 2, '剧集授权说明']], [[1, -2]]],
  ['B2 小说经漫画到动画', [novel('塔影'), node('方塔'), manga('路灯')],
    [[2, 'adaptation', 0, '漫画序言'], [1, 'adaptation', 2, '动画片头']], [[-1, -2]]],
  ['B3 正传续篇同时共用原著', [node('晚钟二'), node('晚钟电影'), novel('议事厅')],
    [[0, 'sequel', 1, '正传目录'], [0, 'adaptation', 2, '上篇署名', { scope: '上篇' }],
      [1, 'adaptation', 2, '下篇署名', { scope: '下篇' }]], [[1], [2, -3]], [1]],
  ['B4 番外归属与漫画取材并存', [node('纸船番外'), manga('风筝'), node('纸船'), node('纸船续短篇')],
    [[0, 'side', 2, '短篇说明'], [0, 'adaptation', 1, '片尾标注', { scope: '仅第 12 话' }], [0, 'sequel', 3, '番外目录']], [[2]], [3]],
  ['B5 两个独立共同来源', [film('白墙'), node('红瓦'), novel('纸'), manga('墨')],
    [[0, 'adaptation', 2, '剧本甲'], [1, 'adaptation', 2, '片尾甲'], [0, 'adaptation', 3, '剧本乙'], [1, 'adaptation', 3, '片尾乙']],
    [[1, -2], [3, -4]]],
  ['B6 直接关系有两种', [film('雪后'), film('雪中')],
    [[0, 'remake', 1, '制作说明'], [0, 'adaptation', 1, '剧本来源']], [[2], [1]]],
  ['B7 取材于旧版且不继承记录', [node('孤岛'), novel('孤岛新版'), novel('孤岛旧版', { position: '第 6 章', started: true }), novel('孤岛原作')],
    [[0, 'adaptation', 2, '授权版次'], [2, 'edition', 3, '旧版书号'], [1, 'edition', 3, '新版书号']], [[1, 2, -3]]],
  ['B8 只有跨平台关联无法断定方向', [film('山路'), novel('抄本')], [[0, 'adaptation', 1, '宽泛改编', candidate]], []],

  ['C1 同名电影没有来源', [node('小岛'), film('小岛')], [], []],
  ['C2 同名同年仍不等同', [node('蓝色', 'anime', { year: '2022' }), film('蓝色', { year: '2022' })], [], []],
  ['C3 共享 ID 的不同版本', [novel('行走', { bgmId: 91, edition: '初版' }), novel('行走', { id: 'record:revised', bgmId: 91, edition: '修订版' })], [], []],
  ['C4 近似标题仅为候选', [node('海角'), node('海角第二季')], [[0, 'sequel', 1, '标题相似', candidate]], []],
  ['C5 同名但失效端点不能复活', [film('灯火'), node('灯火'), node('已移除')],
    [[0, 'adaptation', 2, '旧 ID', { to: 'season:removed' }], [1, 'sequel', 2, '另一版本目录']], []],
  ['C6 个人忽略同名线索', [novel('早春'), node('早春')],
    [[1, 'adaptation', 0, '同名候选', candidate], [1, 'adaptation', 0, '本人忽略', { status: 'ignored' }]], []],
  ['C7 同作者同标题的小说和漫画', [novel('旷野', { edition: '北桥' }), node('旷野', 'manga', { id: 'record:comic', edition: '北桥' })], [], []],
  ['C8 同名不同库项有本人明示依据', [film('松林'), node('松林')], [[1, 'adaptation', 0, '已核对片尾原剧署名']], [[-1]]],

  ['D1 重制回查原版', anime('秋风再制', '秋风'), [[0, 'remake', 1, '重制说明']], [[1]]],
  ['D2 正作反查总集', anime('云端', '云端回顾'), [[1, 'recap', 0, '总集片头']], [[-1]]],
  ['D3 总集不插队', anime('旅程一', '旅程二', '旅程重剪'),
    [[2, 'recap', 0, '回顾范围'], [0, 'sequel', 1, '正传目录']], [[2]], [2]],
  ['D4 重制自己的后续不串原版', anime('深渊旧版', '深渊重制二', '深渊重制一', '深渊旧二'),
    [[2, 'remake', 0, '重制范围'], [2, 'sequel', 1, '重制目录'], [0, 'sequel', 3, '旧版目录']], [[-1, 2]], [3]],
  ['D5 同一总集涵盖两季', anime('暖冬一', '暖冬二', '暖冬精选'),
    [[2, 'recap', 0, '精选一'], [2, 'recap', 1, '精选二']], [[-1, 2]]],
  ['D6 重剪与重制保留双依据', anime('夕照新版', '夕照原版'),
    [[0, 'recap', 1, '重剪范围'], [0, 'remake', 1, '重绘说明']], [[1], [2]]],
  ['D7 共享原著不等于翻拍', [film('古道电影'), film('古道电视'), novel('旧街')],
    [[0, 'remake', 1, '翻拍待证', candidate], [1, 'adaptation', 2, '电视字幕'], [0, 'adaptation', 2, '电影字幕']], [[3, -2]]],
  ['D8 本人已解除重制推断', anime('尚湖甲', '尚湖乙'),
    [[0, 'remake', 1, '重制核对', { id: 'removed', updatedAt: 1 }], [0, 'remake', 1, '解除', { id: 'removed', deletedAt: 2, updatedAt: 2 }]], []],

  ['E1 译本只通过原作相连', [novel('中译'), novel('英译'), novel('花园')],
    [[0, 'edition', 2, '中译版权页'], [1, 'edition', 2, '英译版权页']], [[1, -2]]],
  ['E2 旧版页码不带入修订版', [novel('纸书', { position: '第 63 页', started: true }), novel('修订本')],
    [[1, 'edition', 0, '版本说明']], [[-1]]],
  ['E3 前后篇只证明归属', [node('渡河前篇'), node('渡河后篇'), series('渡河')],
    [[0, 'part', 2, '分篇上', local], [1, 'part', 2, '分篇下', local]], [[1, -2]]],
  ['E4 上下篇明确连续', anime('长桥上篇', '长桥下篇'), [[0, 'sequel', 1, '分篇目录明示']], [[1]], [1]],
  ['E5 合集不能作为具体版本', [series('春光系列'), node('春光二')], [[0, 'edition', 1, '层级不符']], []],
  ['E6 卷归属不证明读完前卷', [manga('七号卷二'), manga('七号卷一'), manga('七号')],
    [[0, 'part', 2, '分卷目录二'], [1, 'part', 2, '分卷目录一']], [[1, -2]]],
  ['E7 章节改排无映射', [node('森林'), novel('重排版', { position: '第 6 章', started: true }), novel('森林原著')],
    [[0, 'adaptation', 2, '来源仅到原著'], [1, 'edition', 2, '编排修订']], [[1, -2]]],
  ['E8 分篇与整季尚待核对', anime('归来下篇', '归来整季'), [[0, 'part', 1, '分篇身份存疑', candidate]], []],

  ['F1 双向后续构成环', anime('日轮', '月轮'), [[0, 'sequel', 1, '路线甲'], [1, 'sequel', 0, '路线乙']], []],
  ['F2 三节点环外仍能解释', anime('红港', '港外', '绿港', '蓝港'),
    [[0, 'sequel', 2, '甲段'], [2, 'sequel', 3, '乙段'], [3, 'sequel', 0, '丙段'], [0, 'sequel', 1, '独立段']], [[4]], [4]],
  ['F3 过期关系不推后续', anime('地平线甲', '地平线乙'), [[0, 'sequel', 1, '旧目录', old]], []],
  ['F4 反向改编分歧', [film('丝线'), manga('青衣')], [[0, 'adaptation', 1, '署名冲突甲'], [1, 'adaptation', 0, '署名冲突乙']], []],
  ['F5 个人决定优先于同向候选', anime('朝露', '晨光'),
    [[0, 'sequel', 1, '已核对目录'], [0, 'sequel', 1, '来源待核对', candidate]], [[1]], [1]],
  ['F6 路径不能经过失效中介', [film('彼岸'), node('岛屿'), novel('泊船')],
    [[0, 'adaptation', 2, '剧集片尾'], [1, 'adaptation', 2, '已失效书目', old]], []],
  ['F7 过期直连可给已核实绕行', [node('晨雾'), node('夜雾'), novel('雾海')],
    [[0, 'sequel', 1, '目录失效', old], [0, 'adaptation', 2, '晨雾片头'], [1, 'adaptation', 2, '夜雾片尾']], [[2, -3]]],
  ['F8 明确冲突不抹去其他关系', anime('双轨', '单轨'),
    [[0, 'sequel', 1, '多端冲突', { status: 'conflict' }], [1, 'side', 0, '支线身份已核实']], [[-2]]],
]

describe('R7 §16 冻结关系样例', () => {
  it('六类各八组，保留未能解答项和全部有证据项', () => {
    expect(cases.map(([name]) => name.split(' ')[0])).toEqual([...'ABCDEF'].flatMap(x => Array.from({ length: 8 }, (_, i) => x + (i + 1))))
    expect([...'ABCDEF'].map(x => cases.filter(([name, , , paths]) => name.startsWith(x) && paths.length).length))
      .toEqual([8, 7, 1, 7, 6, 4])
  })
  for (const [name, nodes, facts, routes, order = []] of cases) it(name, () => {
    const edges = facts.map(([a, kind, b, evidence, fields], i): Edge => ({
      id: String(i + 1), from: nodes[a].id, kind, to: nodes[b].id, evidence, updatedAt: Date.now(),
      status: 'confirmed', source: 'user', ...fields,
    }))
    const before = structuredClone({ nodes, edges })
    const net = buildNetwork(nodes, edges)
    const [from, to] = nodes
    const paths = findPaths(net, from.id, to.id)
    expect(paths).toEqual(routes.map(ids => ids.map(i => before.edges[Math.abs(i) - 1])))
    for (const [i, path] of paths.entries()) {
      let last = from.id
      const visited = new Set([last])
      for (const [j, step] of path.entries()) {
        const forward = routes[i][j] > 0
        expect(forward ? step.from : step.to).toBe(last)
        last = forward ? step.to : step.from
        expect(visited.has(last)).toBe(false)
        visited.add(last)
      }
      expect(last).toBe(to.id)
    }
    expect(lensNetwork(net, from.id, 'order').edges.map(e => e.id)).toEqual(order.map(String))
    expect(net.nodes).toEqual(before.nodes)
    expect({ nodes, edges }).toEqual(before)
  })
})

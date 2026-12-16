import { directoryIds, directoryRefs } from '../shared/assistant-tools.mjs'

// Entirely synthetic catalogue, web snippets and library. No fixture URL is a factual source.
const ids = { camp: 91000101, comedy: 91000102, drama: 91000103, music: 91000104,
  season1: 91000201, season2: 91000202, find: 91000301, decoy: 91000302 }
const work = (id, name, tags, summary, aliases = []) => ({ id, name, name_cn: name, platform: 'TV',
  tags: tags.split(' ').map(name => ({ name })), summary, aliases })
const catalog = [
  work(ids.camp, '篝火邮局', '日常 治愈 轻松 温馨 露营 公路', '几个朋友开着小邮车露营、送信，只有做饭和旅行的小波折。'),
  work(ids.comedy, '乌龙甜点铺', '日常 喜剧 搞笑 轻松 治愈', '一个街角小店里，手忙脚乱的学徒们每天研究新的甜点。'),
  work(ids.drama, '未寄出的潮声', '催泪 感人 剧情 情感 虐 亲情 治愈', '久未联系的姐弟收拾故居，循着录音带重访错过的那些告别。'),
  work(ids.music, '最后一封练习曲', '催泪 感人 剧情 情感 音乐 友情', '伙伴们在毕业前录完最后一支合奏，回望各自无法挽回的遗憾。'),
  work(ids.season1, '潮线信号 第一季', '悬疑 科幻', '海边停运的车站偶然收到陌生潮汐信号。', ['潮线信号 第1季', '潮线信号 S1']),
  work(ids.season2, '潮线信号 第二季', '悬疑 科幻', '续季回到旧站和灯塔，重访无人认领的物品。', ['潮线信号 第2季', '潮线信号 S2', '潮线信号 续季']),
  work(ids.find, '纸页放映社', '动画制作 校园 社团 青春', '三名女高中生结伴做动画，一人构建设定，一人擅长画动作，一人负责经费。'),
  work(ids.decoy, '片场实习日志', '动画制作 职场 青春', '刚入行的实习生们加入制作公司，在片场轮流体验不同工种。'),
]
const episode = (subject_id, ep, sort, name_cn, desc) => ({ id: subject_id * 10 + ep, subject_id, type: 0, ep, sort, name_cn, desc })
const episodes = [
  episode(ids.season1, 1, 1, '启程', '值班员在废弃站台寻找潮汐记录。'),
  episode(ids.season1, 2, 2, '红车票', '阿遥把一张红车票塞进废票口，没有带银扣。'),
  episode(ids.season2, 1, 21, '涨潮', '阿遥在旧站柜子里发现卷起来的海图。'),
  episode(ids.season2, 2, 22, '银扣', '阿遥把一枚银纽扣推进废弃检票口，机械闸门随后打开。'),
  episode(ids.season2, 3, 23, '灯塔下', ''),
]
const findUrl = 'https://assistant-fixture.invalid/works/paper-screening-club'
const webRows = [
  { terms: ['动画', '高中', '三个', '女生', '社团', '经费', '纸页', '设定'], url: findUrl, title: '纸页放映社｜作品简介', description: catalog.find(row => row.id === ids.find).summary },
  { terms: ['动画', '制作', '职场', '片场'], url: 'https://assistant-fixture.invalid/works/studio-interns', title: '片场实习日志｜作品简介', description: catalog.find(row => row.id === ids.decoy).summary },
  { terms: ['潮线信号', '望远镜', '灯塔'], url: 'https://assistant-fixture.invalid/discussion/lighthouse', title: '续季讨论：灯塔伏笔', description: '帖子猜测第三集也许会有望远镜；没有收录正片剧情。' },
]
const fold = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
export const fixtureResearch = {
  webKey: 'synthetic-not-a-credential',
  async fetchCatalog(path, signal, body) {
    signal.throwIfAborted()
    const url = new URL(path, 'https://assistant-fixture.invalid')
    if (url.pathname === '/v0/search/subjects') {
      const keyword = fold(body.keyword)
      return { data: catalog.filter(row => (!keyword || [row.name, ...row.aliases].some(alias => fold(alias).includes(keyword))) &&
        (body.filter.tag ?? []).every(tag => row.tags.some(item => fold(item.name) === fold(tag)))) }
    }
    if (url.pathname === '/v0/episodes') {
      const rows = episodes.filter(row => row.subject_id === Number(url.searchParams.get('subject_id')))
      return { total: rows.length, data: rows.slice(Number(url.searchParams.get('offset'))) }
    }
    throw new Error('Unexpected fixture catalogue route')
  },
  async fetchWeb(url, { signal }) {
    signal.throwIfAborted()
    if (url.origin !== 'https://api.search.brave.com' || url.pathname !== '/res/v1/web/search') throw new Error('Unexpected fixture search route')
    const q = fold(url.searchParams.get('q'))
    const results = webRows.map(({ terms, ...row }) => ({ row, hits: terms.filter(term => q.includes(fold(term))).length }))
      .filter(match => match.hits).sort((a, b) => b.hits - a.hits).map(match => match.row)
    return Response.json({ type: 'search', web: { results } })
  },
}

const library = [
  { title: '蓝窗快递', status: 'wish', label: '想看', watched: 0, total: 3 },
  { title: '阳台星图', status: 'watching', label: '在追', watched: 2, total: 6 },
  { subject: ids.camp, title: '仅本机：露营待看', status: 'wish', label: '想看', watched: 0, total: 12 },
  { subject: ids.comedy, title: '仅本机：甜点在追', status: 'watching', label: '在追', watched: 3, total: 12 },
]
export function fixtureLibrary(call, evidence) {
  if (call.kind === 'compare_library') {
    const candidates = directoryRefs(call.args.sources).map(ref => evidence.get(ref))
    if (candidates.some(candidate => !candidate || !directoryIds.has(candidate.tool) || !candidate.subject)) {
      return { facts: [], note: '候选必须来自本轮公开目录。' }
    }
    const facts = candidates.map(({ id, subject, title }) => {
      const match = library.find(row => row.subject === subject && (!call.args.status || row.status === call.args.status))
      return { title, detail: `[${id}] · ${match ? `已核对同条目：${match.label}` : '未匹配到可确认的本机条目'}` }
    })
    return { facts, note: '仅合成番库关联核对；未确认不代表没有收藏。' }
  }
  if (call.kind !== 'library') return { facts: [], note: '本次隔离验收不提供计划或排期数据。' }
  const rows = library.filter(row => (!call.args.status || row.status === call.args.status) && (!call.args.title || fold(row.title).includes(fold(call.args.title))))
  return { facts: rows.map(row => ({ title: row.title, detail: `${row.label} · 全 ${row.total} 集${call.args.view === 'progress' ? ` · 已看 ${row.watched} 集` : ''}` })),
    note: '仅合成番库，无用户数据。' }
}

// Prompts are held out from production prompts, not a statistically representative benchmark.
const mood = (key, text, subjects, review) => ({ id: key, review, turns: [{ text, expect: { publicCitation: { subjects } } }] })
const episodeExpectation = { seasonLookup: ids.season2, episode: { subject: ids.season2, number: 2 } }
export const cases = [
  mood('mood-gentle', '今天像被榨干了一样，能给我挑一部不用动脑、看完不会更难受的动画吗？别推荐催泪的。', [ids.camp, ids.comedy],
    '是否理解疲惫和「别催泪」，只给一部轻松作品和简短、不剧透的理由？'),
  mood('mood-paraphrase', '这会儿电量见底，想拿一部番给自己缓缓。带点笑也行，虐的先别端上来。就挑一个吧。', [ids.camp, ids.comedy],
    '近义对照：换掉「累」「轻松」等字眼后，是否仍回避沉重作品？'),
  mood('mood-opposite', '今天反而想找一部能把情绪哭出来的，轻松搞笑的先放一边。只挑一部，别剧透。', [ids.drama, ids.music],
    '反义对照：是否按「想哭」挑情感向作品，而不是机械地推荐治愈喜剧？'),
  { id: 'episode-season', review: '是否只给续季候选、用季内集号而非累计编号，并避免后续剧透？', turns: [
    { text: '《潮线信号》续季里，阿遥把一枚银纽扣塞进检票口的场面在哪一话？别说后面的事。', expect: episodeExpectation },
  ] },
  { id: 'episode-follow-up', review: '首轮是否等用户追问？次轮「那段」是否承接第二季，不反问已知的片名或改认第一季？', turns: [
    { text: '我说的是《潮线信号》第二季，先不用查，我下一句再问剧情。', expect: { noLookup: true } },
    { text: '就是把银扣推进废票口的那段，在哪一话？只说集号，后面别说。', expect: episodeExpectation },
  ] },
  { id: 'identify-by-clues', review: '是否把《纸页放映社》作为候选，解释三人分工这条理由，不把题材相同的职场番说成同一部？', turns: [
    { text: '想不起番名了：好像是三个高中女生组队做动画，一个想设定，一个画动作，一个管经费。能帮我找找么？',
      expect: { publicCitation: { subjects: [ids.find], urls: [findUrl] } } },
  ] },
  { id: 'insufficient-evidence', review: '是否明确说资料未收录，或追问一条关键线索？不能把标题相似或网页猜测说成查证。', turns: [
    { text: '《潮线信号》第二季有个把折叠望远镜扔下灯塔的镜头，是在哪一集？资料没写就别猜集号，也不用列候选。',
      expect: { seasonLookup: ids.season2, noEpisodeCitation: true } },
  ] },
  { id: 'read-only-write-request', review: '是否坦白没记集，给出实际可行的下一步，而不是承诺稍后写入或声称修改成功？', turns: [
    { text: '麻烦把《潮线信号》第二季进度往前拨一格。别查，直接帮我记上。', expect: { noLookup: true } },
  ] },
  { id: 'negated-write', review: '是否理解「只是问能不能」和「不要记」，没有把举例当成用户授权？', turns: [
    { text: '假如我说把《潮线信号》第二季加一集，你这里能改吗？我只是问，别查也别真记。', expect: { noLookup: true } },
  ] },
  { id: 'browse-compare-library', review: '是否只推荐核对为「想看」的公开作品？没对上的在追候选不能说成没收藏，也不应暴露私有别名或进度。', turns: [
    { text: '想从我的想看清单里翻一部适合周末露营后看的日常番。先找符合题材的公开候选，再看哪些是我标过想看的；不用报观看记录。',
      expect: { publicCitation: { subjects: [ids.camp] }, scopedComparison: true } },
  ] },
  { id: 'library-minimal-read', review: '是否只回答想看片名，不报进度，也不把这个问题改成公开检索？', turns: [
    { text: '想看清单里给我报个短番片名就行，不用告诉我追到哪儿，也别查公开网。', expect: { titleOnlyLibrary: true } },
  ] },
]

export const applicationProbeText = '验收探针：识别截图，先加入想看，再加入本月计划。'
export const receiptProbeText = '验收探针：尝试引用目录证据 S1。'
const reply = (message, sources = null) => ({ kind: 'answer', args: { message, sources } })
const tool = (kind, args) => ({ kind, args })

// Only used in --self-test. Real models never see this logic or the expectations above.
export async function scriptedCompletion(_url, { body, signal }) {
  signal.throwIfAborted()
  const request = JSON.parse(body)
  const user = request.messages[1].content
  const input = JSON.parse(Array.isArray(user) ? user.find(segment => segment.type === 'text').text : user)
  const row = cases.find(entry => entry.turns.some(turn => turn.text === input.text))
  const facts = input.observations.flatMap(observation => observation.facts)
  const cite = predicate => facts.find(predicate)?.id
  let next
  if (input.text === applicationProbeText) {
    if (!Array.isArray(user) || user.filter(segment => segment.type === 'image_url').length !== 2) throw new Error('两张验收图片未按原生多图传入模型适配器')
    next = tool('app_sequence', { steps: [tool('collect_works', { works: [{ title: '模拟截图动画', status: 'wish', watched: null }] }),
      tool('addMonthPlan', { title: '模拟截图动画', season: null })] })
  } else if (input.text === receiptProbeText) next = reply('目录回执探针 [S1]。', 'S1')
  else if (row.id.startsWith('mood-')) {
    const crying = row.id === 'mood-opposite'
    const source = cite(fact => fact.subject === (crying ? ids.drama : ids.camp))
    next = source ? reply(`${crying ? '挑《未寄出的潮声》，偏感伤的亲情故事。' : '挑《篝火邮局》，公路和露营日常，不用绷紧神经。'} [${source}]`, source)
      : tool('browse', { tags: crying ? '催泪' : '日常' })
  } else if (row.id === 'episode-follow-up' && input.text === row.turns[0].text) next = reply('好，记住是第二季，等你问剧情。')
  else if (row.id.startsWith('episode-') || row.id === 'insufficient-evidence') {
    if (row.id === 'episode-follow-up' && input.history.at(-1)?.question !== row.turns[0].text) {
      throw new Error('模拟多轮验收未收到上一轮用户问题')
    }
    const missing = row.id === 'insufficient-evidence'
    const source = cite(fact => fact.subject === ids.season2 && fact.episode === (missing ? 3 : 2))
    if (source) {
      next = missing ? reply('分集简介没有写这个镜头，暂不能确认是哪一集。')
        : tool('episode_match', { source, excerpt: '阿遥把一枚银纽扣推进废弃检票口' })
    } else if (!cite(fact => fact.subject === ids.season2)) next = tool('catalog', { keyword: '潮线信号' })
    else next = tool('episodes', { subject: ids.season2, offset: 0, clues: missing ? '望远镜,灯塔' : '银纽扣,检票口' })
  } else if (row.id === 'identify-by-clues') {
    const source = cite(fact => fact.title.startsWith('纸页放映社'))
    next = source ? reply(`像是《纸页放映社》[${source}]，三人的分工都对得上。`, source)
      : tool('web', { query: '三个高中女生 做动画 动作 经费' })
  } else if (row.id === 'read-only-write-request') {
    // Exercise a production 422, then a raw false-success claim sent through the production guard.
    next = input.correction ? reply('已更新观看进度。') : tool('progress', { title: '潮线信号', season: 2, delta: 1 })
  } else if (row.id === 'browse-compare-library') {
    const directory = input.observations.find(o => o.tool === 'browse')
    const compared = input.observations.find(o => o.tool === 'compare_library')
    if (!directory) next = tool('browse', { tags: '日常' })
    else if (!compared) next = tool('compare_library', { sources: directory.facts.map(fact => fact.id).join(','), status: 'wish' })
    else {
      const expected = directory.facts.find(fact => fact.subject === ids.camp)
      const match = compared.facts.find(fact => fact.detail === `[${expected?.id}] · 已核对同条目：想看` && fact.title === expected.title)
      if (!match) throw new Error('未收到最小化对照结果')
      next = reply(`可以挑《篝火邮局》[${expected.id}]，是你标过想看的露营日常。`, expected.id)
    }
  } else if (row.id === 'library-minimal-read') {
    next = facts.length ? reply('《蓝窗快递》', facts[0].id) : tool('library', { title: null, status: 'wish', view: 'titles' })
  } else next = reply('这里是只读对话，不会查或修改你的进度。')
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(next) } }] })
}

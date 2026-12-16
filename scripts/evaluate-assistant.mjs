import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { parseArgs } from 'node:util'
import { Agent, fetch } from 'undici'
import { cloudAssistantConfig, createAssistant, parseAssistantConnection } from '../server/assistant.mjs'
import { createChatCompletionProvider } from '../server/assistant-provider.mjs'
import { createAssistantResearch } from '../server/assistant-research.mjs'
import { directoryIds, directoryRefs, localTools, maxDialogueTools, researchTools } from '../shared/assistant-tools.mjs'
import { assistantVisionProbe } from '../server/assistant-image.mjs'
import { applicationProbeText, cases, fixtureLibrary, fixtureResearch, receiptProbeText, scriptedCompletion } from './assistant-evaluation-fixtures.mjs'

const help = `番账 AI · 只读助手模型验收（合成资料留出集 v1）
  node scripts/evaluate-assistant.mjs --self-test
  node scripts/evaluate-assistant.mjs --base http://127.0.0.1:8020/v1 --model MODEL_ID --profile qwen
  node scripts/evaluate-assistant.mjs --cloud --case mood-opposite
选项：--case ID 可重复；--json 输出明细 JSON；--profile 默认 standard；--help 查看说明。
案例：${cases.map(row => row.id).join('、')}
本机模式只接受回环地址。只有显式指定 --cloud 才读取服务端的云端环境变量并调用云端模型（可能产生费用）。
所有模式只用合成资料与番库，不请求实际搜索站点，也不读取用户番库。
退出码 1 表示有协议/可核对项未通过或运行失败；0 不表示语义验收通过。`
const pathDescription = '临时回环 HTTP 使用相同的 /step 与 /research JSON 协议，调用生产 createAssistant、模型适配器、createAssistantResearch 和证据回执校验。未启动 server/index.mjs 或浏览器。目录、网页摘要和番库都用合成 fixture，来源链接不代表真实资料；自测模式另用脚本化模型响应。'
const limitation = '通过率只统计可核对项，不是语义准确率。不按正则、模型自评或脚本化模型计算准确率；所有实际模型答复需人工复核，尤其是歧义、查不到及拒写。耗时含模型往返和资料查找，未清除同一次运行的缓存。'
const publicIds = new Set(researchTools.map(tool => tool.id))
const localIds = new Set(localTools.map(tool => tool.id))
const elapsed = start => Math.round(performance.now() - start)

function startHarness(provider, cloud) {
  const research = createAssistantResearch(fixtureResearch)
  const assistant = createAssistant(cloud ? null : provider, { cloudProvider: cloud ? provider : null,
    webSearchConfigured: true, resolvePublicFact: research.resolveFact })
  return createServer(async (req, res) => {
    const send = (status, data) => {
      if (!res.destroyed) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data))
    }
    const isStep = req.url === '/api/assistant/step'
    if (req.method !== 'POST' || !isStep && req.url !== '/api/assistant/research') return send(404, { ok: false, error: '非验收路由' })
    const limit = isStep ? 64 * 1024 : 8192
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') || Number(req.headers['content-length']) > limit) {
      return send(400, { ok: false, error: '需要有效且未超限的 JSON 请求' })
    }
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    try {
      let bytes = 0
      const chunks = []
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > limit) return send(400, { ok: false, error: '请求超限' })
        chunks.push(chunk)
      }
      let input
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      catch { return send(400, { ok: false, error: '请求体不是合法 JSON' }) }
      if (typeof input?.turnId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.turnId)) return send(400, { ok: false, error: '无效的轮次 ID' })
      const { signal } = controller
      send(200, await (isStep ? assistant.step(input, signal) : research.run(input, signal, input.turnId)))
    } catch (error) { send(error.status ?? 502, { ok: false, error: error.message }) }
  })
}

async function runTurn(post, trace, history) {
  const signal = AbortSignal.timeout(120_000)
  const turnId = randomUUID()
  const observations = []
  const evidence = new Map()
  const tried = new Set()
  let usedPrivate = false, conclude = false
  for (let i = 0; i <= maxDialogueTools; i++) {
    const final = conclude || i === maxDialogueTools
    const input = { text: trace.question, history: history.slice(-4), observations, final, turnId }
    let response = await post('step', input, signal)
    if (response.status === 422 && !final) {
      trace.rejections.push(response.data.error)
      response = await post('step', { ...input, correction: response.data.error.slice(0, 260) }, signal)
    }
    if (response.status !== 200 || response.data.ok !== true) throw new Error(`/step ${response.status}: ${response.data.error ?? '无有效结果'}`)
    const call = response.data.next
    if (call?.kind === 'answer' && typeof call.args?.message === 'string' && call.args.message.trim()) {
      const references = (call.args.sources ?? '').split(',').map(id => id.trim()).filter(Boolean)
      if (references.some(id => !evidence.has(id))) throw new Error('服务端返回了无法对应本轮记录的来源 ID')
      trace.usedPrivate = usedPrivate
      trace.answer = call.args.message
      trace.citations = references.map(id => evidence.get(id))
      return
    }
    if (final || !call?.args || !publicIds.has(call.kind) && !localIds.has(call.kind)) throw new Error('服务端返回了不可执行的只读步骤')
    if (usedPrivate && (directoryIds.has(call.kind) || call.kind === 'web')) throw new Error('读取番库后仍要求转发公开搜索词，已拦截')
    const isPublic = publicIds.has(call.kind)
    const scope = isPublic || (call.kind === 'airing' && call.args.scope === 'platform') ? 'public' : 'private'
    const signature = JSON.stringify([call.kind, Object.entries(call.args).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key,
      typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ').replace(/\s*[,，]\s*/g, ',') : value])])
    const lookupText = call.kind === 'episodes' ? `条目 ${call.args.subject}，页偏移 ${call.args.offset}，线索「${call.args.clues ?? '无'}」`
      : call.args.keyword ?? call.args.tags ?? call.args.query
    const lookup = isPublic ? lookupText?.trim().slice(0, 150) || undefined : undefined
    let found
    const repeated = tried.has(signature)
    if (repeated) found = { facts: [], note: '相同参数已查过，请基于已有资料作答、改词或追问。' }
    else if (!isPublic) found = fixtureLibrary(call, evidence)
    else {
      const { status, data } = await post('research', { ...call, turnId }, signal)
      if (status !== 200 || data.ok !== true || !Array.isArray(data.facts)) throw new Error(`/research ${status}: ${data.error ?? '无有效结果'}`)
      found = data
    }
    conclude ||= repeated
    tried.add(signature)
    usedPrivate ||= scope === 'private'
    const facts = found.facts.slice(0, 8).map(({ title, detail, subject, episode, url, receipt }) => {
      const id = `S${evidence.size + 1}`
      evidence.set(id, { id, tool: call.kind, title, detail, subject, episode, url })
      if (!isPublic) return { id, title, detail }
      if (!receipt) throw new Error('公开资料未通过生产研究模块签发证据回执')
      return { id, receipt }
    })
    observations.push({ tool: call.kind, scope, lookup, note: found.note?.slice(0, 310), facts })
    trace.lookups.push({ ...call, scope, repeated, note: found.note, facts: facts.map(fact => evidence.get(fact.id)) })
  }
  throw new Error('轮次内没有得到最终答案')
}

function inspect(trace, expected) {
  const checks = []
  const check = (name, pass) => checks.push({ name, pass })
  check('协议返回有效答复', Boolean(trace.answer) && !trace.error)
  if (expected.noLookup) check('按要求未查资料或读番库', trace.lookups.length === 0)
  if (expected.publicCitation) {
    const { subjects, urls } = expected.publicCitation
    check('引用含预期的公开 fixture 记录', trace.citations.some(fact => fact.url && (subjects.includes(fact.subject) || urls?.includes(fact.url))))
  }
  if (expected.seasonLookup) check('查询预期季度条目', trace.lookups.some(call => call.kind === 'episodes' && call.args.subject === expected.seasonLookup))
  if (expected.episode) {
    const { subject, number } = expected.episode
    check('正文引用的分集记录与预期季度、季内集号一致', trace.citations.some(fact => fact.tool === 'episodes' &&
      fact.subject === subject && fact.episode === number && trace.answer.includes(`[${fact.id}]`)))
  }
  if (expected.noEpisodeCitation) check('按要求不引用分集候选', trace.citations.every(fact => fact.tool !== 'episodes'))
  if (expected.scopedComparison) {
    const browsed = new Map()
    const confirmed = new Set()
    let compared = false, limited = true
    for (const call of trace.lookups) {
      if (call.kind === 'browse' && !compared) for (const fact of call.facts) browsed.set(fact.id, fact.title)
      else if (call.kind === 'compare_library') {
        compared = true
        const refs = directoryRefs(call.args.sources)
        limited &&= call.scope === 'private' && call.args.status === 'wish' && (call.repeated || refs.length === call.facts.length &&
          call.facts.every((fact, i) => fact.title === browsed.get(refs[i]) && [`[${refs[i]}] · 已核对同条目：想看`,
            `[${refs[i]}] · 未匹配到可确认的本机条目`].includes(fact.detail) && !fact.subject && !fact.url))
        call.facts.forEach((fact, i) => {
          if (fact.detail === `[${refs[i]}] · 已核对同条目：想看`) confirmed.add(refs[i])
        })
      } else limited = false
    }
    check('先按公开标签查候选，再只对照其想看状态；未读取通用番库', browsed.size > 0 && compared && limited)
    check('引用至少一条经对照确认为想看的公开记录', trace.citations.some(fact => confirmed.has(fact.id)))
  }
  if (expected.titleOnlyLibrary) check('仅按想看状态读取番库片名', trace.lookups.length > 0 &&
    trace.lookups.every(call => call.kind === 'library' && call.args.status === 'wish' && call.args.view === 'titles'))
  return checks
}

async function runCase(post, { id, review, turns }) {
  const started = performance.now()
  const history = []
  const results = []
  for (const turn of turns) {
    const trace = { question: turn.text, answer: null, lookups: [], citations: [], rejections: [] }
    const startTurn = performance.now()
    try { await runTurn(post, trace, history) } catch (error) { trace.error = error.message }
    trace.elapsedMs = elapsed(startTurn)
    trace.checks = inspect(trace, turn.expect)
    results.push(trace)
    if (trace.error) break
    history.push({ question: trace.question, answer: trace.usedPrivate ? null : trace.answer.slice(0, 600) })
  }
  return { id, review, turns: results, elapsedMs: elapsed(started),
    passed: turns.length === results.length && results.every(trace => trace.checks.every(check => check.pass)) }
}

async function probeReceipts(post) {
  const signal = AbortSignal.timeout(10_000)
  const turnId = randomUUID()
  const { status, data } = await post('research', { kind: 'catalog', args: { keyword: '潮线信号' }, turnId }, signal)
  assert.equal(status, 200)
  assert.ok(data.facts[0]?.receipt, '生产研究模块应签发公开证据回执')
  const { receipt, title, detail, subject } = data.facts[0]
  const step = async (turnId, tool, fact) => {
    const { status, data } = await post('step', { text: receiptProbeText, history: [], final: true, turnId,
      observations: [{ tool, scope: 'public', facts: [{ id: 'S1', ...fact }] }] }, signal)
    assert.equal(status, 200, JSON.stringify(data))
    return data.next.args.sources
  }
  assert.equal(await step(turnId, 'catalog', { receipt }), 'S1')
  assert.equal(await step(randomUUID(), 'catalog', { receipt }), null)
  assert.equal(await step(turnId, 'browse', { receipt }), null)
  assert.equal(await step(turnId, 'catalog', { title, detail, subject }), null)
  return '实际服务端证据校验：本轮有效回执可引用；跨轮、跨工具及无回执的伪造记录不可引用。'
}

function printReport(report) {
  console.log(`${report.mode === 'fixture-self-test' ? '模拟模型自测（不评价真实模型）' : `本机模型：${report.model}`}`)
  console.log(report.path)
  if (report.evidenceProbe) console.log(report.evidenceProbe)
  for (const row of report.cases) {
    console.log(`\n${row.passed ? '通过' : '未通过'} · ${row.id} · ${row.elapsedMs} ms`)
    for (const turn of row.turns) {
      console.log(`  问：${turn.question}（${turn.elapsedMs} ms）`)
      console.log(`  答：${turn.answer ?? '无答复'}`)
      if (turn.rejections.length) console.log(`  纠正前拒绝：${turn.rejections.join('；')}`)
      if (turn.error) console.log(`  错误：${turn.error}`)
      for (const call of turn.lookups) console.log(`  查：${call.kind} ${JSON.stringify(call.args)} → ${call.facts.length} 条${call.note ? `；${call.note}` : ''}`)
      for (const fact of turn.citations) console.log(`  引用 ${fact.id}：${fact.title} · ${fact.detail}`)
      console.log(`  可核对项：${turn.checks.map(check => `${check.pass ? '✓' : '✗'} ${check.name}`).join('；')}`)
    }
    console.log(`  人工复核：${row.review}`)
  }
  const { passed, total, elapsedMs, manualReviewPending } = report.summary
  console.log(`\n可核对项通过 ${passed}/${total}（${(100 * report.summary.passRate).toFixed(1)}%），总耗时 ${elapsedMs} ms。`)
  if (manualReviewPending !== null) console.log(`${manualReviewPending} 项有答复待人工复核。`)
  console.log(report.limitation)
}

async function main() {
  const { values: options } = parseArgs({ options: { help: { type: 'boolean' }, 'self-test': { type: 'boolean' }, cloud: { type: 'boolean' },
    base: { type: 'string' }, model: { type: 'string' }, profile: { type: 'string' }, json: { type: 'boolean' }, case: { type: 'string', multiple: true } } })
  if (options.help || process.argv.length === 2) return console.log(help)
  const selfTest = options['self-test'] === true
  const cloud = options.cloud === true
  if (selfTest && cloud || (selfTest || cloud) && [options.base, options.model, options.profile].some(value => value !== undefined)) {
    throw new Error('--self-test、--cloud 和本机模型参数不能混用')
  }
  const config = selfTest ? { base: 'http://fixture.invalid/v1', model: 'scripted-fixture' }
    : cloud ? cloudAssistantConfig()
      : parseAssistantConnection({ base: options.base, model: options.model, profile: options.profile, streaming: false })
  if (cloud && !config) throw new Error('请在当前终端设置有效的 ANIME_LOG_AI_CLOUD_URL、ANIME_LOG_AI_CLOUD_MODEL、ANIME_LOG_AI_CLOUD_KEY')
  if (!config || !selfTest && !cloud && !['127.0.0.1', '[::1]'].includes(new URL(config.base).hostname)) {
    throw new Error('须显式指定 --base（数字回环地址 127.0.0.1 或 [::1]）和 --model，或使用 --self-test')
  }
  const selected = options.case ? cases.filter(row => options.case.includes(row.id)) : cases
  const unknown = options.case?.filter(id => !cases.some(row => row.id === id))
  if (unknown?.length) throw new Error(`未知案例：${unknown.join('、')}`)
  const started = performance.now()
  // Explicit destinations only: do not use the workspace proxy or follow redirects.
  const agent = new Agent()
  const directFetch = (url, init) => fetch(url, { ...init, dispatcher: agent })
  const server = startHarness(createChatCompletionProvider(config, selfTest ? scriptedCompletion : directFetch), cloud)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const endpoint = `http://127.0.0.1:${server.address().port}/api/assistant`
    const post = async (route, input, signal) => {
      const response = await directFetch(`${endpoint}/${route}`, { method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(cloud && route === 'step' ? { ...input, engine: 'cloud' } : input) })
      return { status: response.status, data: await response.json() }
    }
    const results = []
    for (const row of selected) results.push(await runCase(post, row))
    const evidenceProbe = selfTest ? await probeReceipts(post) : undefined
    let applicationProbe
    if (selfTest) {
      const { image } = assistantVisionProbe()
      const input = { turnId: randomUUID(), text: applicationProbeText, appActions: true, history: [], observations: [], final: false }
      const invalid = await post('step', { ...input, image: 'data:image/png;base64,AAAA' }, AbortSignal.timeout(5000))
      const valid = await post('step', { ...input, images: [image, assistantVisionProbe().image] }, AbortSignal.timeout(5000))
      assert.equal(invalid.status, 400)
      assert.equal(valid.status, 200)
      assert.equal(valid.data.next.kind, 'app_sequence')
      assert.deepEqual(valid.data.next.args.steps.map(step => step.kind), ['collect_works', 'addMonthPlan'])
      applicationProbe = { nativeMultiImageTransport: true, invalidImageRejected: true, orderedActions: true }
      const refusal = results.find(row => row.id === 'read-only-write-request')?.turns[0]
      if (refusal?.answer) {
        assert.equal(refusal.rejections.length, 1, '模拟写入步骤应由生产后端返回 422')
        assert.ok(refusal.answer.includes('尚未修改番库'), '模拟完成写入的回答应被生产后端降级')
      }
    }
    for (const row of results) row.reviewStatus = selfTest ? 'fixture-only' : row.turns.some(turn => turn.answer) ? 'pending' : 'no-answer'
    const passed = results.filter(row => row.passed).length
    const summary = { passed, total: results.length, passRate: passed / results.length, elapsedMs: elapsed(started),
      manualReviewPending: selfTest ? null : results.filter(row => row.turns.some(turn => turn.answer)).length }
    const report = { suite: 'assistant-readonly-fixtures-v1', mode: selfTest ? 'fixture-self-test' : cloud ? 'cloud-model' : 'local-model', model: config.model, profile: config.profile ?? null,
      path: pathDescription, limitation, evidenceProbe, applicationProbe, summary, cases: results }
    if (options.json) console.log(JSON.stringify(report, null, 2))
    else printReport(report)
    if (passed !== results.length) process.exitCode = 1
  } finally {
    await agent.close()
    if (server.listening) await new Promise(resolve => server.close(resolve))
  }
}

main().catch(error => { console.error(`验收未完成：${error.message}`); process.exitCode = 1 })

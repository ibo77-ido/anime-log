// 仅生成待采集材料。只创建新的目标目录，不取样、不联网、不连接设备。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { kinds } from './cases.mjs'
import { relationScenarios, comparisonTasks } from './prepare-r8-relations.mjs'

const { values } = parseArgs({ options: { out: { type: 'string' } } })
assert(values.out, '用法：node scripts/media-lab/prepare-r8-external.mjs --out 新目录')
const out = resolve(values.out)
mkdirSync(out)

function json(name, data) {
  writeFileSync(join(out, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
}

function env() {
  return { useCase: null, appVersion: null, buildManifest: null, entrySha256: null,
    client: null, clientVersion: null, date: null, timeZone: null, network: null, region: null }
}

const quotas = [['热门', 25], ['近期', 20], ['长尾', 25], ['别名', 15], ['版本', 15]]
const sequence = (i, size = 3) => String(i + 1).padStart(size, '0')
const categoryCodes = {
  电影: 'movie', 电视剧: 'series', 纪录片: 'documentary', 综艺: 'variety', 小说: 'novel', 漫画: 'manga',
}
for (const kind of kinds) {
  const code = categoryCodes[kind]
  assert(code, '未知分类')
  const groups = quotas.flatMap(([group, count]) => Array(count).fill(group))
  const labels = groups.map((group, i) => ({
    id: `${code}-${sequence(i)}`, kind, group, query: null, target: null,
    expected: [], acceptedVersions: [], excludedVersions: [], evidence: null, independentReview: null,
  }))
  json(`EXT-01-${code}-labels.blank.json`, labels)
  const targets = Array.from({ length: 50 }, (_, i) => ({
    id: `${code}-${sequence(i)}`, kind, region: null, target: null, evidence: null, pages: [],
  }))
  json(`EXT-02-${code}-labels.blank.json`, targets)
  json(`EXT-02-${code}-run.blank.json`, { digest: null, rows: targets.map(({ id }) => ({ id, links: null })) })
}

json('EXT-01-run-register.blank.json', { cases: kinds.map(kind => ({
  ...env(), kind, labelsSha256: null, frozenDigest: null, frozenOn: null, labelerCode: null, reviewerCode: null,
  jobsDigest: null, primary: null, mirrors: null, baselineSources: [], failoverSources: [],
  baseline: null, failover: null, retryDiagnostics: [],
})) })

json('EXT-02-landing-register.blank.json', { ...env(), kind: null, frozenDigest: null, reviewerCode: null, entries: [] })
json('EXT-03-availability.blank.json', { start: null, networks: ['A', 'B'], perDay: null, rows: [] })
json('EXT-03-campaign-register.blank.json', {
  timeZone: 'Asia/Shanghai', startDate: null, endDate: null, frozenOn: null, perDay: null,
  windows: env(), androidPwa: env(), independentNetworkConfirmation: [{ code: 'A', accessType: null, independenceEvidence: null },
    { code: 'B', accessType: null, independenceEvidence: null }], dailySlotPlan: [], anonymousTargetSchedule: [],
  exceptions: [],
})

const deviceCases = [
  ['L01', 'installed-associated'], ['L02', 'not-installed'], ['L03', 'installed-association-off'],
  ['L04', 'invalid-official-landing'], ['L05', 'private-link-cancel'],
  ['D01', 'standalone-cold-start-and-offline-recovery'],
  ['D02', 'version-progress-and-undo'], ['A01', 'talkback'],
  ['A02', 'physical-soft-keyboard-and-ime'], ['A03', 'system-font-and-display-scale'],
  ['A04', 'windows-reader-and-keyboard'],
]
json('EXT-04-device-and-accessibility.blank.json', {
  device: { ...env(), modelClass: null, systemVersion: null, pwaStandalone: null,
    readerVersion: null, fontScale: null, displayScale: null, inputMethod: null },
  rows: deviceCases.map(([id, scenario]) => ({
    id, scenario, kind: null, platform: null, host: null, fixtureCode: null,
    expected: null, observed: null, fallback: null, progressBefore: null, progressAfter: null,
    result: null, reason: null, evidenceRef: null,
  })),
})

execFileSync(process.execPath, [
  fileURLToPath(new URL('./usability.mjs', import.meta.url)), '--blank', join(out, 'EXT-05-usability.blank.json'),
], { stdio: 'inherit' })
json('EXT-05-campaign-register.blank.json', {
  ...env(), eligibility: null, neutralScript: null, pairedTimeLimitMs: null, testEnvironment: null,
  entries: [], oneWeekFollowUps: [],
})

const relationLabels = relationScenarios.flatMap((scenario, s) => Array.from({ length: 8 }, (_, i) => ({
  id: `R${sequence(s * 8 + i, 2)}`, scenario, from: null, to: null, relation: null, direction: null,
  evidence: null, independentReview: null, answerable: null, core: null, allowedActions: [],
})))
json('EXT-06-relation-labels.blank.json', relationLabels)
json('EXT-06-relation-run.blank.json', { digest: null, rows: relationLabels.map(({ id }) => ({
  id, outcome: null, dangerous: null, returnLost: null, observed: null, reason: null,
})) })
json('EXT-06-view-comparison.blank.json', {
  build: null, plannedParticipants: null, tasks: comparisonTasks.map(id => ({ id, versionA: null, versionB: null })),
  rows: [],
})
json('EXT-06-campaign-register.blank.json', {
  ...env(), frozenDigest: null, frozenOn: null, labelerCode: null, reviewerCode: null,
  exclusionsReviewed: null, comparisonProtocolFrozenOn: null, failureEvidence: [],
})

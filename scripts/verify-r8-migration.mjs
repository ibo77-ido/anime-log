// node scripts/verify-r8-migration.mjs。仅运行隔离 dist，复用回环拦截、临时 Chromium 和原生九表读取。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  byId, button, first, main, original, recordId, scenario, shown, snapshot, snapshotTables, stamp, text,
} from './r7-browser.mjs'

const tables = [...snapshotTables, 'graves']
const read = page => snapshot(page, tables)
const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex')
const buffered = data => ({ name: '来源快照.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
const dialog = page => page.locator('dialog.move-wizard')
const settings = page => page.getByRole('dialog', { name: '设置', exact: true })

async function openData(page) {
  await button(page.getByRole('navigation', { name: '入口' }), '设置').click()
  await settings(page).getByRole('tab', { name: '数据', exact: true }).click()
}

async function preview(page, file) {
  const wizard = dialog(page)
  if (!await wizard.isVisible()) await button(settings(page), '恢复').click()
  await wizard.locator('input[type=file]').setInputFiles(file)
  await button(wizard, '查看恢复预览').click()
  await shown(wizard.getByRole('table', { name: '恢复预览' }))
  return wizard
}

// 只对运行器创建的临时库模拟 B 端落笔。读写按主键，预期值独立构造，不复用产品合并计算。
async function editLocal(page, rows) {
  await page.evaluate(async rows => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('anime-log')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(Object.keys(rows), 'readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
        for (const [table, row] of Object.entries(rows)) tx.objectStore(table).put(row)
      })
    } finally { db.close() }
  }, rows)
}

function samplePair(before) {
  const novel = byId(before.mediaShelf, recordId('old'))
  const movie = byId(before.mediaShelf, recordId('movie'))
  const animation = byId(before.seasons, 's_first')
  const plan = { id: 'plan_read', target: original, day: '2027-01-02', updatedAt: stamp }
  const edge = { id: 'edge_read', from: first, to: original, kind: 'adaptation', status: 'confirmed', source: 'user', evidence: '书末说明', updatedAt: stamp }
  const local = {
    personalPlans: plan, relations: edge,
    recordEvents: { id: 'event_read', recordId: novel.id, occurredAt: novel.progressAt, updatedAt: novel.progressAt,
      before: { ...novel.position, number: 5 }, after: novel.position },
    recordStates: { id: novel.id, intent: 'doing', release: 'ongoing', updatedAt: stamp },
  }
  const season = { ...animation, watchedEps: 9, progressAt: stamp, updatedAt: stamp, lastWatchedAt: stamp, airingWeekdayAt: stamp }
  const log = { id: 'l_move', seasonId: animation.id, fromEp: 8, toEp: 9, at: stamp, source: 'tap' }
  const added = { ...novel, id: 'media_more01', edition: '校订本', position: { ...novel.position, number: 1 } }
  const older = { ...novel, progressAt: novel.progressAt - 1, position: { ...novel.position, number: 3 } }
  const removed = { ...movie, deletedAt: stamp }
  const incoming = {
    app: 'anime-log', version: 2, exportedAt: stamp, works: [byId(before.works, animation.workId)], seasons: [season], logs: [log],
    graves: [{ id: 's_second', kind: 'season', at: stamp }, { id: 's_side', kind: 'season', at: 1 }],
    mediaShelf: [older, added, removed], journal: {
      personalPlans: [{ ...plan, day: '2026-12-31', updatedAt: stamp - 10 }],
      relations: [{ ...edge, status: 'ignored', updatedAt: stamp - 10 }], recordEvents: [], recordStates: [],
    },
  }
  const expected = structuredClone(before)
  expected.seasons = before.seasons.filter(row => row.id !== 's_second').map(row => row.id === animation.id ? season : row)
  expected.mediaShelf = [added, ...before.mediaShelf.map(row => row.id === movie.id ? removed : row)]
  expected.logs.push(log)
  expected.graves = incoming.graves
  for (const [key, row] of Object.entries(local)) expected[key] = [row]
  for (const rows of Object.values(expected)) rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { local, incoming, expected }
}

async function exercise({ p, step, shot, restart, width }) {
  const { local, incoming, expected } = samplePair(await read(p))
  await editLocal(p, local)
  const prior = await read(p)
  const file = buffered(incoming)
  const wizard = dialog(p)
  const confirm = button(wizard, '确认合并')
  const acknowledgement = wizard.getByRole('checkbox')
  await step('断网、损坏文件与退出', '不凭打开时间伪造同步成功，失败时允许重新选择，九表不变', async () => {
    await openData(p)
    const sync = settings(p).locator('.peer-sync')
    await text(sync, '最近成功 暂无记录')
    await p.route('**/api/peer/room', route => route.abort('internetdisconnected'))
    await button(sync, '发起').click()
    await text(sync.getByRole('alert'), '连不上同步服务')
    await button(sync, '知道了').click()
    await text(sync, '（失败）')
    await button(settings(p), '恢复').click()
    await wizard.locator('input[type=file]').setInputFiles({ ...file, buffer: Buffer.from('{') })
    await text(wizard.getByRole('alert'), '无法读取')
    assert(await button(wizard, '查看恢复预览').isDisabled())
    await preview(p, file)
    await text(wizard, '最近成功 暂无记录')
    await text(wizard, '（失败）')
    await text(wizard, '来源快照')
    await text(wizard, '当前资料库')
    await wizard.getByText('删除冲突（1）').click()
    await text(wizard, '删除后又有修改，保留在库记录')
    await shown(wizard.getByText('移除的季度（1）'))
    await shown(wizard.getByText('移除的影视与阅读记录（1）'))
    assert(await confirm.isDisabled())
    await shot('preview')
    await wizard.getByText('影视与阅读版本对照（2）').click()
    await text(wizard, '保留本机进度')
    await text(wizard, '校订本')
    await wizard.getByText('个人记录对照（2）').click()
    await text(wizard, '保留本机日程计划')
    await text(wizard, '保留本机个人关系')
    await wizard.getByText('采用备份观看进度（1）').click()
    await text(wizard, '合并后已看 9 集')
    await wizard.getByText('影视与阅读版本对照（2）').evaluate(el => el.scrollIntoView({ block: 'center' }))
    await shot('versions')
    assert.deepEqual(await read(p), prior)
    await p.keyboard.press('Escape')
    await wizard.waitFor({ state: 'hidden' })
    assert.deepEqual(await read(p), prior)
    return { tables: tables.length, beforeAndAfter: digest(prior) }
  })
  await step('来源文件被替换', '重读失败或来源内容改变，拒绝使用旧预览并支持重选', async () => {
    await mkdir('logs/r7', { recursive: true })
    const path = join(await mkdtemp('logs/r7/move-'), 'source.json')
    await writeFile(path, file.buffer, { flag: 'wx' })
    await preview(p, path)
    await writeFile(path, JSON.stringify({ ...incoming, logs: [] }))
    await acknowledgement.check()
    await confirm.click()
    await text(wizard.getByRole('alert'), '来源备份已变化')
    assert(await button(wizard, '查看恢复预览').isDisabled())
    assert.deepEqual(await read(p), prior)
  })
  await step('本机计划被修改', '过期预览未写入，自动重新预览，必须再次确认', async () => {
    await preview(p, file)
    await acknowledgement.check()
    const changed = { ...local.personalPlans, day: '2027-01-03', updatedAt: stamp + 1 }
    await editLocal(p, { personalPlans: changed })
    expected.personalPlans = [changed]
    await confirm.click()
    await text(wizard.getByRole('alert'), '本机番库在预览后有变动')
    assert(await confirm.isDisabled())
    assert.deepEqual(await read(p), { ...prior, personalPlans: [changed] })
    await shot('stale')
  })
  await step('明确确认恢复', 'A 的第 9 集与删除记录、B 的两译本、个人计划和关系均如预览', async () => {
    await acknowledgement.check()
    await confirm.click()
    await text(wizard, '已逐条核对九张表')
    await text(wizard, '有项目待核对')
    assert.deepEqual(await read(p), expected)
    await shot('result')
    return { counts: Object.fromEntries(tables.map(t => [t, expected[t].length])), sha256: digest(expected) }
  })
  await step('关闭并重启，重复合并与旧文件重放', '九表字段、事件与墓碑一致，已移除书架与季度不复活', async () => {
    const reopened = await restart()
    assert.deepEqual(await read(reopened), expected)
    await openData(reopened)
    await text(settings(reopened).locator('.peer-sync'), '（失败）')
    const old = { app: 'anime-log', version: 1, works: incoming.works,
      seasons: [{ ...byId(prior.seasons, 's_second'), airingWeekdayAt: 1 }], logs: [], mediaShelf: [byId(prior.mediaShelf, recordId('movie'))] }
    for (const source of [file, buffered(old)]) {
      const retry = await preview(reopened, source)
      if (source !== file) await text(retry, '导出时间 未知')
      await button(retry, '确认合并').click()
      await text(retry, '已逐条核对九张表')
      assert.deepEqual(await read(reopened), expected)
      await button(retry, '关闭搬家向导').click()
    }
    await button(settings(reopened), '关闭设置').click()
    return { width, tables: tables.length, reopens: 1, replays: 2, sha256: digest(await read(reopened)) }
  })
}

scenario('R8-migration-phone', 'covered', exercise, 320, 'dark', 'reduce', true)
scenario('R8-migration-desktop', 'covered', exercise, 1366, 'light', 'no-preference', true)
await main()

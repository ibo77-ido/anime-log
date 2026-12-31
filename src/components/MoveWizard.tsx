import AskAssistant from '@/components/AskAssistant'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react'
import { buildSnapshot, type Snapshot } from '@/lib/backup'
import { downloadBackup, readBackupFile, type CheckedBackup } from '@/lib/backupFile'
import {
  applyMigration, auditMigration, backupCounts, LIBRARY_ROWS, MigrationChangedError, MigrationSourceChangedError,
  planMigration, type MigrationPlan,
} from '@/lib/migration'
import { readLastSync, syncReady } from '@/lib/sync'
import { peerHistoryLabel, readPeerHistory } from '@/lib/peer'
import { STATUS_LABEL } from '@/types'
import './moveWizard.css'

export type MoveStart = 'choose' | 'export' | 'receive'

type SelectedBackup = CheckedBackup & { file: File }
type Audit = Awaited<ReturnType<typeof auditMigration>>
type Step = 'choose' | 'export' | 'receive' | 'preview' | 'result'

interface Props {
  start: MoveStart
  onClose: () => void
  onOpenLibrary: (target?: { workId: string; seasonId?: string }) => void
}

function BackupScope() {
  return <details className="move-details">
    <summary>备份包含哪些数据？</summary>
    <p>作品、季度、观看记录、续看位置、手动更新日、影视与阅读进度、已核实的平台作品页、已移入回收站的作品及删除记录随文件迁移。新版备份还包含个人关系、日程计划、进度事件及意愿与发行状态。</p>
    <p>单季回收站里的恢复副本、月计划、抽卡、周历手选列表、导入草稿、B 站登录和同步口令留在原设备。</p>
  </details>
}

function Counts({ snapshot }: { snapshot: Snapshot }) {
  const { active, trash } = backupCounts(snapshot)
  return <>
    <p className="move-counts">{active.works} 部作品 · {active.seasons} 个季度 · {active.logs} 条观看记录 · {active.mediaShelf} 条影视 / 阅读记录</p>
    {trash.works > 0 && <p className="move-muted">另有 {trash.works} 部回收站作品、{trash.seasons} 个关联季度、{trash.logs} 条关联观看记录。</p>}
    {trash.mediaShelf > 0 && <p className="move-muted">另有 {trash.mediaShelf} 条已移除的影视 / 阅读记录。</p>}
  </>
}

function Details({ title, entries }: { title: string; entries: ReactNode[] }) {
  const [open, setOpen] = useState(false)
  if (!entries.length) return null
  return <details className="move-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}（{entries.length}）</summary>
    {open && <ul>{entries.map((entry, index) => <li key={index}>{entry}</li>)}</ul>}
  </details>
}

const STEP_LABELS = { choose: '选择设备', export: '1 / 4 · 旧设备导出', receive: '2 / 4 · 新设备校验', preview: '3 / 4 · 确认恢复', result: '4 / 4 · 核对结果' }
const TITLES = { choose: '换设备搬家', export: '导出旧设备的番库', receive: '选择番账备份', preview: '查看恢复预览', result: '搬家核对' }
const formatTime = (value: number | null) => value === null ? '未知' : new Date(value).toLocaleString('zh-CN')

export default function MoveWizard({ start, onClose, onOpenLibrary }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const [step, setStep] = useState<Step>(start)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [source, setSource] = useState<Snapshot | null>(null)
  const [download, setDownload] = useState('')
  const [selected, setSelected] = useState<SelectedBackup | null>(null)
  const [plan, setPlan] = useState<MigrationPlan | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [audit, setAudit] = useState<Audit | null>(null)

  useLayoutEffect(() => {
    const element = dialog.current!
    const previous = document.activeElement as HTMLElement | null
    element.showModal()
    return () => { element.close(); previous?.focus({ preventScroll: true }) }
  }, [])

  useLayoutEffect(() => {
    if (dialog.current) dialog.current.scrollTop = 0
    heading.current?.focus({ preventScroll: true })
  }, [step])

  async function run(operation: () => Promise<void>, errorPrefix = '') {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try { await operation() }
    catch (e) { setError(errorPrefix + (e instanceof Error ? e.message : String(e))) }
    finally { pending.current = false; setBusy(false) }
  }

  const go = (next: Step) => { setError(''); setStep(next) }
  const close = () => { if (!pending.current) onClose() }

  const loadSource = () => {
    go('export')
    void run(async () => setSource(await buildSnapshot()), '无法读取当前番库。')
  }

  const exportBackup = () => void run(async () => {
    const file = await downloadBackup()
    if (step === 'export') setSource(file.snapshot)
    setDownload(file.name)
  }, '无法导出备份。')

  const selectFile = (file: File) => void run(async () => {
    setSelected(null)
    setPlan(null)
    setConfirmed(false)
    const backup = await readBackupFile(file)
    setSelected({ ...backup, file })
  })

  const preview = () => void run(async () => {
    if (!selected) return
    setPlan(await planMigration(selected.snapshot))
    setConfirmed(false)
    setDownload('')
    go('preview')
  }, '无法计算恢复预览。')

  const verify = async (current: MigrationPlan) => {
    try { setAudit(await auditMigration(current)) }
    catch { setError('暂时读不到恢复后的番库。请重试核对。') }
  }

  const confirm = () => void run(async () => {
    if (!plan || !selected || (destructive && !confirmed)) return
    try {
      // 选择后文件可能被覆盖或移动。先读文件，再进入本机九表写事务。
      const current = await readBackupFile(selected.file).catch(() => { throw new MigrationSourceChangedError() })
      if (current.exportedAt !== selected.exportedAt || current.verified !== selected.verified) throw new MigrationSourceChangedError()
      // 旧备份没有时间戳，解析时的本机时间不属于来源内容。
      await applyMigration(plan, { ...current.snapshot, exportedAt: plan.incoming.exportedAt })
    } catch (e) {
      if (e instanceof MigrationSourceChangedError) {
        setSelected(null)
        setConfirmed(false)
        setPlan(null)
        go('receive')
        setError(e.message)
        return
      }
      if (!(e instanceof MigrationChangedError)) throw e
      setConfirmed(false)
      setDownload('')
      go('receive')
      setPlan(await planMigration(plan.incoming))
      setStep('preview')
      setError(e.message)
      return
    }
    setAudit(null)
    go('result')
    await verify(plan)
  })

  const removed = plan?.removed
  const destructive = !!removed && Object.values(removed).some(rows => rows.length > 0)
  const hasDifferences = !!(audit?.differences.length || plan?.excluded.length || plan?.conflicts.length || plan?.identities.length)

  return <dialog className="merge-confirm move-wizard" ref={dialog} aria-labelledby="move-title"
    onCancel={e => { e.preventDefault(); close() }}>
    <header className="move-head">
      <div>
        {step !== 'choose' && <p className="move-step">{STEP_LABELS[step]}</p>}
        <AskAssistant modal scope={{kind:'native',label:`搬家 · ${TITLES[step]}`,ids:[]}} /><h2 id="move-title" tabIndex={-1} ref={heading}>{TITLES[step]}</h2>
      </div>
      <button className="merge-close" type="button" aria-label="关闭搬家向导" disabled={busy} onClick={close}>×</button>
    </header>
    {error && <p className="move-warning" role="alert">{error}</p>}

    {step === 'choose' && <>
      <p className="move-muted">换电脑、浏览器或访问地址时，可以用一份文件把番库和观看进度带过去。</p>
      <div className="move-choices">
        <button type="button" onClick={loadSource}><ArrowDownToLine size={19} aria-hidden="true" /><span><b>我在旧设备</b><small>导出一份番账备份</small></span></button>
        <button type="button" onClick={() => go('receive')}><ArrowUpFromLine size={19} aria-hidden="true" /><span><b>我在新设备</b><small>用已有备份恢复番库</small></span></button>
      </div>
    </>}

    {step === 'export' && <>
      <p className="move-muted">当前资料库 · 本机番库</p>
      {source && <Counts snapshot={source} />}
      <BackupScope />
      {download && <div className="move-note" role="status">
        <strong>已发起下载</strong><span className="move-file">{download}</span>
        <span>导出时间 {formatTime(source?.exportedAt ?? null)}</span>
        <span>在浏览器下载记录中找到该文件，传到新设备，再选「我在新设备」。核对前请保留旧设备的番库。</span>
      </div>}
      <div className="move-actions">
        <button className="data-btn" disabled={busy} onClick={() => { setDownload(''); go('choose') }}>返回</button>
        <button className="data-btn primary" disabled={busy} onClick={exportBackup}>下载番账备份</button>
      </div>
    </>}

    {step === 'receive' && <>
      <p className="move-muted">选择旧设备导出的 JSON。可以在下载记录中搜索「番账备份」。</p>
      <div className="move-drop" onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
        onDrop={e => { e.preventDefault(); e.stopPropagation(); const file = e.dataTransfer.files[0]; if (file) selectFile(file) }}>
        <input ref={picker} type="file" aria-label="番账备份文件" accept=".json,application/json" hidden onChange={e => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) selectFile(file)
        }} />
        <button className="data-btn" disabled={busy} onClick={() => picker.current?.click()}>{selected ? '换一份备份' : '选择备份文件'}</button>
        <span className="move-muted">也可以拖到这里</span>
      </div>
      {selected && <div className="move-note" role="status">
        <strong className="move-file">{selected.file.name}</strong>
        <span>导出时间 {formatTime(selected.exportedAt)}</span>
        <Counts snapshot={selected.snapshot} />
        <span>{selected.verified ? '文件完整性与结构检查通过。' : '旧备份结构检查通过。文件缺少校验值，无法核实内容是否与导出时一致。'}</span>
      </div>}
      <div className="move-actions">
        <button className="data-btn" disabled={busy} onClick={() => go('choose')}>返回</button>
        <button className="data-btn primary" disabled={busy || !selected} onClick={preview}>查看恢复预览</button>
      </div>
    </>}

    {step === 'preview' && plan && <>
      <p className="move-muted move-file">来源快照 · {selected?.file.name} · 导出时间 {formatTime(selected?.exportedAt ?? null)}</p>
      <p className="move-muted">当前资料库 · 本机番库<br />{peerHistoryLabel(readPeerHistory())}
        {syncReady() && <><br />口令同步 · 最近成功 {formatTime(readLastSync())}</>}</p>
      <table className="move-table" aria-label="恢复预览">
        <thead><tr><th scope="col">项目</th><th scope="col">备份里</th><th scope="col">本机已有</th><th scope="col">恢复后预计</th></tr></thead>
        <tbody>
          {LIBRARY_ROWS.map(({ key, label }) => <tr key={key}><th scope="row">{label}</th><td>{plan.sourceCounts[key]}</td><td>{plan.beforeCounts[key]}</td><td>{plan.targetCounts[key]}</td></tr>)}
          {plan.expected.journal && plan.journal.map(row => <tr key={row.key}><th scope="row">{row.label}</th>
            <td>{row.source}</td><td>{row.before}</td><td>{row.target}</td></tr>)}
          <tr><th scope="row">删除记录</th><td>{plan.incoming.graves?.length ?? 0}</td><td>{plan.before.graves?.length ?? 0}</td><td>{plan.expected.graves?.length ?? 0}</td></tr>
        </tbody>
      </table>
      <p className="move-muted">预计新增 {plan.added.works} 部作品、{plan.added.seasons} 个季度、{plan.added.logs} 条观看记录、{plan.added.mediaShelf} 条影视 / 阅读记录。</p>
      {!plan.empty && <p className="move-muted">同一记录按原有同步规则合并。来源重复的条目会保留，供你核对。</p>}
      <Details title="保留本机观看进度" entries={plan.keptProgress.map(({ name, incoming, final }) =>
        `${name} · 备份已看 ${incoming.watchedEps} 集（${STATUS_LABEL[incoming.status]}），保留本机已看 ${final.watchedEps} 集（${STATUS_LABEL[final.status]}）`)} />
      <Details title="采用备份观看进度" entries={plan.incomingProgress} />
      <Details title="影视与阅读版本对照" entries={plan.shelfChanges} />
      <Details title="个人记录对照" entries={plan.journal.flatMap(row => row.updates)} />
      <Details title="移入回收站的作品" entries={removed?.works ?? []} />
      <Details title="移除的季度" entries={removed?.seasons ?? []} />
      <Details title="移除的观看记录" entries={removed?.logs ?? []} />
      <Details title="移除的影视与阅读记录" entries={removed?.mediaShelf ?? []} />
      <Details title="移除的个人记录" entries={removed?.journal ?? []} />
      <Details title="合并后未进入在库清单" entries={plan.excluded.map(({ name }) => name)} />
      <Details title="删除冲突" entries={plan.conflicts.map(({ name, issue }) => `${name} · ${issue}`)} />
      <Details title="重复来源" entries={plan.identities.map(({ title, seasonIds }) => `${title} · 同一来源对应 ${seasonIds.length} 个季度，均保留`)} />
      <BackupScope />
      {syncReady() && <p className="move-muted">本机已配置同步。恢复后的改动会参与后续同步。</p>}
      {destructive && removed && <label className="move-warning"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
        我已核对，接受 {removed.works.length} 部作品移入回收站，移除 {removed.seasons.length} 个季度、{removed.logs.length} 条观看记录、{removed.mediaShelf.length} 条影视 / 阅读记录和 {removed.journal.length} 条个人记录。
      </label>}
      {download && <p className="move-note move-file" role="status">已发起下载 · {download}</p>}
      <div className="move-actions">
        <button className="data-btn" disabled={busy} onClick={() => go('receive')}>上一步</button>
        {!plan.empty && <button className="data-btn" disabled={busy} onClick={exportBackup}>先备份本机</button>}
        <button className="data-btn primary" disabled={busy || (destructive && !confirmed)} onClick={confirm}>{plan.empty ? '确认恢复' : '确认合并'}</button>
      </div>
    </>}

    {step === 'result' && plan && <>
      {!audit ? <>
        <p role="status">{busy ? '已写入，正在重新读取番库…' : '已写入，尚未核对。'}</p>
        {!busy && <div className="move-actions"><button className="data-btn primary" onClick={() => void run(() => verify(plan))}>重试核对</button></div>}
      </> : <>
        <p className={hasDifferences ? 'move-warning' : 'move-success'} role="status">{hasDifferences ? '恢复完成，有项目待核对。请先保留旧设备数据。' : '搬家完成 · 作品、季度、观看记录与影视 / 阅读进度已核对'}</p>
        <table className="move-table" aria-label="搬家核对结果">
          <thead><tr><th scope="col">项目</th><th scope="col">本次新增</th><th scope="col">现在库</th><th scope="col">备份已核对</th></tr></thead>
          <tbody>{LIBRARY_ROWS.map(({ key, label }) => <tr key={key}><th scope="row">{label}</th><td>{plan.added[key]}</td><td>{audit.actualCounts[key]}</td><td>{audit.verifiedCounts[key]} / {plan.sourceCounts[key]}</td></tr>)}</tbody>
        </table>
        {!audit.differences.length && <p className="move-muted">已逐条核对九张表，包括删除记录、个人关系、计划、意愿与发行、进度事件。</p>}
        <Details title="保留的本机观看进度" entries={plan.keptProgress.map(({ name, final }) =>
          <button type="button" className="move-link" onClick={() => onOpenLibrary({ workId: final.workId, seasonId: final.id })}>{name} · 已看 {final.watchedEps} 集</button>)} />
        <Details title="查看差异" entries={audit.differences.map(({ name, issue, target }) => target
          ? <button type="button" className="move-link" onClick={() => onOpenLibrary(target)}>{name} · {issue}</button>
          : `${name} · ${issue}`)} />
        <Details title="合并后未进入在库清单" entries={plan.excluded.map(({ name, issue }) => `${name} · ${issue}`)} />
        <Details title="删除冲突" entries={plan.conflicts.map(({ name, issue }) => `${name} · ${issue}`)} />
        <Details title="重复来源" entries={plan.identities.map(({ title, key, seasonIds }) => `${title} · ${key} 对应 ${seasonIds.length} 个季度`)} />
        <div className="move-actions"><button className="data-btn primary" onClick={() => onOpenLibrary()}>打开番库</button></div>
      </>}
    </>}

    {busy && step !== 'result' && <p className="move-muted" role="status">正在处理…</p>}
  </dialog>
}

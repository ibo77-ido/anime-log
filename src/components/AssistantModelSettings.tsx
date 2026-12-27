import { useEffect, useRef, useState } from 'react'
import { addModelUsage, assistantLocalOnly, checkModelConnection, emptyTurnUsage, formatModelCache, getAssistantStatus, parseModelUsage, readModelSettings, saveModelSettings, updateAssistantCloudSettings, type AssistantCloudSettings, type ModelConnection } from '@/lib/assistantModels'
import { assistantBudgetState, clearBudgetReport, maxModelCalls, privacyLabels, readBudgetReport, saveAssistantBudget,
  subscribeAssistantBudget, switchLabels, type AssistantBudget } from '@/lib/assistantBudget'
import './assistantPanel.css'

const groupStyle = { border: '1px solid var(--line)', borderRadius: 12, padding: '10px 14px', minWidth: 0 }
const controlStyle = { minHeight: 44, cursor: 'pointer', color: 'var(--text)' }
const limitFields = [
  ['maxCalls', '模型请求次数上限', 1, maxModelCalls], ['cloudCalls', '其中允许的云端请求次数', 0, maxModelCalls],
  ['maxSeconds', '本轮总时长（秒）', 1, 120], ['maxTokens', '累计 Token 停止线', 0, 10_000_000],
] as const

function PrivacyAndBudget({ busy }: { busy: boolean }) {
  const [state, setState] = useState(assistantBudgetState)
  const [draft, setDraft] = useState(state.value)
  const [status, setStatus] = useState<{ text: string; error?: boolean }>()
  const [report, setReport] = useState(readBudgetReport)
  useEffect(() => subscribeAssistantBudget(() => {
    const current = assistantBudgetState()
    setState(current); setDraft(current.value); setStatus(undefined)
  }), [])
  useEffect(() => { if (!busy) setReport(readBudgetReport()) }, [busy])

  function toggles(group: 'privacy' | 'switches') {
    return Object.entries(group === 'privacy' ? privacyLabels : switchLabels).map(([name, label]) =>
      <label key={name} style={controlStyle} className="assistant-setting-check">
        <input type="checkbox" style={{ width: 18, height: 18, flex: 'none', accentColor: 'var(--accent)' }} disabled={busy}
          checked={(draft[group] as Record<string, boolean>)[name]} onChange={e => {
            setDraft({ ...draft, [group]: { ...draft[group], [name]: e.target.checked } }); setStatus(undefined)
          }} />{label}
      </label>)
  }
  function commit(value: AssistantBudget) {
    try {
      saveAssistantBudget(value)
      setStatus({ text: '已保存到此设备。新设置适用于接下来的提问。' })
    } catch (error) { setStatus({ error: true, text: error instanceof Error ? error.message : '保存失败。' }) }
  }
  function clearReport() {
    try { clearBudgetReport(); setReport(null); setStatus({ text: '已清除最近一轮用量，不影响对话历史。' }) }
    catch (error) { setStatus({ error: true, text: error instanceof Error ? error.message : '清除失败。' }) }
  }
  const usage = report?.usage
  return <form className="assistant-settings" aria-label="本机隐私与预算" style={{ marginTop: 22 }}
    onSubmit={event => { event.preventDefault(); commit(draft) }}>
    <div><h4>本机隐私与用量</h4><p>仅此设备生效，不随番库备份、配对或同步。关闭模型不影响本地规则。</p></div>
    {state.error && <p role="alert">{state.error}</p>}
    <section style={groupStyle} aria-label="模型使用范围">
      <strong>模型使用范围</strong>
      <p>使用模型时会发送本轮问题。以下资料按需附带，不发送完整番库、密钥或完整观看日志。</p>
      {toggles('privacy')}
      <p>历史不回填私人回答。每次番库查证最多 8 项。联网查证包括公开目录、网页及放送排期，不会改用别的模型。</p>
    </section>
    <section style={{ ...groupStyle, display: 'grid', gap: 9 }} aria-label="单轮预算与费用保护">
      <strong>单轮预算与费用保护</strong>
      <p>首次请求、纠错和最后整理都计次，最多查证 5 次。云端设为 0 禁止云端请求，设为 1 不自动追加；调高即允许在限额内继续调用。</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
        {limitFields.map(([field, label, min, max]) => <label key={field}>{label}
          <input type="number" inputMode="numeric" required min={min} max={max} step={1} disabled={busy} style={{ minHeight: 44, minWidth: 0 }}
            value={Number.isFinite(draft[field]) ? draft[field] : ''} onChange={event => {
              setDraft({ ...draft, [field]: event.target.valueAsNumber }); setStatus(undefined)
            }} />
          <small>{min.toLocaleString('zh-CN')} – {max.toLocaleString('zh-CN')}</small>
        </label>)}
      </div>
      <p>Token 设为 0 不限制。启用后，实报输入与输出合计达到停止线或用量缺失时，不再追加调用。单次请求仍可能超过停止线。</p>
      <p>费用未知，不推算单价或承诺金额上限。已发出的请求即使停止也可能计费。文字与图片连接测试各算独立一轮。</p>
    </section>
    <details style={groupStyle}>
      <summary style={{ ...controlStyle, lineHeight: '44px' }}>助手功能开关</summary>
      {toggles('switches')}
      <p>开关彼此独立，不删除数据，不修改作品订阅，也不替代原生确认。</p>
    </details>
    <div className="assistant-settings-actions">
      <button className="data-btn primary" type="submit" disabled={busy} style={{ minHeight: 44 }}>保存隐私与预算</button>
      <button className="data-btn" type="button" disabled={busy} style={{ minHeight: 44 }} onClick={() => {
        setDraft(state.value); setStatus(undefined)
      }}>取消更改</button>
    </div>
    {status && <p role={status.error ? 'alert' : 'status'}>{status.text}</p>}
    <section style={{ ...groupStyle, display: 'grid', gap: 6 }} aria-label="最近一轮用量">
      <strong>最近一轮用量</strong>
      {usage && report ? <>
        <p>{new Date(report.finishedAt).toLocaleString('zh-CN')} · {report.mode === 'cloud' ? '云端模型' : '本机模型'} · {report.outcome}</p>
        <div>{usage.calls} 次请求 · {report.milliseconds.toLocaleString('zh-CN')} ms · 费用未知</div>
        <p>{usage.reported ? `输入 ${usage.input.toLocaleString('zh-CN')} / 输出 ${usage.output.toLocaleString('zh-CN')} tokens` : '输入 / 输出未知'}
          {usage.reported < usage.calls && ` · ${usage.calls - usage.reported} 次未报告用量`}</p>
        <p>{formatModelCache(usage)}</p>
        <div><button type="button" className="data-btn" style={{ minHeight: 44 }} disabled={busy} onClick={clearReport}>清除本轮统计</button></div>
      </> : <p>暂无可读取的请求统计。没有报告的用量和费用不会按零计算。</p>}
    </section>
  </form>
}

export default function AssistantModelSettings() {
  const [settings, setSettings] = useState(readModelSettings)
  const [cloudModel, setCloudModel] = useState<string | null>(null)
  const [cloud, setCloud] = useState<AssistantCloudSettings | null>(null)
  const [cloudDraft, setCloudDraft] = useState({ base: '', model: '' })
  const [hasKeyInput, setHasKeyInput] = useState(false)
  const [loading, setLoading] = useState(true)
  const keyInput = useRef<HTMLInputElement>(null)
  const [defaultModel, setDefaultModel] = useState<string | null>(null)
  const [access, setAccess] = useState('')
  const [usageSupported, setUsageSupported] = useState<boolean | null>(null)
  const [modelList, setModelList] = useState<string[]>([])
  const [busy, setBusy] = useState<'models' | 'test' | 'vision' | 'save' | 'clear' | null>(null)
  const [result, setResult] = useState<{ text: string; error?: boolean }>()
  const request = useRef<AbortController>(null)

  useEffect(() => {
    const status = new AbortController()
    void getAssistantStatus(status.signal).then(data => {
      setDefaultModel(data.model)
      setUsageSupported(data.modelUsage)
      setCloudModel(data.cloudModel)
      setCloud(data.cloud)
      if (data.cloud) setCloudDraft({ base: data.cloud.base, model: data.cloud.model })
    }).catch(error => {
      if (!status.signal.aborted) setAccess(error.message)
    }).finally(() => { if (!status.signal.aborted) setLoading(false) })
    return () => { status.abort(); request.current?.abort() }
  }, [])

  function update(patch: Partial<ModelConnection>) {
    if ('base' in patch) setModelList([])
    setResult(undefined)
    setSettings(old => ({ ...old, connection: { ...old.connection, ...patch } }))
  }

  const cloudChanged = !!cloud?.canSave && (hasKeyInput || cloudDraft.base.trim() !== cloud.base || cloudDraft.model.trim() !== cloud.model)
  const canSaveCloud = (!!cloudModel && !cloudChanged) || (!!cloud?.canSave && !!cloudDraft.base.trim() && !!cloudDraft.model.trim() &&
    (hasKeyInput || cloud.source === 'saved' && cloudDraft.base.trim() === cloud.base))

  async function check(route: 'models' | 'test' | 'vision') {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(route)
    setResult(undefined)
    try {
      const data = await checkModelConnection(route === 'vision' ? 'test' : route, settings, controller.signal, route === 'vision')
      if (route === 'models') {
        const models = Array.isArray(data.models) ? data.models.filter((value: unknown) => typeof value === 'string') as string[] : []
        setModelList(models)
        if (settings.mode === 'custom' && !settings.connection.model && models[0]) update({ model: models[0] })
        setResult({ text: models.length ? `发现 ${models.length} 个模型，可以在下方选择。` : '此服务没有返回可选模型，可手动填写 ID。' })
      } else {
        const usage = parseModelUsage(data.usage)
        const cache = usage ? ` · ${formatModelCache(addModelUsage(emptyTurnUsage, usage))} · 输入 ${usage.input} / 输出 ${usage.output} tokens`
          : settings.mode === 'cloud' ? (usageSupported === false ? ' · 后端待更新' : ' · 模型用量未报告') : ''
        setResult({ text: `${route === 'vision' && data.vision === true ? '图片识别通过' : route === 'vision' ? '当前服务未返回图片测试结果' : '文字连接通过'} · ${data.model} · ${data.streamed ? '收到流式响应' : '收到完整响应'}${Number.isFinite(data.milliseconds) ? ` · ${data.milliseconds} ms` : ''}${cache}` })
      }
    } catch (error) {
      if (!controller.signal.aborted) setResult({ text: error instanceof Error ? error.message : '测试失败', error: true })
    } finally { request.current = null; setBusy(null) }
  }

  function applyCloud(next: AssistantCloudSettings) {
    setCloud(next)
    setCloudModel(next.model || null)
    setCloudDraft({ base: next.base, model: next.model })
    if (keyInput.current) keyInput.current.value = ''
    setHasKeyInput(false)
  }

  async function commit(clear = false) {
    if (request.current || clear && !window.confirm('清除本机加密保存的云端配置？如果设置了服务端环境变量，仍可使用该后备配置。')) return
    const controller = new AbortController()
    request.current = controller
    setBusy(clear ? 'clear' : 'save')
    setResult(undefined)
    let cloudSaved = false
    try {
      if (clear) {
        const next = await updateAssistantCloudSettings(null, controller.signal)
        applyCloud(next)
        setResult({ text: next.source === 'environment' ? '已清除本机配置，当前使用服务端环境配置。' : '已清除本机云端配置。' })
        return
      }
      if (settings.mode === 'cloud' && cloudChanged) {
        const apiKey = keyInput.current?.value.trim()
        applyCloud(await updateAssistantCloudSettings({ base: cloudDraft.base.trim(), model: cloudDraft.model.trim(), ...(apiKey ? { apiKey } : {}) }, controller.signal))
        cloudSaved = true
      }
      saveModelSettings({ ...settings, connection: { ...settings.connection, base: settings.connection.base.trim(), model: settings.connection.model.trim() } })
      setResult({ text: cloudSaved ? '云端配置已加密保存，下次提问时生效。' : '已保存到当前浏览器，下次提问时生效。' })
    } catch (error) {
      if (!controller.signal.aborted) setResult({ text: cloudSaved ? '云端配置已加密保存，但浏览器未能保存使用方式。' : error instanceof Error ? error.message : '设置未保存。', error: true })
    } finally { request.current = null; setBusy(null) }
  }

  if (assistantLocalOnly) return <><p>此设备仅支持本地规则，不能使用电脑的模型连接。</p><PrivacyAndBudget busy={false} /></>
  return <><form className="assistant-settings" onSubmit={event => { event.preventDefault(); void commit() }}>
    <div><h4>模型与连接</h4><p>选择由哪个模型理解请求。模型和番账的执行逻辑分开，不会自动切换到云端。</p></div>
    {access && <p role="status">{access}。规则指令仍可使用。</p>}
    <label>使用方式<select value={settings.mode} disabled={!!busy} onChange={event => {
      const value = event.target.value as typeof settings.mode
      setResult(undefined)
      setHasKeyInput(false)
      setSettings(old => ({ ...old, mode: value }))
    }}>
      <option value="default">服务端默认模型{defaultModel ? ` · ${defaultModel}` : ''}</option>
      <option value="custom">自选本机模型</option>
      <option value="cloud">云端模型{cloudModel ? ` · ${cloudModel}` : '（未配置）'}</option>
      <option value="off">仅使用本地规则</option>
    </select></label>
    {settings.mode === 'cloud' && <>
      <p role="note">选择云端后，请求文字会发给所选服务商；主动查询番库时，也会发送回答所需的有限候选字段，不发送整库或完整观看历史。</p>
      {loading && <p role="status">正在读取本机云端配置…</p>}
      {!loading && !access && !cloud?.canSave && <p>当前服务不支持在设置中加密保存。可使用服务端环境变量，或在支持的 Windows 版本上更新番账服务。</p>}
      {cloud?.source === 'environment' && <p>当前使用服务端环境配置。在这里保存后，本机加密配置优先。</p>}
      {cloud?.source === 'unavailable' && <p role="status">无法解密或读取旧配置。请重新输入完整配置，或清除本机配置。</p>}
      {cloud?.canSave && <>
        <label>云端 API 基础地址<input type="url" required maxLength={500} value={cloudDraft.base} disabled={!!busy}
          spellCheck={false} onChange={event => { setCloudDraft(old => ({ ...old, base: event.target.value })); setResult(undefined) }}
          placeholder="https://api.example.com/v1" /></label>
        <label>云端模型 ID<input required maxLength={200} value={cloudDraft.model} disabled={!!busy}
          spellCheck={false} onChange={event => { setCloudDraft(old => ({ ...old, model: event.target.value })); setResult(undefined) }}
          placeholder="填写服务商提供的模型 ID" /></label>
        <label>云端 API Key<input ref={keyInput} type="password" autoComplete="new-password" spellCheck={false} maxLength={2048} disabled={!!busy}
          placeholder={cloud.source === 'saved' ? '已保存；同地址修改模型可留空' : '填写此 API 地址对应的 Key'}
          onChange={event => { setHasKeyInput(!!event.target.value.trim()); setResult(undefined) }} /></label>
        <p>仅支持 HTTPS 的 OpenAI 兼容 Chat Completions（JSON 模式），地址末尾不填 /chat/completions。Key 由当前 Windows 账户加密，不回显、不随番库备份或同步；更换地址需要重新输入 Key。</p>
        {cloudChanged && <p>请先保存更改，再测试模型。</p>}
      </>}
    </>}
    {settings.mode === 'custom' && <>
      <label>本机服务地址<input required type="url" maxLength={200} value={settings.connection.base} disabled={!!busy}
        onChange={event => update({ base: event.target.value })} placeholder="http://127.0.0.1:8020/v1" /></label>
      <div className="assistant-settings-actions"><button type="button" className="data-btn" disabled={!!busy || !settings.connection.base.trim()}
        onClick={() => void check('models')}>{busy === 'models' ? '正在查找…' : '获取模型列表'}</button></div>
      {modelList.length > 0 && <label>发现的模型<select value={modelList.includes(settings.connection.model) ? settings.connection.model : ''}
        disabled={!!busy} onChange={event => update({ model: event.target.value })}>
        <option value="" disabled>选择模型</option>{modelList.map(model => <option key={model} value={model}>{model}</option>)}
      </select></label>}
      <label>模型 ID<input required maxLength={200} value={settings.connection.model} disabled={!!busy}
        onChange={event => update({ model: event.target.value })} placeholder="如 Qwen/Qwen3-1.7B" /></label>
      <label>兼容模式<select value={settings.connection.profile} disabled={!!busy} onChange={event => update({ profile: event.target.value === 'qwen' ? 'qwen' : 'standard' })}>
        <option value="standard">标准 Chat Completions</option><option value="qwen">Qwen / vLLM 结构化输出</option>
      </select></label>
      <p>接受本机 HTTP 地址，例如本机运行的 Qwen 服务。</p>
    </>}
    {settings.mode !== 'off' && <>
      <label className="assistant-setting-check"><input type="checkbox" checked={settings.connection.streaming} disabled={!!busy}
        onChange={event => update({ streaming: event.target.checked })} /> 启用流式响应</label>
      {settings.mode === 'cloud' && usageSupported === false && <p>当前番账服务版本未提供对话用量。请重启番账服务后查看缓存统计。</p>}
      <p>文字连接和读图分开测试。读图测试只发送番账生成的四色图，不读取你的截图或库。</p>
    </>}
    <div className="assistant-settings-actions">
      {settings.mode !== 'off' && <button type="button" className="data-btn" disabled={!!busy || (settings.mode === 'cloud' && (loading || !cloudModel || cloudChanged)) || (settings.mode === 'custom' && !settings.connection.model.trim())}
        onClick={() => void check('test')}>{busy === 'test' ? '正在测试…' : '测试文字连接'}</button>}
      {settings.mode !== 'off' && <button type="button" className="data-btn" disabled={!!busy || (settings.mode === 'cloud' && (loading || !cloudModel || cloudChanged)) || (settings.mode === 'custom' && !settings.connection.model.trim())}
        onClick={() => void check('vision')}>{busy === 'vision' ? '正在识图…' : '测试图片识别'}</button>}
      <button type="submit" className="data-btn primary" disabled={!!busy || (settings.mode === 'cloud' && (loading || !canSaveCloud))}>{busy === 'save' ? '正在保存…' : '保存 AI 设置'}</button>
      {settings.mode === 'cloud' && (cloud?.source === 'saved' || cloud?.source === 'unavailable') &&
        <button type="button" className="data-btn" disabled={!!busy} onClick={() => void commit(true)}>{busy === 'clear' ? '正在清除…' : '清除本机云端配置'}</button>}
    </div>
    {result && <p role={result.error ? 'alert' : 'status'}>{result.text}</p>}
  </form><PrivacyAndBudget busy={!!busy} /></>
}

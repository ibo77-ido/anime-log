import { useEffect, useRef, useState } from 'react'
import { addModelUsage, checkModelConnection, emptyTurnUsage, formatModelCache, getAssistantStatus, parseModelUsage, readModelSettings, saveModelSettings, updateAssistantCloudSettings, type AssistantCloudSettings, type ModelConnection } from '@/lib/assistantModels'
import './assistantPanel.css'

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

  return <form className="assistant-settings" onSubmit={event => { event.preventDefault(); void commit() }}>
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
  </form>
}

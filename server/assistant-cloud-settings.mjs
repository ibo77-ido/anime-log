import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cloudAssistantConfig, parseCloudAssistantConfig } from './assistant.mjs'

const prefix = 'anime-log-cloud-dpapi-v1:'
const error = (status, message) => Object.assign(new Error(message), { status })

// Windows CurrentUser DPAPI: secrets go through stdin, not argv, logs or a plaintext file.
// No portable plaintext (or adjacent encryption-key) fallback if the OS vault is unavailable.
export function createWindowsProtector() {
  if (process.platform !== 'win32') return null
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return (operation, bytes) => new Promise((resolve, reject) => {
    const method = operation === 'seal' ? 'Protect' : 'Unprotect'
    const command = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; ` +
      `$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ` +
      `$data=[Security.Cryptography.ProtectedData]::${method}($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
      `[Console]::Write([Convert]::ToBase64String($data))`
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 8000,
    })
    let output = ''
    child.once('error', reject)
    child.stdin.once('error', reject)
    child.stdout.on('data', chunk => {
      output += chunk.toString('ascii')
      if (output.length > 16_384) { child.kill(); reject(new Error('DPAPI output limit')) }
    })
    child.once('close', code => {
      if (code !== 0 || !/^[\w+/]+={0,2}$/.test(output)) reject(new Error('DPAPI failed'))
      else resolve(Buffer.from(output, 'base64'))
    })
    child.stdin.end(bytes.toString('base64'))
  })
}

export function createCloudSettingsStore({
  file = process.env.ANIME_LOG_AI_SETTINGS_FILE || path.join(process.env.LOCALAPPDATA || os.homedir(), 'AnimeLog', 'cloud-settings.dpapi'),
  protector = createWindowsProtector(), environment = cloudAssistantConfig(),
} = {}) {
  let token = null
  let config = environment
  let source = environment ? 'environment' : 'none'
  let pending = Promise.resolve()
  const serialize = operation => {
    const task = pending.then(operation)
    pending = task.catch(() => {})
    return task
  }
  const status = () => ({ source, base: config?.base ?? '', model: config?.model ?? '', canSave: !!protector })
  function useEnvironment() {
    token = null
    config = environment
    source = environment ? 'environment' : 'none'
  }
  function unavailable() {
    token = null
    config = null
    source = 'unavailable'
  }
  async function refresh() {
    let text
    try { text = await readFile(file, 'utf8') }
    catch (e) {
      if (e.code === 'ENOENT') useEnvironment()
      else unavailable()
      return
    }
    if (text === token) return
    try {
      if (!text.startsWith(prefix) || text.length > 16_384 || !protector) throw new Error('Unsupported cloud credentials')
      const bytes = await protector('open', Buffer.from(text.slice(prefix.length), 'base64'))
      let parsed
      try { parsed = parseCloudAssistantConfig(JSON.parse(bytes.toString('utf8'))) } finally { bytes.fill(0) }
      if (!parsed) throw new Error('Invalid cloud credentials')
      token = text
      config = parsed
      source = 'saved'
    } catch { unavailable() }
  }
  const read = () => serialize(async () => { await refresh(); return status() })
  const save = input => serialize(async () => {
    if (!protector) throw error(501, '当前系统不支持 Windows 用户密钥加密，请使用服务端环境变量配置。')
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['base', 'model', 'apiKey'].includes(key)) ||
        ('apiKey' in input && typeof input.apiKey !== 'string')) throw error(400, '无效的云端模型设置。')
    const candidate = parseCloudAssistantConfig({ ...input, apiKey: 'validation-only' })
    if (!candidate) throw error(400, '请填写 HTTPS API 基础地址和模型 ID。地址不要含凭据、查询参数或 /chat/completions。')
    await refresh()
    if (!input.apiKey) {
      if (source !== 'saved' || config.base !== candidate.base) throw error(400, '首次配置或更换 API 地址时，请输入该地址对应的 API Key。')
      candidate.apiKey = config.apiKey
    } else {
      const credential = parseCloudAssistantConfig(input)
      if (!credential) throw error(400, 'API Key 必须是服务商提供的有效令牌，不含空白或控制字符。')
      candidate.apiKey = credential.apiKey
    }
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      const payload = Buffer.from(JSON.stringify({ base: candidate.base, model: candidate.model, apiKey: candidate.apiKey }), 'utf8')
      let sealed
      try { sealed = await protector('seal', payload) } finally { payload.fill(0) }
      const text = prefix + sealed.toString('base64')
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(temporary, text, { flag: 'wx', mode: 0o600 })
      await rename(temporary, file)
      token = text
      config = candidate
      source = 'saved'
      return status()
    } catch { throw error(500, '云端配置未保存：系统加密或本机写入失败。') }
    finally { await unlink(temporary).catch(() => {}) }
  })
  const remove = () => serialize(async () => {
    try { await unlink(file) } catch (e) { if (e.code !== 'ENOENT') throw error(500, '未能清除本机云端配置。') }
    useEnvironment()
    return status()
  })
  return { read, save, remove, getConfig: () => config }
}

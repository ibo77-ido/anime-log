import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 仅在新建的临时工作目录运行真实服务。动态端口，绝不向用户的常驻进程写入。
export async function withMediaServer(run) {
  const root = await realpath(tmpdir())
  const cwd = await mkdtemp(join(root, 'anime-media-check-'))
  const entry = fileURLToPath(new URL('../../server/index.mjs', import.meta.url))
  const child = spawn(process.execPath, [entry], { cwd, windowsHide: true, stdio: ['ignore','pipe','inherit'],
    env: { ...process.env, ANIME_LOG_WEREAD:'0', WEREAD_API_KEY:'', ANIME_LOG_ENABLE_DUMP: '0', ANIME_LOG_AI_SETTINGS_FILE: join(cwd, 'test.dpapi'), ANIME_LOG_AI_CLOUD_URL: '', ANIME_LOG_AI_CLOUD_KEY: '', ANIME_LOG_AI_CLOUD_MODEL: '', HOST: '127.0.0.1', PORT: '0', ANIME_LOG_PUBLIC_TRIAL: '0' } })
  const closed = once(child, 'close')
  try {
    const origin = await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('本机独立服务启动超时')), 15000)
      child.stdout.on('data', data => {
        output += data.toString()
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match) { clearTimeout(timer); resolve(match[0]) }
      })
      closed.then(() => { clearTimeout(timer); reject(new Error('本机服务提前结束')) }, reject)
    })
    return await run(origin, cwd)
  } finally {
    if (child.exitCode == null && !child.signalCode) child.kill()
    await closed
    if (dirname(cwd) === root && await realpath(cwd) === cwd) await rm(cwd, { recursive: true, maxRetries: 2 })
  }
}

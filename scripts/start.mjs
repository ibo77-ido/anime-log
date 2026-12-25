import { spawn } from 'node:child_process'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

/** 一条命令同时起：B 站代理后端 + 前端开发服务器 */
const root = new URL('../', import.meta.url)
const procs = ['server/index.mjs', 'node_modules/vite/bin/vite.js'].map((file) =>
  spawn(process.execPath, [fileURLToPath(new URL(file, root))], {
    cwd: fileURLToPath(root), stdio: 'inherit', env: { ...process.env, HOST: '127.0.0.1', PORT: '5274' },
  })
)

/** 手机要用的地址：本机局域网 IPv4 */
function lanAddresses() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address)
    }
  }
  return out
}

function banner() {
  const ips = lanAddresses()
  const lines = [
    '',
    '  番账已启动',
    '  本机    http://127.0.0.1:5280',
    ...ips.map((ip) => `  手机    http://${ip}:5280`),
    '',
  ]
  if (!ips.length) lines.push('  （没找到局域网地址，手机暂时连不上）', '')
  lines.push('  手机和电脑要在同一个 WiFi 下，同步口令两边输同一个。', '')
  console.log(lines.join('\n'))
}

// 等 vite 报出端口再打印，免得和它的输出搅在一起
setTimeout(banner, 1800)

let closing = false
function shutdown(code = 0) {
  if (closing) return
  closing = true
  for (const p of procs) {
    try { p.kill() } catch { /* ignore */ }
  }
  setTimeout(() => process.exit(code), 200)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

for (const p of procs) {
  p.on('exit', (code) => {
    if (!closing) shutdown(code ?? 1)
  })
  p.on('error', () => shutdown(1))
}

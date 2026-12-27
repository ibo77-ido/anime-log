import { execFileSync } from 'node:child_process'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const desktop = path.join(root, 'desktop', 'windows')
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
if (!version || version !== JSON.parse(await readFile(path.join(desktop, 'package.json'), 'utf8')).version) {
  throw Error('桌面版与根项目版本不一致，已停止打包。')
}
// 候选版单独安装，不更新稳定版的程序、快捷方式和用户资料。
const candidate = version.includes('-')
const productName = candidate ? '番账 RC' : '番账'
const appId = candidate ? 'cn.fanzhang.desktop.rc' : 'cn.fanzhang.desktop'
const stage = path.join(desktop, '.stage')
const projectRoot = path.join(root, 'node_modules')
await rm(stage, { recursive: true, force: true })
await mkdir(stage, { recursive: true })

await cp(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true,
  filter: entry => path.basename(entry) !== 'dump.html',
})

async function copyProductionSources(name) {
  const source = path.join(root, name)
  const target = path.join(stage, name)
  await mkdir(target, { recursive: true })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.mjs$/.test(entry.name) || /\.test\.mjs$/.test(entry.name)) continue
    await cp(path.join(source, entry.name), path.join(target, entry.name))
  }
}
await Promise.all([copyProductionSources('server'), copyProductionSources('shared')])
await cp(path.join(root, 'desktop', 'windows', 'server-entry.cjs'), path.join(stage, 'server-entry.cjs'))
await cp(path.join(root, 'desktop', 'windows', 'main.mjs'), path.join(stage, 'main.mjs'))
await cp(path.join(root, 'desktop', 'windows', 'icon.ico'), path.join(stage, 'icon.ico'))
await cp(path.join(root, 'desktop', 'windows', 'bin'), path.join(stage, 'bin'), { recursive: true })

const packages = execFileSync(process.execPath, [process.env.npm_execpath, 'ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
for (const entry of packages.split(String.fromCharCode(10)).slice(1)) {
  if (!entry.trim()) continue
  const relative = path.relative(projectRoot, entry)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
  await cp(entry, path.join(stage, 'node_modules', relative), { recursive: true })
}

await writeFile(path.join(stage, 'package.json'), JSON.stringify({ name: candidate ? 'fanzhang-desktop-rc' : 'fanzhang-desktop', version, productName, description: '番账桌面版；AI 番剧助手、局域网与公网设备互传', main: 'main.mjs', type: 'module', author: '番账', license: 'Unlicense' }, null, 2) + String.fromCharCode(10))
await writeFile(path.join(stage, 'electron-builder.yml'), [
  `appId: ${appId}`,
  `productName: ${productName}`,
  `electronDist: \"${path.join(root, 'desktop', 'windows', 'node_modules', 'electron', 'dist').replaceAll('\\', '/')}\"`,
  'asar: true',
  'npmRebuild: false',
  'directories:',
  '  output: ../../../release/installer',
  'files:',
  '  - main.mjs',
  '  - package.json',
  '  - icon.ico',
  'extraResources:',
  '  - from: .',
  '    to: app/.stage',
  '    filter:',
  '      - dist/**/*',
  '      - server/**/*.mjs',
  '      - shared/**/*.mjs',
  '      - server-entry.cjs',
  '      - bin/cloudflared.exe',
  '  - from: node_modules',
  '    to: app/.stage/node_modules',
  '    filter:',
  '      - "**/*"',
  'win:',
  '  icon: icon.ico',
  '  signAndEditExecutable: false',
  '  target:',
  '    - target: nsis',
  '      arch:',
  '        - x64',
  '  artifactName: Fanzhang-Setup-${version}-x64.${ext}',
  '  verifyUpdateCodeSignature: false',
  'nsis:',
  '  installerIcon: icon.ico',
  '  uninstallerIcon: icon.ico',
  '  installerHeaderIcon: icon.ico',
  '  oneClick: true',
  '  perMachine: false',
  '  allowElevation: false',
  '  createDesktopShortcut: true',
  '  createStartMenuShortcut: true',
  `  shortcutName: ${productName}`,
  '  deleteAppDataOnUninstall: false',
  '  differentialPackage: false',
  '',
].join(String.fromCharCode(10)))

const packageCount = packages.split(String.fromCharCode(10)).filter(Boolean).length - 1
process.stdout.write(`Isolated Windows application staged at ${path.relative(root, stage)}; ${packageCount} production dependency packages copied.`)

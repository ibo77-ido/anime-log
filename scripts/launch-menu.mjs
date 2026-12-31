import { spawn, spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const trial = path.join(root, 'release', 'media-preview-20261226-r5')
const trialCmd = '启动番账试用版.cmd'
const guide = path.join(root, 'docs', '番账-R7桌面启动与验收.md')
const windows = path.join(root, 'desktop', 'windows')
const electron = path.join(windows, 'node_modules', 'electron', 'dist', 'electron.exe')

function needFile(file) {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw Error(`找不到文件：${file}`)
}

function checkLegacy() {
  needFile(path.join(trial, trialCmd))
  needFile(path.join(trial, 'win-unpacked', '番账.exe'))
}

export function checkMenu() {
  needFile(guide)
  for (const file of ['main.mjs', 'server-entry.cjs', 'package.json']) needFile(path.join(windows, file))
  needFile(path.join(root, 'server', 'index.mjs'))
  if (!statSync(electron, { throwIfNoEntry: false })?.isFile()) {
    throw Error('缺少 Electron。请在项目目录运行 npm ci --prefix desktop/windows，或选择 2 使用网页。')
  }
  console.log('  [OK] R7 窗口、服务与验收说明齐全。')
}

function choose(keys, prompt) {
  console.log(prompt)
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32', 'choice.exe'), ['/C', keys, '/N'], { stdio: 'inherit' })
  const key = keys[result.status - 1]
  if (!key) throw Error('未收到有效选择，未开启服务。')
  return key
}

function openGuide() {
  needFile(guide)
  const editor = spawn(path.join(process.env.SystemRoot, 'System32', 'notepad.exe'), [guide], { detached: true, stdio: 'ignore' })
  editor.once('error', () => console.error(`  请手动打开：${guide}`))
  editor.unref()
}

export function chooseMode(read = choose, showGuide = openGuide) {
  for (;;) {
    const key = read('1234560', `
  番账  |  R7 桌面与网页启动
  ──────────────────────────────────────────
   1  R7 独立窗口    推荐 · 仅本机，资料独立保存
   2  仅本机网页     电脑浏览器使用
   3  局域网网页     手机与电脑在同一可信 Wi-Fi
   4  公网 + 局域网  原隧道功能，需再确认
   5  R7 使用说明    查看启动、验收与数据位置
   6  R5 旧试用版    仅用于查看旧资料（需保留原包）
   0  退出

  R7、旧试用版与浏览器不共享收藏。
  网页 2/3/4 沿用 5273，原浏览器可能已有番库。
  请按一个数字：`)
    if (key === '0') return null
    if (key === '1') return '--trial'
    if (key === '2') return '--local'
    if (key === '3') return '--lan'
    if (key === '4' && read('YN', '  将公开网页和配对入口，请勿外传二维码。确认开启？[Y/N]') === 'Y') return '--tunnel'
    if (key === '5') showGuide()
    if (key === '6') return '--legacy'
  }
}

// 只把启动 Windows 运行时所需的环境传入独立窗口，不继承云服务、代理密钥或调试配置。
export function desktopOptions(env = process.env, version = 'R7') {
  if (version !== 'R7' && version !== 'R8') throw Error('未知开发版本，未启动。')
  const r8 = version === 'R8'
  if (!env.LOCALAPPDATA || !path.isAbsolute(env.LOCALAPPDATA)) throw Error('无法确定本机资料目录，未启动。')
  const profile = path.join(env.LOCALAPPDATA, r8 ? 'Fanzhang-R8-Dev' : 'Fanzhang-R7')
  const system = Object.fromEntries(Object.entries(env).filter(([key]) =>
    /^(SystemRoot|WINDIR|ComSpec|PATH|PATHEXT|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|SystemDrive|LANG|TZ)$/i.test(key)))
  return { executablePath: electron, cwd: windows, args: [`--user-data-dir=${profile}`, windows, r8 ? '--r8-local' : '--r7-local'],
    env: { ...system, ANIME_LOG_DESKTOP_TEST_PROFILE: profile, ANIME_LOG_DESKTOP_PORT: r8 ? '15382' : '15380',
      ANIME_LOG_PUBLIC_SYNC: '0', ANIME_LOG_PUBLIC_TRIAL: '0', ANIME_LOG_WEREAD: '0', ANIME_LOG_AI_ENABLE_MODEL_WRITES: '0' } }
}

export function openTrial(version = 'R7') {
  if (version === 'R7') checkMenu()
  else {
    for (const file of [electron, path.join(windows, 'main.mjs'), path.join(windows, 'server-entry.cjs'),
      path.join(root, 'server', 'index.mjs'), path.join(root, 'dist', 'index.html')]) needFile(file)
  }
  const { executablePath, args, env, cwd } = desktopOptions(process.env, version)
  const profile = env.ANIME_LOG_DESKTOP_TEST_PROFILE
  mkdirSync(profile, { recursive: true })
  if (!lstatSync(profile).isDirectory()) throw Error('独立资料目录不可使用链接，未启动。')
  console.log('  正在打开番账 ' + version + '。如需影视、小说和漫画，在「设置 → 数据」中启用试用影视书架。')
  // Electron 是用户要操作的主窗口，Windows 的 SW_HIDE 会导致服务已就绪但没有可见窗口。
  const child = spawn(executablePath, args, { cwd, env, detached: true, stdio: 'ignore' })
  child.once('error', error => { console.error(`  启动失败：${error.message}`); process.exitCode = 1 })
  child.unref()
}

export function openLegacy() {
  checkLegacy()
  console.log('  正在打开 R5 独立试用窗口。先试「设置 → 数据 → 试用影视书架」。')
  // 复用已打包的隔离入口，不能在失败时回退到使用正式资料的裸 EXE。
  const run = spawnSync(process.env.ComSpec, ['/d', '/c', trialCmd], { cwd: trial, stdio: 'inherit' })
  if (run.status !== 0) throw Error(`试用启动失败，请检查资料目录与试用包：${trial}`)
}

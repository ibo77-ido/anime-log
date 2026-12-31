// 仅在明确 --usb 时为当前已授权测试设备临时提供独立 PWA。绝不暴露桌面服务或私有目录。
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { parseArgs } from 'node:util'

const root = 'logs/media-lab/pwa'
const mime = { '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.webmanifest':'application/manifest+json', '.html':'text/html; charset=utf-8' }
const fixed = ['index.html','manifest.webmanifest','sw.js','icon-192.png','icon-512.png','apple-touch-icon.png']
export async function openPwa(dir = root, port = 0) {
  const assets = (await readdir(join(dir,'assets'),{withFileTypes:true}))
    .filter(e=>e.isFile() && /^[\w.-]+-[\w-]{8}\.(?:css|js)$/.test(e.name)).map(e=>'assets/'+e.name)
  const files = new Map()
  for (const name of [...fixed, ...assets]) files.set('/anime-log/'+name, await readFile(join(dir,name)))
  const home = files.get('/anime-log/index.html')
  const entry = /src="(\/anime-log\/assets\/index-[\w-]{8}\.js)"/.exec(home.toString())?.[1]
  if (!entry || !files.has(entry)) throw Error('缺独立 PWA 入口，请先运行 npm run build:media-pwa')
  files.set('/anime-log/',home)
  const server = createServer((req,res)=>{
    const url = req.url === '/anime-log/' ? '/anime-log/index.html' : req.url
    if (!['GET','HEAD'].includes(req.method) || !files.has(url)) return res.writeHead(404).end()
    res.writeHead(200,{'Content-Type':mime[extname(url)],'X-Content-Type-Options':'nosniff','Cache-Control':'no-cache'})
    res.end(req.method==='HEAD' ? undefined : files.get(url))
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  return { entry, port:server.address().port, close:()=>{server.close();server.closeAllConnections()} }
}
export function onlyDevice(output) {
  const devices = output.split(/\r?\n/).filter(line=>line.trim() && !line.startsWith('List of devices attached'))
  if (!devices.length) throw Error('未发现 Android 测试设备，真机未测')
  const match = /^([\w.-]+)\s+device\s*$/.exec(devices[0])
  if (devices.length !== 1 || !match || match[1].startsWith('emulator-')) throw Error('需只连接一台已授权的 USB 真机，真机未测')
  return match[1]
}
function adb(...args) {
  return execFileSync('adb',args,{windowsHide:true,encoding:'utf8',timeout:8000,stdio:['ignore','pipe','pipe']}).trim()
}
export function attach(serial,port,invoke=adb) {
  const endpoint = `tcp:${port}`
  const run = (...args) => invoke('-s',serial,'reverse',...args)
  run('--no-rebind',endpoint,endpoint)
  let live = true
  return () => {
    if (!live) return
    live = false
    // 只清理自己建立且仍匹配的这一条；不影响别的调试进程。
    if (run('--list').split(/\r?\n/).some(line => line.trim().split(/\s+/).slice(-2).join(' ') === `${endpoint} ${endpoint}`)) run('--remove',endpoint)
  }
}
if (import.meta.main) {
  const {values} = parseArgs({options:{check:{type:'boolean'},usb:{type:'boolean'}}})
  if (!values.usb && !values.check) console.log('未访问设备。--check 只检查连接；--usb 在一台已授权的测试真机上临时映射 PWA，Ctrl+C 结束。')
  else try {
    const serial = onlyDevice(adb('devices'))
    if (values.check) console.log('已有一台已授权设备。仍需人工确认是 Android 真机并独立安装 PWA。')
    else {
      const server = await openPwa()
      try {
        const detach = attach(serial,server.port)
        const stop = () => {
          try { detach() } catch { console.error('未确认端口已清理，请检查该设备的 adb reverse --list。');process.exitCode=1 }
          finally { server.close() }
        }
        process.once('SIGINT',stop);process.once('SIGTERM',stop)
        console.log(`请在测试设备中打开 http://127.0.0.1:${server.port}/anime-log/ 并单独安装。构建：${server.entry}。不自动打开、不记录页面内容。Ctrl+C 清理。`)
      } catch (e) { server.close(); throw e }
    }
  } catch (e) {
    console.error(e.code || e.status ? 'ADB 或构建不可用，请检查工具、设备授权和端口；真机未测。' : e.message)
    process.exitCode = 1
  }
}

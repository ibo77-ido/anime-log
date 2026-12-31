// 从独立副本启动已构建的开发版，不使用旧安装包或常用浏览器资料。
import { readFile } from 'node:fs/promises'
import { openTrial } from './launch-menu.mjs'

if (process.platform !== 'win32') throw Error('此启动器仅用于 Windows。')
const dist = new URL('../dist/', import.meta.url)
const html = await readFile(new URL('index.html', dist), 'utf8')
const entry = /src="\/(assets\/index-[\w-]+\.js)"/.exec(html)?.[1]
if (!entry || !(await readFile(new URL(entry, dist), 'utf8')).includes('anime-log:r8:confirm-novel')) {
  throw Error('请在 R8 独立副本内先完成 npm run build。未启动旧产物。')
}
openTrial('R8')

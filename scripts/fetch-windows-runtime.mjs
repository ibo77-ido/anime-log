import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cache = path.join(root, 'desktop', 'windows', '.cache')
const assets = path.join(root, 'desktop', 'windows', 'bin')
const VERSION = '2026.12.0'
const SHA256 = 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba'
await mkdir(cache, { recursive: true })
await mkdir(assets, { recursive: true })

const destination = path.join(assets, 'cloudflared.exe')
if (await stat(destination).catch(() => null)) {
  const existing = createHash('sha256').update(await readFile(destination)).digest('hex')
  if (existing === SHA256) {
    process.stdout.write(`cloudflared ${VERSION}: verified cached runtime.\
`)
    process.exit(0)
  }
  await unlink(destination)
}
const url = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-windows-amd64.exe`
const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(240_000) })
if (!response.ok || !response.body) throw new Error(`Official cloudflared download failed: ${response.status}`)
const temp = `${destination}.download`
const hash = createHash('sha256')
const file = createWriteStream(temp, { flags: 'w' })
for await (const chunk of response.body) {
  hash.update(chunk)
  if (!file.write(chunk)) await new Promise(resolve => file.once('drain', resolve))
}
await new Promise((resolve, reject) => file.end(error => error ? reject(error) : resolve()))
const actual = hash.digest('hex')
if (actual !== SHA256) {
  await unlink(temp)
  throw new Error(`cloudflared checksum mismatch; refusing to package ${url}: ${actual}`)
}
await rename(temp, destination)
process.stdout.write(`Downloaded and verified the official cloudflared ${VERSION} Windows runtime (SHA-256 ${SHA256}).\
`)

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { createPeerTunnel } from './peer-tunnel.mjs'

test('常驻启动时拉起临时隧道，只发布能回到本机进程的公网地址', async () => {
  const before = process.cwd()
  const dir = await mkdtemp(path.join(tmpdir(), 'anime-log-peer-tunnel-'))
  process.chdir(dir)
  const publicUrl = 'https://anime-test.trycloudflare.com'
  const child = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => child.emit('close')
  let started = 0
  let probes = 0
  const tunnel = createPeerTunnel({
    env: {},
    spawnTunnel(file, args) {
      started += 1
      assert.equal(file, 'cloudflared')
      assert.deepEqual(args.slice(-2), ['--url', 'http://127.0.0.1:5273'])
      queueMicrotask(() => {
        child.stderr.emit('data', Buffer.from(`See https://docs.trycloudflare.com\n|  ${publicUrl.slice(0, 26)}`))
        child.stderr.emit('data', Buffer.from(`${publicUrl.slice(26)}  |\n`))
      })
      return child
    },
    async fetchPublic(url) {
      assert.equal(url, `${publicUrl}/api/peer/probe`)
      assert.equal(tunnel.url, '')
      probes += 1
      return Response.json({ id: probes > 1 ? tunnel.id : 'another-origin' })
    },
  })
  try {
    tunnel.start(5273)
    tunnel.start(5273)
    let saved = ''
    for (let i = 0; i < 200 && !saved; i += 1) {
      saved = await readFile('logs/tunnel-url.txt', 'utf8').catch(() => '')
      if (!saved) await sleep(20)
    }
    assert.equal(started, 1)
    assert.equal(probes, 2)
    assert.equal(tunnel.url, publicUrl)
    assert.equal(tunnel.temporary, true)
    assert.equal(saved.trim(), publicUrl)
    tunnel.stop()
    assert.equal(tunnel.url, '')
  } finally {
    tunnel.stop()
    process.chdir(before)
    await unlink(path.join(dir, 'logs', 'tunnel-url.txt')).catch(() => {})
    await rmdir(path.join(dir, 'logs')).catch(() => {})
    await rmdir(dir)
  }
})

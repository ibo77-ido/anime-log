import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { allowTrialRequest } from '../server/trial.mjs'

const server = createServer((req, res) => {
  if (allowTrialRequest(req, res, new URL(req.url, 'http://localhost'))) res.end('ok')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = `http://127.0.0.1:${server.address().port}`
const request = (path, method = 'GET') => fetch(url + path, { method, redirect: 'manual' })
try {
  const home = await request('/')
  assert.equal(home.status, 200)
  assert.equal(home.headers.get('set-cookie'), null)
  assert.equal(home.headers.get('x-robots-tag'), 'noindex, nofollow')
  for (const path of ['/assets/index-a1.js', '/api/health', '/api/bgm/search?kw=anime', '/api/bgm/meta', '/api/tencent/search?kw=anime', '/api/tencent/show?cid=example']) {
    assert.equal((await request(path)).status, 200)
  }
  for (const path of ['/unlock', '/dump.html', '/api/_dump', '/api/sync/pull', '/api/bili/qr', '/api/bili/me']) {
    assert.equal((await request(path)).status, 404)
  }
  for (const path of ['/unlock', '/api/sync/push']) {
    assert.equal((await request(path, 'POST')).status, 404)
  }
  assert.equal((await request('/api/bgm/search?kw=' + 'a'.repeat(1501))).status, 400)
  console.log('免登录试用回归通过：主页和检索可访问，旧登录及敏感接口保持关闭')
} finally {
  server.close()
  await once(server, 'close')
}

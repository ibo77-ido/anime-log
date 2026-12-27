import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// 标注里的爱奇艺卡位只在这份固定录制上有效，防止调换同名卡片后误判。
const text = readFileSync(new URL('snapshot.ndjson', import.meta.url), 'utf8').trim().replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(text).digest('hex'),
  '22f1080e93cc231c6358dd14cf54ddfb8c7987c37608c00a1c0869519560ebff', '录制已改变，请先核对原始卡位、目标 ID 和人工落点')
export const captures = text.split('\n').map(JSON.parse)

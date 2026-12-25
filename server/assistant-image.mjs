import { deflateSync } from 'node:zlib'
import { randomInt } from 'node:crypto'
import { assistantImageMaxBytes, assistantImageMaxCount } from '../shared/assistant-image-limits.mjs'

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
export function validAssistantImage(data) {
  if (typeof data !== 'string' || data.length > 8 * 1024 * 1024) return false
  const [, mime, encoded] = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data) ?? []
  if (!encoded || encoded.length % 4) return false
  const raw = Buffer.from(encoded, 'base64')
  if (raw.length > assistantImageMaxBytes) return false
  switch (mime) {
    case 'png': return raw.length >= 45 && raw.subarray(0, 8).equals(png) && raw.toString('ascii', 12, 16) === 'IHDR' && raw.toString('ascii', raw.length - 8, raw.length - 4) === 'IEND'
    case 'jpeg': return raw.length >= 12 && raw[0] === 255 && raw[1] === 216 && raw[2] === 255 && raw.at(-2) === 255 && raw.at(-1) === 217
    case 'gif': return raw.length >= 14 && ['GIF87a', 'GIF89a'].includes(raw.toString('ascii', 0, 6)) && raw.at(-1) === 0x3b
    case 'webp': return raw.length >= 20 && raw.toString('ascii', 0, 4) === 'RIFF' && raw.toString('ascii', 8, 12) === 'WEBP' && raw.readUInt32LE(4) + 8 === raw.length
    default: return false
  }
}

export function validateAssistantImages({ image, images } = {}) {
  if (image === undefined && images === undefined) return { count: 0 }
  if (image !== undefined && images !== undefined) return { error: '单张和多张图片字段不能同时使用' }
  const list = images === undefined ? [image] : images
  if (!Array.isArray(list) || list.length < 1 || list.length > assistantImageMaxCount) return { error: `每轮可发送 1 至 ${assistantImageMaxCount} 张图片` }
  let bytes = 0
  for (const data of list) {
    if (!validAssistantImage(data)) return { error: '无法读取此图片，单张不得超过 6 MB；请重新保存为 PNG、JPEG、WebP 或 GIF 后重试' }
    const encoded = data.slice(data.indexOf(',') + 1)
    bytes += encoded.length * 3 / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0)
    if (bytes > assistantImageMaxBytes) return { error: '本轮图片合计不能超过 6 MB' }
  }
  return { count: list.length }
}

function chunk(name, data = Buffer.alloc(0)) {
  const content = Buffer.concat([Buffer.from(name), data])
  let crc = ~0
  for (const byte of content) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  const size = Buffer.alloc(4), end = Buffer.alloc(4)
  size.writeUInt32BE(data.length); end.writeUInt32BE((~crc) >>> 0)
  return Buffer.concat([size, content, end])
}

export function assistantVisionProbe() {
  const colors = [['红', 238, 35, 40], ['绿', 20, 178, 45], ['蓝', 38, 64, 234], ['黄', 253, 215, 8]]
  for (let i = colors.length - 1; i > 0; i--) { const j = randomInt(i + 1); [colors[i], colors[j]] = [colors[j], colors[i]] }
  const size = 96
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2
  const pixels = Buffer.alloc(size * (size * 3 + 1))
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [, r, g, b] = colors[(y >= size / 2 ? 2 : 0) + (x >= size / 2 ? 1 : 0)]
    const offset = y * (size * 3 + 1) + 1 + x * 3
    pixels[offset] = r; pixels[offset + 1] = g; pixels[offset + 2] = b
  }
  const image = `data:image/png;base64,${Buffer.concat([png, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND')]).toString('base64')}`
  return { image, expected: colors.map(([label]) => label).join(''), text: '只识别附图的四色。按左上、右上、左下、右下顺序返回四个汉字。每个字只用红、绿、蓝或黄，不加解释。' }
}

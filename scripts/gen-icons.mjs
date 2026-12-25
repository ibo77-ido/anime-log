import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

/**
 * 生成应用图标（不装图形库，直接写 PNG）。
 * 图形语言和界面一致：一块墨绿底 + 三行「台账」，第三行短一截表示还没看完。
 * 4 倍超采样再缩小，边缘才有抗锯齿。
 */

const ACCENT = [15, 110, 86]
const CREAM = [247, 243, 236]
const DIM = [127, 216, 188]

function inRoundRect(x, y, w, h, r) {
  if (x < 0 || y < 0 || x > w || y > h) return false
  const cx = Math.min(Math.max(x, r), w - r)
  const cy = Math.min(Math.max(y, r), h - r)
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

function inCircle(x, y, cx, cy, r) {
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

function render(size) {
  const S = size * 4
  const px = new Uint8Array(S * S * 3)

  const bgR = S * 0.22
  const dotR = S * 0.05
  const rowY = [0.335, 0.5, 0.665].map((v) => v * S)
  const lineH = S * 0.062
  const lineX = S * 0.38
  const lineW = [0.44, 0.34, 0.24].map((v) => v * S)

  for (let y = 0; y < S; y += 1) {
    for (let x = 0; x < S; x += 1) {
      let c = null
      if (inRoundRect(x, y, S, S, bgR)) {
        c = ACCENT
        // 三行
        for (let i = 0; i < 3; i += 1) {
          const cy = rowY[i]
          if (inCircle(x, y, S * 0.27, cy, dotR)) {
            c = CREAM
            break
          }
          if (
            inRoundRect(x - lineX, y - (cy - lineH / 2), lineW[i], lineH, lineH / 2)
          ) {
            c = i === 2 ? DIM : CREAM
            break
          }
        }
      }
      const o = (y * S + x) * 3
      if (c) {
        px[o] = c[0]
        px[o + 1] = c[1]
        px[o + 2] = c[2]
      } else {
        px[o] = 0
        px[o + 1] = 0
        px[o + 2] = 0
      }
    }
  }

  // 缩回目标尺寸（盒式平均）
  const out = Buffer.alloc(size * size * 3)
  const k = 4
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let dy = 0; dy < k; dy += 1) {
        for (let dx = 0; dx < k; dx += 1) {
          const o = ((y * k + dy) * S + (x * k + dx)) * 3
          const isBg = px[o] !== 0 || px[o + 1] !== 0 || px[o + 2] !== 0
          if (isBg) a += 1
          r += px[o]
          g += px[o + 1]
          b += px[o + 2]
        }
      }
      const n = k * k
      const o = (y * size + x) * 3
      // 圆角外是透明：按不透明比例把颜色提亮到白底上（PNG RGB 无 alpha）
      const cov = a / n
      const bgc = [250, 249, 247]
      out[o] = Math.round((r / n) * cov + bgc[0] * (1 - cov))
      out[o + 1] = Math.round((g / n) * cov + bgc[1] * (1 - cov))
      out[o + 2] = Math.round((b / n) * cov + bgc[2] * (1 - cov))
    }
  }
  return out
}

/* ---------- 最小 PNG 编码 ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

function png(size, rgb) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolor
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const raw = Buffer.alloc(size * (size * 3 + 1))
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 3 + 1)] = 0 // filter: none
    rgb.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const outDir = path.resolve('public')
fs.mkdirSync(outDir, { recursive: true })

for (const [size, name] of [
  [192, 'icon-192.png'],
  [512, 'icon-512.png'],
  [180, 'apple-touch-icon.png'],
]) {
  const file = path.join(outDir, name)
  fs.writeFileSync(file, png(size, render(size)))
  console.log(name, fs.statSync(file).size, 'bytes')
}

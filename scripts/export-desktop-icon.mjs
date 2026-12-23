import { readFileSync, writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import sharp from 'sharp'

// 使用手机位于右侧的桌面专用原图，独立于移动端图标导出。
const source = readFileSync(
  new URL('./assets/coder-desktop.png', import.meta.url),
).toString('base64')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
  <defs><clipPath id="tile"><rect width="1024" height="1024" rx="192"/></clipPath></defs>
  <image width="1024" height="1024" href="data:image/png;base64,${source}" clip-path="url(#tile)"/>
</svg>`
const sizes = [
  16, 20, 24, 32, 40, 48, 60, 64, 72, 80, 84, 96, 108, 120, 128, 144, 160, 192,
  224, 256, 512, 1024,
]
// 先在原始分辨率裁切圆角，再用 Lanczos 缩小，避免 SVG 直接缩放位图时丢失边缘细节。
const fullSize = new Resvg(svg).render().asPng()
const images = new Map(
  await Promise.all(
    sizes.map(async (size) => [
      size,
      await sharp(fullSize)
        .resize(size, size, { kernel: sharp.kernel.lanczos3 })
        .png()
        .toBuffer(),
    ]),
  ),
)
const windowsSizes = sizes.filter((size) => size <= 256)
const ico = Buffer.alloc(6 + windowsSizes.length * 16)

ico.writeUInt16LE(1, 2)

ico.writeUInt16LE(windowsSizes.length, 4)
let offset = ico.length

for (const [index, size] of windowsSizes.entries()) {
  const entry = 6 + index * 16
  const png = images.get(size)

  ico.writeUInt8(size === 256 ? 0 : size, entry)

  ico.writeUInt8(size === 256 ? 0 : size, entry + 1)

  ico.writeUInt16LE(1, entry + 4)

  ico.writeUInt16LE(32, entry + 6)

  ico.writeUInt32LE(png.length, entry + 8)

  ico.writeUInt32LE(offset, entry + 12)

  offset += png.length
}

writeFileSync(
  new URL('./assets/coder-logo.ico', import.meta.url),
  Buffer.concat([ico, ...windowsSizes.map((size) => images.get(size))]),
)
const chunks = [
  ['icp4', 16],
  ['icp5', 32],
  ['icp6', 64],
  ['ic07', 128],
  ['ic08', 256],
  ['ic09', 512],
  ['ic10', 1024],
].map(([type, size]) => {
  const png = images.get(size)
  const header = Buffer.alloc(8)

  header.write(type, 0, 4, 'ascii')

  header.writeUInt32BE(8 + png.length, 4)

  return Buffer.concat([header, png])
})
const icns = Buffer.alloc(8)

icns.write('icns', 0, 4, 'ascii')

icns.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4)

writeFileSync(
  new URL('./assets/coder-logo.icns', import.meta.url),
  Buffer.concat([icns, ...chunks]),
)

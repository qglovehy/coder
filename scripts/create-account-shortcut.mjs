import { readFileSync, writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'

const iconNames = [
  'switch-codex-account',
  'codex-cli',
  'restart-pc-agent',
  'update-codex-cli',
  'mobile-chrome-debug',
]
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]

/** 由 SVG 生成包含透明 PNG 和多个 DPI 尺寸的 Windows 图标。
 * @param name assets 内图标的文件名，不含扩展名。
 */
function createIcon(name) {
  const iconBase = new URL('./assets/' + name, import.meta.url)
  const svg = readFileSync(new URL(iconBase.href + '.svg'), 'utf8')
  const images = sizes.map((size) =>
    new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng(),
  )
  const header = Buffer.alloc(6 + sizes.length * 16)

  header.writeUInt16LE(1, 2)

  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length

  // Windows 根据缩放比例选择原生尺寸 PNG，保留透明度和矢量渲染的抗锯齿。
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16

    header.writeUInt8(size === 256 ? 0 : size, entry)

    header.writeUInt8(size === 256 ? 0 : size, entry + 1)

    header.writeUInt16LE(1, entry + 4)

    header.writeUInt16LE(32, entry + 6)

    header.writeUInt32LE(images[index].length, entry + 8)

    header.writeUInt32LE(offset, entry + 12)

    offset += images[index].length
  }

  writeFileSync(
    new URL(iconBase.href + '.ico'),
    Buffer.concat([header, ...images]),
  )
}

for (const name of iconNames) {
  createIcon(name)
}

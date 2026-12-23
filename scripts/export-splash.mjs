import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const directory = new URL('../apps/mobile/src/launch/', import.meta.url)
const source = readFileSync(new URL('splash-mark.png', directory)).toString(
  'base64',
)
const sizes = [
  ['splash-480x762.9.png', 480, 762],
  ['splash-720x1242.9.png', 720, 1242],
  ['splash-1080x1882.9.png', 1080, 1882],
  ['splash-logo-240.png', 240, 240],
  ['splash-logo-320.png', 320, 320],
  ['splash-logo-480.png', 480, 480],
  ['dc_launchscreen_coder.png', 418, 418],
  ['dc_launchscreen_coder@2x.png', 836, 836],
  ['dc_launchscreen_coder@3x.png', 1254, 1254],
]

// 透明图案叠加统一纯色背景，避免原图底色形成方块；NinePatch 标记边框保持透明。
for (const [name, width, height] of sizes) {
  const ninePatch = name.endsWith('.9.png')
  const logoSize = ninePatch ? Math.round((width - 2) * 0.6) : width
  const left = (width - logoSize) / 2
  const top = (height - logoSize) / 2
  const inset = ninePatch ? 1 : 0
  const markers = ninePatch
    ? `<rect x="2" y="0" width="1" height="1" fill="#000"/>
      <rect x="${width - 3}" y="0" width="1" height="1" fill="#000"/>
      <rect x="0" y="2" width="1" height="1" fill="#000"/>
      <rect x="0" y="${height - 3}" width="1" height="1" fill="#000"/>
      <rect x="1" y="${height - 1}" width="${width - 2}" height="1" fill="#000"/>
      <rect x="${width - 1}" y="1" width="1" height="${height - 2}" fill="#000"/>`
    : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="${inset}" y="${inset}" width="${width - inset * 2}" height="${height - inset * 2}" fill="#111111"/>
    <image href="data:image/png;base64,${source}" x="${left}" y="${top}" width="${logoSize}" height="${logoSize}" preserveAspectRatio="xMidYMid meet"/>
    ${markers}
  </svg>`
  const renderer = new Resvg(svg)
  const path = new URL(name, directory)

  writeFileSync(path, renderer.render().asPng())

  console.log(`${fileURLToPath(path)}: ${width} × ${height}`)
}

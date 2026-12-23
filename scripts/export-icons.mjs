import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Resvg } from '@resvg/resvg-js'

const directory = 'apps/mobile/src/static/icons'

// 保留 SVG 源文件，并导出小程序可用的三倍尺寸 PNG。
for (const name of readdirSync(directory)) {
  if (!name.endsWith('.svg')) {
    continue
  }
  const svg = readFileSync(join(directory, name), 'utf8')
  const renderer = new Resvg(svg, { fitTo: { mode: 'width', value: 72 } })

  writeFileSync(
    join(directory, name.replace(new RegExp('\\.svg$'), '.png')),
    renderer.render().asPng(),
  )
}

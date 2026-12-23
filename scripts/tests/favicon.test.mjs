import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import sharp from 'sharp'

const mobile = new URL('../../apps/mobile/', import.meta.url)

test('浏览器页签使用独立图标，不再复用手机应用图标', () => {
  const html = readFileSync(new URL('index.html', mobile), 'utf8')
  const icons = [
    ...html.matchAll(new RegExp('<link\\b[^>]*rel="icon"[^>]*>', 'g')),
  ]

  assert.equal(icons.length, 1)

  assert.match(icons[0][0], new RegExp('type="image\\/png"'))

  assert.match(icons[0][0], new RegExp('sizes="48x48"'))

  assert.match(
    icons[0][0],
    new RegExp('href="\\.\\/static\\/favicon-48\\.png"'),
  )

  assert.notDeepEqual(
    readFileSync(new URL('static/favicon-48.png', mobile)),
    readFileSync(new URL('static/app-icons/icon-48.png', mobile)),
  )
})

test('独立页签图标保留右侧手机、下方连接线及终端方向', async () => {
  const favicon = readFileSync(new URL('static/favicon-48.png', mobile))
  const reference = await sharp(
    readFileSync(new URL('../assets/coder-desktop.png', import.meta.url)),
  )
    .resize(48, 48, { kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .raw()
    .toBuffer()
  const { data, info } = await sharp(favicon)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  assert.equal(info.width, 48)

  assert.equal(info.height, 48)

  assert.deepEqual(data, reference)
  const phone = (34 * 48 + 38) * 4
  const left = (34 * 48 + 9) * 4

  assert.ok(data[phone] < 50 && data[phone + 1] < 90, '手机应位于右侧')

  assert.ok(
    [...data.subarray(left, left + 3)].every((channel) => channel > 230),
    '左侧应保持留白',
  )
  let connectionPixels = 0

  for (let y = 32; y < 38; y++) {
    for (let x = 22; x < 34; x++) {
      const offset = (y * 48 + x) * 4

      if (
        data[offset] < 130 &&
        data[offset + 1] > 140 &&
        data[offset + 2] > 180
      ) {
        connectionPixels++
      }
    }
  }

  assert.ok(connectionPixels >= 8, '缩小后应保留可识别的连接线')
})

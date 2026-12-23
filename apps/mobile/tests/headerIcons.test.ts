import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { h } from 'vue'
import { Resvg } from '@resvg/resvg-js'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const name of [
  'plugin',
  'calendar',
  'thermometer',
  'memory',
  'network-traffic',
  'tool-settings',
  'arrow-left',
]) {
  test(name + ' 原生图标与 SVG 源文件保持一致', () => {
    const source = readFileSync(
      new URL('../src/static/icons/' + name + '.svg', import.meta.url),
      'utf8',
    )
    const png = readFileSync(
      new URL('../src/static/icons/' + name + '.png', import.meta.url),
    )
    const expected = new Resvg(source, {
      fitTo: { mode: 'width', value: 72 },
    })
      .render()
      .asPng()

    assert.deepEqual(png, expected)
  })

  for (const platform of ['h5', 'app'] as const) {
    test(platform + ' 界面使用 ' + name + ' 图标', () => {
      const component = compileComponent(
        new URL('../src/components/AppIcon.vue', import.meta.url),
        {},
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () => h(component, { name, size: 18 }),
      })

      app.mount(root)

      try {
        assert.equal(
          find(root, 'image')?.props.src,
          '/static/icons/' + name + (platform === 'h5' ? '.svg' : '.png'),
        )
      } finally {
        app.unmount()
      }
    })
  }
}

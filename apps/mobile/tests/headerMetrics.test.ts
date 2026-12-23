import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { RemoteBattery, RemoteTemperature } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('顶部状态栏按布局使用紧凑间距', () => {
  const styles = readFileSync(
    new URL('../src/styles/codex.scss', import.meta.url),
    'utf8',
  )

  assert.match(
    styles,
    new RegExp('(?:^|\\n)\\.header-actions\\s*\\{[^}]*gap: 5px;'),
  )

  assert.match(
    styles,
    new RegExp('\\.compact \\.header-actions\\s*\\{[^}]*gap: 2px;'),
  )
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 电池和温度独立隐藏不可用信息，恢复后重新显示`, async () => {
    setActivePinia(createPinia())
    const battery = ref<RemoteBattery | null>(null)
    const temperature = ref<RemoteTemperature | null>(null)
    const connected = ref(true)
    const now = ref(Date.now())
    const batteryComponent = compileComponent(
      new URL(
        '../src/pages/workspace/components/battery/ComputerBattery.vue',
        import.meta.url,
      ),
      {},
      {},
      platform,
    )
    const temperatureComponent = compileComponent(
      new URL(
        '../src/pages/workspace/components/temperature/ComputerTemperature.vue',
        import.meta.url,
      ),
      {},
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h('view', [
          h(batteryComponent, {
            snapshot: battery.value,
            connected: connected.value,
          }),
          h(temperatureComponent, {
            snapshot: temperature.value,
            connected: connected.value,
            now: now.value,
          }),
        ]),
    })

    /** 断言整个指标容器被移除，图标、文字和点击区域均不占位。
     * @param name 指标容器的样式类名。
     * @param visible 是否应当显示。
     */
    function expectMetric(name: string, visible: boolean) {
      assert.equal(
        Boolean(
          find(root, (element) =>
            String(element.props.class).split(' ').includes(name),
          ),
        ),
        visible,
      )
    }

    app.mount(root)

    try {
      expectMetric('computer-battery', false)

      expectMetric('computer-temperature', false)

      temperature.value = {
        status: 'available',
        source: 'acpi',
        celsius: 45,
        sensors: [],
        alertCelsius: 60,
        recoveryCelsius: 55,
        updatedAt: now.value,
      }

      await nextTick()

      expectMetric('computer-battery', false)

      expectMetric('computer-temperature', true)

      for (const status of [
        'no-battery',
        'unsupported',
        'error',
        'unknown',
      ] as const) {
        battery.value = {
          status,
          percent: null,
          charging: null,
          pluggedIn: null,
          updatedAt: now.value,
        }

        await nextTick()

        expectMetric('computer-battery', false)

        expectMetric('computer-temperature', true)
      }

      for (const percent of [
        null,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        -1,
        101,
        0,
        100,
      ]) {
        battery.value = {
          status: 'available',
          percent,
          charging: false,
          pluggedIn: false,
          updatedAt: now.value,
        }

        await nextTick()

        expectMetric('computer-battery', percent === 0 || percent === 100)

        if (percent === 0) {
          assert.equal(
            find(root, (element) => element.props.class === 'battery-percent')
              ?.text,
            '0%',
          )
        }
      }

      for (const status of ['unsupported', 'unavailable', 'error'] as const) {
        temperature.value = { ...temperature.value!, status }

        await nextTick()

        expectMetric('computer-temperature', false)

        expectMetric('computer-battery', true)
      }

      for (const celsius of [null, Number.NaN, 0, 151, 45]) {
        temperature.value = {
          ...temperature.value!,
          status: 'available',
          celsius,
        }

        await nextTick()

        expectMetric('computer-temperature', celsius === 45)
      }

      now.value += 61_000

      await nextTick()

      expectMetric('computer-temperature', false)

      expectMetric('computer-battery', true)

      temperature.value = { ...temperature.value!, updatedAt: now.value }

      await nextTick()

      expectMetric('computer-temperature', true)

      connected.value = false

      await nextTick()

      expectMetric('computer-battery', false)

      expectMetric('computer-temperature', false)

      connected.value = true

      await nextTick()

      expectMetric('computer-battery', true)

      expectMetric('computer-temperature', true)
    } finally {
      app.unmount()
    }
  })
}

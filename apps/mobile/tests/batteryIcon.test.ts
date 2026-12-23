import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { RemoteBattery } from '../src/types/protocol'
import { useTheme } from '../src/composables/useTheme'
import { quotaColor } from '../src/services/usageWindows'

test('电池图标充电时叠加 SVG 闪电，所有状态均不展示电脑两字，断线隐藏充电', async () => {
  setActivePinia(createPinia())
  const theme = useTheme()
  const battery = ref<RemoteBattery>({
    status: 'available',
    percent: 67,
    charging: true,
    pluggedIn: true,
    updatedAt: 100,
  })
  const connected = ref(true)
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/battery/ComputerBattery.vue',
      import.meta.url,
    ),
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, { snapshot: battery.value, connected: connected.value }),
  })

  app.mount(root)

  assert.equal(
    (
      find(root, (element) => element.props.class === 'computer-battery')?.props
        .style as { color: string }
    ).color,
    quotaColor(67, 'dark'),
  )

  theme.setMode('light')

  await nextTick()

  assert.equal(
    (
      find(root, (element) => element.props.class === 'computer-battery')?.props
        .style as { color: string }
    ).color,
    quotaColor(67, 'light'),
  )

  for (const percent of [0, 50, 100]) {
    battery.value = { ...battery.value, percent }

    await nextTick()

    assert.equal(
      (
        find(root, (element) => element.props.class === 'computer-battery')
          ?.props.style as { color: string }
      ).color,
      quotaColor(percent, 'light'),
    )
  }

  battery.value = { ...battery.value, percent: 67 }

  await nextTick()

  assert.match(
    String(
      find(root, (element) => element.props.class === 'battery-bolt')?.props
        .src,
    ),
    new RegExp('battery-charging\\.svg$'),
  )

  assert.equal(
    find(root, (element) => element.text === '电脑'),
    undefined,
  )

  assert.equal(
    find(root, (element) => element.props.class === 'battery-percent')?.text,
    '67%',
  )

  battery.value = { ...battery.value, charging: false }

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'battery-bolt'),
    undefined,
  )

  assert.equal(
    find(root, (element) => element.text === '电脑'),
    undefined,
  )

  battery.value = { ...battery.value, charging: true }

  connected.value = false

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'battery-bolt'),
    undefined,
  )

  assert.equal(
    find(root, (element) => element.props.class === 'battery-percent')?.text,
    undefined,
  )

  assert.equal(
    find(root, (element) => element.props.class === 'computer-battery'),
    undefined,
  )

  connected.value = true

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'battery-percent')?.text,
    '67%',
  )

  assert.ok(find(root, (element) => element.props.class === 'battery-bolt'))

  app.unmount()
})

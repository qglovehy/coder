import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { RemoteTemperature } from '../src/types/protocol'
import {
  temperaturePresentation,
  temperatureColor,
} from '../src/services/computerTemperature'
import { themeValue } from '../src/services/theme'
import { useTheme } from '../src/composables/useTheme'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 构造温度采样，测试覆盖当前、过期及错误状态。
 * @param fields 此次覆盖的快照字段。
 */
function sample(fields: Partial<RemoteTemperature> = {}): RemoteTemperature {
  return {
    status: 'available',
    source: 'acpi',
    celsius: 46.1,
    sensors: [
      {
        id: 'acpi:zone',
        label: '系统热区',
        kind: 'thermal-zone',
        celsius: 46.1,
      },
    ],
    alertCelsius: 60,
    recoveryCelsius: 55,
    updatedAt: Date.now(),
    ...fields,
  }
}

test('温度显示真实摄氏数值，断线、过期、错误、不可用都不显示旧值，热区来源明确', () => {
  const value = sample()

  assert.equal(temperaturePresentation(value, true).label, '46°C')

  assert.match(
    temperaturePresentation(value, true).detail,
    new RegExp('Windows 系统热区'),
  )

  assert.equal(temperaturePresentation(value, false).label, '—°C')

  assert.equal(
    temperaturePresentation(sample({ updatedAt: Date.now() - 61_000 }), true)
      .label,
    '—°C',
  )

  for (const status of ['unsupported', 'unavailable', 'error'] as const) {
    assert.equal(temperaturePresentation(sample({ status }), true).label, '—°C')
  }

  assert.match(
    temperaturePresentation(
      sample({ status: 'unsupported', reason: '请重启电脑代理加载更新。' }),
      true,
    ).detail,
    new RegExp('重启电脑代理'),
  )

  assert.equal(temperaturePresentation(sample({ celsius: 90 }), true).hot, true)

  assert.equal(temperaturePresentation(sample({ celsius: 60 }), true).hot, true)

  assert.equal(
    temperaturePresentation(sample({ celsius: 59 }), true).hot,
    false,
  )

  assert.doesNotMatch(
    temperaturePresentation(value, true).detail,
    new RegExp('电脑温度邮件|App 提醒'),
  )
})

test('温度采集被 Windows 拒绝时显示权限处理方式，不误报无传感器', () => {
  const value = temperaturePresentation(
    sample({
      status: 'error',
      celsius: null,
      sensors: [],
      reason: 'Windows 拒绝读取温度，请检查电脑代理的运行权限后重试',
    }),
    true,
  )

  assert.equal(value.label, '—°C')

  assert.match(value.detail, new RegExp('Windows 拒绝读取温度.*运行权限'))

  assert.doesNotMatch(value.detail, new RegExp('未提供.*传感器'))
})

test('NVIDIA 温度详情明确来源是显卡，不把 GPU 读数当作 CPU 温度', () => {
  const result = temperaturePresentation(
    sample({
      source: 'nvidia-smi',
      celsius: 50,
      sensors: [
        {
          id: 'nvidia-smi:GPU-first',
          label: 'NVIDIA GeForce RTX 4070 SUPER',
          kind: 'gpu',
          celsius: 50,
        },
      ],
    }),
    true,
  )

  assert.equal(result.label, '50°C')

  assert.match(result.detail, new RegExp('NVIDIA GeForce RTX 4070 SUPER'))

  assert.match(result.detail, new RegExp('GPU 核心温度'))

  assert.match(result.detail, new RegExp('电脑温度：暂不可读'))

  assert.match(result.detail, new RegExp('显卡温度：50°C'))
})

test('详情同时显示电脑系统温度与显卡温度，不使用 CPU 读数替代系统温度', () => {
  const value = sample({
    source: 'nvidia-smi',
    celsius: 72,
    thermalZones: [
      {
        id: 'acpi:zone',
        label: '系统热区',
        kind: 'thermal-zone',
        celsius: 40.1,
        source: 'acpi',
      },
    ],
    sensors: [
      {
        id: 'libre-hardware-monitor:cpu',
        label: 'CPU Package',
        kind: 'cpu',
        celsius: 61.5,
        source: 'libre-hardware-monitor',
      },
      {
        id: 'nvidia-smi:gpu',
        label: 'RTX 4070 SUPER',
        kind: 'gpu',
        celsius: 72,
        source: 'nvidia-smi',
      },
    ],
  })
  const result = temperaturePresentation(value, true)

  assert.equal(result.label, '72°C')

  assert.match(result.detail, new RegExp('电脑温度：40.1°C'))

  assert.match(result.detail, new RegExp('Windows 系统热区'))

  assert.match(result.detail, new RegExp('显卡温度：72°C'))

  assert.doesNotMatch(result.detail, new RegExp('CPU|61.5'))

  assert.match(
    temperaturePresentation({ ...value, thermalZones: [] }, true).detail,
    new RegExp('电脑温度：暂不可读'),
  )

  assert.match(result.detail, new RegExp('RTX 4070 SUPER 72°C（NVIDIA 驱动'))

  assert.doesNotMatch(
    temperaturePresentation(value, false).detail,
    new RegExp('40.1|72'),
  )

  assert.doesNotMatch(
    temperaturePresentation({ ...value, updatedAt: Date.now() - 61_000 }, true)
      .detail,
    new RegExp('40.1|72'),
  )
})

test('header 使用温度计 SVG，高温突出显示，更新实时数值，断线隐藏温度', async () => {
  setActivePinia(createPinia())
  const theme = useTheme()
  const snapshot = ref(sample())
  const connected = ref(true)
  const now = ref(Date.now())
  const dialogs: { title: string; content: string }[] = []
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/temperature/ComputerTemperature.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': compileComponent(
        new URL('../src/components/AppIcon.vue', import.meta.url),
      ),
      '../../../../services/dialog': {
        showDialog: async (options: { title: string; content: string }) => {
          dialogs.push(options)
        },
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        snapshot: snapshot.value,
        connected: connected.value,
        now: now.value,
      }),
  })

  app.mount(root)

  assert.equal(
    (
      find(root, (element) =>
        String(element.props.class).includes('computer-temperature'),
      )?.props.style as { color: string }
    ).color,
    temperatureColor(46.1, 'dark'),
  )

  theme.setMode('light')

  await nextTick()

  assert.equal(
    (
      find(root, (element) =>
        String(element.props.class).includes('computer-temperature'),
      )?.props.style as { color: string }
    ).color,
    temperatureColor(46.1, 'light'),
  )

  assert.ok(
    find(
      root,
      (element) => element.props.src === '/static/icons/thermometer.svg',
    ),
  )

  assert.equal(
    find(root, (element) => element.props.class === 'temperature-value')?.text,
    '46°C',
  )

  ;(
    find(root, (element) =>
      String(element.props.class).includes('computer-temperature'),
    )!.props.onClick as () => void
  )()

  assert.match(dialogs[0].content, new RegExp('系统热区'))

  assert.match(dialogs[0].content, new RegExp('电脑温度：46.1°C'))

  assert.match(dialogs[0].content, new RegExp('显卡温度：暂不可读'))

  snapshot.value = sample({ celsius: 95 })

  await nextTick()

  assert.equal(
    find(root, (element) => element.props.class === 'temperature-value')?.text,
    '95°C',
  )

  assert.ok(
    find(root, (element) => String(element.props.class).includes('hot')),
  )

  connected.value = false

  await nextTick()

  assert.equal(
    find(root, (element) =>
      String(element.props.class).includes('computer-temperature'),
    ),
    undefined,
  )

  assert.equal(
    find(root, (element) => String(element.props.class).includes(' hot')),
    undefined,
  )

  app.unmount()
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 温度计从底部累计填充，100 度封顶，颜色随温度和主题更新',
    async () => {
      setActivePinia(createPinia())
      const theme = useTheme()
      const snapshot = ref(sample({ celsius: 43 }))
      const connected = ref(true)
      const component = compileComponent(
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
          h(component, {
            snapshot: snapshot.value,
            connected: connected.value,
            now: Date.now(),
          }),
      })

      app.mount(root)

      try {
        for (const mode of ['dark', 'light'] as const) {
          theme.setMode(mode)

          for (const celsius of [1, 43, 70, 90, 100, 125]) {
            snapshot.value = sample({ celsius })

            await nextTick()

            assert.equal(
              (
                find(
                  root,
                  (element) => element.props.class === 'thermometer-level',
                )!.props.style as { height: string }
              ).height,
              Math.min(celsius, 100) + '%',
            )

            assert.equal(
              (
                find(root, (element) =>
                  String(element.props.class).includes('computer-temperature'),
                )!.props.style as { color: string }
              ).color,
              temperatureColor(celsius, mode),
            )

            assert.equal(
              find(
                root,
                (element) => element.props.class === 'temperature-value',
              )?.text,
              celsius + '°C',
            )
          }
        }

        connected.value = false

        await nextTick()

        assert.equal(
          find(root, (element) => element.props.class === 'thermometer-level'),
          undefined,
        )
      } finally {
        app.unmount()
      }
    },
  )
}

test('温度颜色与电量反向，50°C 及以下绿色、70°C 橙色、90°C 及以上红色，连续过渡', () => {
  for (const theme of ['dark', 'light'] as const) {
    assert.equal(temperatureColor(40, theme), themeValue(theme, '--quota-full'))

    assert.equal(temperatureColor(50, theme), themeValue(theme, '--quota-full'))

    assert.equal(temperatureColor(70, theme), themeValue(theme, '--quota-mid'))

    assert.equal(temperatureColor(90, theme), themeValue(theme, '--quota-low'))

    assert.equal(temperatureColor(100, theme), themeValue(theme, '--quota-low'))

    assert.notEqual(temperatureColor(60, theme), temperatureColor(65, theme))

    assert.notEqual(temperatureColor(75, theme), temperatureColor(80, theme))

    for (const boundary of [50, 70, 90]) {
      assert.equal(
        temperatureColor(boundary - 0.001, theme),
        temperatureColor(boundary + 0.001, theme),
      )
    }
  }

  assert.equal(temperatureColor(null), 'var(--neutral-aa)')

  assert.equal(temperatureColor(Number.NaN), 'var(--neutral-aa)')
})

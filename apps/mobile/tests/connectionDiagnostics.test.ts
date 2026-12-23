import assert from 'node:assert/strict'
import test from 'node:test'
import { h, ref } from 'vue'
import {
  connectionDiagnosticReport,
  protectConnectionSecret,
  recordConnectionDiagnostic,
  recordConnectionReceive,
} from '../src/services/connectionDiagnostics'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('连接诊断保留原生关闭码、耗时和版本，移除口令、请求正文及设备标识', (context) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'uni')

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getSystemInfoSync: () => ({
        appVersion: '0.1.3',
        appWgtVersion: 'diagnostic-test',
        uniPlatform: 'app',
        deviceId: 'private-device-id',
      }),
    },
  })

  context.after(() => {
    if (original) {
      Object.defineProperty(globalThis, 'uni', original)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  protectConnectionSecret('private-connection-token')

  recordConnectionDiagnostic('native.send.fail', {
    reason: 'send failed private-connection-token data=private-chat-body',
  })

  recordConnectionDiagnostic('native.close', { code: 1006, reason: 'closed' })

  recordConnectionDiagnostic('request.timeout', {
    action: 'project.list',
    durationMs: 35000,
  })

  recordConnectionReceive(128)
  const text = connectionDiagnosticReport()
  const report = JSON.parse(text)

  assert.equal(report.runtime.appWgtVersion, 'diagnostic-test')

  assert.equal(
    report.events.find(
      (event: { event: string }) => event.event === 'native.close',
    ).details.code,
    1006,
  )

  assert.equal(report.events.at(-1).details.durationMs, 35000)

  assert.ok(report.receivedCharacters >= 128)

  for (const sensitive of [
    'private-connection-token',
    'private-chat-body',
    'private-device-id',
  ]) {
    assert.equal(text.includes(sensitive), false)
  }

  for (let index = 0; index < 150; index++) {
    recordConnectionDiagnostic('bounded', { generation: index })
  }

  assert.equal(JSON.parse(connectionDiagnosticReport()).events.length, 100)
})

test('连接弹窗在连接等待期间仍可一键复制诊断，复制失败有明确反馈', async () => {
  let copied = ''
  let fail = false
  const notices: string[] = []
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/connection/ConnectionDialog.vue',
      import.meta.url,
    ),
    {
      '@/components/MotionPresence.vue': {
        setup:
          (_: unknown, { slots }: { slots: { default?: () => unknown } }) =>
          () =>
            h('view', slots.default?.()),
      },
      '@/components/AppIcon.vue': { render: () => null },
      '@/components/AppInput.vue': { render: () => null },
      '@/composables/useConnectionAddress': {
        useConnectionAddress: () => ({
          url: ref('ws://pc:8787'),
          switchingLabel: ref('切换地址'),
          rememberAddress: () => {},
          switchAddress: () => {},
        }),
      },
      '@/store/preferences': {
        usePreferencesStore: () => ({ agentToken: 'private-token' }),
      },
      '@/services/connectionDiagnostics': {
        connectionDiagnosticReport: () => 'sanitized-report',
      },
      '@/services/message': {
        message: {
          success: (value: string) => notices.push(value),
          error: (value: string) => notices.push(value),
        },
      },
    },
    {
      uni: {
        setClipboardData: (options: {
          data: string
          success: () => void
          fail: () => void
        }) => {
          copied = options.data

          if (fail) {
            options.fail()
          } else {
            options.success()
          }
        },
      },
    },
    'app',
  )
  const root = node('root')
  const app = renderer().createApp(component, {
    visible: true,
    loading: true,
    error: '',
    connected: false,
  })

  app.mount(root)

  try {
    const button = find(
      root,
      (element) => element.props['aria-label'] === '复制连接诊断',
    )!

    assert.ok(button)

    assert.notEqual(button.props.disabled, true)

    await (button.props.onClick as () => void)()

    assert.equal(copied, 'sanitized-report')

    assert.equal(notices.at(-1), '连接诊断已复制')

    fail = true

    await (button.props.onClick as () => void)()

    assert.equal(notices.at(-1), '复制失败，请重试')
  } finally {
    app.unmount()
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, type SetupContext } from 'vue'
import { transport } from '../src/services/transport'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 编译真实公共弹窗和配置表单，只替换动画与图标，保留关闭保护。
 * @param name 语音或邮箱配置组件的文件名。
 * @param keydown 记录 H5 捕获阶段 Escape 处理器的回调。
 */
function compileDialog(
  name: string,
  keydown: (handler: (event: KeyboardEvent) => void) => void,
) {
  const globals = {
    document: {
      addEventListener: (
        _name: string,
        handler: (event: KeyboardEvent) => void,
      ) => keydown(handler),
      removeEventListener: () => {},
    },
  }
  const base = compileComponent(
    new URL('../src/components/AppFormDialog.vue', import.meta.url),
    {
      './MotionPresence.vue': (
        props: { visible: boolean },
        { slots }: SetupContext,
      ) => (props.visible ? h('view', slots.default?.()) : null),
      './AppIcon.vue': { render: () => null },
    },
    globals,
    'h5',
  )
  const shell = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/ConfigurationDialog.vue',
      import.meta.url,
    ),
    { '@/components/AppFormDialog.vue': base },
    globals,
    'h5',
  )

  return compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/' + name + '.vue',
      import.meta.url,
    ),
    {
      './ConfigurationDialog.vue': shell,
      '@/components/AppIcon.vue': { render: () => null },
    },
    globals,
    'h5',
  )
}

for (const kind of ['speech', 'mail'] as const) {
  test(
    kind + ' 独立弹窗保存后关闭，保存期间拦截取消和 Escape，重开不保留密钥',
    async (context) => {
      const visible = ref(true)
      let saved = 0
      let savedTemperatureReminder: boolean | undefined
      let closed = 0
      let escape!: (event: KeyboardEvent) => void
      let finish!: () => void
      let state =
        kind === 'speech'
          ? {
              configured: true,
              appId: '123',
              secretIdConfigured: true,
              secretKeyConfigured: true,
            }
          : {
              configured: true,
              host: 'smtp.example.com',
              port: '465',
              user: 'sender@example.com',
              from: '',
              recipient: '',
              passwordConfigured: true,
              batteryReminderEnabled: false,
              temperatureReminderEnabled: false,
            }

      context.mock.method(
        transport,
        'request',
        async (action: string, payload: unknown) => {
          if (action.endsWith('.configure')) {
            if (kind === 'mail') {
              assert.deepEqual(payload, {
                host: 'smtp.example.com',
                port: '465',
                user: 'sender@example.com',
                from: '',
                recipient: 'to@example.com',
                password: 'fixture-code',
                batteryReminderEnabled: true,
                temperatureReminderEnabled: false,
              })

              state = {
                ...state,
                recipient: 'to@example.com',
                batteryReminderEnabled: true,
              }
            } else {
              assert.deepEqual(payload, {
                appId: '123',
                secretId: '',
                secretKey: 'fixture-code',
              })
            }

            await new Promise<void>((resolve) => {
              finish = resolve
            })
          }

          return state
        },
      )
      const component = compileDialog(
        kind === 'speech'
          ? 'SpeechConfigurationDialog'
          : 'MailConfigurationDialog',
        (handler) => {
          escape = handler
        },
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            visible: visible.value,
            connected: true,
            onSaved: (enabled?: boolean) => {
              saved++

              if (kind === 'mail') {
                savedTemperatureReminder = enabled
              }

              visible.value = false
            },
            onClose: () => {
              closed++

              visible.value = false
            },
          }),
      })

      app.mount(root)

      context.after(() => app.unmount())

      await nextTick()

      await nextTick()

      assert.ok(find(root, (element) => element.props.role === 'dialog'))
      const secretLabel = kind === 'speech' ? '腾讯云 SecretKey' : 'SMTP 授权码'
      const key = find(
        root,
        (element) => element.props['aria-label'] === secretLabel,
      )!

      assert.equal(key.props.type, 'password')

      assert.equal(key.props.value, '')

      if (kind === 'mail') {
        const battery = find(
          root,
          (element) => element.props['aria-label'] === '电源电量提醒',
        )!
        const temperature = find(
          root,
          (element) => element.props['aria-label'] === '电脑温度提醒',
        )!

        assert.equal(battery.props.role, 'checkbox')

        ;(battery.props.onClick as () => void)()

        await nextTick()

        assert.equal(battery.props['aria-checked'], true)

        assert.equal(temperature.props['aria-checked'], false)
        const recipient = find(
          root,
          (element) => element.props['aria-label'] === '电脑提醒收信邮箱',
        )!

        ;(recipient.props.onInput as (event: unknown) => void)({
          detail: { value: 'to@example.com' },
        })
      }

      const inputSecret = key.props.onInput as (event: unknown) => void

      inputSecret({
        detail: { value: 'fixture-code' },
      })

      await nextTick()
      const backdrop = find(
        root,
        (element) => element.props.class === 'app-form-dialog-dismiss',
      )!

      assert.ok(backdrop)

      ;(backdrop.props.onClick as (event: unknown) => void)({
        stopPropagation: () => {},
      })

      await nextTick()

      assert.equal(closed, 0)

      assert.equal(key.props.value, 'fixture-code')

      const save = find(
        root,
        (element) =>
          element.type === 'button' &&
          element.text.trim() ===
            (kind === 'speech' ? '保存语音配置' : '保存邮箱配置'),
      )!

      ;(save.props.onClick as () => void)()

      await nextTick()
      const cancel = find(
        root,
        (element) =>
          element.type === 'button' && element.text.trim() === '取消',
      )!

      assert.equal(cancel.props.disabled, true)

      assert.equal(key.props.disabled, true)

      if (kind === 'mail') {
        const battery = find(
          root,
          (element) => element.props['aria-label'] === '电源电量提醒',
        )!

        assert.equal(battery.props['aria-disabled'], true)

        ;(battery.props.onClick as () => void)()

        await nextTick()

        assert.equal(battery.props['aria-checked'], true)
      }

      const cancelClick = cancel.props.onClick as () => void

      cancelClick()

      escape({
        key: 'Escape',
        preventDefault: () => {},
        stopImmediatePropagation: () => {},
      } as unknown as KeyboardEvent)

      assert.equal(closed, 0)

      finish()

      await nextTick()

      await nextTick()

      await nextTick()

      assert.equal(saved, 1)

      if (kind === 'mail') {
        assert.equal(savedTemperatureReminder, false)
      }

      assert.equal(visible.value, false)

      visible.value = true

      await nextTick()

      await nextTick()
      const reopened = find(
        root,
        (element) => element.props['aria-label'] === secretLabel,
      )!

      assert.equal(reopened.props.value, '')

      if (kind === 'mail') {
        assert.equal(
          find(
            root,
            (element) => element.props['aria-label'] === '电源电量提醒',
          )!.props['aria-checked'],
          true,
        )
      }

      escape({
        key: 'Escape',
        preventDefault: () => {},
        stopImmediatePropagation: () => {},
      } as unknown as KeyboardEvent)

      assert.equal(closed, 1)
    },
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 邮件提醒使用自绘勾选图形，整项可切换且读取或断线时不可操作',
    async (context) => {
      const connected = ref(true)
      let finish!: (value: unknown) => void

      context.mock.method(
        transport,
        'request',
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/settings/MailConfigurationDialog.vue',
          import.meta.url,
        ),
        {
          './ConfigurationDialog.vue': (
            _props: unknown,
            { slots }: SetupContext,
          ) => h('view', slots.default?.()),
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, { visible: true, connected: connected.value }),
      })

      app.mount(root)

      context.after(() => app.unmount())
      const battery = find(
        root,
        (element) => element.props['aria-label'] === '电源电量提醒',
      )!
      const temperature = find(
        root,
        (element) => element.props['aria-label'] === '电脑温度提醒',
      )!

      assert.equal(battery.props.disabled, true)

      ;(battery.props.onClick as () => void)()

      await nextTick()

      assert.equal(battery.props['aria-checked'], false)

      finish({
        configured: true,
        host: 'smtp.example.com',
        port: '465',
        user: 'sender@example.com',
        from: '',
        recipient: 'to@example.com',
        passwordConfigured: true,
        batteryReminderEnabled: true,
        temperatureReminderEnabled: false,
      })

      await nextTick()

      await nextTick()

      assert.equal(battery.props.disabled, false)

      assert.ok(
        find(
          battery,
          (element) => element.props.class === 'mail-checkbox-mark',
        ),
      )

      assert.equal(find(battery, 'image'), undefined)

      assert.equal(find(battery, 'input'), undefined)

      ;(battery.props.onClick as () => void)()

      ;(temperature.props.onClick as () => void)()

      await nextTick()

      assert.equal(battery.props['aria-checked'], false)

      assert.equal(
        find(
          battery,
          (element) => element.props.class === 'mail-checkbox-mark',
        ),
        undefined,
      )

      assert.equal(temperature.props['aria-checked'], true)

      assert.ok(
        find(
          temperature,
          (element) => element.props.class === 'mail-checkbox-mark',
        ),
      )

      connected.value = false

      await nextTick()

      assert.equal(battery.props['aria-disabled'], true)

      ;(battery.props.onClick as () => void)()

      await nextTick()

      assert.equal(battery.props['aria-checked'], false)
    },
  )
}

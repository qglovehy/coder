import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useMailConfiguration } from '../src/composables/useMailConfiguration'
import { transport } from '../src/services/transport'
import type { MailConfigurationStatus } from '@coder/protocol/mailConfiguration'

const configured: MailConfigurationStatus = {
  host: 'smtp.example.com',
  port: '465',
  user: 'sender@example.com',
  from: '',
  recipient: '',
  configured: true,
  passwordConfigured: true,
  batteryReminderEnabled: false,
  temperatureReminderEnabled: false,
}

test('SMTP 不回填授权码，保存校验且去重，成功清空凭据并刷新状态', async (context) => {
  let finish!: (value: MailConfigurationStatus) => void
  let saved = 0
  let savedTemperatureReminder: boolean | undefined
  const calls: string[] = []

  context.mock.method(
    transport,
    'request',
    async (action: string, payload: unknown) => {
      calls.push(action)

      if (action === 'mail.configure') {
        assert.deepEqual(payload, {
          host: configured.host,
          port: '587',
          user: configured.user,
          from: '',
          recipient: '',
          password: 'new-code',
          batteryReminderEnabled: false,
          temperatureReminderEnabled: false,
        })

        return new Promise<MailConfigurationStatus>((resolve) => {
          finish = resolve
        })
      }

      return configured
    },
  )
  const scope = effectScope()
  const mail = scope.run(() =>
    useMailConfiguration({
      visible: () => true,
      connected: () => true,
      saved: (status) => {
        saved++

        savedTemperatureReminder = status.temperatureReminderEnabled
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.equal(mail.draft.value.password, '')

  mail.draft.value.port = '0'

  await mail.save()

  assert.match(mail.error.value, new RegExp('端口'))

  assert.deepEqual(calls, ['mail.configuration'])

  mail.draft.value.port = '587'

  mail.draft.value.password = 'new-code'
  const pending = mail.save()

  await mail.save()

  assert.deepEqual(calls, ['mail.configuration', 'mail.configure'])

  finish({ ...configured, port: '587' })

  await pending

  assert.equal(saved, 1)

  assert.equal(savedTemperatureReminder, false)

  assert.equal(mail.draft.value.password, '')

  assert.equal(mail.success.value, true)
})

test('SMTP 关闭或断线清除授权码，迟到响应不能覆盖新表单', async (context) => {
  const visible = ref(true)
  const connected = ref(true)
  let finish!: (value: MailConfigurationStatus) => void
  let saved = 0

  context.mock.method(transport, 'request', async (action: string) => {
    if (action === 'mail.configure') {
      return new Promise<MailConfigurationStatus>((resolve) => {
        finish = resolve
      })
    }

    return configured
  })
  const scope = effectScope()
  const mail = scope.run(() =>
    useMailConfiguration({
      visible: () => visible.value,
      connected: () => connected.value,
      saved: () => {
        saved++
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  mail.draft.value.password = 'pending-code'
  const pending = mail.save()

  visible.value = false

  await nextTick()

  assert.equal(mail.draft.value.password, '')

  visible.value = true

  await nextTick()

  mail.draft.value.password = 'new-draft'

  finish(configured)

  await pending

  assert.equal(saved, 0)

  assert.equal(mail.draft.value.password, 'new-draft')

  connected.value = false

  await nextTick()

  assert.equal(mail.draft.value.password, '')

  assert.equal(mail.state.value, null)
})

test('旧代理拒绝读取后不能提交凭据；可重试读取，保存失败保留草稿和原因', async (context) => {
  let oldAgent = true
  const calls: string[] = []

  context.mock.method(transport, 'request', async (action: string) => {
    calls.push(action)

    if (oldAgent) {
      throw new Error('项目不能为空')
    }

    if (action === 'mail.configure') {
      throw new Error('电脑配置文件不可写')
    }

    return configured
  })
  const scope = effectScope()
  const mail = scope.run(() =>
    useMailConfiguration({ visible: () => true, connected: () => true }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.match(mail.error.value, new RegExp('更新并重启 PC Agent'))

  await mail.save()

  assert.deepEqual(calls, ['mail.configuration'])

  oldAgent = false

  await mail.read()

  mail.draft.value.password = 'retry-code'

  await mail.save()

  assert.equal(mail.draft.value.password, 'retry-code')

  assert.match(mail.error.value, new RegExp('不可写'))

  assert.equal(mail.saving.value, false)
})

test('旧 SMTP 接口缺少提醒选项时要求更新代理，不允许提交无法生效的开关', async (context) => {
  const calls: string[] = []

  context.mock.method(transport, 'request', async (action: string) => {
    calls.push(action)

    return {
      ...configured,
      batteryReminderEnabled: undefined,
      temperatureReminderEnabled: undefined,
    }
  })
  const scope = effectScope()
  const mail = scope.run(() =>
    useMailConfiguration({ visible: () => true, connected: () => true }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.match(mail.error.value, new RegExp('更新并重启电脑代理'))

  assert.equal(mail.state.value, null)

  await mail.save()

  assert.deepEqual(calls, ['mail.configuration'])
})

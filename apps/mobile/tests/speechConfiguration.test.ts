import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useSpeechConfiguration } from '../src/composables/useSpeechConfiguration'
import { transport } from '../src/services/transport'
import type { SpeechConfigurationStatus } from '@coder/protocol/speechConfiguration'

const configured: SpeechConfigurationStatus = {
  configured: true,
  appId: '123',
  secretIdConfigured: true,
  secretKeyConfigured: true,
}

test('语音配置读取状态不填充已有密钥，保存去重，成功清空凭据草稿', async (context) => {
  let finish!: (value: SpeechConfigurationStatus) => void
  let saved = 0
  const calls: string[] = []

  context.mock.method(
    transport,
    'request',
    async (action: string, payload: unknown) => {
      calls.push(action)

      if (action === 'speech.configure') {
        assert.deepEqual(payload, {
          appId: '456',
          secretId: '',
          secretKey: 'new-key',
        })

        return new Promise<SpeechConfigurationStatus>((resolve) => {
          finish = resolve
        })
      }

      return configured
    },
  )
  const scope = effectScope()
  const speech = scope.run(() =>
    useSpeechConfiguration({
      visible: () => true,
      connected: () => true,
      saved: () => {
        saved++
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.deepEqual(speech.draft.value, {
    appId: '123',
    secretId: '',
    secretKey: '',
  })

  speech.draft.value.appId = 'invalid'

  await speech.save()

  assert.match(speech.error.value, new RegExp('AppID'))

  assert.deepEqual(calls, ['speech.configuration'])

  speech.draft.value.appId = '456'

  speech.draft.value.secretKey = 'new-key'
  const pending = speech.save()

  await speech.save()

  assert.equal(speech.saving.value, true)

  assert.deepEqual(calls, ['speech.configuration', 'speech.configure'])

  finish({ ...configured, appId: '456' })

  await pending

  assert.equal(saved, 1)

  assert.equal(speech.draft.value.secretKey, '')

  assert.equal(speech.saving.value, false)

  assert.equal(speech.success.value, true)
})

test('语音配置关闭或断线即清除密钥，迟到保存结果不能覆盖新的表单', async (context) => {
  const visible = ref(true)
  const connected = ref(true)
  let finish!: (value: SpeechConfigurationStatus) => void
  let saved = 0

  context.mock.method(transport, 'request', async (action: string) => {
    if (action === 'speech.configure') {
      return new Promise<SpeechConfigurationStatus>((resolve) => {
        finish = resolve
      })
    }

    return configured
  })
  const scope = effectScope()
  const speech = scope.run(() =>
    useSpeechConfiguration({
      visible: () => visible.value,
      connected: () => connected.value,
      saved: () => {
        saved++
      },
    }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  speech.draft.value.secretKey = 'pending-key'
  const pending = speech.save()

  visible.value = false

  await nextTick()

  assert.equal(speech.draft.value.secretKey, '')

  visible.value = true

  await nextTick()

  speech.draft.value.secretKey = 'new-draft'

  finish(configured)

  await pending

  assert.equal(saved, 0)

  assert.equal(speech.draft.value.secretKey, 'new-draft')

  assert.equal(speech.success.value, false)

  connected.value = false

  await nextTick()

  assert.deepEqual(speech.draft.value, {
    appId: '',
    secretId: '',
    secretKey: '',
  })

  assert.equal(speech.state.value, null)
})

test('语音配置读取失败可重试，保存失败保留当前草稿和明确错误', async (context) => {
  let failing = true

  context.mock.method(transport, 'request', async (action: string) => {
    if (failing || action === 'speech.configure') {
      throw new Error('电脑配置文件不可写')
    }

    return configured
  })
  const scope = effectScope()
  const speech = scope.run(() =>
    useSpeechConfiguration({ visible: () => true, connected: () => true }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.equal(speech.state.value, null)

  assert.match(speech.error.value, new RegExp('不可写'))

  failing = false

  await speech.read()

  speech.draft.value.secretKey = 'retry-key'

  await speech.save()

  assert.equal(speech.draft.value.secretKey, 'retry-key')

  assert.equal(speech.saving.value, false)

  assert.match(speech.error.value, new RegExp('不可写'))
})

test('旧代理误返回项目不能为空时说明接口未加载，不要求选择项目或发送凭据', async (context) => {
  const calls: string[] = []

  context.mock.method(transport, 'request', async (action: string) => {
    calls.push(action)

    throw new Error('项目不能为空')
  })
  const scope = effectScope()
  const speech = scope.run(() =>
    useSpeechConfiguration({ visible: () => true, connected: () => true }),
  )!

  context.after(() => scope.stop())

  await nextTick()

  assert.match(speech.error.value, new RegExp('尚未加载语音配置接口'))

  assert.match(speech.error.value, new RegExp('重启 PC Agent'))

  assert.equal(speech.error.value.includes('项目不能为空'), false)

  speech.draft.value = {
    appId: '123',
    secretId: 'fixture-id',
    secretKey: 'fixture-key',
  }

  await speech.save()

  assert.deepEqual(calls, ['speech.configuration'])
})

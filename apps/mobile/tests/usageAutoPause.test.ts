import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import type { RemoteUsage } from '../src/types/protocol'

const failures: [string, () => Promise<RemoteUsage>][] = [
  [
    '服务商返回不可用原因',
    async () => ({
      buckets: [],
      fetchedAt: 1,
      unavailableReason: '服务商用量查询失败，请稍后刷新',
    }),
  ],
  [
    '请求异常',
    async () => {
      throw new Error('连接已断开')
    },
  ],
]

test('连续完成事件和定时器在五秒内只自动读取一次，手动读取和切换电脑仍可立即获取', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })

  setActivePinia(createPinia())
  const usage = useUsageStore()
  const request = context.mock.method(transport, 'request', async () => ({
    buckets: [],
    fetchedAt: Date.now(),
  }))

  await usage.refresh()

  for (let index = 0; index < 100; index++) {
    await usage.refresh()
  }

  assert.equal(request.mock.callCount(), 1)

  await usage.refresh(true)

  assert.equal(request.mock.callCount(), 2)

  context.mock.timers.setTime(105000)

  await usage.refresh()

  assert.equal(request.mock.callCount(), 3)

  usage.reset()

  await usage.refresh()

  assert.equal(request.mock.callCount(), 4)
})

for (const [name, fail] of failures) {
  test(`用量查询失败后暂停自动查询，手动查询成功才恢复：${name}`, async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: 100000 })

    setActivePinia(createPinia())
    const usage = useUsageStore()
    let respond = fail
    const request = context.mock.method(transport, 'request', () => respond())

    await usage.refresh()

    assert.equal(usage.autoPaused, true)

    assert.ok(usage.error)

    await usage.refresh()

    assert.equal(request.mock.callCount(), 1)

    await usage.refresh(true)

    assert.equal(request.mock.callCount(), 2)

    assert.equal(usage.autoPaused, true)

    respond = async () => ({ buckets: [], fetchedAt: 2 })

    await usage.refresh(true)

    assert.equal(usage.autoPaused, false)

    assert.equal(usage.error, '')

    context.mock.timers.setTime(105000)

    await usage.refresh()

    assert.equal(request.mock.callCount(), 4)
  })
}

test('切换电脑或 CLI 后清除自动查询暂停状态', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()

  context.mock.method(transport, 'request', failures[1][1])

  await usage.refresh()

  assert.equal(usage.autoPaused, true)

  usage.reset()

  assert.equal(usage.autoPaused, false)
})

for (const [name, fail] of failures) {
  test(`较新的成功推送到达后，旧请求失败不暂停自动查询：${name}`, async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: 100000 })

    setActivePinia(createPinia())
    const usage = useUsageStore()
    let finish!: () => void
    const request = context.mock.method(
      transport,
      'request',
      () =>
        new Promise<RemoteUsage>((resolve, reject) => {
          finish = () => {
            void fail().then(resolve, reject)
          }
        }),
    )
    const pending = usage.refresh()

    usage.update({ buckets: [], fetchedAt: 2 })

    finish()

    await pending

    assert.equal(usage.error, '')

    assert.equal(usage.autoPaused, false)

    request.mock.mockImplementation(async () => ({ buckets: [], fetchedAt: 3 }))

    context.mock.timers.setTime(105000)

    await usage.refresh()

    assert.equal(request.mock.callCount(), 2)
  })
}

test('手动查询的旧成功响应不能恢复较新失败快照的自动查询', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  const request = context.mock.method(transport, 'request', failures[1][1])

  await usage.refresh()

  let finish!: (value: RemoteUsage) => void

  request.mock.mockImplementation(
    () =>
      new Promise<RemoteUsage>((resolve) => {
        finish = resolve
      }),
  )
  const pending = usage.refresh(true)

  usage.update({
    buckets: [],
    fetchedAt: 3,
    unavailableReason: '较新的服务故障',
  })

  finish({ buckets: [], fetchedAt: 2 })

  await pending

  assert.equal(usage.error, '较新的服务故障')

  assert.equal(usage.autoPaused, true)
})

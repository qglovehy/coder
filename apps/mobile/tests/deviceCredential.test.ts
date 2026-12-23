import assert from 'node:assert/strict'
import test from 'node:test'
import {
  authenticateDeviceCredential,
  deviceCredentialUnavailable,
} from '../src/services/deviceCredential'
import {
  installAndroidNativeBridge,
  type AndroidNativeBridge,
} from '../src/services/nativeBridge'

/** 提供最小的系统凭据桥替身，按请求标识返回原生结果。
 * @param read 按请求标识读取原生验证结果。
 */
function credentialBridge(read: (id: string) => string): AndroidNativeBridge {
  return {
    startRecording: () => '',
    readRecording: () => '',
    stopRecording: () => '',
    pendingShares: () => '[]',
    acknowledgeShare: () => {},
    checkDeviceCredential: () => '{"available":true}',
    startDeviceCredential: () => '{"id":"request","status":"pending"}',
    readDeviceCredential: read,
    cancelDeviceCredential: () => {},
  }
}

test('缺少桥或无锁屏密码时报告不可用，旧请求的成功不能放行', async () => {
  installAndroidNativeBridge(undefined)

  assert.match(deviceCredentialUnavailable(), new RegExp('备用解锁模块'))

  installAndroidNativeBridge(
    credentialBridge(() => '{"id":"old","status":"verified"}'),
  )

  try {
    assert.equal(deviceCredentialUnavailable(), '')

    const result = await authenticateDeviceCredential().result

    assert.equal(result.verified, false)

    assert.match(result.error, new RegExp('失效'))
  } finally {
    installAndroidNativeBridge(undefined)
  }
})

test('系统验证成功后释放原生请求，取消和超时均不能放行', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let status = 'pending'
  const bridge = credentialBridge((id) => JSON.stringify({ id, status }))
  const cancel = context.mock.method(bridge, 'cancelDeviceCredential', () => {})

  installAndroidNativeBridge(bridge)

  try {
    const verified = authenticateDeviceCredential()

    status = 'verified'

    context.mock.timers.tick(200)

    assert.equal((await verified.result).verified, true)

    assert.equal(cancel.mock.callCount(), 1)

    status = 'pending'

    const cancelled = authenticateDeviceCredential()

    cancelled.cancel()

    assert.equal((await cancelled.result).verified, false)

    const timedOut = authenticateDeviceCredential()

    context.mock.timers.tick(120000)

    const result = await timedOut.result

    assert.equal(result.verified, false)

    assert.match(result.error, new RegExp('超时'))
  } finally {
    installAndroidNativeBridge(undefined)
  }
})

test('原生检查或结果损坏时保留失败，不把缺失结果当成功', async () => {
  const bridge = credentialBridge(() => 'invalid')

  bridge.checkDeviceCredential = () =>
    '{"available":false,"error":"未设置锁屏密码"}'

  installAndroidNativeBridge(bridge)

  try {
    assert.equal(deviceCredentialUnavailable(), '未设置锁屏密码')

    const result = await authenticateDeviceCredential().result

    assert.equal(result.verified, false)

    assert.match(result.error, new RegExp('读取系统验证结果'))
  } finally {
    installAndroidNativeBridge(undefined)
  }
})

test('系统页面主动取消时提供提示，不把取消结果当成功', async () => {
  installAndroidNativeBridge(
    credentialBridge((id) => JSON.stringify({ id, status: 'cancelled' })),
  )

  try {
    const result = await authenticateDeviceCredential().result

    assert.equal(result.verified, false)

    assert.match(result.error, new RegExp('已取消'))
  } finally {
    installAndroidNativeBridge(undefined)
  }
})

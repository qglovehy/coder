import assert from 'node:assert/strict'
import test from 'node:test'
import { ref } from 'vue'
import {
  APP_LOCK_SUCCESS_DURATION,
  createAppLock,
  verificationPeriod,
} from '../src/services/appLock'
import {
  authenticateFingerprint,
  type FingerprintApi,
} from '../src/services/fingerprint'

/** 构造本机日期与可控认证，运行实际应用锁逻辑。
 * @param saved 模拟手机上已经保存的解锁记录。
 */
function fixture(saved = '') {
  let storage = saved
  let time = new Date(2026, 9, 5, 9).getTime()
  let success: () => void = () => {}
  let failure: (error: { code?: number; message?: string }) => void = () => {}
  let credentialComplete: (value: {
    verified: boolean
    error: string
  }) => void = () => {}
  let cancelCount = 0
  let starts = 0
  let failWrite = false
  let supported = true
  const api: FingerprintApi = {
    isSupport: () => supported,
    isKeyguardSecure: () => true,
    isEnrolledFingerprints: () => true,
    authenticate: (verified, rejected) => {
      success = verified

      failure = rejected

      starts++
    },
    cancel: () => {
      cancelCount++
    },
  }
  const options = {
    native: true,
    locked: ref(false),
    read: () => storage,
    write: (value: string) => {
      if (failWrite) {
        throw new Error('Storage full')
      }

      storage = value
    },
    fingerprint: () => api,
    credentialUnavailable: () => '',
    credential: () => ({
      result: new Promise<{ verified: boolean; error: string }>((resolve) => {
        credentialComplete = resolve
      }),
      cancel: () => credentialComplete({ verified: false, error: '' }),
    }),
    now: () => time,
  }
  const lock = createAppLock(options)

  return {
    lock,
    options,
    api,
    saved: () => storage,
    success: () => success(),
    failure: (code: number, message = '') => failure({ code, message }),
    credentialSuccess: () => credentialComplete({ verified: true, error: '' }),
    credentialFailure: () =>
      credentialComplete({
        verified: false,
        error: '系统锁屏密码验证已取消，请重新验证',
      }),
    starts: () => starts,
    cancelled: () => cancelCount,
    setTime: (hour: number, day = 5) => {
      time = new Date(2026, 9, day, hour).getTime()
    },
    failStorage: () => {
      failWrite = true
    },
    unsupported: () => {
      supported = false
    },
  }
}

/** 等待实际认证 Promise 完成并同步界面状态。 */
async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

test('默认关闭，开启前认证，只有成功且保存后才生效', async () => {
  const f = fixture()

  assert.equal(f.lock.enabled.value, false)

  f.lock.toggle()

  assert.equal(f.lock.enabled.value, false)

  assert.equal(f.lock.busy.value, true)

  f.success()

  await flush()

  assert.equal(f.lock.enabled.value, true)

  assert.equal(f.lock.locked.value, false)

  assert.equal(
    JSON.parse(f.saved()).verifiedPeriod,
    verificationPeriod(f.options.now()),
  )
})

test('当天后台返回和冷启动复用成功记录，18 点不重复验证，次日首次进入重新验证', async () => {
  const f = fixture()

  f.lock.toggle()

  f.success()

  await flush()

  f.lock.hide()

  assert.equal(f.lock.locked.value, true)

  assert.equal(f.lock.panelVisible.value, false)

  assert.equal(f.lock.privacyVisible.value, true)

  f.lock.show()

  assert.equal(f.lock.locked.value, false)

  assert.equal(f.lock.panelVisible.value, false)

  assert.equal(f.lock.privacyVisible.value, false)

  assert.equal(f.starts(), 1)
  const restarted = createAppLock({ ...f.options, locked: ref(false) })

  restarted.show()

  assert.equal(restarted.locked.value, false)

  assert.equal(f.starts(), 1)

  f.setTime(18)

  f.lock.hide()

  f.lock.show()

  assert.equal(f.starts(), 1)

  assert.equal(f.lock.locked.value, false)

  f.setTime(9, 6)

  f.lock.hide()

  f.lock.show()

  assert.equal(f.lock.locked.value, true)

  f.success()

  await flush()

  assert.equal(f.starts(), 2)
})

test('旧版日间或晚间成功记录兼容当天免验证，过期记录次日仍需验证', () => {
  for (const suffix of [':day', ':evening']) {
    const f = fixture(
      JSON.stringify({ enabled: true, verifiedPeriod: '2026-10-5' + suffix }),
    )

    f.setTime(20)

    f.lock.show()

    assert.equal(f.lock.locked.value, false)

    assert.equal(f.starts(), 0)

    f.setTime(9, 6)

    f.lock.hide()

    f.lock.show()

    assert.equal(f.lock.locked.value, true)

    assert.equal(f.starts(), 1)

    f.lock.cancel()
  }
})

test('第一次在晚上打开只验证一次，不连续弹两次', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.setTime(20)

  f.lock.show()

  f.success()

  await flush()

  f.lock.hide()

  f.lock.show()

  assert.equal(f.starts(), 1)

  assert.equal(f.lock.locked.value, false)
})

test('指纹不匹配继续识别，失败和取消不保存成功记录', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.lock.show()

  f.failure(4)

  assert.equal(f.lock.busy.value, true)

  assert.match(f.lock.hint.value, new RegExp('不匹配'))

  f.failure(5)

  await flush()

  assert.equal(f.lock.locked.value, true)

  assert.match(f.lock.error.value, new RegExp('次数过多'))

  f.lock.show()

  assert.equal(f.starts(), 1)
  const pending = f.lock.authenticate()

  f.lock.cancel()

  f.success()

  await pending

  assert.equal(f.lock.locked.value, true)

  assert.equal(JSON.parse(f.saved()).verifiedPeriod, '')
})

test('连续指纹不匹配后仍接受本次正确指纹，无需重新启动认证', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.lock.show()

  for (let attempt = 0; attempt < 3; attempt++) {
    f.failure(4)

    await flush()

    assert.equal(f.lock.busy.value, true)

    assert.equal(f.lock.locked.value, true)
  }

  f.success()

  await flush()

  assert.equal(f.starts(), 1)

  assert.equal(f.lock.locked.value, false)

  assert.equal(f.lock.verified.value, true)
})

test('系统次数限制结束识别，迟到指纹不放行，恢复后手动重试可解锁', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.lock.show()

  f.failure(5)

  await flush()

  assert.equal(f.lock.busy.value, false)

  assert.match(
    f.lock.error.value,
    new RegExp('等待系统恢复后点击“重新验证指纹”'),
  )

  f.success()

  await flush()

  assert.equal(f.lock.locked.value, true)

  assert.equal(JSON.parse(f.saved()).verifiedPeriod, '')
  const restrictedRetry = f.lock.authenticate()

  f.failure(5)

  await restrictedRetry

  assert.equal(f.lock.busy.value, false)

  assert.equal(f.lock.locked.value, true)
  const recoveredRetry = f.lock.authenticate()

  f.success()

  await recoveredRetry

  assert.equal(f.lock.locked.value, false)

  assert.equal(f.lock.verified.value, true)

  assert.equal(f.starts(), 3)
})

test('开启时指纹触发次数限制，备用密码仍能完成原始开启操作', async () => {
  const f = fixture()

  f.lock.toggle()

  f.failure(5)

  await flush()

  assert.equal(f.lock.enabled.value, false)

  assert.equal(f.lock.busy.value, false)

  f.lock.useCredential()

  f.success()

  await flush()

  assert.equal(f.lock.enabled.value, false)

  assert.equal(f.lock.method.value, 'credential')

  f.credentialSuccess()

  await flush()

  assert.equal(f.lock.enabled.value, true)

  assert.equal(f.lock.verified.value, true)

  assert.equal(JSON.parse(f.saved()).enabled, true)
})

test('原生指纹无回调时可手动重启，旧成功无效且保留解锁和开关目的', async () => {
  for (const purpose of ['unlock', 'enable', 'disable'] as const) {
    const f = fixture(
      purpose === 'enable' ? '' : '{"enabled":true,"verifiedPeriod":""}',
    )
    const callbacks: (() => void)[] = []
    const start = f.api.authenticate

    f.api.authenticate = (success, failure, options) => {
      callbacks.push(success)

      start(success, failure, options)
    }

    if (purpose === 'unlock') {
      f.lock.show()
    } else {
      f.lock.toggle()
    }

    f.lock.retryFingerprint()

    assert.equal(f.starts(), 2)

    assert.equal(f.cancelled(), 1)

    assert.equal(f.lock.busy.value, true)

    callbacks[0]()

    await flush()

    assert.equal(f.lock.busy.value, true)

    assert.equal(f.lock.verified.value, false)

    assert.equal(
      f.saved(),
      purpose === 'enable' ? '' : '{"enabled":true,"verifiedPeriod":""}',
    )

    callbacks[1]()

    await flush()

    assert.equal(f.lock.enabled.value, purpose !== 'disable')

    assert.equal(f.lock.locked.value, false)

    assert.equal(f.lock.verified.value, true)

    f.lock.cancel()
  }
})

test('原生指纹无回调直到超时仍释放等待状态，手动重试可完成开启', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()

  f.lock.toggle()

  context.mock.timers.tick(60000)

  await flush()

  assert.equal(f.lock.busy.value, false)

  assert.equal(f.lock.enabled.value, false)

  assert.match(f.lock.error.value, new RegExp('识别已停止.*重新验证指纹'))

  f.lock.retryFingerprint()

  f.success()

  await flush()

  assert.equal(f.starts(), 2)

  assert.equal(f.lock.enabled.value, true)

  assert.equal(f.lock.verified.value, true)
})

test('后台取消指纹并忽略迟到成功，跨日成功也不放行', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.lock.show()

  f.lock.hide()

  f.success()

  await flush()

  assert.equal(f.lock.locked.value, true)

  f.lock.show()

  f.setTime(0, 6)

  f.success()

  await flush()

  assert.equal(f.lock.locked.value, true)

  assert.match(f.lock.error.value, new RegExp('日期已变更'))
})

test('备用密码保留开启或关闭目的，后台成功返回前台后完整展示动画', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()

  f.lock.toggle()

  f.lock.useCredential()

  f.lock.retryFingerprint()

  assert.equal(f.starts(), 1)

  assert.equal(f.lock.method.value, 'credential')

  f.lock.hide()

  f.credentialSuccess()

  await flush()

  assert.equal(f.lock.enabled.value, true)

  assert.equal(f.lock.locked.value, true)

  context.mock.timers.tick(APP_LOCK_SUCCESS_DURATION * 2)

  f.lock.show()

  assert.equal(f.lock.locked.value, false)

  assert.equal(f.lock.verified.value, true)

  await flush()

  context.mock.timers.tick(APP_LOCK_SUCCESS_DURATION - 1)

  assert.equal(f.lock.panelVisible.value, true)

  context.mock.timers.tick(1)

  assert.equal(f.lock.panelVisible.value, false)

  f.lock.toggle()

  f.lock.useCredential()

  f.credentialSuccess()

  await flush()

  assert.equal(f.lock.enabled.value, false)

  assert.equal(JSON.parse(f.saved()).enabled, false)
})

test('取消、设备能力改变和未知错误均提供具体原因，失败不保存且可重新验证', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  for (const [code, expected] of [
    [1, new RegExp('未开放')],
    [2, new RegExp('锁屏密码')],
    [3, new RegExp('录入指纹')],
    [6, new RegExp('已取消')],
    [7, new RegExp('错误码：7.*设备反馈：宿主未响应')],
  ] as const) {
    const pending = f.lock.authenticate()

    f.failure(code, code === 7 ? '宿主未响应' : '')

    await pending

    assert.equal(f.lock.locked.value, true)

    assert.equal(f.lock.busy.value, false)

    assert.match(f.lock.error.value, expected)

    assert.equal(JSON.parse(f.saved()).verifiedPeriod, '')
  }

  const retry = f.lock.authenticate()

  assert.equal(f.lock.error.value, '')

  f.success()

  await retry

  assert.equal(f.lock.verified.value, true)
})

test('系统密码页取消后返回 APP 保留原因，不自动重试指纹清空失败提示', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.lock.show()

  f.lock.useCredential()

  f.lock.hide()

  f.credentialFailure()

  await flush()

  f.lock.show()

  assert.equal(f.lock.panelVisible.value, true)

  assert.equal(f.lock.locked.value, true)

  assert.equal(f.lock.busy.value, false)

  assert.match(f.lock.error.value, new RegExp('已取消'))

  assert.equal(f.starts(), 1)

  assert.equal(JSON.parse(f.saved()).verifiedPeriod, '')
})

test('保存失败仍锁定，设备不支持或旧包缺少备用能力时不能开启', async () => {
  const f = fixture('{"enabled":true,"verifiedPeriod":""}')

  f.failStorage()

  f.lock.show()

  f.success()

  await flush()

  assert.equal(f.lock.locked.value, true)

  assert.match(f.lock.error.value, new RegExp('保存'))
  const unsupported = fixture()

  unsupported.unsupported()

  unsupported.lock.toggle()

  assert.equal(unsupported.starts(), 0)

  assert.equal(unsupported.lock.enabled.value, false)
  const oldPackage = createAppLock({
    ...unsupported.options,
    fingerprint: () => undefined,
  })

  oldPackage.toggle()

  assert.equal(oldPackage.enabled.value, false)

  assert.match(oldPackage.reason.value, new RegExp('指纹模块'))
  const noBackup = createAppLock({
    ...f.options,
    read: () => '',
    credentialUnavailable: () => '缺少备用模块',
  })

  noBackup.toggle()

  assert.equal(noBackup.enabled.value, false)
})

test('损坏的已有锁记录不能默认放行，非原生平台不读取或开启应用锁', () => {
  const f = fixture('invalid')

  assert.equal(f.lock.locked.value, true)
  const web = createAppLock({
    ...f.options,
    native: false,
    locked: ref(false),
    read: () => {
      throw new Error('Must not read')
    },
  })

  web.toggle()

  assert.equal(web.locked.value, false)

  assert.equal(web.enabled.value, false)
})

test('指纹请求超时取消原生识别，迟到的成功不能改变结果', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const task = authenticateFingerprint(f.api, () => {})

  context.mock.timers.tick(60000)

  f.success()
  const result = await task.result

  assert.equal(result.verified, false)

  assert.match(result.error, new RegExp('超时'))

  assert.equal(f.cancelled(), 1)
})

test('验证通过后保留成功展示，重复点击不认证，动画结束才收起；后台立即遮蔽', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()

  f.lock.toggle()

  f.success()

  await flush()

  assert.equal(f.lock.verified.value, true)

  assert.equal(f.lock.panelVisible.value, true)

  assert.equal(f.lock.busy.value, false)

  await f.lock.authenticate()

  f.lock.toggle()

  assert.equal(f.starts(), 1)

  context.mock.timers.tick(APP_LOCK_SUCCESS_DURATION - 1)

  assert.equal(f.lock.panelVisible.value, true)

  context.mock.timers.tick(1)

  assert.equal(f.lock.panelVisible.value, false)

  f.setTime(9, 6)

  f.lock.hide()

  f.lock.show()

  f.success()

  await flush()

  assert.equal(f.lock.verified.value, true)

  f.lock.hide()

  assert.equal(f.lock.verified.value, false)

  assert.equal(f.lock.locked.value, true)

  context.mock.timers.tick(APP_LOCK_SUCCESS_DURATION)

  assert.equal(f.lock.locked.value, true)

  f.lock.show()

  assert.equal(f.lock.panelVisible.value, false)

  assert.equal(f.starts(), 2)
})

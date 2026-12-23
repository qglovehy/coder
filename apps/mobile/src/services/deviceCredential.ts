import { androidNativeBridge } from './nativeBridge'
import type { AuthenticationTask } from './fingerprint'

/** 检查备用系统密码页是否存在，缺少桥接时禁止开启应用锁。 */
export function deviceCredentialUnavailable() {
  const bridge = androidNativeBridge()

  if (
    !bridge?.checkDeviceCredential ||
    !bridge.startDeviceCredential ||
    !bridge.readDeviceCredential ||
    !bridge.cancelDeviceCredential
  ) {
    return '安装包未包含备用解锁模块，请重新完整云打包'
  }

  try {
    const result = JSON.parse(bridge.checkDeviceCredential()) as {
      available?: boolean
      error?: string
    }

    return result.available === true
      ? ''
      : result.error || '当前设备或卓易通未开放系统锁屏密码验证'
  } catch {
    return '无法检查备用解锁能力，请更新安装包后重试'
  }
}

/** 启动独立的系统密码验证，轮询只读取本次请求的结果。 */
export function authenticateDeviceCredential(): AuthenticationTask {
  const bridge = androidNativeBridge()!
  let id = ''
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let complete: (value: { verified: boolean; error: string }) => void = () => {}
  const result = new Promise<{ verified: boolean; error: string }>(
    (resolve) => {
      complete = resolve
    },
  )
  const deadline = Date.now() + 120000

  /** 停止轮询并取消属于本次请求的原生页面。
   * @param verified 系统是否确认本次验证成功。
   * @param error 失败时展示的说明。
   */
  function finish(verified: boolean, error: string) {
    if (settled) {
      return
    }

    settled = true

    clearTimeout(timer)

    try {
      if (id) {
        bridge.cancelDeviceCredential?.(id)
      }
    } catch {
      // 原生页面已关闭时也需要完成前端请求。
    }

    complete({ verified, error })
  }

  /** 读取带请求标识的验证结果，不接受旧页面的成功状态。 */
  function poll() {
    if (settled) {
      return
    }

    try {
      const value = JSON.parse(bridge.readDeviceCredential!(id)) as {
        id?: string
        status?: string
        error?: string
      }

      if (value.id !== id) {
        finish(false, '系统验证请求已失效，请重新尝试')
      } else if (value.status === 'verified') {
        finish(true, '')
      } else if (value.status === 'cancelled') {
        finish(false, '系统锁屏密码验证已取消，请重新验证')
      } else if (value.status !== 'pending') {
        finish(false, value.error || '系统锁屏密码验证失败，请重试')
      } else if (Date.now() >= deadline) {
        finish(false, '验证超时，请重新尝试')
      } else {
        timer = setTimeout(poll, 200)
      }
    } catch {
      finish(false, '无法读取系统验证结果，请更新安装包后重试')
    }
  }

  try {
    const value = JSON.parse(bridge.startDeviceCredential!()) as {
      id?: string
      error?: string
    }

    id = value.id || ''

    if (id) {
      poll()
    } else {
      finish(false, value.error || '无法打开系统锁屏密码验证')
    }
  } catch {
    finish(false, '无法打开系统锁屏密码验证')
  }

  return { result, cancel: () => finish(false, '') }
}

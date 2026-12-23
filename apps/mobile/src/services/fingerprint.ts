export interface FingerprintApi {
  isSupport: () => boolean
  isKeyguardSecure: () => boolean
  isEnrolledFingerprints: () => boolean
  authenticate: (
    success: () => void,
    failure: (error: { code?: number; message?: string }) => void,
    options: { message: string },
  ) => void
  cancel: () => void
}

export interface AuthenticationResult {
  verified: boolean
  error: string
}

export interface AuthenticationTask {
  result: Promise<AuthenticationResult>
  cancel: () => void
}

/** 只在原生 App 中获取指纹模块，旧安装包与其他平台返回不可用。 */
export function nativeFingerprint(): FingerprintApi | undefined {
  // #ifdef APP-PLUS
  if (typeof plus !== 'undefined') {
    return plus.fingerprint
  }
  // #endif

  return undefined
}

/** 检查硬件、锁屏密码与已录入指纹，保留容器不支持的真实结果。
 * @param api 当前安装包提供的原生指纹模块。
 */
export function fingerprintUnavailable(api: FingerprintApi | undefined) {
  try {
    if (!api) {
      return '安装包未包含指纹模块，请更新完整 APK 后重试'
    }

    if (!api.isSupport()) {
      return '当前设备或卓易通环境未开放指纹识别'
    }

    if (!api.isKeyguardSecure()) {
      return '请先在手机系统设置中设置锁屏密码'
    }

    if (!api.isEnrolledFingerprints()) {
      return '请先在手机系统设置中录入指纹'
    }
  } catch {
    return '无法检查指纹能力，请确认设备或卓易通支持指纹识别'
  }

  return ''
}

/** 将系统失败原因转为可操作的提示，未知错误保留设备反馈。
 * @param error 指纹模块返回的错误码及说明。
 */
function fingerprintFailure(error: { code?: number; message?: string }) {
  switch (error.code) {
    case 1: {
      return '当前设备或卓易通环境未开放指纹识别，请使用系统锁屏密码'
    }
    case 2: {
      return '手机尚未设置锁屏密码，请先在系统设置中设置'
    }
    case 3: {
      return '手机尚未录入指纹，请先在系统设置中录入'
    }
    case 5: {
      return '指纹尝试次数过多，系统已限制指纹识别。请使用系统锁屏密码，或等待系统恢复后点击“重新验证指纹”'
    }
    case 6: {
      return '指纹验证已取消，请重新验证或使用系统锁屏密码'
    }
    default: {
      const code = Number.isFinite(error.code)
        ? '（错误码：' + error.code + '）'
        : ''
      const detail =
        typeof error.message === 'string'
          ? error.message.trim().slice(0, 160)
          : ''

      return (
        '指纹验证失败' +
        code +
        '，请重试或使用系统锁屏密码' +
        (detail ? '。设备反馈：' + detail : '')
      )
    }
  }
}

/** 创建可取消的指纹认证；不匹配允许继续识别，过期回调不能放行。
 * @param api 原生指纹接口。
 * @param hint 更新当前认证面板的提示。
 */
export function authenticateFingerprint(
  api: FingerprintApi,
  hint: (text: string) => void,
): AuthenticationTask {
  let settled = false
  let complete: (value: AuthenticationResult) => void = () => {}
  const result = new Promise<AuthenticationResult>((resolve) => {
    complete = resolve
  })

  /** 结束本次请求，先失效回调再停止系统识别。
   * @param value 本次验证的结果。
   */
  function finish(value: AuthenticationResult) {
    if (settled) {
      return
    }

    settled = true

    clearTimeout(timer)

    try {
      api.cancel()
    } catch {
      // 原生请求已经结束时仍保证前端 Promise 完成。
    }

    complete(value)
  }

  const timer = setTimeout(() => {
    finish({
      verified: false,
      error: '指纹验证超时，识别已停止。请点击“重新验证指纹”或使用系统锁屏密码',
    })
  }, 60000)

  try {
    api.authenticate(
      () => finish({ verified: true, error: '' }),
      (error) => {
        if (settled) {
          return
        }

        if (error.code === 4) {
          hint('指纹不匹配，请重新触碰指纹传感器')

          return
        }

        finish({
          verified: false,
          error: fingerprintFailure(error),
        })
      },
      { message: '验证指纹以解锁 CodeR' },
    )
  } catch {
    finish({ verified: false, error: '无法启动指纹验证，请更新安装包后重试' })
  }

  return {
    result,
    cancel: () => finish({ verified: false, error: '' }),
  }
}

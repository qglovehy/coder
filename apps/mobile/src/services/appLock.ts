import { computed, nextTick, ref, type Ref } from 'vue'
import type { AuthenticationTask, FingerprintApi } from './fingerprint'
import { authenticateFingerprint, fingerprintUnavailable } from './fingerprint'
import { STORE_STORAGE_KEYS } from '../store/storage'

export const APP_LOCK_STORAGE_KEY = STORE_STORAGE_KEYS.appLock
export const APP_LOCK_SUCCESS_DURATION = 1000

/** 生成手机本地日期标识，冷启动共享当天的成功验证记录。
 * @param time 当前时间戳。
 */
export function verificationPeriod(time: number) {
  const date = new Date(time)

  return date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + date.getDate()
}

/** 管理本机应用锁，认证成功与记录保存成功后才放行。
 * @param options 平台认证、持久化、共享锁状态与当前时间的实现。
 */
export function createAppLock(options: {
  native: boolean
  locked: Ref<boolean>
  read: () => string
  write: (value: string) => void
  fingerprint: () => FingerprintApi | undefined
  credentialUnavailable: () => string
  credential: () => AuthenticationTask
  now: () => number
}) {
  const enabled = ref(false)
  const ready = ref(false)
  const reason = ref('')
  const error = ref('')
  const hint = ref('请触碰手机指纹传感器')
  const action = ref<'unlock' | 'enable' | 'disable' | null>(null)
  const busy = ref(false)
  const verified = ref(false)
  const method = ref<'fingerprint' | 'credential' | null>(null)
  const credentialReady = ref(false)
  const backgrounded = ref(false)
  let proof = ''
  let visible = true
  let revision = 0
  let task: AuthenticationTask | undefined
  let successTimer: ReturnType<typeof setTimeout> | undefined
  let pendingSuccess = false
  const locked = options.locked
  const panelVisible = computed(
    () =>
      !backgrounded.value &&
      (locked.value || action.value !== null || verified.value),
  )
  const privacyVisible = computed(() => backgrounded.value && enabled.value)

  if (options.native) {
    try {
      const saved = options.read()

      if (saved) {
        const value = JSON.parse(saved) as {
          enabled?: boolean
          verifiedPeriod?: string
        }

        if (typeof value.enabled !== 'boolean') {
          throw new Error('Invalid lock setting')
        }

        enabled.value = value.enabled

        // 兼容旧版日间、晚间记录，已成功验证的当天无需再次认证。
        proof =
          typeof value.verifiedPeriod === 'string'
            ? value.verifiedPeriod.replace(new RegExp(':(day|evening)$'), '')
            : ''
      }
    } catch {
      enabled.value = true

      error.value = '解锁记录读取失败，请验证后重新保存'
    }
  }

  locked.value = enabled.value && proof !== verificationPeriod(options.now())

  /** 检查原生模块与备用解锁，不能在能力不完整时开启应用锁。 */
  function refresh() {
    reason.value = options.native
      ? fingerprintUnavailable(options.fingerprint()) ||
        options.credentialUnavailable()
      : '指纹解锁仅支持 Android 原生 App'

    credentialReady.value = options.native && !options.credentialUnavailable()

    ready.value = options.native && !reason.value
  }

  /** 取消认证并失效尚未到达的成功回调。 */
  function cancel() {
    revision++

    pendingSuccess = false

    clearTimeout(successTimer)

    verified.value = false

    task?.cancel()

    task = undefined

    busy.value = false

    method.value = null

    action.value = null
  }

  /** 成功界面挂载后再计时，系统密码页在后台完成时等回到前台展示。 */
  function showSuccess() {
    verified.value = true

    clearTimeout(successTimer)
    const ticket = revision

    void nextTick().then(() => {
      if (ticket !== revision || !visible || !verified.value) {
        return
      }

      successTimer = setTimeout(() => {
        verified.value = false
      }, APP_LOCK_SUCCESS_DURATION)
    })
  }

  /** 验证指纹或备用密码，禁止并发认证与跨日迟到回调。
   * @param credential 是否使用系统锁屏密码。
   */
  async function authenticate(credential = false) {
    if (
      !options.native ||
      busy.value ||
      verified.value ||
      !panelVisible.value ||
      !visible
    ) {
      return
    }

    refresh()

    const unavailable = credential
      ? options.credentialUnavailable()
      : fingerprintUnavailable(options.fingerprint())

    if (unavailable) {
      error.value = unavailable

      return
    }

    const attempt = ++revision
    const period = verificationPeriod(options.now())
    const purpose = action.value || 'unlock'

    error.value = ''

    hint.value = credential
      ? '请在系统页面验证锁屏密码'
      : '请触碰手机指纹传感器'

    busy.value = true

    method.value = credential ? 'credential' : 'fingerprint'

    try {
      task = credential
        ? options.credential()
        : authenticateFingerprint(options.fingerprint()!, (text) => {
            if (attempt === revision) {
              hint.value = text
            }
          })

      const result = await task.result

      if (attempt !== revision) {
        return
      }

      if (!result.verified) {
        error.value = result.error || '验证已取消，请重新验证'

        return
      }

      if (period !== verificationPeriod(options.now())) {
        error.value = '日期已变更，请重新验证'

        return
      }

      const nextEnabled = purpose !== 'disable'
      const nextProof = nextEnabled ? period : ''

      options.write(
        JSON.stringify({ enabled: nextEnabled, verifiedPeriod: nextProof }),
      )

      enabled.value = nextEnabled

      proof = nextProof

      locked.value = nextEnabled && !visible

      action.value = null

      if (visible) {
        showSuccess()
      } else {
        pendingSuccess = true
      }
    } catch {
      error.value = '验证或保存解锁记录失败，请检查设备存储后重试'
    } finally {
      if (attempt === revision) {
        task = undefined

        busy.value = false

        method.value = null
      }
    }
  }

  /** 开关变化先认证，未验证成功不会修改已保存设置。 */
  function toggle() {
    refresh()

    if (busy.value || verified.value || (!enabled.value && !ready.value)) {
      return
    }

    action.value = enabled.value ? 'disable' : 'enable'

    return authenticate()
  }

  /** 手动重启无响应的指纹请求，保留原始目的并忽略旧请求回调。 */
  function retryFingerprint() {
    if (!visible || !panelVisible.value || verified.value) {
      return
    }

    if (busy.value) {
      if (method.value !== 'fingerprint') {
        return
      }

      const purpose = action.value

      cancel()

      action.value = purpose
    }

    void authenticate()
  }

  /** 切换到备用密码，保留开启、关闭或解锁的原始目的。 */
  function useCredential() {
    const purpose = action.value

    cancel()

    action.value = purpose

    void authenticate(true)
  }

  /** 进入后台时遮住内容；系统密码页导致的切换保留本次验证。 */
  function hide() {
    visible = false

    backgrounded.value = true

    if (method.value !== 'credential') {
      cancel()
    }

    locked.value = enabled.value
  }

  /** 每天首次进入前台验证，同一天重开复用已保存的成功记录。 */
  function show() {
    visible = true

    locked.value = enabled.value && proof !== verificationPeriod(options.now())

    backgrounded.value = false

    refresh()

    if (pendingSuccess) {
      pendingSuccess = false

      if (!locked.value) {
        showSuccess()
      }
    }

    if (locked.value && !busy.value && !error.value) {
      void authenticate()
    }
  }

  return {
    native: options.native,
    enabled,
    locked,
    ready,
    reason,
    error,
    hint,
    action,
    busy,
    verified,
    method,
    credentialReady,
    panelVisible,
    privacyVisible,
    refresh,
    authenticate,
    retryFingerprint,
    toggle,
    useCredential,
    cancel,
    hide,
    show,
  }
}

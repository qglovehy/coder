import { computed, onScopeDispose, ref } from 'vue'
import type { RemoteCliAuthentication, RemoteModel } from '@/types/protocol'
import type { CliProvider } from '@/services/cliProfiles'
import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'
import { isCodexProvider } from '@coder/protocol/apiConnections'
import {
  codexRoutingNetworkHint,
  isCodexRoutingError,
} from '@/services/workspaceErrors'

const routingDiscoveryTimeout = new RegExp(
  'workspace routing discovery timed out',
  'i',
)

/** 管理当前电脑与 CLI 的授权状态，切换后忽略旧响应并停止旧轮询。
 * @param options 当前上下文、已认证的传输接口及授权完成回调。
 */
export function useCliAuthentication(options: {
  context: () => string
  provider: () => CliProvider
  supported: () => boolean
  active: () => boolean
  request: (action: string) => Promise<RemoteCliAuthentication>
  models?: () => Promise<RemoteModel[]>
  authenticated: () => void
}) {
  const state = ref<RemoteCliAuthentication | null>(null)
  const busy = ref(false)
  const visible = computed(() =>
    Boolean(state.value && state.value.state !== 'authenticated'),
  )
  let revision = 0
  let pending: Promise<RemoteCliAuthentication | null> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let preparingSince: number | undefined
  let failures = 0

  /** 清理离开的 CLI 状态与轮询，不取消电脑上用户已开始的授权。 */
  function reset() {
    revision++

    clearTimeout(timer)

    timer = undefined

    pending = undefined

    state.value = null

    busy.value = false

    preparingSince = undefined

    failures = 0
  }

  /** 仅在当前页面可用时继续查询，后台或切换上下文后不再发起请求。
   * @param intervalMs 服务建议的轮询间隔。
   */
  function schedule(intervalMs = 3000) {
    if (options.active()) {
      const ticket = revision
      const context = options.context()

      timer = setTimeout(
        () => {
          if (
            ticket === revision &&
            context === options.context() &&
            options.active()
          ) {
            void perform('auth.status', true)
          }
        },
        Number.isFinite(intervalMs)
          ? Math.max(1000, Math.min(30000, intervalMs))
          : 3000,
      )
    }
  }

  /** 读取或发起登录，仅应用当前上下文的响应，轮询不触发浏览器跳转。
   * @param action 查询状态或由用户主动开始授权的动作。
   * @param automatic 自动检查不切换按钮的加载状态，避免持续闪动。
   */
  function perform(
    action: 'auth.status' | 'auth.login',
    automatic = false,
  ): Promise<RemoteCliAuthentication | null> {
    if (!options.supported()) {
      reset()

      return Promise.resolve(null)
    }

    if (pending) {
      return pending
    }

    clearTimeout(timer)

    busy.value = !automatic
    const ticket = revision
    const context = options.context()
    const previous = state.value?.state
    const request = (async () => {
      try {
        let result = await options.request(action)

        if (ticket !== revision || context !== options.context()) {
          return null
        }

        if (
          !result ||
          ![
            'authenticated',
            'required',
            'pending',
            'preparing',
            'unavailable',
          ].includes(result.state)
        ) {
          throw new Error('电脑未返回有效登录状态，请更新代理后重新检查')
        }

        if (
          result.state === 'unavailable' &&
          isCodexProvider(options.provider()) &&
          isCodexRoutingError(result.message || '')
        ) {
          throw new Error(result.message)
        }

        if (result.state === 'pending') {
          const provider = options.provider()

          if (
            !isCodexProvider(provider) &&
            provider !== 'grok' &&
            provider !== 'claude' &&
            provider !== 'gemini'
          ) {
            throw new Error('Unsupported browser authorization')
          }

          if (
            result.loginTarget === 'computer' &&
            (isCodexProvider(provider) || provider === 'gemini')
          ) {
            delete result.authorizationUrl

            delete result.userCode
          } else {
            result.authorizationUrl = cliAuthorizationUrl(
              provider,
              result.authorizationUrl,
            )

            if (
              isCodexProvider(provider) &&
              result.loginTarget !== 'browser' &&
              (!result.userCode || typeof result.userCode !== 'string')
            ) {
              throw new Error('未获取到有效授权码，请重新登录')
            }
          }
        }

        if (result.state === 'preparing') {
          preparingSince ??= Date.now()

          if (Date.now() - preparingSince >= 60000) {
            failures = 3

            throw new Error(
              '登录已完成，但模型准备超时。请确认账号权限或模型配置后重新检查。',
            )
          }
        }

        if (result.state === 'authenticated' && options.models) {
          const models = await options.models()

          if (ticket !== revision || context !== options.context()) {
            return null
          }

          if (!Array.isArray(models)) {
            throw new Error('未获取到有效模型目录，请重新检查')
          }

          if (
            !models.some(
              (model) => typeof model?.id === 'string' && model.id.trim(),
            )
          ) {
            result = {
              state: 'unavailable',
              message:
                '已登录，但账号暂无可用模型。请确认账号权限或模型配置后重新检查。',
            }
          }
        }

        if (
          result.state === 'authenticated' ||
          result.state === 'required' ||
          result.state === 'pending'
        ) {
          preparingSince = undefined
        }

        failures = 0

        if (result.state === 'pending' || result.state === 'preparing') {
          schedule(result.pollIntervalMs)
        }

        state.value = result

        if (
          result.state === 'authenticated' &&
          previous &&
          previous !== 'authenticated'
        ) {
          options.authenticated()
        }

        return result
      } catch (cause) {
        if (ticket === revision && context === options.context()) {
          const message =
            cause instanceof Error
              ? cause.message
              : '登录服务暂不可用，请重新检查'
          const routingError =
            isCodexProvider(options.provider()) && isCodexRoutingError(message)
          const retrying =
            ((routingError && routingDiscoveryTimeout.test(message)) ||
              previous === 'pending' ||
              previous === 'preparing' ||
              failures > 0) &&
            failures < 3 &&
            options.active()

          if (retrying) {
            failures++

            schedule()
          }

          state.value = {
            state: 'unavailable',
            loginTarget: state.value?.loginTarget,
            ...(routingError && { loginDisabled: true }),
            message: routingError
              ? codexRoutingNetworkHint +
                (retrying
                  ? `正在自动重试（${failures}/3）…`
                  : '恢复后点「重新检查」。')
              : message,
          }
        }

        return null
      } finally {
        if (ticket === revision && context === options.context()) {
          busy.value = false

          pending = undefined
        }
      }
    })()

    pending = request

    return request
  }

  onScopeDispose(reset)

  /** 主动检查开启新一轮有限重试，复用仍在进行的请求。 */
  function refresh() {
    if (!pending) {
      failures = 0
    }

    return perform('auth.status')
  }

  return {
    state,
    busy,
    visible,
    reset,
    refresh,
    login: () => perform('auth.login'),
  }
}

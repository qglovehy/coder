import { onScopeDispose, ref, watch, type Ref } from 'vue'
import type {
  RemoteCliAuthentication,
  RemoteModelCatalogEntry,
} from '../types/protocol'
import { isCliProvider, type CliProvider } from '../services/cliProfiles'
import {
  codexRoutingNetworkHint,
  isCodexRoutingError,
} from '../services/workspaceErrors'

interface CatalogContext {
  revision: number
  connected: boolean
  active: boolean
  capabilities: string[]
  providers: CliProvider[]
  provider: CliProvider
  authentication: RemoteCliAuthentication | null
}

type AuthenticationStates = Partial<
  Record<CliProvider, RemoteCliAuthentication['state']>
>

/** 管理接入目录与活动状态；会话切换和执行配置仍由工作区协调。
 * @param options 当前连接上下文、共享运行状态以及只读请求接口。
 */
export function useCliCatalog(options: {
  context: () => CatalogContext
  runningProviders: Ref<CliProvider[]>
  request: (
    action: 'device.cliActivity' | 'device.modelCatalog',
  ) => Promise<unknown>
  refreshAuthentication?: () => Promise<unknown>
}) {
  const authentication = ref<AuthenticationStates>({})
  const logoutProviders = ref<CliProvider[]>([])
  const models = ref<RemoteModelCatalogEntry[]>([])
  const error = ref('')
  const loading = ref(false)
  let activityPending: number | undefined
  let catalogPending: number | undefined
  let catalogSequence = 0
  let nextCatalogAt = 0
  let catalogRevision = -1
  let nextActivityAt = 0
  let activityRevision = -1
  let activitySequence = 0
  let disposed = false

  watch(
    () => options.context().authentication,
    (state) => {
      const previous = authentication.value[options.context().provider]

      if (state && previous !== state.state) {
        authentication.value = {
          ...authentication.value,
          [options.context().provider]: state.state,
        }

        if (
          previous &&
          (previous === 'authenticated' || state.state === 'authenticated')
        ) {
          invalidate()
        }
      }
    },
    { flush: 'sync' },
  )

  /** 接入配置或连接变化时清除目录，并使旧查询失效。 */
  function invalidate() {
    catalogSequence++

    catalogPending = undefined

    loading.value = false

    nextCatalogAt = 0

    models.value = []

    error.value = ''
  }

  /** 切换电脑或重置工作区时清除登录状态及目录。 */
  function reset() {
    invalidate()

    activityPending = undefined

    nextActivityAt = 0

    authentication.value = {}

    logoutProviders.value = []

    activitySequence++
  }

  /** 应用账号变更并使旧目录、活动查询失效，避免迟到响应恢复旧登录状态。
   * @param provider 登录状态发生变化的内置接入。
   * @param state 电脑确认的最新授权状态。
   */
  function updateAuthentication(
    provider: CliProvider,
    state: RemoteCliAuthentication,
  ) {
    activitySequence++

    activityPending = undefined

    nextActivityAt = 0

    authentication.value = { ...authentication.value, [provider]: state.state }

    invalidate()
  }

  /** 目录快照与当前授权不一致时重新核实，保留登录详情并忽略检查期间已更新的状态。
   * @param states 目录或活动查询返回的授权摘要。
   * @param context 查询开始时的工作区上下文。
   */
  async function reconcileAuthentication(
    states: AuthenticationStates,
    context: CatalogContext,
  ) {
    const current = options.context()

    if (
      context.provider === current.provider &&
      context.authentication === current.authentication &&
      states[current.provider] &&
      states[current.provider] !== current.authentication?.state
    ) {
      await options.refreshAuthentication?.()
    }
  }

  /** 查询所有可用接入模型，忽略重复请求、失效连接和已卸载页面。 */
  async function refreshModels() {
    const context = { ...options.context() }

    if (
      disposed ||
      !context.connected ||
      !context.capabilities.includes('workspace.unified') ||
      !context.capabilities.includes('device.modelCatalog') ||
      catalogPending !== undefined ||
      (catalogRevision === context.revision && Date.now() < nextCatalogAt)
    ) {
      return
    }
    const sequence = ++catalogSequence

    catalogPending = sequence

    loading.value = true

    catalogRevision = context.revision

    // 查询失败也保留短暂冷却，反复开关弹窗不会重扫全部接入。
    nextCatalogAt = Date.now() + 5000

    try {
      const entries = await options.request('device.modelCatalog')

      if (
        disposed ||
        context.revision !== options.context().revision ||
        sequence !== catalogSequence
      ) {
        return
      }

      if (!Array.isArray(entries)) {
        throw new Error('未获取到有效模型目录')
      }

      const available = entries.filter(
        (entry) =>
          isCliProvider(entry.provider) &&
          options.context().providers.includes(entry.provider) &&
          Array.isArray(entry.models),
      )

      const states: AuthenticationStates = {}

      for (const entry of available) {
        if (entry.authentication) {
          states[entry.provider] = entry.authentication
        }
      }
      const current = options.context()

      models.value = available.map((entry) => ({
        ...entry,
        ...(entry.provider === current.provider &&
          current.authentication && {
            authentication: current.authentication.state,
          }),
        ...(typeof entry.error === 'string' &&
          isCodexRoutingError(entry.error) && {
            error: codexRoutingNetworkHint,
          }),
      }))

      authentication.value = {
        ...authentication.value,
        ...states,
        ...(current.authentication
          ? { [current.provider]: current.authentication.state }
          : {}),
      }

      error.value =
        models.value.find((entry) => entry.provider === current.provider)
          ?.error || ''

      const incomplete = available.some(
        (entry) =>
          entry.error ||
          (entry.authentication === 'authenticated' && !entry.models.length),
      )

      nextCatalogAt = Date.now() + (incomplete ? 5000 : 30000)

      await reconcileAuthentication(states, context)
    } catch (cause) {
      if (
        !disposed &&
        context.revision === options.context().revision &&
        sequence === catalogSequence
      ) {
        error.value = cause instanceof Error ? cause.message : '模型读取失败'
      }
    } finally {
      if (catalogPending === sequence) {
        catalogPending = undefined

        loading.value = false
      }
    }
  }

  /** 同步各接入运行与登录状态，新登录完成后自动更新模型。
   * @param afterCompletion 已收到任务结束事件，重新读取接入状态。
   */
  async function refreshActivity(afterCompletion = false) {
    const context = { ...options.context() }

    if (
      disposed ||
      !context.connected ||
      !context.active ||
      !context.capabilities.includes('device.cliActivity') ||
      (!afterCompletion &&
        (activityPending === context.revision ||
          (activityRevision === context.revision &&
            Date.now() < nextActivityAt)))
    ) {
      return
    }

    activityPending = context.revision
    const sequence = ++activitySequence

    activityRevision = context.revision

    nextActivityAt = Date.now() + 5000

    try {
      const result = (await options.request('device.cliActivity')) as {
        running?: unknown
        authentication?: Record<string, unknown>
        logoutProviders?: unknown
      }

      if (
        disposed ||
        context.revision !== options.context().revision ||
        sequence !== activitySequence
      ) {
        return
      }

      logoutProviders.value = Array.isArray(result?.logoutProviders)
        ? result.logoutProviders.filter(
            (provider): provider is CliProvider =>
              isCliProvider(provider) && context.providers.includes(provider),
          )
        : []

      options.runningProviders.value = Array.isArray(result?.running)
        ? [...new Set(result.running.filter(isCliProvider))]
        : []
      const states = Object.fromEntries(
        Object.entries(result?.authentication || {}).filter(
          ([provider, state]) =>
            isCliProvider(provider) &&
            typeof state === 'string' &&
            [
              'authenticated',
              'required',
              'pending',
              'preparing',
              'unavailable',
            ].includes(state),
        ),
      ) as AuthenticationStates
      const current = options.context()

      const nextAuthentication: AuthenticationStates = {
        ...states,
        ...(current.authentication
          ? { [current.provider]: current.authentication.state }
          : {}),
      }
      const newlyAuthenticated = Object.entries(nextAuthentication).some(
        ([provider, state]) =>
          state === 'authenticated' &&
          authentication.value[provider as CliProvider] !== 'authenticated',
      )

      if (
        Object.keys(nextAuthentication).length !==
          Object.keys(authentication.value).length ||
        Object.entries(nextAuthentication).some(
          ([provider, state]) =>
            authentication.value[provider as CliProvider] !== state,
        )
      ) {
        authentication.value = nextAuthentication
      }

      if (
        models.value.some(
          (entry) =>
            nextAuthentication[entry.provider] &&
            nextAuthentication[entry.provider] !== entry.authentication,
        )
      ) {
        models.value = models.value.map((entry) =>
          nextAuthentication[entry.provider] &&
          nextAuthentication[entry.provider] !== entry.authentication
            ? { ...entry, authentication: nextAuthentication[entry.provider] }
            : entry,
        )
      }

      if (newlyAuthenticated) {
        invalidate()

        void refreshModels()
      }

      await reconcileAuthentication(states, context)
    } catch {
      // 辅助状态读取失败时保留最近结果，不影响切换和模型选择。
    } finally {
      if (
        activityPending === context.revision &&
        sequence === activitySequence
      ) {
        activityPending = undefined
      }
    }
  }

  onScopeDispose(() => {
    disposed = true

    reset()
  })

  return {
    authentication,
    logoutProviders,
    updateAuthentication,
    models,
    error,
    loading,
    refreshModels,
    refreshActivity,
    invalidate,
    reset,
  }
}

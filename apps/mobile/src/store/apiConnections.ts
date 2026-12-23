import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'
import type {
  ApiConnection,
  ApiConnectionsSnapshot,
  ApiProvider,
} from '@coder/protocol/apiConnections'
import { transport } from '@/services/transport'

/** 在已认证连接上管理 API 接入；Key 只在本次保存请求中发送，不持久化到网页。 */
export const useApiConnectionsStore = defineStore('apiConnections', () => {
  const snapshot = ref<ApiConnectionsSnapshot>({ revision: 0, connections: [] })
  const supported = ref(false)
  const visible = ref(false)
  const localVisible = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  let revision = 0
  let disposed = false
  let refreshing: Promise<void> | undefined

  /** 读取当前电脑的配置列表，断线后的迟到结果不写回新电脑。 */
  async function refreshNow() {
    if (transport.status.value !== 'connected' || disposed) {
      return
    }
    const ticket = revision

    loading.value = true

    error.value = ''

    try {
      const status = await transport.request<{ capabilities?: string[] }>(
        'device.status',
      )

      if (disposed || ticket !== revision) {
        return
      }

      supported.value = Boolean(
        status.capabilities?.includes('api.connections'),
      )

      if (supported.value) {
        const result =
          await transport.request<ApiConnectionsSnapshot>('api.connections')

        if (
          !disposed &&
          ticket === revision &&
          result.revision >= snapshot.value.revision
        ) {
          snapshot.value = result
        }
      }
    } catch {
      if (!disposed && ticket === revision) {
        error.value = '读取接入配置失败，请重试'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** 多个视图共享同一次目录刷新，断线后可立即启动新电脑的读取。 */
  async function refresh() {
    if (refreshing) {
      return refreshing
    }
    const pending = refreshNow()

    refreshing = pending

    try {
      await pending
    } finally {
      if (refreshing === pending) {
        refreshing = undefined
      }
    }
  }

  /** 提交修改并合并并发推送；连接已变化时丢弃结果。
   * @param action 保存或删除操作。
   * @param payload 本次提交字段，不保存到本地存储。
   */
  async function mutate(
    action: 'api.save' | 'api.remove',
    payload: Record<string, unknown>,
  ) {
    if (
      saving.value ||
      loading.value ||
      transport.status.value !== 'connected' ||
      !supported.value
    ) {
      throw new Error('请等待电脑连接和配置读取完成')
    }
    const ticket = revision

    saving.value = true

    error.value = ''

    try {
      const result = await transport.request<
        ApiConnectionsSnapshot & { id?: ApiProvider }
      >(action, { ...payload, revision: snapshot.value.revision })

      if (disposed || ticket !== revision) {
        throw new Error('电脑连接已变化，请在当前电脑核对保存结果')
      }

      if (result.revision >= snapshot.value.revision) {
        snapshot.value = result
      }

      return result
    } catch (cause) {
      if (!disposed && ticket === revision) {
        error.value =
          cause instanceof Error ? cause.message : '接入配置保存失败'
      }

      throw cause
    } finally {
      if (ticket === revision) {
        saving.value = false
      }
    }
  }
  const stopWatch = watch(
    transport.status,
    () => {
      revision++

      refreshing = undefined

      snapshot.value = { revision: 0, connections: [] }

      supported.value = false

      loading.value = false

      saving.value = false

      error.value = ''

      if (transport.status.value === 'connected') {
        void refresh()
      } else {
        visible.value = false

        localVisible.value = false
      }
    },
    { immediate: true },
  )
  const unsubscribe = transport.subscribe((event) => {
    if (
      event.type === 'event' &&
      event.action === 'api.connections.changed' &&
      transport.status.value === 'connected'
    ) {
      const value = event.payload as ApiConnectionsSnapshot

      if (value.revision >= snapshot.value.revision) {
        snapshot.value = value
      }
    }
  })

  onScopeDispose(() => {
    disposed = true

    stopWatch()

    unsubscribe()
  })

  return {
    supported,
    visible,
    localVisible,
    loading,
    saving,
    error,
    connections: computed<ApiConnection[]>(() => snapshot.value.connections),
    refresh,
    open: () => {
      localVisible.value = false

      visible.value = true

      void refresh()
    },
    openLocal: () => {
      visible.value = false

      localVisible.value = true

      void refresh()
    },
    closeLocal: () => {
      localVisible.value = false
    },
    close: () => {
      visible.value = false
    },
    clearError: () => {
      error.value = ''
    },
    save: (value: Record<string, unknown>) => mutate('api.save', value),
    readLocalModels: (value: Record<string, unknown>) =>
      transport.request<{ models: string[] }>('api.localModels', value),
    remove: (id: ApiProvider) => mutate('api.remove', { id }),
  }
})

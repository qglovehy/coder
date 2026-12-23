import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import {
  searchArchivedThreads,
  unarchiveThread,
  type ArchivedSession,
  type ArchivedSessionPage,
} from '@/services/project'
import { transport } from '@/services/transport'
import { usePreferencesStore } from '@/store/preferences'
import { useProjectStore } from '@/store/project'

const pageSize = 15

/** 读取设置中的归档搜索结果，并在同一页恢复会话。
 * @param connected 当前电脑连接状态。
 */
export function useArchivedSessions(connected: () => boolean) {
  const preferences = usePreferencesStore()
  const projects = useProjectStore()
  const query = ref('')
  const result = shallowRef<ArchivedSessionPage | null>(null)
  const supported = ref<boolean | null>(null)
  const restoreSupported = ref(false)
  const loading = ref(false)
  const restoringId = ref('')
  const error = ref('')
  let connection = 0
  let request = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined

  /** 读取指定页，较早的查询结果不会覆盖当前关键词。
   * @param page 目标页码，刷新时沿用当前页。
   */
  async function load(page = result.value?.page ?? 1) {
    clearTimeout(searchTimer)
    const ticket = ++request

    loading.value = true

    error.value = ''

    try {
      if (supported.value === null) {
        const device = await transport.request<{ capabilities?: string[] }>(
          'device.status',
        )

        if (ticket !== request) {
          return
        }

        supported.value = !!device.capabilities?.includes('thread.archivePage')

        restoreSupported.value =
          !!device.capabilities?.includes('thread.unarchive')
      }

      if (!supported.value) {
        return
      }
      const next = await searchArchivedThreads(
        page,
        pageSize,
        query.value.trim(),
      )

      if (ticket === request) {
        result.value = next
      }
    } catch (cause) {
      if (ticket === request) {
        error.value = cause instanceof Error ? cause.message : '归档读取失败'
      }
    } finally {
      if (ticket === request) {
        loading.value = false
      }
    }
  }

  /** 代理确认恢复后刷新当前页，由服务端处理最后一页清空的情况。
   * @param thread 用户选择的归档会话。
   */
  async function restore(thread: ArchivedSession) {
    if (
      !connected() ||
      loading.value ||
      restoringId.value ||
      !restoreSupported.value
    ) {
      return
    }
    const ticket = connection

    restoringId.value = thread.id

    error.value = ''

    try {
      const restored = await unarchiveThread(thread)

      if (ticket === connection) {
        projects.applyUnarchived(restored)

        await load()
      }
    } catch (cause) {
      if (ticket === connection) {
        error.value = cause instanceof Error ? cause.message : '会话恢复失败'
      }
    } finally {
      if (ticket === connection) {
        restoringId.value = ''
      }
    }
  }

  watch(
    [connected, () => preferences.agentContext, () => preferences.agentToken],
    ([online]) => {
      clearTimeout(searchTimer)

      connection++

      request++

      supported.value = null

      restoreSupported.value = false

      result.value = null

      restoringId.value = ''

      loading.value = false

      error.value = ''

      if (online) {
        void load(1)
      }
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    () => query.value.trim(),
    () => {
      clearTimeout(searchTimer)

      request++

      result.value = null

      loading.value = true

      error.value = ''

      searchTimer = setTimeout(() => void load(1), 200)
    },
    { flush: 'sync' },
  )

  watch(
    () => projects.archiveChange,
    () => {
      if (connected() && supported.value && !restoringId.value) {
        void load()
      }
    },
  )

  onScopeDispose(() => {
    connection++

    request++

    clearTimeout(searchTimer)
  })

  return {
    query,
    result,
    supported,
    restoreSupported,
    loading,
    restoringId,
    error,
    load,
    restore,
  }
}

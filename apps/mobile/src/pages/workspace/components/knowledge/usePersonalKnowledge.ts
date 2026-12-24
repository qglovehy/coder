import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { transport } from '@/services/transport'
import type {
  KnowledgeModel,
  KnowledgeSnapshot,
} from '@coder/protocol/personalKnowledge'

/** Maintain page data and refresh background jobs without overlapping requests.
 * @param connected Whether the current computer has been authenticated.
 */
export function usePersonalKnowledge(connected: () => boolean) {
  const snapshot = ref<KnowledgeSnapshot>()
  const busy = ref(false)
  const error = ref('')
  const catalog = ref<KnowledgeModel[]>()
  const modelsLoading = ref(false)
  const sourceList = computed(() => snapshot.value?.sources ?? [])
  const modelCatalog = computed(
    () => catalog.value ?? snapshot.value?.models ?? [],
  )
  const models = computed(() =>
    modelCatalog.value.map(({ id, label }) => ({ value: id, label })),
  )
  let alive = true
  let modelRevision = 0
  let modelRefreshAgain = false

  /** Fetch the current library metadata. */
  async function refresh() {
    if (!connected()) {
      return
    }

    const result =
      await transport.request<KnowledgeSnapshot>('knowledge.status')

    if (alive && connected()) {
      snapshot.value = result
    }
  }

  /** Refresh the model picker separately from fast library and progress reads. */
  async function refreshModels() {
    if (modelsLoading.value || !connected()) {
      return
    }

    modelsLoading.value = true
    const ticket = modelRevision

    try {
      const result =
        await transport.request<KnowledgeModel[]>('knowledge.models')

      if (
        alive &&
        connected() &&
        ticket === modelRevision &&
        Array.isArray(result)
      ) {
        catalog.value = result
      }
    } catch {
      // Older agents still provide the configured API models through knowledge.status.
    } finally {
      modelsLoading.value = false

      if (modelRefreshAgain && alive && connected()) {
        modelRefreshAgain = false

        void refreshModels()
      }
    }
  }

  /** Run one operation with error feedback and a duplicate-submit guard.
   * @param task Library action and optional state update.
   */
  async function perform(task: () => Promise<unknown>) {
    if (busy.value || !connected()) {
      return
    }

    busy.value = true

    error.value = ''

    try {
      await task()
    } catch (cause) {
      error.value =
        cause instanceof Error ? cause.message : '个人知识库请求失败'
    } finally {
      busy.value = false
    }
  }

  watch(
    connected,
    (value) => {
      if (value) {
        void perform(refresh)
      } else {
        modelRevision++

        modelRefreshAgain = false

        catalog.value = undefined
      }
    },
    { immediate: true },
  )

  const timer = setInterval(() => {
    if (
      snapshot.value?.analysis?.status === 'running' ||
      snapshot.value?.chatFolderAnalysis?.status === 'running' ||
      snapshot.value?.profileChat?.running
    ) {
      void perform(refresh)
    }
  }, 1800)

  const unsubscribe = transport.subscribe((event) => {
    if (
      connected() &&
      [
        'auth.changed',
        'api.connections.changed',
        'cli.catalogChanged',
      ].includes(event.action)
    ) {
      modelRevision++

      if (modelsLoading.value) {
        modelRefreshAgain = true
      } else {
        void refreshModels()
      }
    }
  })

  onBeforeUnmount(() => {
    alive = false

    unsubscribe()

    clearInterval(timer)
  })

  return {
    snapshot,
    busy,
    error,
    refresh,
    perform,
    sourceList,
    modelCatalog,
    models,
    modelsLoading,
    refreshModels,
  }
}

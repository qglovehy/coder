import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { transport } from '@/services/transport'
import type {
  KnowledgeIndexTermsBackfill,
  KnowledgeModel,
  KnowledgeSnapshot,
} from '@coder/protocol/personalKnowledge'

/** Maintain page data and refresh background jobs without overlapping requests.
 * @param connected Whether the current computer has been authenticated.
 * @param context The current device and account scope.
 * @param pollLibraryJobs Whether other background jobs are visible on this page.
 */
export function usePersonalKnowledge(
  connected: () => boolean,
  context: () => string,
  pollLibraryJobs: () => boolean,
) {
  const snapshot = ref<KnowledgeSnapshot>()
  const searchOptimization = ref<KnowledgeIndexTermsBackfill>()
  const optimizationProgressUnavailable = ref(false)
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
  let backfillRevision = 0
  let readingBackfill = false

  /** Apply the latest job state without replacing library data.
   * @param job The latest reported job, if one exists.
   */
  function setSearchOptimization(job?: KnowledgeIndexTermsBackfill) {
    backfillRevision++

    searchOptimization.value = job

    optimizationProgressUnavailable.value = false
  }

  /** Fetch the current library metadata. */
  async function refresh() {
    if (!connected()) {
      return
    }

    const device = context()
    const ticket = backfillRevision
    const result =
      await transport.request<KnowledgeSnapshot>('knowledge.status')

    if (alive && connected() && device === context()) {
      snapshot.value = result

      if (ticket === backfillRevision) {
        setSearchOptimization(result.searchOptimization)
      }
    }
  }

  /** Read backfill progress without changing page data or blocking its controls. */
  async function refreshSearchOptimization() {
    const current = searchOptimization.value

    if (
      current?.status !== 'running' ||
      readingBackfill ||
      busy.value ||
      !connected()
    ) {
      return
    }

    readingBackfill = true
    const ticket = backfillRevision

    try {
      const job = await transport.request<KnowledgeIndexTermsBackfill | null>(
        'knowledge.searchOptimizationStatus',
      )

      if (alive && connected() && ticket === backfillRevision) {
        setSearchOptimization(job ?? { ...current, status: 'cancelled' })
      }
    } catch {
      if (alive && connected() && ticket === backfillRevision) {
        optimizationProgressUnavailable.value = true
      }
    } finally {
      readingBackfill = false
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
        backfillRevision++

        modelRevision++

        modelRefreshAgain = false

        catalog.value = undefined
      }
    },
    { immediate: true },
  )

  watch(context, () => setSearchOptimization(), { flush: 'sync' })

  const timer = setInterval(() => {
    if (
      pollLibraryJobs() &&
      (snapshot.value?.analysis?.status === 'running' ||
        snapshot.value?.chatFolderAnalysis?.status === 'running' ||
        snapshot.value?.profileChat?.running)
    ) {
      void perform(refresh)
    } else {
      void refreshSearchOptimization()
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
    searchOptimization,
    optimizationProgressUnavailable,
    setSearchOptimization,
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

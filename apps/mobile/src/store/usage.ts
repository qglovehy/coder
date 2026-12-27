import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { RemoteUsage } from '../types/protocol'
import {
  readUsage,
  consumeUsageReset,
  isLocalModelUsage,
} from '../services/usage'
import { availableResetCredits } from '@coder/protocol/usageResets'

/** 管理单个接入的额度、刷新状态和重置资格。
 * @param read 读取当前状态所对应的接入额度。
 * @param consume 使用同一接入的额度重置资格。
 */
export function createUsageState(
  read: () => Promise<RemoteUsage> = readUsage,
  consume: typeof consumeUsageReset = consumeUsageReset,
) {
  const snapshot = ref<RemoteUsage>({ buckets: [], fetchedAt: 0 })
  const loading = ref(false)
  const error = ref('')
  const redeeming = ref(false)
  const resetError = ref('')
  const resetKey = ref('')
  const resetCreditId = ref<string | undefined>()
  const resetPending = computed(() => Boolean(resetKey.value))
  // 查询失败后暂停自动查询，避免反复请求失败的服务；手动查询成功后恢复。
  const autoPaused = ref(false)
  let revision = 0
  let updateRevision = 0
  let creditsRevision = 0
  let lastReadAt = Number.NEGATIVE_INFINITY
  const bucketRevisions = new Map<string, number>()

  /** 拉取真实额度；失败时保留旧快照并明确提示，同时暂停自动查询。
   * @param manual 是否为用户手动刷新；仅手动刷新成功才恢复自动查询。
   */
  async function refresh(manual = false) {
    if (
      loading.value ||
      redeeming.value ||
      (!manual && (autoPaused.value || Date.now() - lastReadAt < 5000))
    ) {
      return
    }

    lastReadAt = Date.now()

    loading.value = true
    const ticket = revision
    const updates = updateRevision
    const previous = snapshot.value

    try {
      const usage = await read()

      if (ticket !== revision) {
        return
      }

      // 时间较新的普通额度推送不包含重置资格，仍需合并查询返回的资格。
      const olderSnapshot = usage.fetchedAt < snapshot.value.fetchedAt
      const buckets = new Map(
        (olderSnapshot ? snapshot.value.buckets : usage.buckets).map(
          (bucket) => [bucket.id, bucket],
        ),
      )

      for (const bucket of snapshot.value.buckets) {
        if ((bucketRevisions.get(bucket.id) || 0) > updates) {
          buckets.set(bucket.id, bucket)
        }
      }

      snapshot.value = {
        ...(olderSnapshot ? snapshot.value : usage),
        buckets: [...buckets.values()],
        fetchedAt: Math.max(usage.fetchedAt, snapshot.value.fetchedAt),
        unavailableReason:
          olderSnapshot || updates !== updateRevision
            ? snapshot.value.unavailableReason
            : usage.unavailableReason,
        rateLimitResetCredits:
          creditsRevision > updates ||
          !Object.prototype.hasOwnProperty.call(usage, 'rateLimitResetCredits')
            ? snapshot.value.rateLimitResetCredits
            : usage.rateLimitResetCredits,
      }

      error.value = isLocalModelUsage(snapshot.value)
        ? ''
        : snapshot.value.unavailableReason || ''

      if (!olderSnapshot && updates === updateRevision) {
        if (error.value) {
          autoPaused.value = true
        } else if (manual) {
          autoPaused.value = false
        }
      }
    } catch (cause) {
      if (ticket === revision && snapshot.value === previous) {
        autoPaused.value = true

        error.value = cause instanceof Error ? cause.message : '额度暂不可用'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /**
   * 应用服务器主动推送的额度快照。
   * @param usage 规范化后的额度数据。
   */
  function update(usage: RemoteUsage) {
    if (usage.fetchedAt < snapshot.value.fetchedAt) {
      return
    }

    updateRevision++
    const buckets = new Map(
      snapshot.value.buckets.map((bucket) => [bucket.id, bucket]),
    )

    for (const bucket of usage.buckets) {
      buckets.set(bucket.id, bucket)

      bucketRevisions.set(bucket.id, updateRevision)
    }

    if (Object.prototype.hasOwnProperty.call(usage, 'rateLimitResetCredits')) {
      creditsRevision = updateRevision
    }

    snapshot.value = {
      ...usage,
      buckets: [...buckets.values()],
      rateLimitResetCredits: Object.prototype.hasOwnProperty.call(
        usage,
        'rateLimitResetCredits',
      )
        ? usage.rateLimitResetCredits
        : snapshot.value.rateLimitResetCredits,
    }

    error.value = isLocalModelUsage(usage) ? '' : usage.unavailableReason || ''
  }

  /** 手动使用重置；重试保留原操作标识和资格，不重复消耗或改用另一资格。
   * @param creditId 确认弹窗指定的资格，省略时选最早到期资格，null 交由服务选择。
   */
  async function redeemReset(creditId?: string | null) {
    if (
      loading.value ||
      redeeming.value ||
      (!resetKey.value && !snapshot.value.rateLimitResetCredits?.availableCount)
    ) {
      return null
    }

    redeeming.value = true

    resetError.value = ''

    revision++
    const ticket = revision

    if (!resetKey.value) {
      resetCreditId.value =
        creditId === null
          ? undefined
          : creditId ||
            availableResetCredits(snapshot.value.rateLimitResetCredits)[0]?.id
    }

    resetKey.value ||=
      (typeof crypto !== 'undefined' ? crypto.randomUUID?.() : undefined) ||
      'reset-' + Date.now() + '-' + Math.random().toString(36).slice(2)

    try {
      const result = await consume(
        resetKey.value,
        resetCreditId.value,
      )

      if (ticket !== revision) {
        return null
      }

      update(result.usage)

      lastReadAt = Date.now()

      resetKey.value = ''

      resetCreditId.value = undefined

      return result.outcome
    } catch (cause) {
      if (ticket === revision) {
        resetError.value =
          cause instanceof Error ? cause.message : '重置结果未确认，请重试'
      }

      return null
    } finally {
      if (ticket === revision) {
        redeeming.value = false
      }
    }
  }

  /** 切换电脑或接入时清除上一账户的额度信息。 */
  function reset() {
    revision++

    updateRevision++

    creditsRevision = updateRevision

    bucketRevisions.clear()

    lastReadAt = Number.NEGATIVE_INFINITY

    loading.value = false

    redeeming.value = false

    resetError.value = ''

    resetKey.value = ''

    resetCreditId.value = undefined

    snapshot.value = { buckets: [], fetchedAt: 0 }

    error.value = ''

    autoPaused.value = false
  }

  return {
    snapshot,
    loading,
    error,
    autoPaused,
    refresh,
    update,
    reset,
    redeeming,
    resetError,
    resetPending,
    redeemReset,
  }
}

export const useUsageStore = defineStore('usage', () => createUsageState())

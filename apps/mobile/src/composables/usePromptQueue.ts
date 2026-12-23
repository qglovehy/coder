import { computed, ref, watch } from 'vue'
import type { AttachmentDraft } from './useAttachments'
import type { CliProvider } from '../services/cliProfiles'

export interface QueuedPrompt {
  id: string
  context: string
  text: string
  attachments: AttachmentDraft[]
  model: string
  effort: string
  fast?: boolean
  provider?: CliProvider
  status: 'pending' | 'sending' | 'error'
  error: string
  resumeAfterCompletion?: boolean
  movingToNewThread?: boolean
  afterCompaction?: 'queue' | 'steer'
}

/** 判断待发送条目能否追加到当前任务。
 * @param entry 本地或电脑队列条目。
 */
export function canSteerQueuedPrompt(entry: {
  kind?: 'compact'
  status: QueuedPrompt['status']
  movingToNewThread?: boolean
  executionTarget?: string
}) {
  return (
    entry.kind !== 'compact' &&
    entry.status !== 'sending' &&
    !entry.movingToNewThread &&
    !entry.executionTarget
  )
}

/** 管理每个会话的待发送内容，正常结束后按顺序续发，执行中可手动引导。
 * @param options 会话状态读取、实际提交和错误报告回调。
 */
export function usePromptQueue(options: {
  context: () => string
  ready: (entry?: QueuedPrompt, steer?: boolean) => boolean
  busy: () => boolean
  canAutoSend: (entry?: QueuedPrompt) => boolean
  canResumeAfterCompaction?: () => boolean
  submitWhileBusy?: () => boolean
  canDispatch?: (entry: QueuedPrompt, steer: boolean) => boolean
  completed?: () => boolean
  dispatch: (entry: QueuedPrompt, steer: boolean) => Promise<boolean>
  retain?: (entry: QueuedPrompt, steer: boolean) => boolean
}) {
  const entries = ref<QueuedPrompt[]>([])
  const sending = ref(false)
  const current = computed(() =>
    entries.value.filter((entry) => entry.context === options.context()),
  )
  const first = computed(() =>
    current.value.find((entry) => !entry.movingToNewThread),
  )

  /** 把输入框内容交给会话队列，附件资源随条目一起保留。
   * @param input 本次草稿及其会话、模型和附件快照。
   */
  function enqueue(input: Omit<QueuedPrompt, 'id' | 'status' | 'error'>) {
    if (entries.value.length >= 20) {
      throw new Error('待发送内容最多 20 条，请先处理现有内容')
    }
    const entry: QueuedPrompt = {
      ...input,
      id: Date.now() + '-' + Math.random().toString(36).slice(2),
      status: 'pending',
      error: '',
    }

    entries.value.push(entry)

    return entry.id
  }

  /** 释放不再需要的附件草稿。
   * @param entry 已发送或删除的队列条目。
   */
  function dispose(entry: QueuedPrompt) {
    for (const file of entry.attachments) {
      file.removed = true

      file.source.dispose()
    }
  }

  /** 移除失败内容时保留暂停状态，不因删除或编辑而自动发送下一条。
   * @param entry 正在删除或移出输入框的条目。
   * @param resumeAfterCompletion 是否允许原任务正常结束后恢复。
   */
  function preservePause(entry: QueuedPrompt, resumeAfterCompletion = true) {
    if (entry.status !== 'error' || entry.movingToNewThread) {
      return
    }

    const next = entries.value.find(
      (item) =>
        item !== entry &&
        item.context === entry.context &&
        !item.movingToNewThread,
    )

    if (next?.status === 'pending') {
      next.status = 'error'

      next.error = '队列已暂停，请确认后继续'

      next.resumeAfterCompletion = resumeAfterCompletion
    }
  }

  /** 预留新会话待确认的条目，原会话可以继续发送其余引导。
   * @param entry 已校验的本地队列条目。
   */
  function reserveForNewThread(entry: QueuedPrompt) {
    if (entry === first.value) {
      preservePause(entry, entry.resumeAfterCompletion === true)
    }

    entry.movingToNewThread = true

    entry.status = 'error'

    entry.error = ''

    entry.resumeAfterCompletion = false

    entry.afterCompaction = undefined
  }

  /** 删除尚未发送的条目。
   * @param id 待删除的本地队列标识。
   */
  function remove(id: string) {
    const entry = entries.value.find((item) => item.id === id)

    if (!entry || entry.status === 'sending') {
      return
    }

    preservePause(entry)

    dispose(entry)

    entries.value = entries.value.filter((item) => item.id !== id)
  }

  /** 将尚未发送的条目移出队列，附件所有权交给主输入框。
   * @param id 要重新编辑的本地队列标识。
   */
  function take(id: string) {
    const entry = entries.value.find((item) => item.id === id)

    if (
      !entry ||
      entry.context !== options.context() ||
      entry.status === 'sending' ||
      sending.value
    ) {
      return
    }

    preservePause(entry)

    entries.value = entries.value.filter((item) => item.id !== id)

    return entry
  }

  /** 将当前会话引导上移一位，保留附件、模型及失败暂停状态。
   * @param id 要移动的条目标识。
   * @param targetId 点击时的上一条引导。
   */
  function move(id: string, targetId: string) {
    const list = current.value
    const index = list.findIndex((entry) => entry.id === id)
    const entry = list[index]
    const target = list[index - 1]

    if (
      sending.value ||
      index < 0 ||
      !target ||
      target.id !== targetId ||
      entry.status === 'sending' ||
      target.status === 'sending'
    ) {
      return
    }

    if (target === first.value && !entry.movingToNewThread) {
      preservePause(target)
    }

    const next = [...entries.value]
    const sourceIndex = next.indexOf(entry)
    const targetIndex = next.indexOf(target)

    next[sourceIndex] = target

    next[targetIndex] = entry

    entries.value = next
  }

  /** 提交一个条目，失败保留且不因重连自动重发。
   * @param id 本次操作的队列标识。
   * @param steer 是否立即引导正在运行的任务。
   */
  async function dispatch(id: string, steer = options.busy()) {
    const entry = entries.value.find((item) => item.id === id)

    if (
      !entry ||
      entry.context !== options.context() ||
      sending.value ||
      entry.movingToNewThread ||
      !options.ready(entry, steer) ||
      options.canDispatch?.(entry, steer) === false
    ) {
      return false
    }

    sending.value = true

    entry.status = 'sending'

    entry.resumeAfterCompletion = false

    entry.error = ''

    try {
      if (!(await options.dispatch(entry, steer))) {
        throw new Error('发送未确认，请检查会话后手动重试')
      }

      if (!options.retain?.(entry, steer)) {
        dispose(entry)
      }

      entries.value = entries.value.filter((item) => item.id !== id)

      return true
    } catch (cause) {
      entry.status = 'error'

      entry.error = cause instanceof Error ? cause.message : '发送失败，请重试'

      return false
    } finally {
      sending.value = false
    }
  }

  /** 更换电脑或关闭页面时释放全部待发送内容。 */
  function clear() {
    for (const entry of entries.value) {
      dispose(entry)
    }

    entries.value = []
  }

  watch(
    [
      options.context,
      () => options.ready(first.value),
      options.busy,
      () => options.canAutoSend(first.value),
      () => options.canResumeAfterCompaction?.() || false,
      first,
      sending,
      () => (first.value ? options.canDispatch?.(first.value, false) : true),
    ],
    (_values, previous) => {
      const head = first.value
      const resumeAfterCompaction = Boolean(
        head?.afterCompaction && options.canResumeAfterCompaction?.(),
      )

      if (
        head?.resumeAfterCompletion &&
        head.status === 'error' &&
        previous?.[0] === options.context() &&
        previous?.[2] === true &&
        !options.busy()
      ) {
        if (options.completed?.()) {
          head.status = 'pending'

          head.error = ''
        }

        head.resumeAfterCompletion = false
      }

      if (
        head?.status === 'pending' &&
        !sending.value &&
        options.ready(head) &&
        options.canDispatch?.(head, false) !== false &&
        (!options.busy() ||
          options.submitWhileBusy?.() ||
          resumeAfterCompaction) &&
        (head.afterCompaction
          ? resumeAfterCompaction
          : options.canAutoSend(head))
      ) {
        void dispatch(
          head.id,
          resumeAfterCompaction &&
            head.afterCompaction === 'steer' &&
            options.busy(),
        )
      }
    },
    { flush: 'post' },
  )

  return {
    current,
    entries,
    sending,
    enqueue,
    dispatch,
    reserveForNewThread,
    remove,
    take,
    move,
    clear,
  }
}

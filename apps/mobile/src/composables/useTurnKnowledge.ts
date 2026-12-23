import { computed, onScopeDispose, ref, watch } from 'vue'
import type { KnowledgeSource } from '@coder/protocol/personalKnowledge'
import { message } from '../services/message'
import { transport } from '../services/transport'

interface TurnMaterial {
  title: string
  date: string
  text: string
}

interface TurnKnowledgeOptions<T> {
  threadId: () => string | undefined
  owner: () => number | undefined
  disabled: () => boolean
  turns: () => readonly T[]
  write: (
    turn: T,
    threadId: string,
    saved: boolean,
  ) => Promise<{ saved: boolean }>
  legacyMaterial?: (turn: T) => TurnMaterial
}

/** 同步聊天轮次的资料库状态，忽略来自旧连接或旧会话的回执。
 * @param options 轮次范围、保存操作和旧资料匹配方式。
 */
export function useTurnKnowledge<T extends { id: string }>(
  options: TurnKnowledgeOptions<T>,
) {
  const saved = ref(new Set<string>())
  const saving = ref('')
  const reading = ref(false)
  const scope = computed(() =>
    JSON.stringify([options.owner(), options.threadId()]),
  )
  let generation = 0
  let readRevision = 0

  /** 读取当前会话中已经入库的轮次及可匹配的旧资料。 */
  async function read() {
    const threadId = options.threadId()
    const revision = ++readRevision
    const turns = options.turns()

    if (!threadId || options.disabled() || !turns.length) {
      reading.value = false

      return
    }

    reading.value = true

    try {
      const response = await transport.request<{
        saved: string[]
        legacy: Pick<KnowledgeSource, 'id' | 'title' | 'date'>[]
      }>('knowledge.chatTurnList', { threadId })

      if (revision !== readRevision) {
        return
      }
      const result = new Set(response.saved)
      const material = options.legacyMaterial

      if (material && response.legacy.length) {
        const missing = turns
          .filter(({ id }) => !result.has(id))
          .map((turn) => ({ id: turn.id, ...material(turn) }))

        await Promise.all(
          response.legacy.map(async ({ id, title, date }) => {
            const matches = missing.filter(
              (turn) => turn.title === title && turn.date === date,
            )

            if (!matches.length) {
              return
            }
            const source = await transport
              .request<{ text: string }>('knowledge.source', { id })
              .catch(() => undefined)

            for (const turn of matches) {
              if (source?.text === turn.text) {
                result.add(turn.id)
              }
            }
          }),
        )
      }

      if (revision === readRevision) {
        saved.value = result
      }
    } catch {
      // 断线后保留当前会话最近一次读到的状态。
    } finally {
      if (revision === readRevision) {
        reading.value = false
      }
    }
  }

  /** 切换一轮问答的资料库状态，以电脑代理的回执为准。
   * @param turn 用户点选的已完成轮次。
   */
  async function toggle(turn: T) {
    const threadId = options.threadId()

    if (
      !threadId ||
      options.disabled() ||
      reading.value ||
      saving.value ||
      !options.turns().some(({ id }) => id === turn.id)
    ) {
      return
    }
    const owner = generation
    const include = !saved.value.has(turn.id)

    saving.value = turn.id

    try {
      const result = await options.write(turn, threadId, include)

      if (owner !== generation) {
        return
      }

      readRevision++

      reading.value = false

      if (result.saved) {
        saved.value.add(turn.id)
      } else {
        saved.value.delete(turn.id)
      }

      message.success(
        result.saved ? '对话已添加到资料库' : '已取消添加到资料库',
      )
    } catch (cause) {
      if (owner === generation) {
        message.error(
          cause instanceof Error ? cause.message : '更新资料库失败，请重试',
        )

        void read()
      }
    } finally {
      saving.value = ''
    }
  }

  watch(
    [
      scope,
      options.disabled,
      () => JSON.stringify(options.turns().map(({ id }) => id)),
    ],
    ([key], previous) => {
      if (key !== previous?.[0]) {
        generation++

        saved.value = new Set()
      }

      void read()
    },
    { immediate: true, flush: 'sync' },
  )

  onScopeDispose(() => {
    generation++

    readRevision++
  })

  return { saved, saving, reading, toggle }
}

import { computed, onScopeDispose, ref, watch } from 'vue'
import { applicationVisible } from '../services/platform'
import {
  formatTurnDuration,
  turnDuration,
  type TurnTiming,
} from '../services/turnDuration'

/** 为可见的执行中回答每秒更新耗时，后台和虚拟列表卸载时停止计时器。
 * @param turn 当前轮次的响应式读取方法。
 */
export function useTurnDuration(turn: () => TurnTiming) {
  const now = ref(Date.now())
  let timer: ReturnType<typeof setInterval> | undefined
  const running = computed(
    () =>
      turn().status === 'inProgress' &&
      turnDuration(turn(), now.value) !== null,
  )
  const label = computed(() => {
    const elapsed = turnDuration(turn(), now.value)

    return elapsed === null
      ? '已处理 · 耗时未知'
      : '已处理 ' + formatTurnDuration(elapsed)
  })

  watch(
    [running, applicationVisible],
    ([active, visible]) => {
      clearInterval(timer)

      now.value = Date.now()

      if (active && visible) {
        timer = setInterval(() => {
          now.value = Date.now()
        }, 1000)
      }
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    clearInterval(timer)
  })

  return { label }
}

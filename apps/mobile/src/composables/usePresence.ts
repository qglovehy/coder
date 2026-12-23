import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { cancelFrame, scheduleFrame } from '../services/platform'

/** 为所有平台保留关闭动画，结束后再卸载弹层内容。
 * @param visible 弹层是否应展示的读取方法。
 * @param duration 关闭动画持续的毫秒数。
 */
export function usePresence(visible: () => boolean, duration = 180) {
  const rendered = ref(false)
  const shown = ref(false)
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0

  watch(
    visible,
    async (value) => {
      const ticket = ++revision

      clearTimeout(timer)

      cancelFrame(frame)

      if (value) {
        rendered.value = true

        await nextTick()

        if (ticket === revision) {
          frame = scheduleFrame(() => {
            shown.value = true
          })
        }
      } else {
        shown.value = false

        timer = setTimeout(() => {
          rendered.value = false
        }, duration)
      }
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    revision++

    clearTimeout(timer)

    cancelFrame(frame)
  })

  return { rendered, shown }
}

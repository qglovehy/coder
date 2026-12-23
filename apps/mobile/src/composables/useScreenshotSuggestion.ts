import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { PickedAttachment } from '../services/attachmentPicker'
import { recordActivity } from '../services/activityLog'
import {
  cacheRecentScreenshot,
  readRecentScreenshot,
  requestScreenshotPermission,
  screenshotSupported,
} from '../services/recentScreenshot'
import {
  applicationVisible,
  readSetting,
  writeSetting,
} from '../services/platform'

/** 在前台提示最近截图，用户确认后才把缓存的所有权交给附件草稿。
 * @param accept 添加截图，成功加入草稿时返回 true。
 * @param disabled 当前输入框是否禁止添加附件。
 */
export function useScreenshotSuggestion(
  accept: (files: PickedAttachment[]) => boolean,
  disabled: () => boolean,
) {
  const supported = ref(false)
  const enabled = ref(false)
  const requesting = ref(false)
  const error = ref('')
  const suggestion = shallowRef<PickedAttachment | null>(null)
  let timer: ReturnType<typeof setInterval> | undefined
  let seen = ''
  let disposed = false

  /** 释放未加入草稿的截图缓存。 */
  function dismiss() {
    suggestion.value?.dispose()

    suggestion.value = null
  }

  /** 检查最近的新截图，持续前台运行时才轮询。 */
  function check() {
    if (
      disposed ||
      suggestion.value ||
      !supported.value ||
      !enabled.value ||
      !applicationVisible.value
    ) {
      return
    }

    try {
      const screenshot = readRecentScreenshot()

      if (!screenshot || screenshot.id === seen) {
        return
      }

      const file = cacheRecentScreenshot(screenshot)

      dismiss()

      suggestion.value = file

      seen = screenshot.id

      writeSetting('coder-screenshot-seen', seen)

      error.value = ''
    } catch (cause) {
      dismiss()

      error.value =
        cause instanceof Error
          ? cause.message
          : '无法读取最近截图，请手动添加图片'

      clearInterval(timer)

      timer = undefined
    }
  }

  /** 根据前后台状态启动或停止检查，不在后台持续读取相册。 */
  function refresh() {
    clearInterval(timer)

    timer = undefined

    if (
      !disposed &&
      supported.value &&
      enabled.value &&
      applicationVisible.value
    ) {
      check()

      if (!error.value) {
        timer = setInterval(check, 2000)
      }
    }
  }

  /** 用户主动开启或关闭提醒；拒绝权限时保留手动添加图片入口。 */
  async function toggle() {
    if (disposed || requesting.value) {
      return
    }

    if (enabled.value) {
      enabled.value = false

      writeSetting('coder-screenshot-enabled', '0')

      recordActivity('ui.settings_saved', {
        setting: 'screenshotSuggestion',
        enabled: false,
      })

      dismiss()

      error.value = ''

      refresh()

      return
    }

    requesting.value = true

    error.value = ''

    try {
      await requestScreenshotPermission()

      if (disposed) {
        return
      }

      enabled.value = true

      writeSetting('coder-screenshot-enabled', '1')

      recordActivity('ui.settings_saved', {
        setting: 'screenshotSuggestion',
        enabled: true,
      })

      refresh()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法开启截图提醒'
    } finally {
      requesting.value = false
    }
  }

  /** 把截图加入可编辑草稿，实际上传由原有发送流程执行。 */
  function add() {
    if (disabled() || !suggestion.value) {
      return false
    }

    const file = suggestion.value

    suggestion.value = null

    return accept([file])
  }

  onMounted(() => {
    supported.value = screenshotSupported()

    if (supported.value) {
      enabled.value = readSetting('coder-screenshot-enabled') === '1'

      seen = readSetting('coder-screenshot-seen')

      refresh()
    }
  })

  watch(applicationVisible, refresh)

  onBeforeUnmount(() => {
    disposed = true

    clearInterval(timer)

    dismiss()
  })

  return {
    supported,
    enabled,
    requesting,
    error,
    suggestion,
    toggle,
    add,
    dismiss,
  }
}

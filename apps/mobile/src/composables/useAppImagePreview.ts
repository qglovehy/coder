import { inject, watch } from 'vue'
import {
  attachmentPreviewTarget,
  type AttachmentPreviewRequest,
} from '../services/attachmentPreview'
import { message } from '../services/message'
import { copyNativeImage } from '../services/nativeImageClipboard'

/** 将 App 的附件预览交给工作区，并在长按时提供系统复制菜单。
 * @param props 当前图片和显示位置。
 * @param close 关闭原入口的图片预览。
 */
export function useAppImagePreview(
  props: {
    source: string
    name: string
    flowchart?: boolean
    fullscreen?: boolean
  },
  close: () => void,
) {
  const target = inject(attachmentPreviewTarget, undefined)
  const delegated = Boolean(target && !props.fullscreen && !props.flowchart)
  let menuOpen = false

  if (delegated && target) {
    watch(
      () => [props.source, props.name] as const,
      ([source, name], _, cleanup) => {
        if (!source) {
          return
        }
        const request: AttachmentPreviewRequest = { source, name, close }

        target.value?.close()

        target.value = request

        cleanup(() => {
          if (target.value === request) {
            target.value = undefined
          }
        })
      },
      { immediate: true },
    )
  }

  /** 选择复制时使用长按选中的原图，并避免连续弹出菜单。 */
  function showCopyMenu() {
    const { source, name } = props

    if (!source || menuOpen) {
      return
    }

    menuOpen = true

    uni.showActionSheet({
      itemList: ['复制图片'],
      success: async ({ tapIndex }) => {
        try {
          if (tapIndex !== 0 || props.source !== source) {
            return
          }

          await copyNativeImage(source, name)

          message.success('图片已复制')
        } catch {
          message.error('图片复制失败，请重试')
        } finally {
          menuOpen = false
        }
      },
      fail: () => {
        menuOpen = false
      },
    })
  }

  return { delegated, showCopyMenu }
}

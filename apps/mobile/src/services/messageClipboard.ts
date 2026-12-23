import { attachmentLimits } from '@coder/protocol/attachments'
import type { RemoteItem } from '@/types/protocol'
import { readAttachmentImage } from './attachments'
// #ifdef H5
import { copyBrowserMessage } from './browserClipboard'
// #endif

/** Copy a message with images where supported, falling back quietly to text.
 * @param projectId Project that owns the image attachments.
 * @param item Message as it existed at the time of the copy action.
 * @param cancelled Whether its UI has been removed or switched to a different message.
 */
export async function copyChatMessage(
  projectId: string,
  item: RemoteItem,
  cancelled: () => boolean,
) {
  const text = item.text
  const images = (item.attachments || [])
    .filter((file) => file.kind === 'image')
    .map((file) => ({ ...file }))

  if (!text && !images.length) {
    throw new Error('这条消息没有可复制的文字或图片')
  }

  const imagesAllowed = !(
    images.length > attachmentLimits.count ||
    images.reduce((total, file) => total + file.size, 0) >
      attachmentLimits.totalBytes
  )

  if (cancelled()) {
    throw new Error('复制已取消')
  }

  // #ifdef H5
  if (images.length && imagesAllowed) {
    let richCancelled = false
    const copyCancelled = () => cancelled() || richCancelled

    try {
      await copyBrowserMessage(
        text,
        async () => {
          const result = []

          for (const file of images) {
            if (copyCancelled()) {
              throw new Error('复制已取消')
            }

            result.push({
              name: file.name,
              source: await readAttachmentImage(projectId, file),
            })
          }

          return result
        },
        copyCancelled,
      )

      return { images: images.length, textOnly: false }
    } catch {
      richCancelled = true

      if (cancelled()) {
        throw new Error('复制已取消')
      }
      // Image access or rich clipboard support must not prevent copying the message text.
    }
  }
  // #endif

  if (!text) {
    return { images: 0, textOnly: true }
  }

  await new Promise<void>((resolve, reject) => {
    uni.setClipboardData({
      data: text,
      showToast: false,
      success: () => resolve(),
      fail: () => reject(new Error('文字复制失败，请重试')),
    })
  })

  return { images: 0, textOnly: images.length > 0 }
}

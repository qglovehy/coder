import { androidNativeBridge } from './nativeBridge'
import { nativeAttachment, type PickedAttachment } from './attachmentPicker'
import { attachmentLimits } from '@coder/protocol/attachments'

export interface IncomingShareBatch {
  files: PickedAttachment[]
  text: string
  error: string
}

const received = new Set<string>()

/** 接收独立 Activity 的持久化队列，仅在交给业务后确认消费。
 * @param accept 业务分享队列的写入回调。
 */
export function receiveNativeShares(
  accept: (batch: IncomingShareBatch) => void,
) {
  const bridge = androidNativeBridge()

  if (!bridge) {
    return false
  }
  const pending: unknown = JSON.parse(bridge.pendingShares())

  if (!Array.isArray(pending)) {
    throw new Error('原生分享队列格式无效，请更新安装包')
  }

  for (const value of pending) {
    if (!value || typeof value !== 'object') {
      continue
    }
    const batch = value as Record<string, unknown>
    const id = typeof batch.id === 'string' ? batch.id : ''

    if (!id) {
      continue
    }

    if (received.has(id)) {
      bridge.acknowledgeShare(id)

      continue
    }
    const files: PickedAttachment[] = []
    let total = 0
    let error = typeof batch.error === 'string' ? batch.error : ''

    for (const source of Array.isArray(batch.files) ? batch.files : []) {
      if (!source || typeof source !== 'object') {
        error = '分享附件信息无效，请重新分享'

        continue
      }
      const file = source as Record<string, unknown>

      if (
        typeof file.path !== 'string' ||
        !file.path.startsWith('file:///') ||
        !file.path.includes('/codex-share-cache/') ||
        typeof file.name !== 'string' ||
        typeof file.size !== 'number' ||
        !Number.isInteger(file.size) ||
        file.size <= 0 ||
        file.size > attachmentLimits.fileBytes
      ) {
        error = '分享附件信息无效，请重新分享'

        continue
      }
      const attachment = nativeAttachment(
        file.path,
        file.name,
        file.size,
        typeof file.mime === 'string' ? file.mime : '',
        true,
      )

      if (
        files.length >= attachmentLimits.count ||
        total + file.size > attachmentLimits.totalBytes
      ) {
        attachment.dispose()

        error = '分享附件超过数量或大小限制'

        continue
      }

      total += file.size

      files.push(attachment)
    }

    accept({
      files,
      text: typeof batch.text === 'string' ? batch.text.slice(0, 50000) : '',
      error,
    })

    received.add(id)

    bridge.acknowledgeShare(id)
  }

  return true
}

import { ref, shallowRef } from 'vue'
import { attachmentLimits } from '@coder/protocol/attachments'
import { type PickedAttachment } from './attachmentPicker'
import { parseShareArguments } from './shareArguments'
import { receiveNativeShares } from './nativeShares'
// #ifdef APP-PLUS
import { nativeAttachment } from './attachmentPicker'
import { cacheAndroidAttachment } from './androidAttachmentCache'
// #endif

export const sharedFiles = shallowRef<PickedAttachment[]>([])
export const sharedText = ref('')
export const sharedError = ref('')
let consumedArguments = ''
let recentShare = ''
let recentShareTime = 0

/** 提取并复制 Android 分享文件，连接前保留在队列中，消费 Intent 避免重复导入。
 * @param freshIntent 是否收到新的系统 Intent，允许再次分享同一文件。
 */
export function captureAndroidShare(freshIntent = false) {
  // #ifdef APP-PLUS
  if (plus.os.name !== 'Android') {
    return
  }
  const invoke = plus.android.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown

  try {
    if (
      receiveNativeShares((batch) => {
        sharedFiles.value = [...sharedFiles.value, ...batch.files]

        sharedText.value = [sharedText.value, batch.text]
          .filter(Boolean)
          .join('\n')
          .slice(0, 100000)

        if (batch.error) {
          sharedError.value = batch.error
        }
      })
    ) {
      return
    }

    if (freshIntent) {
      consumedArguments = ''
    }
    const activity = plus.android.runtimeMainActivity()
    const intent = invoke(activity, 'getIntent')
    const action = String(invoke(intent, 'getAction'))

    const sendIntent =
      action === 'android.intent.action.SEND' ||
      action === 'android.intent.action.SEND_MULTIPLE'
    const rawArguments = plus.runtime.arguments || ''
    const args = parseShareArguments(
      rawArguments === consumedArguments ? '' : rawArguments,
    )
    const uris: unknown[] = []
    const keys = new Set<string>()

    /** 按 URI 去重，仅接收系统授权的文件或内容 URI。
     * @param uri 分享携带的原生 URI。
     */
    function addUri(uri: unknown) {
      if (!uri) {
        return
      }
      const key =
        typeof uri === 'string' ? uri : String(invoke(uri, 'toString') || '')

      if (!new RegExp('^(content|file):').test(key) || keys.has(key)) {
        return
      }

      keys.add(key)

      const nativeUri =
        typeof uri === 'string' ? invoke('android.net.Uri', 'parse', uri) : uri

      if (nativeUri) {
        uris.push(nativeUri)
      }
    }

    if (action === 'android.intent.action.SEND_MULTIPLE') {
      const list = invoke(
        intent,
        'getParcelableArrayListExtra',
        'android.intent.extra.STREAM',
      )

      if (list) {
        const count = Number(invoke(list, 'size'))

        for (
          let index = 0;
          index < Math.min(count, attachmentLimits.count + 1);
          index++
        ) {
          addUri(invoke(list, 'get', index))
        }
      }
    } else if (sendIntent) {
      addUri(
        invoke(intent, 'getParcelableExtra', 'android.intent.extra.STREAM'),
      )
    }

    // 某些分享转交只设置 data URI，或由 DCloud 序列化到启动参数。
    addUri(invoke(intent, 'getData'))

    for (const uri of args.uris) {
      addUri(uri)
    }
    const clip = invoke(intent, 'getClipData')

    if (clip) {
      const count = Number(invoke(clip, 'getItemCount'))

      for (
        let index = 0;
        index < Math.min(count, attachmentLimits.count + 1);
        index++
      ) {
        addUri(invoke(invoke(clip, 'getItemAt', index), 'getUri'))
      }
    }
    const nativeText = sendIntent
      ? invoke(intent, 'getCharSequenceExtra', 'android.intent.extra.TEXT')
      : ''
    const intentText =
      typeof nativeText === 'string'
        ? nativeText
        : nativeText
          ? String(invoke(nativeText, 'toString') || '')
          : ''
    const text = intentText || args.text
    const mime = String(invoke(intent, 'getType') || args.mime || '')

    if (!sendIntent && !args.shared && !uris.length && !text) {
      return
    }

    if (!uris.length && !text) {
      sharedError.value =
        '分享已打开应用，但未收到文件地址，请重新分享文件或图片'

      return
    }
    const fingerprint = JSON.stringify([[...keys].sort(), text, mime])

    if (recentShare === fingerprint && Date.now() - recentShareTime < 2000) {
      if (args.shared) {
        consumedArguments = rawArguments
      }

      return
    }

    recentShare = fingerprint

    recentShareTime = Date.now()

    sharedError.value = ''

    if (text) {
      sharedText.value = [sharedText.value, text]
        .filter(Boolean)
        .join('\n')
        .slice(0, 100000)
    }
    const selected = [...sharedFiles.value]
    const extensions: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
    }

    for (const uri of uris) {
      if (selected.length >= attachmentLimits.count) {
        sharedError.value = '最多接收 8 个分享附件'

        break
      }

      try {
        const copied = cacheAndroidAttachment(
          uri,
          '分享附件.' + (extensions[mime] || 'dat'),
        )
        const file = nativeAttachment(
          copied.path,
          copied.name,
          copied.size,
          copied.mime || mime,
          true,
        )

        if (
          selected.reduce((sum, item) => sum + item.size, 0) + file.size >
          attachmentLimits.totalBytes
        ) {
          file.dispose()

          sharedError.value = '分享附件总计不能超过 50 MB'

          continue
        }

        selected.push(file)
      } catch (cause) {
        sharedError.value =
          cause instanceof Error
            ? cause.message
            : '无法读取分享文件，请重新分享'
      }
    }

    sharedFiles.value = selected

    // 在复制完成后消费分享，确保读取时仍保留原始 Intent 及授权 URI。
    if (args.shared) {
      consumedArguments = rawArguments
    }

    if (sendIntent || uris.length) {
      invoke(intent, 'setAction', 'android.intent.action.MAIN')

      invoke(intent, 'removeExtra', 'android.intent.extra.STREAM')

      invoke(intent, 'removeExtra', 'android.intent.extra.TEXT')

      invoke(intent, 'setData', null)

      invoke(intent, 'setClipData', null)
    }
  } catch (cause) {
    sharedError.value =
      cause instanceof Error ? cause.message : '无法接收分享内容，请重新分享'
  }
  // #endif
}

/** 将分享队列的文件交给输入框管理，避免连接清理时丢失。 */
export function takeSharedFiles() {
  const files = sharedFiles.value

  sharedFiles.value = []

  return files
}

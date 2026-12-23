import { attachmentLimits } from '@coder/protocol/attachments'
// #ifdef APP-PLUS
import { readNativeAttachment } from './nativeAttachmentReader'
import { cacheAndroidAttachment } from './androidAttachmentCache'
import { requestFileAccess, requestImageAccess } from './attachmentPermissions'
// #endif

/** 按平台读取文件，仅在 App 端调用原生文件 API。
 * @param path App 临时文件路径。
 */
function nativeRead(path: string): Promise<string> {
  // #ifdef APP-PLUS
  return readNativeAttachment(path)

  // #endif
  // #ifndef APP-PLUS
  void path

  return Promise.reject(new Error('当前平台未提供附件读取能力'))
  // #endif
}

export interface PickedAttachment {
  path?: string
  blob?: Blob
  durable?: { kind: 'app' | 'h5' | 'mp'; id: string }
  name: string
  size: number
  mime: string
  preview: string
  read: () => Promise<string>
  readRange?: (start: number, end: number) => Promise<string>
  dispose: () => void
}

/** 根据文件后缀识别可作为视觉输入的图片。
 * @param name 文件名。
 * @param mime 系统报告的类型。
 */
export function attachmentMime(name: string, mime = '') {
  const extension = name.toLowerCase().split('.').pop() || ''
  const images: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
  }

  return images[extension] || mime || 'application/octet-stream'
}

/** 将浏览器文件转换为可释放的预览和惰性读取对象。
 * @param files 选择、粘贴或拖放的浏览器文件。
 */
export function browserAttachments(files: File[]): PickedAttachment[] {
  // #ifdef H5
  return files.map((file) => {
    const mime = attachmentMime(file.name, file.type)
    const preview = new RegExp('^image\\/(png|jpeg|gif|webp)$').test(mime)
      ? URL.createObjectURL(file)
      : ''

    return {
      blob: file,
      name: file.name,
      size: file.size,
      mime,
      preview,
      read: () =>
        new Promise((resolve, reject) => {
          const reader = new FileReader()

          reader.onload = () => resolve(String(reader.result).split(',')[1])

          reader.onerror = () => reject(new Error('文件读取失败，请重新选择'))

          reader.readAsDataURL(file)
        }),
      dispose: () => {
        if (preview) {
          URL.revokeObjectURL(preview)
        }
      },
    }
  })

  // #endif
  // #ifndef H5
  void files

  return []
  // #endif
}

/** 创建 App 临时文件描述，不删除系统相册原文件。
 * @param path 选择产生的临时路径。
 * @param name 展示文件名。
 * @param size 字节数。
 * @param mime 系统文件类型。
 * @param remove 是否删除本应用复制产生的临时文件。
 */
export function nativeAttachment(
  path: string,
  name: string,
  size: number,
  mime = '',
  remove = false,
): PickedAttachment {
  const type = attachmentMime(name, mime)

  return {
    path,
    name,
    size,
    mime: type,
    preview: new RegExp('^image\\/(png|jpeg|gif|webp)$').test(type) ? path : '',
    read: () => nativeRead(path),
    // #ifdef APP-PLUS
    readRange: (start, end) => readNativeAttachment(path, { start, end }),
    // #endif
    dispose: () => {
      // #ifdef APP-PLUS
      if (remove) {
        plus.io.resolveLocalFileSystemURL(
          path,
          (entry) =>
            entry.remove(
              () => {},
              () => {},
            ),
          () => {},
        )
      }
      // #endif
    },
  }
}

/** 调用 Android 系统文档选择器，用 ContentResolver 兼容 content:// URI。
 * @param maxBytes 文件选择用途允许的最大字节数。
 * @param multiple 是否允许一次选择多个文件。
 */
async function androidFile(
  maxBytes?: number,
  multiple = false,
): Promise<PickedAttachment[]> {
  // #ifdef APP-PLUS
  if (plus.os.name !== 'Android') {
    throw new Error('当前 iOS 版本可选择图片，普通文件需要原生文件选择插件')
  }

  await requestFileAccess()

  return new Promise((resolve, reject) => {
    const rawActivity = plus.android.runtimeMainActivity()

    plus.android.importClass(rawActivity)
    const activity = rawActivity as unknown as {
      onActivityResult?: (
        request: number,
        result: number,
        data: unknown,
      ) => void
    }
    const invoke = plus.android.invoke as unknown as (
      object: unknown,
      method: string,
      ...args: unknown[]
    ) => unknown
    const construct = plus.android.newObject as unknown as (
      name: string,
      ...args: unknown[]
    ) => unknown
    const requestCode = 48271
    const previous = activity.onActivityResult
    const intent = construct(
      'android.content.Intent',
      'android.intent.action.OPEN_DOCUMENT',
    )

    invoke(intent, 'setType', '*/*')

    invoke(intent, 'addCategory', 'android.intent.category.OPENABLE')

    if (multiple) {
      invoke(intent, 'putExtra', 'android.intent.extra.ALLOW_MULTIPLE', true)
    }

    // FLAG_GRANT_READ_URI_PERMISSION：保留系统对所选文件 URI 的读取授权。
    invoke(intent, 'addFlags', 1)

    activity.onActivityResult = (
      request: number,
      result: number,
      data: unknown,
    ) => {
      if (request !== requestCode) {
        previous?.(request, result, data)

        return
      }

      activity.onActivityResult = previous

      if (result !== -1 || !data) {
        resolve([])

        return
      }

      const files: PickedAttachment[] = []

      try {
        const clip = multiple && invoke(data, 'getClipData')
        const items = clip
          ? Array.from(
              { length: Number(invoke(clip, 'getItemCount')) },
              (_, index) => invoke(invoke(clip, 'getItemAt', index), 'getUri'),
            )
          : [invoke(data, 'getData')]

        for (const item of items) {
          const copied = cacheAndroidAttachment(item, undefined, maxBytes)

          files.push(
            nativeAttachment(
              copied.path,
              copied.name,
              copied.size,
              copied.mime,
              true,
            ),
          )
        }

        resolve(files)
      } catch (error) {
        files.forEach((file) => file.dispose())

        reject(error instanceof Error ? error : new Error('无法读取所选文件'))
      }
    }

    try {
      invoke(rawActivity, 'startActivityForResult', intent, requestCode)
    } catch {
      activity.onActivityResult = previous

      reject(new Error('无法打开系统文件选择器'))
    }
  })

  // #endif
  // #ifndef APP-PLUS
  return []
  // #endif
}

// #ifdef APP-PLUS
/** 明确处理原生来源菜单的取消，避免 uni.chooseImage 将它转成没有详情的失败。 */
function nativeImageSource(): Promise<('album' | 'camera')[]> {
  return new Promise((resolve, reject) => {
    plus.nativeUI.actionSheet(
      {
        cancel: '取消',
        buttons: [{ title: '拍摄' }, { title: '从相册选择' }],
      },
      (result: { index: number }) => {
        if (result.index === 0) {
          resolve([])
        } else if (result.index === 1) {
          resolve(['camera'])
        } else if (result.index === 2) {
          resolve(['album'])
        } else {
          reject(new Error('无法选择图片来源，请重试'))
        }
      },
    )
  })
}
// #endif

/** 打开平台选择器；取消选择返回空数组。
 * @param kind 图片或普通文件。
 * @param options 可选的浏览器文件类型与多选限制。
 */
export async function pickAttachments(
  kind: 'image' | 'file',
  options: { accept?: string; multiple?: boolean; maxBytes?: number } = {},
): Promise<PickedAttachment[]> {
  // #ifdef H5
  return new Promise((resolve) => {
    const input = document.createElement('input')

    input.type = 'file'

    input.multiple = options.multiple ?? true

    input.accept =
      options.accept ??
      (kind === 'image' ? 'image/png,image/jpeg,image/webp,image/gif' : '')

    input.onchange = () =>
      resolve(browserAttachments(Array.from(input.files || [])))

    input.oncancel = () => resolve([])

    input.click()
  })

  // #endif
  // #ifndef H5
  void options

  if (kind === 'file') {
    return androidFile(options.maxBytes, options.multiple === true)
  }
  let sourceType: ('album' | 'camera')[] = ['album', 'camera']

  // #ifdef APP-PLUS
  sourceType = await nativeImageSource()

  if (!sourceType.length) {
    return []
  }

  if (plus.os.name === 'Android') {
    await requestImageAccess()
  }
  // #endif

  return new Promise((resolve, reject) => {
    uni.chooseImage({
      count: attachmentLimits.count,
      sizeType: ['original'],
      sourceType,
      success: (result) => {
        const files = result.tempFiles as { path: string; size: number }[]

        const selected: PickedAttachment[] = []

        try {
          for (const file of files) {
            const name = file.path.split('/').pop() || '图片.jpg'

            // #ifdef APP-PLUS
            if (plus.os.name === 'Android') {
              const path = new RegExp('^(content|file):').test(file.path)
                ? file.path
                : 'file://' + plus.io.convertLocalFileSystemURL(file.path)
              const uri = plus.android.invoke('android.net.Uri', 'parse', path)
              const copied = cacheAndroidAttachment(uri, name)

              selected.push(
                nativeAttachment(
                  copied.path,
                  copied.name,
                  copied.size,
                  copied.mime,
                  true,
                ),
              )

              continue
            }
            // #endif

            selected.push(nativeAttachment(file.path, name, file.size))
          }

          resolve(selected)
        } catch (error) {
          selected.forEach((file) => file.dispose())

          reject(error instanceof Error ? error : new Error('无法读取所选图片'))
        }
      },
      fail: (error) => {
        // 原生相册可能返回中文取消提示；权限拒绝与取消可能共用错误码，不按错误码忽略失败。
        if (
          new RegExp('\\bcancel(?:led|ed)?\\b|取消', 'i').test(
            error.errMsg || '',
          )
        ) {
          resolve([])
        } else {
          reject(new Error('无法选择图片，请检查相册权限'))
        }
      },
    })
  })
  // #endif
}

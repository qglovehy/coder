import { cacheResourceFile } from './resourceFiles'
import { message } from './message'

/** 保存导出文件；浏览器下载，Android 使用系统“另存为”，iOS 交给系统文档预览。
 * @param name 安全文件名。
 * @param data 已编码的文件字节或按顺序接收的分块。
 * @param mime 内容类型。
 */
export async function saveExportFile(
  name: string,
  data: Uint8Array | Uint8Array[],
  mime: string,
): Promise<boolean> {
  const parts = data instanceof Uint8Array ? [data] : data

  // #ifdef H5
  const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: mime }))
  const anchor = document.createElement('a')

  anchor.href = url

  anchor.download = name

  anchor.click()

  setTimeout(() => URL.revokeObjectURL(url), 60_000)

  return true
  // #endif
  // #ifdef APP-PLUS
  let bytes: Uint8Array

  if (parts.length === 1) {
    bytes = parts[0].slice()
  } else {
    bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
    let offset = 0

    for (const part of parts) {
      bytes.set(part, offset)

      offset += part.length
    }
  }
  const base64 = uni.arrayBufferToBase64(bytes.buffer as ArrayBuffer)

  if (plus.os.name === 'Android') {
    return new Promise((resolve, reject) => {
      const activity = plus.android.runtimeMainActivity()

      plus.android.importClass(activity)

      const bridge = activity as unknown as {
        onActivityResult?: (
          request: number,
          result: number,
          intent: unknown,
        ) => void
      }
      const previous = bridge.onActivityResult
      const invoke = plus.android.invoke as unknown as (
        target: unknown,
        method: string,
        ...args: unknown[]
      ) => unknown
      const create = plus.android.newObject as unknown as (
        name: string,
        ...args: unknown[]
      ) => unknown
      const intent = create(
        'android.content.Intent',
        'android.intent.action.CREATE_DOCUMENT',
      )
      const requestCode = 48323

      invoke(intent, 'addCategory', 'android.intent.category.OPENABLE')

      invoke(intent, 'setType', mime.split(';')[0])

      invoke(intent, 'putExtra', 'android.intent.extra.TITLE', name)

      bridge.onActivityResult = (request, result, returned) => {
        if (request !== requestCode) {
          previous?.(request, result, returned)

          return
        }

        bridge.onActivityResult = previous

        if (result !== -1 || !returned) {
          resolve(false)

          return
        }

        try {
          const uri = invoke(returned, 'getData')
          const resolver = invoke(activity, 'getContentResolver')
          const output = invoke(resolver, 'openOutputStream', uri, 'w')

          if (!output) {
            throw new Error('无法写入所选位置')
          }

          try {
            for (let start = 0; start < base64.length; start += 65_536) {
              invoke(
                output,
                'write',
                invoke(
                  'android.util.Base64',
                  'decode',
                  base64.slice(start, start + 65_536),
                  2,
                ),
              )
            }
          } finally {
            invoke(output, 'close')
          }

          resolve(true)
        } catch (cause) {
          reject(
            Object.assign(
              new Error('导出文件保存失败，请检查所选位置或存储空间'),
              { cause },
            ),
          )
        }
      }

      try {
        invoke(activity, 'startActivityForResult', intent, requestCode)
      } catch (cause) {
        bridge.onActivityResult = previous

        reject(Object.assign(new Error('无法打开系统保存窗口'), { cause }))
      }
    })
  }

  const path = await cacheResourceFile(name, base64, mime)

  plus.runtime.openFile(path, {}, () =>
    message.error('文件已生成，但此设备没有可打开该格式的应用'),
  )

  return true

  // #endif
  // #ifndef H5
  // #ifndef APP-PLUS
  void name

  void parts

  void mime

  throw new Error('此平台暂不支持导出文件')
  // #endif
  // #endif
}

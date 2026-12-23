import { attachmentLimits } from '@coder/protocol/attachments'

/** 提取原生读取结果，兼容 Data URL 和部分 Android 基座返回的纯 Base64。
 * @param value 原生回调的文件内容。
 * @param size 文件实际字节数。
 */
function attachmentBase64(value: string, size: number) {
  const separator = value.indexOf(',')
  const data = (
    value.startsWith('data:') ? value.slice(separator + 1) : value
  ).replace(new RegExp('\\s', 'g'), '')
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0

  if (
    !data ||
    (value.startsWith('data:') &&
      !new RegExp(';base64,', 'i').test(value.slice(0, separator + 1))) ||
    data.length % 4 !== 0 ||
    !new RegExp('^[A-Za-z0-9+/]+={0,2}$').test(data) ||
    (data.length / 4) * 3 - padding !== size
  ) {
    throw new Error('文件内容读取不完整，请重新选择')
  }

  return data
}

/** 从 App 私有文件读取附件；成功与错误分别处理，并保留原生错误码。
 * @param path 文件在本机的路径。
 * @param range 可选的读取字节区间。
 */
export function readNativeAttachment(
  path: string,
  range?: { start: number; end: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    let reader: PlusIoFileReader | undefined
    let settled = false
    const timer = setTimeout(() => {
      finish(new Error('文件读取超时，请重新选择'))

      reader?.abort()
    }, 15000)

    /** 结束读取，避免 error 后的 loadend 覆盖原始错误。
     * @param error 读取错误。
     * @param data 已验证的 Base64。
     */
    function finish(error?: Error, data = '') {
      if (settled) {
        return
      }

      settled = true

      clearTimeout(timer)

      if (error) {
        reject(error)
      } else {
        resolve(data)
      }
    }

    /** 转换原生文件错误，只展示阶段和错误码。
     * @param stage 失败的读取阶段。
     * @param error 原生错误对象。
     */
    function fail(stage: string, error: unknown) {
      const code =
        (error as { code?: number } | undefined)?.code || reader?.error

      finish(
        new Error(`${stage}${code ? `（错误码 ${code}）` : ''}，请重新选择`),
      )
    }

    try {
      plus.io.resolveLocalFileSystemURL(
        path,
        (entry) => {
          if (settled) {
            return
          }
          const fileEntry = entry as unknown as PlusIoFileEntry

          fileEntry.file(
            (file) => {
              if (settled) {
                return
              }
              const size = range ? range.end - range.start : Number(file.size)

              if (!size || size > attachmentLimits.fileBytes) {
                finish(new Error('文件为空或超过 20 MB'))

                return
              }

              reader = new plus.io.FileReader()

              /** 接收读取成功内容，loadend 仅作为基座兼容兜底。
               * @param event 原生读取完成事件。
               */
              function loaded(event: PlusIoFileEvent) {
                if (settled) {
                  return
                }
                const value =
                  (event.target as { result?: string })?.result ||
                  reader?.result ||
                  ''

                try {
                  finish(undefined, attachmentBase64(value, size))
                } catch (error) {
                  finish(error as Error)
                }
              }

              reader.onload = (event) => {
                if (
                  (event.target as { result?: string })?.result ||
                  reader?.result
                ) {
                  loaded(event)
                }
              }

              reader.onloadend = loaded

              reader.onerror = (event) => fail('文件读取失败', event.target)

              reader.onabort = () => fail('文件读取已取消', undefined)

              try {
                reader.readAsDataURL(
                  range ? file.slice(range.start, range.end) : file,
                )
              } catch (error) {
                fail('文件读取失败', error)
              }
            },
            (error) => fail('文件不可读取', error),
          )
        },
        (error) => fail('文件路径已失效', error),
      )
    } catch (error) {
      fail('文件读取失败', error)
    }
  })
}

import { attachmentLimits } from '@coder/protocol/attachments'

// 显式匹配 C0/C1 控制字符，兼容不支持 Unicode 属性转义的 Android 引擎。
const invalidFilenameCharacters = new RegExp(
  // eslint-disable-next-line no-control-regex -- 文件名必须过滤 C0/C1 控制字符。
  '[\\\\/:*?"<>|\\u0000-\\u001f\\u007f-\\u009f]',
  'g',
)

/** 复制 Android 相册或文档 URI 到 App 私有目录，避免共享存储读取限制。
 * @param uri 系统授权的文件 URI。
 * @param fallbackName 无文件元数据时使用的名称。
 * @param maxBytes 本次选择允许缓存的最大字节数。
 */
export function cacheAndroidAttachment(
  uri: unknown,
  fallbackName = '附件.dat',
  maxBytes: number = attachmentLimits.fileBytes,
) {
  const invoke = plus.android.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown
  const construct = plus.android.newObject as unknown as (
    name: string,
    ...args: unknown[]
  ) => unknown
  let stream: unknown | undefined
  let output: unknown | undefined
  let cursor: unknown | undefined
  let copiedFile: unknown | undefined
  let completed = false

  try {
    const resolver = invoke(
      plus.android.runtimeMainActivity(),
      'getContentResolver',
    )
    const contentUri = String(invoke(uri, 'getScheme')) === 'content'

    if (contentUri) {
      // 部分兼容环境的内容提供者只支持打开流，不支持元数据查询。
      try {
        cursor = invoke(resolver, 'query', uri, null, null, null, null)
      } catch {
        cursor = undefined
      }
    }
    let name = fallbackName
    let expectedSize = 0

    if (cursor && invoke(cursor, 'moveToFirst')) {
      const index = invoke(cursor, 'getColumnIndex', '_display_name')

      if (Number(index) >= 0) {
        name = String(invoke(cursor, 'getString', index))
      }
      const sizeIndex = invoke(cursor, 'getColumnIndex', '_size')

      if (Number(sizeIndex) >= 0) {
        expectedSize = Number(invoke(cursor, 'getLong', sizeIndex))
      }

      if (expectedSize > maxBytes) {
        throw new Error('单个附件不能超过 20 MB')
      }
    }
    let mime = ''

    if (contentUri) {
      try {
        mime = String(invoke(resolver, 'getType', uri) || '')
      } catch {
        mime = ''
      }
    }
    const directory =
      plus.io.convertLocalFileSystemURL('_doc/') + 'codex-attachment-cache/'

    invoke(construct('java.io.File', directory), 'mkdirs')
    const safeName = name.replace(invalidFilenameCharacters, '_').slice(0, 120)
    const path =
      directory +
      Date.now() +
      '-' +
      Math.random().toString(36).slice(2) +
      '-' +
      safeName
    const file = construct('java.io.File', path)

    copiedFile = file

    stream = invoke(resolver, 'openInputStream', uri)

    if (!stream) {
      throw new Error('系统未提供文件读取权限，请重新选择')
    }

    output = construct('java.io.FileOutputStream', file)
    const source = invoke('java.nio.channels.Channels', 'newChannel', stream)
    const target = invoke(output, 'getChannel')

    if (!stream || !output || !source || !target) {
      throw new Error('无法读取系统文件流，请重新选择')
    }

    let copied = 0

    while (copied <= maxBytes) {
      const count = Number(
        invoke(
          target,
          'transferFrom',
          source,
          copied,
          Math.min(16 * 1024 ** 2, maxBytes + 1 - copied),
        ),
      )

      if (!Number.isFinite(count) || count < 0) {
        throw new Error('文件复制失败，请重新选择')
      }

      if (!count) {
        break
      }

      copied += count
    }
    const size = Number(invoke(file, 'length'))

    if (!size || size > maxBytes) {
      throw new Error('文件为空或超过 20 MB')
    }

    if (expectedSize > 0 && size !== expectedSize) {
      throw new Error('文件复制不完整，请重新选择')
    }

    completed = true

    return { path, name, size, mime }
  } catch (error) {
    throw error instanceof Error ? error : new Error('无法读取所选文件')
  } finally {
    for (const resource of [cursor, stream, output]) {
      if (resource) {
        try {
          invoke(resource, 'close')
        } catch {
          // 清理失败不覆盖原来的读取错误，并继续关闭其余资源。
        }
      }
    }

    if (!completed && copiedFile) {
      invoke(copiedFile, 'delete')
    }
  }
}

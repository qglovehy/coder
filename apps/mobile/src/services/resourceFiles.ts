import { resourceType } from '@coder/protocol/resources'
import { message } from './message'

/** 将 Base64 分段写入 Android 文件，限制原生解码占用的内存。
 * @param file Java File 对象或绝对文件路径。
 * @param base64 完整文件内容。
 */
export function writeAndroidBase64File(file: unknown, base64: string) {
  const invoke = plus.android.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown
  const construct = plus.android.newObject as unknown as (
    name: string,
    ...args: unknown[]
  ) => unknown
  const output = construct('java.io.FileOutputStream', file)

  try {
    for (let offset = 0; offset < base64.length; offset += 87380) {
      const bytes = invoke(
        'android.util.Base64',
        'decode',
        base64.slice(offset, offset + 87380),
        2,
      )

      invoke(output, 'write', bytes)
    }
  } finally {
    invoke(output, 'close')
  }
}

/** 为原生文档创建带真实扩展名的私有缓存；H5 使用可下载 Blob。
 * @param name 原始文件名。
 * @param base64 通过电脑分块校验后的完整文件内容。
 * @param mime 文件内容类型。
 */
export async function cacheResourceFile(
  name: string,
  base64: string,
  mime: string,
): Promise<string> {
  // #ifdef H5
  const bytes = uni.base64ToArrayBuffer(base64)

  return URL.createObjectURL(new Blob([bytes], { type: mime }))
  // #endif
  // #ifdef APP-PLUS
  const directory =
    plus.io.convertLocalFileSystemURL('_doc/') + 'resource-cache/'
  const safeName = name.replace(new RegExp('[\\\\/:*?"<>|]', 'g'), '_').slice(-120)
  const path =
    directory +
    Date.now() +
    '-' +
    Math.random().toString(36).slice(2) +
    '-' +
    safeName

  if (plus.os.name === 'Android') {
    const invoke = plus.android.invoke as unknown as (
      object: unknown,
      method: string,
      ...args: unknown[]
    ) => unknown
    const construct = plus.android.newObject as unknown as (
      name: string,
      ...args: unknown[]
    ) => unknown
    const folder = construct('java.io.File', directory)

    invoke(folder, 'mkdirs')

    writeAndroidBase64File(path, base64)

    return path
  }
  const invokeIos = plus.ios.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown
  const manager = invokeIos('NSFileManager', 'defaultManager')
  const data = invokeIos(
    invokeIos('NSData', 'alloc'),
    'initWithBase64EncodedString:options:',
    base64,
    0,
  )

  try {
    invokeIos(
      manager,
      'createDirectoryAtPath:withIntermediateDirectories:attributes:error:',
      directory,
      true,
      null,
      null,
    )

    if (!invokeIos(data, 'writeToFile:atomically:', path, true)) {
      throw new Error('文件缓存失败，请重试')
    }
  } finally {
    plus.ios.deleteObject(data as object)

    plus.ios.deleteObject(manager as object)
  }

  return path
  // #endif
  // #ifdef MP
  const fs = uni.getFileSystemManager()
  const miniPath =
    (uni as unknown as { env: { USER_DATA_PATH: string } }).env.USER_DATA_PATH +
    '/' +
    Date.now() +
    '-' +
    name.replace(new RegExp('[\\\\/:*?"<>|]', 'g'), '_')

  await new Promise<void>((resolve, reject) =>
    fs.writeFile({
      filePath: miniPath,
      data: base64,
      encoding: 'base64',
      success: () => resolve(),
      fail: () => reject(new Error('文件缓存失败')),
    }),
  )

  return miniPath
  // #endif
}

/** 打开图片、Office/PDF 文档或其他文件，保留原文件数据。
 * @param path 手机私有缓存或 H5 Blob URL。
 * @param name 文件名，用于识别格式和浏览器下载。
 * @param mime 可选的可信 MIME 类型。
 */
export async function openResourceFile(path: string, name: string, mime = '') {
  const type = resourceType(name, mime)

  if (type.kind === 'image') {
    await new Promise<void>((resolve, reject) =>
      uni.previewImage({
        urls: [path],
        success: () => resolve(),
        fail: () => reject(new Error('图片预览失败')),
      }),
    )

    return
  }
  // #ifdef H5
  const anchor = document.createElement('a')

  anchor.href = path

  anchor.download = name

  anchor.click()

  setTimeout(() => URL.revokeObjectURL(path), 60000)

  return

  // #endif
  // #ifndef H5
  if (type.kind === 'document') {
    await new Promise<void>((resolve, reject) =>
      uni.openDocument({
        filePath: path,
        fileType: type.extension,
        showMenu: true,
        success: () => resolve(),
        fail: () => {
          // #ifdef APP-PLUS
          plus.runtime.openFile(path, {}, () =>
            message.error('无法打开文档，请安装支持该格式的查看应用'),
          )

          resolve()

          // #endif
          // #ifndef APP-PLUS
          reject(new Error('此设备无法打开该文档格式'))
          // #endif
        },
      }),
    )

    return
  }

  // #ifdef APP-PLUS
  plus.runtime.openFile(path, {}, () => {
    uni.showToast({ title: '没有可打开此格式的应用', icon: 'none' })
  })
  // #endif
  // #ifndef APP-PLUS
  throw new Error('此平台暂不支持打开该文件格式')
  // #endif
  // #endif
}

/** 保留公开下载文件的扩展名，让系统查看器能识别 Office 文档。
 * @param path uni.downloadFile 返回的临时路径。
 * @param name 链接对应的原文件名。
 */
export async function nameDownloadedResource(
  path: string,
  name: string,
): Promise<string> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      '_doc/',
      (root) => {
        root.getDirectory(
          'resource-cache',
          { create: true },
          (directory) => {
            plus.io.resolveLocalFileSystemURL(
              path,
              (entry) => {
                entry.copyTo(
                  directory,
                  Date.now() +
                    '-' +
                    name.replace(new RegExp('[\\\\/:*?"<>|]', 'g'), '_').slice(-120),
                  (copy) => resolve(copy.toLocalURL()),
                  () => reject(new Error('文档缓存失败')),
                )
              },
              () => reject(new Error('下载的文档不可读取')),
            )
          },
          () => reject(new Error('无法创建文档缓存目录')),
        )
      },
      () => reject(new Error('无法访问文档缓存目录')),
    )
  })

  // #endif
  // #ifndef APP-PLUS
  return path
  // #endif
}

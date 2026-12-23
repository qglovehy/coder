import { resourceType } from '@coder/protocol/resources'
import type { RemoteAttachment, RemoteWebPage } from '@/types/protocol'
import { transport } from './transport'
import { readAttachmentBase64 } from './attachments'
import { message } from './message'
import { useWebPage } from '@/composables/useWebPage'
import {
  cacheResourceFile,
  openResourceFile,
  nameDownloadedResource,
} from './resourceFiles'

import { httpResource, resourceLink } from './resourceTarget'

export { resourceLink } from './resourceTarget'

/** 调用手机系统浏览器或浏览器新标签；小程序保留可复制的网址。
 * @param url 已校验的 HTTP(S) 地址。
 */
export function openWebBrowser(url: string) {
  // #ifdef APP-PLUS
  plus.runtime.openURL(url, () =>
    message.error('无法打开手机浏览器，请复制链接或通过电脑读取正文'),
  )

  return
  // #endif
  // #ifdef H5
  const opened = window.open(url, '_blank', 'noopener,noreferrer')

  // noopener 模式可能返回 null，不以返回值判断是否被浏览器拦截。
  void opened

  return

  // #endif
  // #ifdef MP
  uni.setClipboardData({
    data: url,
    success: () => message.info('链接已复制，请在浏览器打开'),
  })
  // #endif
}

/** 从电脑获取原附件，文本按格式阅读，图片预览，文档保留原格式。
 * @param projectId 文件所属项目。
 * @param file 电脑提供的附件元数据。
 */
export async function openStoredResource(
  projectId: string,
  file: RemoteAttachment,
) {
  const type = resourceType(file.name, file.mime)

  if (['text', 'markdown', 'html'].includes(type.kind)) {
    const page = await transport.request<RemoteWebPage>('file.preview', {
      projectId,
      id: file.id,
    })

    useWebPage().show(page)

    return
  }
  const base64 = await readAttachmentBase64(projectId, file)
  const path = await cacheResourceFile(file.name, base64, file.mime)

  await openResourceFile(path, file.name, file.mime)
}

/** 下载公开文档到手机，再交给文档查看器；失败时保留原链接。
 * @param url 已校验的公网文档链接。
 */
async function openRemoteDocument(url: string) {
  // #ifdef H5
  openWebBrowser(url)

  return
  // #endif
  // #ifndef H5
  const path = await new Promise<string>((resolve, reject) => {
    const task = uni.downloadFile({
      url,
      timeout: 25000,
      success: (result) =>
        result.statusCode === 200
          ? resolve(result.tempFilePath)
          : reject(new Error('下载失败，HTTP ' + result.statusCode)),
      fail: () => reject(new Error('手机无法下载该文档，请在浏览器打开原链接')),
    })

    task.onProgressUpdate((progress) => {
      if (
        progress.totalBytesExpectedToWrite > 20 * 1024 * 1024 ||
        progress.totalBytesWritten > 20 * 1024 * 1024
      ) {
        task.abort()

        reject(new Error('文件超过 20 MB，请在浏览器打开原链接'))
      }
    })
  })
  const name = decodeURIComponent(
    httpResource(url).pathname.split('/').pop() || '文档',
  )

  await openResourceFile(await nameDownloadedResource(path, name), name)
  // #endif
}

/** 按内容类型处理消息链接，不把文件路径交给手机浏览器。
 * @param target 用户点击的原始链接。
 * @param projectId 当前消息所属项目，无项目时传空字符串。
 * @param sourcePath 富文本原文件路径，用于解析其中的相对文件链接。
 */
export async function openMessageResource(
  target: string,
  projectId: string,
  sourcePath = '',
) {
  try {
    const link = resourceLink(target)

    if (link.kind === 'web') {
      const kind = resourceType(httpResource(link.target).pathname).kind

      if (kind === 'document' || kind === 'image') {
        await openRemoteDocument(link.target)
      } else {
        openWebBrowser(link.target)
      }

      return
    }

    const base = sourcePath.replace(new RegExp('[^\\\\/]+$'), '')
    const localPath =
      base && !new RegExp('^(?:[a-z]:|file:|[\\\\/])', 'i').test(link.target)
        ? base + link.target
        : link.target

    await useWebPage().openFile(projectId, localPath)
  } catch (error) {
    message.error(
      error instanceof Error ? error.message : '链接打开失败，请重试',
    )
  }
}

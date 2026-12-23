// #ifdef H5
import { attachmentLimits } from '@coder/protocol/attachments'

export interface BrowserTransfer {
  files: File[]
  images: { url: string; name: string }[]
}

/** 标记浏览器无法读取的本地图片路径，供输入框单独处理提示。 */
export class LocalImageTransferError extends Error {}

/** 在粘贴事件中独立读取系统文字，兼容 Chromium 对文件剪贴板隐藏文字格式的行为。 */
export async function readBrowserClipboardText(): Promise<string> {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.clipboard?.readText !== 'function'
  ) {
    throw new Error(
      '浏览器未开放剪贴板文字读取，请使用 HTTPS 或 localhost 页面；若本次包含文字，可单独复制文字粘贴',
    )
  }
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      navigator.clipboard.readText(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('剪贴板文字读取超时')),
          15_000,
        )
      }),
    ])
  } catch {
    throw new Error(
      '剪贴板文字读取失败或超时，请允许浏览器读取剪贴板；也可单独复制文字粘贴',
    )
  } finally {
    clearTimeout(timer)
  }
}

/** 在拖放事件内捕获受保护的文件和图片数据，异步读取前不再访问 DataTransfer。
 * @param transfer 拖放或剪贴板提供的数据。
 */
export function captureBrowserTransfer(
  transfer: DataTransfer | null,
): BrowserTransfer {
  const files = Array.from(transfer?.files || [])

  if (!files.length) {
    for (const item of Array.from(transfer?.items || [])) {
      if (item.kind === 'file') {
        const file = item.getAsFile()

        if (file) {
          files.push(file)
        }
      }
    }
  }

  if (!transfer) {
    return { files, images: [] }
  }
  const images: BrowserTransfer['images'] = []
  const html = transfer.getData?.('text/html') || ''
  const document =
    html && typeof DOMParser !== 'undefined'
      ? new DOMParser().parseFromString(html, 'text/html')
      : null
  const copiedMessage = document?.querySelector('[data-coder-message="1"]')

  // A mixed message also exposes one native PNG; prefer its embedded originals to avoid losing or duplicating images.
  if (copiedMessage) {
    const originals = Array.from(
      copiedMessage.querySelectorAll('img[src]'),
    ).map((image) => ({
      url: image.getAttribute('src') || '',
      name: image.getAttribute('alt') || '',
    }))

    if (
      originals.length &&
      originals.every((image) =>
        new RegExp('^data:image\\/(png|jpeg|gif|webp);base64,', 'i').test(
          image.url,
        ),
      )
    ) {
      return { files: [], images: originals }
    }
  }

  if (files.length) {
    return { files, images: [] }
  }

  if (document) {
    for (const image of Array.from(document.querySelectorAll('img[src]'))) {
      const url = image.getAttribute('src') || ''

      if (url) {
        images.push({ url, name: image.getAttribute('alt') || '' })
      }
    }
  }
  const download = transfer
    .getData('DownloadURL')
    .match(new RegExp('^(image\\/[^:]+):([^:]*):(.*)$', 'i'))

  if (download) {
    images.push({ url: download[3], name: download[2] })
  }
  const urls = transfer
    .getData('text/uri-list')
    .split(new RegExp('\\r?\\n'))
    .filter((url) => url && !url.startsWith('#'))

  for (const url of urls) {
    images.push({ url: url.trim(), name: '' })
  }

  if (!images.length) {
    const plain = transfer.getData('text/plain').trim()

    if (
      new RegExp(
        '^(file:|[a-z]:[\\\\/]|data:image\\/|blob:|https?:\\/\\/)',
        'i',
      ).test(plain)
    ) {
      images.push({ url: plain, name: '' })
    }
  }

  return {
    files,
    images: images.filter(
      (image, index) =>
        images.findIndex((item) => item.url === image.url) === index,
    ),
  }
}

/** 根据实际文件头识别微信临时文件或缺失 MIME 的图片，保留普通文件。
 * @param file 浏览器可读取的文件。
 * @param requireImage 图片链接的结果必须是支持的真实图片。
 */
export async function normalizeTransferredFile(
  file: File,
  requireImage = false,
): Promise<File> {
  if (!file.size || file.size > attachmentLimits.fileBytes) {
    throw new Error('图片或文件为空，或超过单个 20 MB 的限制')
  }
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const prefix = Array.from(bytes.slice(0, 6))
    .map((byte) => String.fromCharCode(byte))
    .join('')
  const format =
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      ? { mime: 'image/jpeg', extension: 'jpg' }
      : bytes[0] === 0x89 &&
          prefix.slice(1, 4) === 'PNG' &&
          bytes[4] === 13 &&
          bytes[5] === 10 &&
          bytes[6] === 26 &&
          bytes[7] === 10
        ? { mime: 'image/png', extension: 'png' }
        : prefix === 'GIF87a' || prefix === 'GIF89a'
          ? { mime: 'image/gif', extension: 'gif' }
          : prefix.startsWith('RIFF') &&
              String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
            ? { mime: 'image/webp', extension: 'webp' }
            : null

  if (!format) {
    if (requireImage) {
      throw new Error(
        '拖入的数据不是可读取的 PNG、JPEG、GIF 或 WebP 图片，请保存图片后再拖入',
      )
    }

    return file
  }
  const name =
    (file.name || '微信图片').replace(new RegExp('\\.[^.]+$'), '') +
    '.' +
    format.extension

  return new File([file], name, {
    type: format.mime,
    lastModified: file.lastModified,
  })
}

/** 读取图片链接，保留浏览器跨域限制，超时和大小超过限制时结束读取。
 * @param image 本次拖放捕获的图片地址和可选名称。
 */
async function readTransferredImage(
  image: BrowserTransfer['images'][number],
): Promise<File> {
  if (new RegExp('^(file:|[a-z]:[\\\\/])', 'i').test(image.url)) {
    throw new LocalImageTransferError('浏览器无法读取拖入的本地图片路径')
  }

  if (
    !new RegExp(
      '^(https?:\\/\\/|blob:|data:image\\/(png|jpeg|gif|webp)[;,])',
      'i',
    ).test(image.url)
  ) {
    throw new Error('拖入的图片地址无法读取，请保存图片后再拖入')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)

  try {
    const response = await fetch(image.url, {
      credentials: 'omit',
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(
        '图片读取失败（HTTP ' + response.status + '），请保存图片后再拖入',
      )
    }

    if (
      Number(response.headers.get('content-length')) >
      attachmentLimits.fileBytes
    ) {
      throw new Error('拖入的图片超过 20 MB')
    }
    const chunks: Uint8Array[] = []
    const reader = response.body?.getReader()
    let size = 0

    if (reader) {
      try {
        while (true) {
          const result = await reader.read()

          if (result.done) {
            break
          }

          size += result.value.byteLength

          if (size > attachmentLimits.fileBytes) {
            await reader.cancel()

            throw new Error('拖入的图片超过 20 MB')
          }

          chunks.push(result.value)
        }
      } finally {
        reader.releaseLock()
      }
    }
    const blob = reader
      ? new Blob(chunks, { type: response.headers.get('content-type') || '' })
      : await response.blob()
    const name = (image.name || '拖入图片')
      .split(new RegExp('[\\\\/]'))
      .pop()!
      .slice(0, 180)

    return await normalizeTransferredFile(
      new File([blob], name, { type: blob.type }),
      true,
    )
  } catch (error) {
    if (error instanceof TypeError || controller.signal.aborted) {
      throw new LocalImageTransferError(
        controller.signal.aborted
          ? '图片链接读取超时，请重试'
          : '图片链接读取失败，请检查网络或跨域限制',
      )
    }

    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** 将捕获数据转换为附件，一次全部读取成功后再交给输入框，失败不产生部分重复附件。
 * @param transfer 事件内已捕获的文件和图片地址。
 */
export async function readBrowserTransfer(
  transfer: BrowserTransfer,
): Promise<File[]> {
  const count = transfer.files.length || transfer.images.length

  if (count > attachmentLimits.count) {
    throw new Error('一次最多添加 8 个附件')
  }

  if (!count) {
    throw new Error('未收到可读取的图片或文件')
  }
  const files: File[] = []
  let total = 0

  for (const item of transfer.files.length ? transfer.files : transfer.images) {
    const file =
      item instanceof File
        ? await normalizeTransferredFile(item)
        : await readTransferredImage(item)

    total += file.size

    if (total > attachmentLimits.totalBytes) {
      throw new Error('附件总计不能超过 50 MB')
    }

    files.push(file)
  }

  return files
}
// #endif

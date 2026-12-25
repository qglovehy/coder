// #ifdef H5
export interface ClipboardImage {
  source: string
  name: string
}

/** Escape message content rather than interpreting copied text as HTML.
 * @param value Message text or image name.
 */
function escapeHtml(value: string) {
  return value.replace(new RegExp('[&<>"\']', 'g'), (character) => {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[character]!
  })
}

/** Build a self-contained fragment with every image and the original message text.
 * @param text Original message text.
 * @param images Images in attachment order, containing only verified inline data.
 */
function messageHtml(text: string, images: ClipboardImage[]) {
  const pictures = images
    .map((image) => {
      if (
        !new RegExp('^data:image\\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$').test(
          image.source,
        )
      ) {
        throw new Error('图片数据不可用，请重新复制')
      }

      return `<img src="${image.source}" alt="${escapeHtml(image.name)}"><br>`
    })
    .join('')

  return `<div data-coder-message="1">${pictures}<div style="white-space:pre-wrap">${escapeHtml(text)}</div></div>`
}

/** Supply a PNG representation for destinations that paste a single native image.
 * @param source Validated inline image data.
 */
async function pngRepresentation(source: string): Promise<Blob> {
  const response = await fetch(source)

  if (!response.ok) {
    throw new Error('图片读取失败，请重试')
  }
  const blob = await response.blob()

  if (blob.type === 'image/png') {
    return blob
  }

  const image = new Image()
  const url = URL.createObjectURL(blob)

  try {
    image.src = url

    await image.decode()
  } finally {
    URL.revokeObjectURL(url)
  }
  const canvas = document.createElement('canvas')

  canvas.width = image.naturalWidth

  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')

  if (!context) {
    throw new Error('浏览器暂不支持复制此图片')
  }

  context.drawImage(image, 0, 0)

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) {
        resolve(result)
      } else {
        reject(new Error('图片转换失败，请重试'))
      }
    }, 'image/png')
  })
}

/** Write the original picture as a native image from a user gesture.
 * @param source The displayed picture's full-resolution source.
 */
export async function copyBrowserImage(source: string) {
  if (
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  ) {
    const pngPrefix = 'data:image/png;base64,'

    if (source.startsWith(pngPrefix)) {
      const bytes = Uint8Array.from(atob(source.slice(pngPrefix.length)), (byte) =>
        byte.charCodeAt(0),
      )
      const image = new Blob([bytes], { type: 'image/png' })

      await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])

      return
    }
    const image = pngRepresentation(source)

    try {
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': image }),
      ])
    } catch (cause) {
      void image.catch(() => {})

      throw cause
    }

    return
  }

  legacyCopy('', messageHtml('', [{ source, name: '' }]))
}

/** Copy rich HTML on browsers without the asynchronous clipboard API.
 * @param text Plain text representation.
 * @param html Self-contained image and text fragment.
 */
function legacyCopy(text: string, html: string) {
  const input = document.createElement('textarea')
  const active = document.activeElement as HTMLElement | null
  const selection = window.getSelection()
  const ranges = Array.from(
    { length: selection?.rangeCount || 0 },
    (_, index) => selection!.getRangeAt(index).cloneRange(),
  )
  let written = false

  /** Fill both clipboard representations during the browser's copy event.
   * @param event Native clipboard event initiated by the user action.
   */
  function write(event: ClipboardEvent) {
    if (event.clipboardData) {
      event.clipboardData.setData('text/plain', text)

      event.clipboardData.setData('text/html', html)

      event.preventDefault()

      written = true
    }
  }

  input.value = text || ' '

  input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'

  document.body.append(input)

  document.addEventListener('copy', write)

  try {
    input.select()

    if (!document.execCommand('copy') || !written) {
      throw new Error(
        '复制失败，请允许剪贴板访问，或使用 HTTPS / localhost 页面',
      )
    }
  } finally {
    document.removeEventListener('copy', write)

    input.remove()

    active?.focus({ preventScroll: true })

    if (selection && ranges.length) {
      selection.removeAllRanges()

      for (const range of ranges) {
        selection.addRange(range)
      }
    }
  }
}

/** Start clipboard writing inside the click gesture while remote images load asynchronously.
 * @param text Message text captured when the user clicked copy.
 * @param readImages Read every image without exposing local paths or account tokens.
 * @param cancelled Whether the originating message has been removed or replaced.
 */
export async function copyBrowserMessage(
  text: string,
  readImages: () => Promise<ClipboardImage[]>,
  cancelled: () => boolean,
) {
  let preparationError: unknown
  const images = readImages()
    .then((result) => {
      if (cancelled()) {
        throw new Error('复制已取消')
      }

      return { images: result, html: messageHtml(text, result) }
    })
    .catch((cause) => {
      preparationError = cause

      throw cause
    })

  if (
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  ) {
    const html = images.then(
      (result) => new Blob([result.html], { type: 'text/html' }),
    )
    const png = images.then(async (result) => {
      const blob = await pngRepresentation(result.images[0].source)

      if (cancelled()) {
        throw new Error('复制已取消')
      }

      return blob
    })

    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': html,
          'image/png': png,
        }),
      ])
    } catch {
      // Consume late failures without making text fallback wait for remote image loading.
      void Promise.allSettled([images, html, png])

      if (preparationError) {
        throw preparationError
      }

      throw new Error('图文复制失败，请允许剪贴板访问后重试')
    }

    return
  }

  const result = await images

  legacyCopy(text, result.html)
}
// #endif

import type { PickedAttachment } from './attachmentPicker'
import { attachmentLimits } from '@coder/protocol/attachments'

export const LONG_TEXT_CHARACTERS = 2000
export const LONG_TEXT_LINES = 30

/** 判断是否自动转为附件，使用完整字符计数并兼容三种换行。
 * @param text 尚未裁切的输入文本。
 */
export function isLongText(text: string) {
  let characters = 0
  let lines = 1
  let carriageReturn = false

  for (const character of text) {
    characters++

    if (character === '\r' || (character === '\n' && !carriageReturn)) {
      lines++
    }

    if (characters > LONG_TEXT_CHARACTERS || lines > LONG_TEXT_LINES) {
      return true
    }

    carriageReturn = character === '\r'
  }

  return false
}

/** 编码为 UTF-8，兼容原生逻辑层没有 TextEncoder 的环境。
 * @param text 完整原文，保留首尾空白和换行。
 */
function utf8Bytes(text: string) {
  let size = 0

  for (const character of text) {
    const point = character.codePointAt(0)!

    size += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4

    if (size > attachmentLimits.fileBytes) {
      throw new Error('长文本文件超过 20 MB，请缩短内容或分文件发送')
    }
  }
  const bytes = new Uint8Array(size)
  let index = 0

  for (const character of text) {
    let point = character.codePointAt(0)!

    if (point >= 0xd800 && point <= 0xdfff) {
      point = 0xfffd
    }

    if (point <= 0x7f) {
      bytes[index++] = point
    } else if (point <= 0x7ff) {
      bytes[index++] = 0xc0 | (point >> 6)

      bytes[index++] = 0x80 | (point & 0x3f)
    } else if (point <= 0xffff) {
      bytes[index++] = 0xe0 | (point >> 12)

      bytes[index++] = 0x80 | ((point >> 6) & 0x3f)

      bytes[index++] = 0x80 | (point & 0x3f)
    } else {
      bytes[index++] = 0xf0 | (point >> 18)

      bytes[index++] = 0x80 | ((point >> 12) & 0x3f)

      bytes[index++] = 0x80 | ((point >> 6) & 0x3f)

      bytes[index++] = 0x80 | (point & 0x3f)
    }
  }

  return bytes
}

/** 将长内容转换为普通 TXT 文件，复用附件上传和跨端草稿持久化。
 * @param text 完整原始文字。
 * @param at 文件创建时间，用于默认文件名。
 */
export function createLongTextAttachment(
  text: string,
  at = new Date(),
): PickedAttachment {
  let bytes: Uint8Array | null = utf8Bytes(text)
  const stamp = [
    at.getFullYear(),
    at.getMonth() + 1,
    at.getDate(),
    at.getHours(),
    at.getMinutes(),
    at.getSeconds(),
    at.getMilliseconds(),
  ]
    .map((part, index) =>
      String(part).padStart(index === 0 ? 4 : index === 6 ? 3 : 2, '0'),
    )
    .join('')
  const source: PickedAttachment = {
    name: '长文本-' + stamp + '.txt',
    size: bytes.byteLength,
    mime: 'text/plain',
    preview: '',
    read: async () => {
      if (!bytes) {
        throw new Error('长文本附件已移除')
      }

      return uni.arrayBufferToBase64(bytes.buffer as ArrayBuffer)
    },
    dispose: () => {
      bytes = null
    },
  }

  // #ifdef H5
  source.blob = new Blob([bytes], { type: source.mime })
  // #endif

  return source
}

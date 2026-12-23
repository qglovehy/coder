import { splitCodexDesktopMessage } from '@coder/protocol/codexDesktopMessage'
import { splitAttachmentText } from '@coder/protocol/attachments'
import type { CodexItem } from './types'
import { formatStart, formatEnd } from '../services/MixedAnswers'

const knowledgeStart = '\n<coder_knowledge>\n'
const knowledgeEnd = '\n</coder_knowledge>'

/** Put the retrieved data behind the user message for the model.
 * @param context Excerpts selected by the local workspace.
 */
export function codexKnowledgeContext(context?: string) {
  if (!context) {
    return ''
  }

  // 将答复要求放在参考资料外，避免模型把输出示例当成检索内容。
  const format = context.endsWith(formatEnd) ? context.lastIndexOf(formatStart) : -1
  const data = format >= 0 ? context.slice(0, format).trimEnd() : context
  const knowledge = data ? knowledgeStart + data.replaceAll('<', '\\u003c') + knowledgeEnd : ''

  return format >= 0 ? knowledge + '\n' + context.slice(format) : knowledge
}

/** 统一 Windows 路径分隔符及盘符路径大小写，其他平台保留文件名大小写。
 * @param path 原始附件路径。
 */
function pathKey(path: string) {
  const value = path.replace(new RegExp('\\\\', 'g'), '/')

  return new RegExp('^[a-z]:\\/', 'i').test(value) ? value.toLowerCase() : value
}

/** 还原用户提问及本地附件来源，保留 CodeR 已上传附件并合并重复图片引用。
 * @param item Codex 原始用户消息，路径仅在电脑端使用。
 */
export function codexUserMessage(item: CodexItem) {
  const contentText = (item.content || [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text || '')
    .join('\n')
  let source = contentText.trim() ? contentText : item.text || ''
  const format = source.lastIndexOf('\n' + formatStart)

  if (format >= 0 && source.endsWith(formatEnd)) {
    source = source.slice(0, format)
  }
  const contextStart = source.lastIndexOf(knowledgeStart)

  if (contextStart >= 0 && source.endsWith(knowledgeEnd)) {
    source = source.slice(0, contextStart)
  }
  const { text, files } = splitCodexDesktopMessage(source)

  if (splitAttachmentText(text).attachments.length) {
    return { text, files: [] }
  }
  const images = new Map(
    (item.content || []).flatMap((part) => {
      const path = part.type === 'localImage' ? part.path : undefined

      return path?.trim() ? [[pathKey(path), path] as const] : []
    }),
  )
  const references = new Map(
    files.map((file) => {
      const key = pathKey(file.path)
      const nativePath = images.get(key)

      return [
        key,
        {
          ...file,
          path: nativePath || file.path,
          image: file.image || Boolean(nativePath),
          nativeImage: Boolean(nativePath),
        },
      ] as const
    }),
  )

  for (const [key, path] of images) {
    if (!references.has(key)) {
      references.set(key, {
        name: path.replace(new RegExp('\\\\', 'g'), '/').split('/').at(-1) || '图片',
        path,
        image: true,
        nativeImage: true,
      })
    }
  }

  return { text, files: [...references.values()] }
}

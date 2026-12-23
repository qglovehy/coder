import {
  conversationMixedInstruction,
  mixedAnswerVersion,
} from '@coder/mixed-answer/source'
import type { RemoteAttachment } from '@coder/protocol/remote'

export {
  conversationMixedInstruction,
  formatStart,
  formatEnd,
} from '@coder/mixed-answer/source'

const imageListPrefix = '本轮可用图片（按附件顺序）：'
const conciseInstruction =
  '别用黑话，好好说话。讲得更简单、更简洁，就像人和人聊天那样。'

/** 为普通会话附加本轮答复要求和已校验的图片 ID。
 * @param payload 工作区或 CLI 代理收到的本轮参数。
 * @param files 已归属本轮的附件。
 */
export function turnKnowledgeContext(
  payload: Record<string, unknown>,
  files: readonly Pick<RemoteAttachment, 'id' | 'kind' | 'name'>[],
) {
  const context =
    typeof payload.knowledgeContext === 'string'
      ? payload.knowledgeContext
      : undefined

  const mixed = payload.presentationVersion === mixedAnswerVersion
  const images = mixed
    ? files
        .filter(({ kind }) => kind === 'image')
        .map(({ id, name }) => ({
          id,
          name,
        }))
    : []
  const concise = payload.conciseAnswer === true ? conciseInstruction : ''

  if (!mixed && !concise) {
    return context
  }

  return [
    context,
    concise,
    images.length ? imageListPrefix + JSON.stringify(images) : '',
    mixed ? conversationMixedInstruction() : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 将本轮答复要求和图片 ID 从检索资料中取出，随模型输入发送。
 * @param context 工作区或 CLI 代理生成的本轮上下文。
 */
export function splitTurnKnowledgeContext(context?: string) {
  let remaining = context
  const parts: string[] = []
  const mixed = conversationMixedInstruction()

  if (remaining?.endsWith(mixed)) {
    parts.unshift(mixed)

    remaining = remaining.slice(0, -mixed.length).trimEnd()
    const imageStart = remaining.lastIndexOf('\n\n')
    const start = imageStart < 0 ? 0 : imageStart + 2
    const images = remaining.slice(start)

    if (images.startsWith(imageListPrefix)) {
      parts.unshift(images)

      remaining = remaining.slice(0, start).trimEnd()
    }
  }

  if (remaining?.endsWith(conciseInstruction)) {
    parts.unshift(conciseInstruction)

    remaining = remaining.slice(0, -conciseInstruction.length).trimEnd()
  }

  return { context: remaining, format: parts.join('\n\n') || undefined }
}

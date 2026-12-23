import type { RemoteAttachment, RemoteTurn } from '@coder/protocol/remote'
import { presentConversationTurn } from '@coder/protocol/conversationMixedAnswer'
import type { CliProvider } from '@coder/protocol/apiConnections'

interface WorkspaceIdentity {
  projectId: string
  threadId: string
  bindingKey: string
  provider?: CliProvider
  deferPresentation?: boolean
  resource: (attachment: RemoteAttachment) => RemoteAttachment
}

type Payload = Record<string, unknown>
const turnFields = new Set(['turnId', 'activeTurnId', 'expectedTurnId'])
const itemParents = new Set(['turn', 'turns', 'item', 'items'])

/** 将原生响应中的任务、消息和附件统一到逻辑会话的命名空间。
 * @param identity 逻辑会话标识、来源前缀和附件映射。
 * @param value 原生协议响应或事件。
 * @param parent 当前对象所属字段，区分任务消息与队列等其他实体。
 */
export function toWorkspacePayload(
  identity: WorkspaceIdentity,
  value: unknown,
  parent = '',
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => toWorkspacePayload(identity, item, parent))
  }

  if (!value || typeof value !== 'object') {
    return value
  }
  const result: Payload = {}

  for (const [key, field] of Object.entries(value)) {
    if (key === 'threadId') {
      result[key] = identity.threadId
    } else if (key === 'projectId') {
      result[key] = identity.projectId
    } else if (
      (turnFields.has(key) ||
        key === 'itemId' ||
        (key === 'id' && itemParents.has(parent))) &&
      typeof field === 'string' &&
      field
    ) {
      result[key] = identity.bindingKey + '_' + field
    } else if (key === 'attachments' && Array.isArray(field)) {
      result[key] = field.map((attachment) =>
        identity.resource(attachment as RemoteAttachment),
      )
    } else if (key === 'entries' && Array.isArray(field) && identity.provider) {
      result[key] = field.map((entry) => ({
        ...(toWorkspacePayload(identity, entry, key) as Payload),
        provider: identity.provider,
      }))
    } else {
      result[key] = toWorkspacePayload(identity, field, key)
    }
  }

  if (!identity.deferPresentation && result.status === 'completed' && Array.isArray(result.items)) {
    return presentConversationTurn(result as unknown as RemoteTurn)
  }

  return result
}

/** 向原生会话提交前校验并还原任务标识，条目操作不携带无关任务字段。
 * @param bindingKey 当前原生会话的命名空间。
 * @param action 已验证的业务动作。
 * @param payload 统一会话请求，返回副本且不修改调用方数据。
 */
export function toNativeTaskPayload(
  bindingKey: string,
  action: string,
  payload: Payload,
): Payload {
  const result = { ...payload }

  if (action.startsWith('promptQueue.') && action !== 'promptQueue.steer') {
    delete result.turnId

    delete result.expectedTurnId

    return result
  }

  for (const key of ['turnId', 'expectedTurnId']) {
    const turnId = result[key]

    if (typeof turnId === 'string') {
      if (!turnId.startsWith(bindingKey + '_')) {
        throw new Error('任务不属于当前执行会话')
      }

      result[key] = turnId.slice(bindingKey.length + 1)
    }
  }

  return result
}

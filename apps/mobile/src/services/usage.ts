import type {
  RemoteModel,
  RemoteUsage,
  RemoteUsageResetResult,
} from '../types/protocol'
import { transport } from './transport'
import type { RemoteThreadUsage } from '@coder/protocol/remote'

/** 识别本地额度快照，兼容旧电脑代理返回的状态。
 * @param snapshot 当前接入的额度快照。
 */
export function isLocalModelUsage(snapshot: RemoteUsage) {
  return (
    snapshot.localModel === true ||
    (snapshot.apiUsage?.unlimited === true &&
      snapshot.unavailableReason === '本地模型不提供服务商额度')
  )
}

/** 读取当前接入的额度。 */
export function readUsage() {
  return transport.request<RemoteUsage>('usage.read')
}

/** 按会话在电脑端保存的接入读取额度。
 * @param projectId 会话所属项目。
 * @param threadId 要查询的会话。
 */
export function readThreadUsage(projectId: string, threadId: string) {
  return transport.request<RemoteThreadUsage>('thread.usage', {
    projectId,
    threadId,
  })
}

/** 使用一次 Codex 额度重置资格。
 * @param idempotencyKey 当前操作及重试共用的标识。
 * @param creditId 本次使用的资格标识，省略时由服务选择。
 */
export function consumeUsageReset(idempotencyKey: string, creditId?: string) {
  return transport.request<RemoteUsageResetResult>('usage.reset', {
    idempotencyKey,
    ...(creditId ? { creditId } : {}),
  })
}

/** 读取 Codex 提供的模型及思考强度目录。 */
export function listModels() {
  return transport.request<RemoteModel[]>('model.list')
}

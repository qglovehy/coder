import type { RemoteConversation } from '@coder/protocol/remote'
import { ProviderSessions } from '../services/ProviderSessions'

export interface AcpSession extends RemoteConversation {
  cwd: string
  acpSessionId: string
  instructions: string
}

export class AcpSessions extends ProviderSessions<
  Pick<AcpSession, 'acpSessionId'>
> {
  /** 打开独立的会话目录。
   * @param directory 当前接入的历史目录。
   * @param label 界面展示的接入名。
   */
  constructor(directory: string, label = 'ACP') {
    super(
      directory,
      label,
      { acpSessionId: '' },
      (session) => typeof session.acpSessionId === 'string',
      true,
    )
  }
}

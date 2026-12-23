import type { RemoteConversation } from '@coder/protocol/remote'
import { ProviderSessions } from '../services/ProviderSessions'

export interface ClaudeSession extends RemoteConversation {
  cwd: string
  cliStarted: boolean
  instructions: string
}

export class ClaudeSessions extends ProviderSessions<
  Pick<ClaudeSession, 'cliStarted'>
> {
  /** 打开独立的会话目录。
   * @param directory 当前接入的历史目录。
   */
  constructor(directory: string) {
    super(
      directory,
      'Claude',
      { cliStarted: false },
      (session) => typeof session.cliStarted === 'boolean',
      false,
    )
  }
}

import type { AcpDriver } from '../acp/types'
import { grokBinary } from './config'
import { grokQuestion } from './questions'
import { acpObject } from '../acp/AcpProcess'

/** 使用官方 ACP 标准输入输出接口，禁止后台自动升级。 */
export const grokDriver: AcpDriver = {
  provider: 'grok',
  label: 'Grok',
  args: ['--no-auto-update', 'agent', 'stdio'],
  binary: grokBinary,
  requireAuthentication: true,
  authMethod: (configuration, methods) =>
    configuration.environment.CODER_API_CONNECTION_ID ||
    !methods.includes('cached_token')
      ? 'xai.api_key'
      : 'cached_token',
  authMeta: { headless: true },
  // Grok 的 default/plan 是计划模式，工具审批由客户端按当前会话权限处理。
  clientPermissions: true,
  clientMeta: { 'x.ai/statusLine': true },
  sessionMeta: {
    noReplay: true,
    yoloMode: false,
    autoMode: false,
    clientStatusLine: true,
  },
  questionMethod: 'x.ai/ask_user_question',
  question: grokQuestion,
  sessionUpdateMethod: '_x.ai/session/update',
  contextUsage: (frame) => {
    const update = acpObject(frame.update)
    let tokens: unknown
    let window: unknown

    if (update.sessionUpdate === 'session_status') {
      const context = acpObject(update.context_window)

      tokens = context.context_tokens

      window = context.context_window_size
    } else if (update.sessionUpdate === 'auto_compact_started') {
      tokens = update.tokens_used

      window = update.context_window
    } else if (update.sessionUpdate === 'auto_compact_completed') {
      tokens = update.tokens_after
    } else {
      tokens = acpObject(frame._meta).totalTokens
    }

    return {
      ...(typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0
        ? { usedTokens: tokens }
        : {}),
      ...(typeof window === 'number' && Number.isFinite(window) && window > 0
        ? { contextWindow: window }
        : {}),
    }
  },
}

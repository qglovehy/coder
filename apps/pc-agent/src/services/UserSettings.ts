import type { RemoteUserSettings } from '@coder/protocol/remote'
import { agentInstructionsLimit, validEmail } from '@coder/protocol/settings'

const generalChatInstructions =
  '当前会话是独立聊天，没有绑定任何代码项目。当前工作目录仅用于保存聊天产生的文件，不代表要修改的项目。不继承其他会话、最近打开的项目、代理启动目录或全局记忆中的项目归属，不通过扫描其他项目、项目配置或历史会话来猜测目标。用户要求修改代码、运行项目或处理项目文件，但未在本聊天明确指定目标时，先询问要操作的项目或目录，再执行项目相关的读取、运行和修改。用户在本聊天明确指定目标后，按其指定范围执行。普通聊天和已授权的电脑操作照常。'

/** 为独立聊天补充无项目上下文，保留同一聊天的接力资料且不重复注入。
 * @param projectId 服务端确认的会话归属。
 * @param context 已有的同一聊天接力资料。
 */
export function projectContext(projectId?: string, context = '') {
  if (
    projectId !== 'general-chat' ||
    context.startsWith(generalChatInstructions)
  ) {
    return context
  }

  return [generalChatInstructions, context].filter(Boolean).join('\n\n')
}

/** 验证手机偏好，旧客户端默认不启用邮件或个性化覆盖。
 * @param value 请求携带的非敏感用户配置。
 */
export function userSettings(value: unknown): RemoteUserSettings {
  const settings = (
    value && typeof value === 'object' ? value : {}
  ) as Partial<RemoteUserSettings>

  if (
    typeof settings.customInstructions === 'string' &&
    settings.customInstructions.length > agentInstructionsLimit
  ) {
    throw new Error('智能体提示词不能超过 ' + agentInstructionsLimit + ' 字符')
  }
  const emailAddress =
    typeof settings.emailAddress === 'string'
      ? settings.emailAddress.trim()
      : ''

  if (
    settings.workspaceContext !== undefined &&
    (typeof settings.workspaceContext !== 'string' ||
      settings.workspaceContext.length > 32000)
  ) {
    throw new Error('会话接力资料过长或格式无效')
  }

  if (settings.emailEnabled === true && !validEmail(emailAddress)) {
    throw new Error('请填写一个有效的收信邮箱')
  }

  return {
    customInstructions:
      typeof settings.customInstructions === 'string'
        ? settings.customInstructions.trim()
        : '',
    ...(typeof settings.agentId === 'string' &&
    new RegExp('^(?:ai-full-stack|prompt-[a-z\\d-]{1,48})$').test(
      settings.agentId,
    )
      ? { agentId: settings.agentId }
      : {}),
    emailEnabled: settings.emailEnabled === true,
    emailAddress: emailAddress.slice(0, 254),
    ...(settings.workspaceContext
      ? { workspaceContext: settings.workspaceContext }
      : {}),
  }
}

/** 合并经过独立校验的用户指令与电脑端接力资料，不改变用户消息正文。
 * @param settings 已验证的任务配置。
 * @param projectId 服务端确认的会话归属，用于区分独立聊天和项目会话。
 */
export function effectiveInstructions(
  settings: RemoteUserSettings,
  projectId?: string,
) {
  return [
    settings.customInstructions,
    projectContext(projectId, settings.workspaceContext),
  ]
    .filter(Boolean)
    .join('\n\n')
}

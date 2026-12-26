import type { FeatureCall } from './index'
import { workspaceManagementVersion } from './management'

export const automaticWorkspaceVersion = 4
export const automaticWorkspaceCapability = 'assistant.workspace-actions'
export const projectWorkspaceVersion = 6
export const projectWorkspaceCapability = 'assistant.workspace-projects'
export const newProjectTaskVersion = 7
export const newProjectTaskCapability = 'assistant.new-project-task'
export const threadUsageWorkspaceVersion = 8
export const threadUsageCapability = 'thread.usage'
export const workspaceQueriesVersion = 9
export const workspaceQueriesCapability = 'assistant.workspace-queries'
export const workspacePermissionsVersion = 10
export const workspacePermissionsCapability = 'assistant.workspace-permissions'
export const workspaceDirectoriesVersion = 11
export const workspaceDirectoriesCapability = 'assistant.workspace-directories'
export const workspaceProjectRenameVersion = 12
export const workspaceProjectRenameCapability = 'assistant.project-rename'
export const workspaceKnowledgeCaptureVersion = 13
export const workspaceKnowledgeCaptureCapability = 'assistant.knowledge-capture'
export const workspaceProjectRemoveVersion = 14
export const workspaceProjectRemoveCapability = 'assistant.project-remove'

/** 判断客户端是否支持把内容归档到知识库。
 * @param version 客户端协商的功能清单版本。
 */
export function supportsWorkspaceKnowledgeCapture(version?: number) {
  return (
    version === workspaceKnowledgeCaptureVersion ||
    version === workspaceProjectRemoveVersion ||
    version === workspaceManagementVersion
  )
}

/** 判断客户端是否支持项目任务的访问权限选择。
 * @param version 客户端协商的功能清单版本。
 */
export function supportsWorkspacePermissions(version?: number) {
  return (
    version === workspacePermissionsVersion ||
    version === workspaceDirectoriesVersion ||
    version === workspaceProjectRenameVersion ||
    supportsWorkspaceKnowledgeCapture(version)
  )
}

/** 新版清单沿用版本 4 的自动执行规则。
 * @param version 客户端协商的功能清单版本。
 */
export function supportsAutomaticWorkspace(version?: number) {
  return (
    version === automaticWorkspaceVersion ||
    version === 5 ||
    supportsProjectWorkspace(version)
  )
}

/** 判断客户端能否使用小R工作目录。
 * @param version 客户端协商的功能清单版本。
 */
export function supportsProjectWorkspace(version?: number) {
  return version === projectWorkspaceVersion || supportsNewProjectTask(version)
}

/** 判断客户端能否创建项目后派发任务。
 * @param version 客户端协商的功能清单版本。
 */
export function supportsNewProjectTask(version?: number) {
  return (
    version === newProjectTaskVersion ||
    version === threadUsageWorkspaceVersion ||
    version === workspaceQueriesVersion ||
    supportsWorkspacePermissions(version)
  )
}

/** 自动执行只使用能逐轮请求审批的 Codex 账号和已配置的本地模型。
 * @param provider 已选接入。
 * @param connections 当前设备的接入配置。
 */
export function automaticProvider(
  provider: string,
  connections: readonly { id: string; kind?: string }[],
) {
  return (
    new RegExp('^codex[23]?$').test(provider) ||
    connections.some((entry) => entry.id === provider && entry.kind === 'local')
  )
}

/** 判断操作是否只保存新的智能体或技能。
 * @param calls 已校验的操作清单。
 */
export function isStandaloneCreation(calls: readonly FeatureCall[]) {
  const [call] = calls

  return call?.id === 'agent.create'
    ? calls.every(({ id }) => id === 'agent.create')
    : calls.length === 1 && call?.id === 'skill.create'
}

/** 判断项目分工是否只包含制作一个工具及所需的准备工作。
 * @param calls 已校验的操作清单。
 */
export function isToolCreationTask(calls: readonly FeatureCall[]) {
  const tasks = calls.filter(({ id }) => id === 'project.task')

  return (
    tasks.length === 1 &&
    tasks[0].args.toolDraft === true &&
    typeof tasks[0].args.goal === 'string' &&
    !!tasks[0].args.goal.trim() &&
    calls.every(({ id }) =>
      ['agent.create', 'skill.create', 'project.task'].includes(id),
    )
  )
}

const routine = new Set([
  'chat.new',
  'thread.new',
  'thread.open',
  'thread.send',
  'project.task',
  'model.switch',
  'thread.compact',
  'thread.knowledge',
  'agent.switch',
  'note.add',
  'skill.list',
  'skill.read',
  'settings.read',
  'settings.open',
  'thread.status',
  'thread.usage',
  'thread.context',
  'agent.list',
  'thread.stop',
  'project.list',
  'mcp.list',
  'schedule.list',
])

// 明确的破坏性命令不能通过模型的 confirm:false 放行。
const guardedCommand = new RegExp(
  '(?:^|[\\s;&|])(?:rm|del|rmdir|remove-item|git\\s+push|drop\\s+(?:table|database))\\b',
  'i',
)

// 兼容没有返回 confirm 的旧计划和运行中引导，仅检查操作要求。
const legacyAction = new RegExp(
  '删除|删掉|清空|覆盖|卸载|重置|付费|购买|付款|支付|转账|下单|发给|发送给|发邮件|外发|群发|转发|上传|部署|发布(?:到|至|[。！!\\s]|$)|(?:改动|修改|更改|调整)(?:全局|系统)(?:配置|设置)|\\b(?:delete|remove|publish|deploy|upload|send|pay|buy)\\b',
  'i',
)

// 只略过独立的文件操作禁令，保留同一句里的其他要求和双重否定。
const fileAction = '(?:删除|删掉|清空|覆盖|上传|外发)'
const fileRestriction = new RegExp(
  '(^|[，,。；;、：:\\n])\\s*请?(?:不|不要|不会|不得|无需|禁止|严禁|避免)\\s*' +
    `${fileAction}(?:[或和及]${fileAction})*` +
    '(?:(?:任何|已有|原有|其他)?(?:文件夹?|目录|数据|内容|原件|原文件))?' +
    '(?=\\s*(?:[，,。；;、！!\\n]|$))',
  'g',
)

/** 模型在制定计划时判断操作影响，名称和验收描述不参与文本匹配。
 * @param call 已校验的分工或会话消息。
 * @param message 用户原话。
 */
function needsTaskConfirmation(call: FeatureCall, message: string) {
  const { id, args } = call

  if (id !== 'project.task' && id !== 'thread.send') {
    return false
  }

  const instructions =
    id === 'project.task'
      ? [message, args.goal, args.task]
      : [message, args.text]

  return instructions.some(
    (value) =>
      typeof value === 'string' &&
      (guardedCommand.test(value) ||
        (args.confirm === undefined &&
          legacyAction.test(value.replace(fileRestriction, '$1')))),
  )
}

/** 只有已登记的日常操作可以自动领取。未知功能默认等待确认。
 * @param calls 清单校验过的全部操作。
 * @param message 用户原话。
 */
export function automaticCalls(calls: readonly FeatureCall[], message: string) {
  const tasks = calls.filter(({ id }) => id === 'project.task')
  const creatingTool = isToolCreationTask(calls)
  const allowedPreparation = (call: FeatureCall) =>
    (call.id === 'agent.create' &&
      tasks.some(({ args }) => args.agent === call.args.name)) ||
    (call.id === 'skill.create' &&
      tasks.some(({ args }) => args.skill === call.args.name))

  return (
    calls.length > 0 &&
    calls.every(
      (call) =>
        (routine.has(call.id) || allowedPreparation(call)) &&
        call.args.confirm !== true &&
        (call.args.toolDraft !== true || creatingTool) &&
        !needsTaskConfirmation(call, message),
    )
  )
}

/** 只在明确的额度中断时切换，排除通用的故障排查建议。
 * @param error 模型返回的错误。
 */
export function quotaExhausted(error: string) {
  return new RegExp(
    '\\b429\\b|insufficient[_ -]?quota|quota.{0,20}(?:exceeded|exhausted|reached)|(?:exceeded|exhausted).{0,20}quota|(?:rate|usage)[_ -]?limit|resource[_ -]?exhausted|(?:额度|配额|限额|余额|用量).{0,8}(?:超|不足|用尽|用完|耗尽|已满|上限|受限)|(?:超过|达到).{0,6}(?:额度|配额|限额)|限流',
    'i',
  ).test(error)
}

/** 优先使用另一个账号的同名模型。已有本地任务仅在本地接力。
 * @param current 当前执行模型。
 * @param available 电脑端核实过的免额外计费候选。
 * @param attempted 当前任务尝试过的模型。
 */
export function alternativeModel<T extends { provider: string; model: string }>(
  current: { provider: string; model?: string },
  available: T[],
  attempted: Set<string>,
) {
  const local = current.provider.startsWith('api-')
  const choices = available.filter(
    (entry) =>
      (!local || entry.provider.startsWith('api-')) &&
      !attempted.has(entry.provider + ':' + entry.model) &&
      (entry.model !== current.model || entry.provider !== current.provider),
  )

  return (
    choices.find((entry) => entry.model === current.model) ??
    choices.find((entry) => entry.provider !== current.provider) ??
    choices[0]
  )
}

/** 在会话窗口接近用尽时压缩一次。
 * @param context 原接入上报的实际占用。
 */
export function needsCompaction(
  context?: { usedTokens: number; contextWindow: number | null } | null,
) {
  return (
    !!context?.contextWindow &&
    context.contextWindow > 0 &&
    context.usedTokens >= context.contextWindow * 0.85
  )
}

/** 从完成报告提取可复用的排障经验，拒绝疑似隐私、凭据和整段日志。
 * @param evidence 已完成步骤的报告正文。
 */
export function resolutionNote(evidence: string) {
  const match = new RegExp(
    '(?:^|\\n)【排障经验】\\s*现象[：:]([^\\n]+)\\n原因[：:]([^\\n]+)\\n解决[：:]([^\\n]+)\\n验证[：:]([^\\n]+)',
  ).exec(evidence)

  if (
    !match ||
    match[0].length > 2000 ||
    new RegExp(
      '(?:password|token\\s*[:=]|secret|api[_-]?key|bearer\\s|sk-[\\w-]{8}|私钥|密码|密钥|授权码|[\\w.-]+@[\\w.-]+\\.|\\b1[3-9]\\d{9}\\b|https?:\\/\\/|[A-Z]:[\\\\/]|\\/(?:home|Users|root|var|etc|tmp|mnt)\\/|\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b|(?:token|cookie|authorization|凭据)\\s*[:：=])',
      'i',
    ).test(match[0])
  ) {
    return
  }
  const [issue, cause, solution, proof] = match
    .slice(1)
    .map((value) => value.trim())

  if (
    !issue ||
    !cause ||
    !solution ||
    !proof ||
    new RegExp(
      '未验证|未通过|未测试|待验证|未解决|验证失败|无法验证|未执行|待测试|未经验证|未完成|未实测|未复测|没有验证|尚未|not (?:tested|verified)|failed',
      'i',
    ).test(proof)
  ) {
    return
  }

  return {
    id: 'note.add',
    args: {
      title: issue.slice(0, 160),
      section: '排障经验',
      markdown: [
        '现象：' + issue,
        '原因：' + cause,
        '解决：' + solution,
        '验证：' + proof,
      ].join('\n\n'),
    },
  }
}

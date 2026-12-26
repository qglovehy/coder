import {
  assistantConfirmationLifetimeMs,
  type AssistantOperation,
  type AssistantTurn,
} from '@coder/protocol/assistant'
import {
  parseWorkspaceCall,
  automaticCalls,
  isDirectWorkspaceTask,
  assistantWorkProject,
  isAssistantWorkProject,
  supportsNewProjectTask,
  supportsProjectWorkspace,
  supportsAutomaticWorkspace,
  workspaceFeaturesFor,
  workspaceFeatures,
  workspaceGuides,
  workspaceQueriesVersion,
  supportsWorkspacePermissions,
  projectRegistration,
  projectRename,
  workspaceDirectoriesVersion,
  workspaceProjectRenameVersion,
  supportsWorkspaceKnowledgeCapture,
  teamWorkspaceVersion,
  workspaceVersion,
} from '../../../../packages/feature-catalog/src/workspace'

import { isRecord } from '../../../../packages/feature-catalog/src/schema'
import type { FeatureDefinition } from '../../../../packages/feature-catalog/src/index'

import {
  fullStackPromptId,
  promptNameKey,
  type PromptCategories,
} from '@coder/protocol/promptLibrary'

import { changedGroup } from '../../../../packages/feature-catalog/src/settings'
export { workspaceGuides }

const supportsModels = (version?: number) =>
  version === workspaceVersion || supportsAutomaticWorkspace(version)

/** 把明确的本机内存读数请求交给小R工作目录的新会话。
 * @param turn 本轮用户消息。
 * @param library 当前可用智能体。
 */
export function memoryUsageTask(
  turn: AssistantTurn,
  library?: PromptCategories,
) {
  if (
    !supportsProjectWorkspace(turn.workspace?.version) ||
    turn.attachments?.length ||
    turn.guidance?.length ||
    !new RegExp(
      '^(?:请|帮我)?(?:看一下|看下|看看|查看|查询|查一下|查下)?(?:当前)?(?:本机|这台电脑|电脑|系统)?(?:当前)?内存(?:的)?(?:占用(?:情况|率)?|使用(?:情况|率)?)[。！？?!]*$',
    ).test(turn.text.replace(new RegExp('\\s+', 'g'), ''))
  ) {
    return
  }

  const agent = library?.categories.find(({ id }) => id === library.activeId)

  if (agent) {
    return {
      feature: {
        id: 'project.task',
        args: {
          project: assistantWorkProject.id,
          agent: agent.name,
          goal: '查看本机当前内存占用',
          task: '通过操作系统只读查询本机物理内存的总量、已用量、可用量和使用率。',
          acceptance: '返回实际读数和查询方式，未改动任何系统设置。',
          showTaskCard: false,
        },
      },
    }
  }
}
/** 判断客户端是否支持智能体分工卡。
 * @param version 客户端声明的功能清单版本。
 */
function supportsTeam(version?: number) {
  return version === teamWorkspaceVersion || supportsModels(version)
}

/** 让指挥官复核一次无法完成或分工不完整的计划。
 * @param plan 首次模型回复。
 * @param library 本次可用的智能体。
 * @param message 本轮用户原话。
 */
export function delegationProblem(
  plan: Record<string, unknown>,
  library?: PromptCategories,
  message?: string,
) {
  if (plan.unsupportedFeature === '') {
    return {
      reason:
        '请再判断能否用 project.task 在指定项目或可用的小R工作目录完成。若确实不支持仍返回 unsupportedFeature，不要扩大授权。',
    }
  }

  const available = new Set(
    library?.categories.map((row) => promptNameKey(row.name)),
  )
  const calls = Array.isArray(plan.features) ? plan.features : [plan.feature]

  for (const call of calls) {
    if (!isRecord(call) || !isRecord(call.args)) {
      continue
    }
    const args = call.args

    if (
      call.id === 'agent.update' &&
      message &&
      typeof args.append === 'string' &&
      !message.includes(args.append.trim().replace(new RegExp('[。.!！]$'), ''))
    ) {
      return {
        extractAppend: true,
        reason:
          '追加的要求与用户原话不同，请复核。用 agent.update 的 append 逐字提取本轮需要补充的那句话，保留所有限制，禁止增加无关规则。',
      }
    }

    if (call.id === 'agent.create' && typeof args.name === 'string') {
      available.add(promptNameKey(args.name.trim()))
    }

    if (call.id !== 'project.task') {
      continue
    }

    if (
      args.project &&
      (!args.goal ||
        !args.acceptance ||
        typeof args.agent !== 'string' ||
        !available.has(promptNameKey(args.agent.trim())) ||
        !args.task)
    ) {
      return {
        reason:
          '请按原话补齐目标、验收和具体分工，复用 agents 或使用 agent.create。',
      }
    }
  }
}

/** 单步任务缺少选人依据时只复核岗位，保持已经校验的任务和权限不变。
 * @param original 已校验的原计划。
 * @param turn 本轮用户请求。
 * @param agents 制定计划时的智能体库。
 * @param correctedReading 是否由应用纠正为本机读数查询。
 * @param signal 用户取消信号。
 * @param inspect 由规划模型根据交付要求选择岗位。
 */
export async function reviewAssignment(
  original: Partial<AssistantTurn>,
  turn: AssistantTurn,
  agents: { revision: number; library: PromptCategories },
  correctedReading: boolean,
  signal: AbortSignal,
  inspect: (assignment: Record<string, unknown>) => Promise<unknown>,
) {
  const sequence = original.feature?.sequence
  const call = sequence?.[0]

  if (
    sequence?.length !== 1 ||
    call?.id !== 'project.task' ||
    call.args.agentReason
  ) {
    return original
  }
  const { goal, task, acceptance } = call.args
  const current = agents.library.categories.find(
    (row) =>
      promptNameKey(row.name) === promptNameKey(String(call.args.agent).trim()),
  )

  if (!correctedReading && current?.id !== fullStackPromptId) {
    return original
  }

  try {
    const choice = await inspect({ goal, task, acceptance })

    signal.throwIfAborted()

    if (
      !isRecord(choice) ||
      Object.keys(choice).some(
        (key) => !['agent', 'agentReason', 'create'].includes(key),
      )
    ) {
      throw new Error('智能体选择格式无效')
    }
    const { agent, agentReason, create } = choice

    if (
      typeof agent !== 'string' ||
      !agent.trim() ||
      typeof agentReason !== 'string' ||
      (create !== undefined &&
        (!isRecord(create) ||
          create.name !== agent ||
          typeof create.description !== 'string' ||
          !create.description.trim()))
    ) {
      throw new Error('智能体选择无效')
    }
    const features = [
      ...(create ? [{ id: 'agent.create', args: create }] : []),
      { id: call.id, args: { ...call.args, agent, agentReason } },
    ]

    return proposeFeature({ features }, turn, agents)
  } catch {
    signal.throwIfAborted()

    console.warn('小R选人复核未通过，保留已校验的原分工。')

    return original
  }
}

/** 未支持的操作只展示本地维护的指引，不展示模型生成的步骤。
 * @param id 模型按意图选择的指引标识。
 */
export function unsupportedReply(id: unknown) {
  const guide = workspaceGuides.find((item) => item.id === id)

  return guide
    ? '我目前还不能直接帮你' + guide.title + '。你可以这样操作：' + guide.steps
    : '小R目前还没有对应的功能，暂时无法直接完成这项操作。'
}

/** 只有主动声明兼容版本的客户端才接收操作提议。
 * @param turn 本轮消息。
 */
export function featuresFor(
  turn: AssistantTurn,
): readonly FeatureDefinition[] | undefined {
  return workspaceFeaturesFor(turn.workspace?.version)
}

/** 位置以用户原话为准，不能把模型推测的子目录当作用户指定的路径。
 * @param text 本轮用户原话。
 * @param proposed 模型提议的位置。
 */
function projectLocation(text: string, proposed: unknown) {
  const path = typeof proposed === 'string' ? proposed.trim() : ''
  const drives = new Set(
    Array.from(
      text.matchAll(
        new RegExp('(?<![a-z0-9])([a-z])\\s*(?:盘|[:：](?![a-z0-9]))', 'gi'),
      ),
      (match) => match[1].toUpperCase() + ':',
    ),
  )

  if (drives.size > 1) {
    return {
      question:
        '项目放在哪个盘？' +
        [...drives].map((d) => d[0] + ' 盘').join('、') +
        '，选一个就好。',
    }
  }

  if (
    new RegExp('^(?:[a-z]:[\\\\/]|\\/|\\\\\\\\)', 'i').test(path) &&
    path.length > 1 &&
    text.includes(path) &&
    !new RegExp('^[a-z]:[\\\\/]$', 'i').test(path)
  ) {
    return { path }
  }

  if (
    new RegExp(
      '(?:[a-z]:[\\\\/]|\\\\\\\\|(?:^|[\\s在到「“"])\\/)[^\\s，。！？]',
      'i',
    ).test(text) ||
    new RegExp('(?:桌面|下载目录|指定文件夹)').test(text)
  ) {
    return { question: '你想用刚才提到的文件夹，还是在用户目录下新建一个？' }
  }
  const [drive] = drives

  if (drive && new RegExp('(?:不要|别放|排除|除了)').test(text)) {
    return { question: '那放在用户目录下可以吗？' }
  }

  return { path: drive }
}

/** 根据操作补齐可选细节，缺少关键内容时只问一个问题。
 * @param raw 模型提出的操作。
 * @param text 本轮用户原话。
 */
function prepareFeature(raw: unknown, text: string) {
  if (!isRecord(raw) || !isRecord(raw.args)) {
    return parseWorkspaceCall(raw)
  }
  const args = { ...raw.args }
  const missing = (key: string) =>
    args[key] == null || (typeof args[key] === 'string' && !args[key].trim())
  switch (raw.id) {
    case 'mcp.manage':
      if (missing('operation')) {
        return '你想对 MCP 连接做什么？'
      }

      if (args.operation !== 'import' && missing('name')) {
        return '要管理哪个 MCP？请提供服务名称。'
      }

      if (
        ['add', 'edit', 'import'].includes(String(args.operation)) &&
        missing('configuration')
      ) {
        return '请提供 MCP 的连接地址或配置。认证信息可以在 MCP 连接界面填写。'
      }
      break
    case 'schedule.create':
      if (missing('text')) {
        return '定时任务要让小 R 做什么？'
      }

      if (missing('at')) {
        return '你希望什么时候开始执行？'
      }

      if (missing('repeat')) {
        args.repeat = 'once'
      }

      if (missing('name')) {
        args.name = String(args.text).slice(0, 40)
      }
      break
    case 'project.remove':
      if (missing('project')) {
        return '要移除哪个项目？发个项目名或关键词就行。'
      }
      break
    case 'project.rename':
      if (missing('project')) {
        return '要给哪个项目改名？发个项目名或关键词就行。'
      }
      break
    case 'project.register':
      if (
        typeof args.location !== 'string' ||
        !args.location.trim() ||
        !text.toLowerCase().includes(args.location.trim().toLowerCase())
      ) {
        return '要加哪个文件夹？发个盘符和目录关键词就行。'
      }
      break
    case 'project.add': {
      const location = projectLocation(text, args.path)

      if (location.question) {
        return location.question
      }

      if (location.path) {
        args.path = location.path
      } else {
        delete args.path
      }

      if (missing('name')) {
        args.name = '新项目'
      }
      break
    }
    case 'agent.update':
      if (missing('agent')) {
        return '想修改哪个智能体？'
      }

      if (
        missing('newName') &&
        missing('append') &&
        missing('instructions') &&
        typeof args.description !== 'string'
      ) {
        return '你想让这个智能体做哪些调整？'
      }

      if (!missing('append') && !missing('instructions')) {
        return '是补充原来的要求，还是换掉整段提示词？'
      }
      break
    case 'skill.read':
    case 'skill.delete':
      if (missing('skill')) {
        return '是哪个技能？说个名称或用途就好。'
      }
      break
    case 'skill.update':
      if (missing('skill')) {
        return '想修改哪个技能？说个名称或用途就好。'
      }

      if (
        missing('newName') &&
        missing('append') &&
        missing('body') &&
        missing('description')
      ) {
        return '想怎样调整这个技能？'
      }

      if (!missing('append') && !missing('body')) {
        return '是追加步骤，还是替换原有步骤？'
      }
      break
    case 'project.task':
      if (missing('project')) {
        return '在哪个项目里做？说个项目名就好。'
      }

      if (
        missing('agent') ||
        missing('task') ||
        missing('goal') ||
        missing('acceptance')
      ) {
        return '我还没整理好任务分工，暂未派发。请重试。'
      }
      break
    case 'thread.new':
    case 'thread.open':
    case 'thread.archive':
      if (missing('project')) {
        return '是哪个项目？说个关键词就行。'
      }

      if (raw.id !== 'thread.new' && missing('thread')) {
        return (
          '想' +
          (raw.id === 'thread.open' ? '打开' : '归档') +
          '哪段会话？说个标题关键词就行。'
        )
      }
      break
    case 'note.add':
      if (missing('markdown')) {
        return '想记下什么内容？直接说就行，我来整理标题和分类。'
      }

      if (typeof args.markdown === 'string') {
        if (missing('title')) {
          args.title = Array.from(args.markdown.trim().split('\n')[0])
            .slice(0, 30)
            .join('')
        }

        if (missing('section')) {
          args.section = '随手记'
        }
      }
      break
  }

  return parseWorkspaceCall({ ...raw, args })
}

/** 代理只保存提议，发起端依清单判断能否自动领取。
 * @param plan 模型返回的计划。
 * @param turn 用户发起的请求。
 * @param agents 当前智能体库快照。
 * @param assistantName 当前小R的显示名称。
 */
export function proposeFeature(
  plan: Record<string, unknown>,
  turn: AssistantTurn,
  agents?: { revision: number; library: PromptCategories },
  assistantName?: string,
): Partial<AssistantTurn> {
  if (!featuresFor(turn) || Object.keys(plan).length !== 1) {
    throw new Error('请使用支持此功能的客户端，每次只执行一个操作')
  }

  const modern = supportsAutomaticWorkspace(turn.workspace?.version)
  const requested = Array.isArray(plan.features)
    ? plan.features
    : [plan.feature]

  for (const call of requested) {
    if (!isRecord(call) || !isRecord(call.args)) {
      continue
    }
    const definition = featuresFor(turn)?.find((item) => item.id === call.id)

    if (
      definition &&
      Object.keys(call.args).some(
        (key) => !Object.hasOwn(definition.parameters, key),
      )
    ) {
      throw new Error('当前版本不支持该参数')
    }
  }

  if (modern && isRecord(plan.feature) && plan.feature.id === 'thread.send') {
    if (!agents) {
      return { reply: unsupportedReply('') }
    }
    const call = parseWorkspaceCall(plan.feature)
    const project = call.args.project || turn.workspace?.projectId
    const thread = call.args.thread || turn.workspace?.threadId

    if (
      call.args.project &&
      !call.args.thread &&
      call.args.project !== '当前' &&
      call.args.project !== turn.workspace?.projectId
    ) {
      return { reply: '请指定要发送到的会话。' }
    }

    if (!thread || !project) {
      return { reply: '要发到哪个项目的哪段会话？' }
    }
    const resolved = parseWorkspaceCall({
      id: call.id,
      args: { ...call.args, project, thread },
    })

    return {
      feature: {
        call: resolved,
        sequence: [resolved],
        agentRevision: agents.revision,
        status: 'pending',
      },
      reply: '已整理要发送的消息。',
    }
  }

  if (isRecord(plan.feature) && plan.feature.id === 'agent.update') {
    if (!agents || !supportsTeam(turn.workspace?.version)) {
      return { reply: unsupportedReply('') }
    }
    const call = prepareFeature(plan.feature, turn.text)

    if (typeof call === 'string') {
      return { reply: call }
    }
    const name = promptNameKey(String(call.args.agent).trim())
    const target = agents.library.categories.find(
      (row) => promptNameKey(row.name) === name,
    )

    if (!target) {
      return { reply: '没找到这个智能体。你想改的是哪一个？' }
    }

    if (target.id === 'ai-full-stack' && call.args.newName) {
      return { reply: '内置 AI全栈 可以修改提示词，不能改名。' }
    }

    return {
      feature: {
        call,
        sequence: [call],
        agentRevision: agents.revision,
        status: 'pending',
      },
      reply: '请核对要修改的智能体和内容。',
    }
  }
  const sequence = plan.features

  if (
    sequence !== undefined ||
    (isRecord(plan.feature) &&
      ['agent.create', 'project.task'].includes(String(plan.feature.id)))
  ) {
    if (!agents || !supportsTeam(turn.workspace?.version)) {
      return { reply: unsupportedReply('') }
    }
    const proposed = sequence ?? [plan.feature]

    if (!Array.isArray(proposed) || !proposed.length || proposed.length > 12) {
      throw new Error('分工数量无效')
    }
    const calls = []
    let newProject: string | undefined
    const existing = new Set(
      agents.library.categories.map((row) => promptNameKey(row.name)),
    )
    const created = new Set<string>()
    const skills = new Set<string>()
    const used = new Set<string>()
    const usedSkills = new Set<string>()
    let project = ''

    for (const entry of proposed) {
      let raw = entry

      if (
        !isRecord(raw) ||
        ![
          'agent.create',
          'project.task',
          ...(modern ? ['skill.create'] : []),
          ...(supportsNewProjectTask(turn.workspace?.version)
            ? ['project.add']
            : []),
        ].includes(String(raw.id))
      ) {
        throw new Error('不允许混入其他操作')
      }

      if (
        raw.id === 'project.task' &&
        isRecord(raw.args) &&
        isAssistantWorkProject(raw.args.project, assistantName)
      ) {
        raw = {
          ...raw,
          args: { ...raw.args, project: assistantWorkProject.id },
        }
      }
      const useCurrent =
        modern &&
        raw.id === 'project.task' &&
        isRecord(raw.args) &&
        raw.args.thread === '当前' &&
        !raw.args.project &&
        turn.workspace?.projectId
      const useNewAssistantWorkThread =
        proposed.filter((step) => step?.id === 'project.task').length === 1 &&
        raw.id === 'project.task' &&
        isRecord(raw.args) &&
        raw.args.project === assistantWorkProject.id &&
        raw.args.showTaskCard === false &&
        raw.args.thread === '当前' &&
        !new RegExp(
          '(?:当前|这个|本次|原来|刚才的)(?:项目的?)?(?:会话|聊天)|(?:继续|打开|进入|回复)(?:项目的?)?(?:会话|聊天)',
        ).test(turn.text)
      const proposal =
        useCurrent && isRecord(raw.args)
          ? { ...raw, args: { ...raw.args, project: '当前' } }
          : useNewAssistantWorkThread && isRecord(raw.args)
            ? (() => {
                const args = { ...raw.args }

                delete args.thread

                return { ...raw, args }
              })()
            : raw
      const parsed = prepareFeature(proposal, turn.text)

      if (typeof parsed === 'string') {
        return { reply: parsed }
      }

      if (
        parsed.id === 'project.task' &&
        parsed.args.project === assistantWorkProject.id &&
        !supportsProjectWorkspace(turn.workspace?.version)
      ) {
        throw new Error('当前版本不支持小R工作目录派发')
      }

      if (parsed.id === 'project.add') {
        if (entry !== proposed[0] || newProject !== undefined) {
          throw new Error('新建项目必须是第一步，且一次只能新建一个项目')
        }

        newProject = String(parsed.args.name)
      } else if (parsed.id === 'agent.create') {
        const key = promptNameKey(String(parsed.args.name).trim())

        if (project || created.has(key)) {
          throw new Error('创建顺序或名称重复')
        }

        if (existing.has(key)) {
          if (proposed.length === 1) {
            return { reply: '智能体库已有同名智能体，已保留原有提示词。' }
          }
          continue
        }

        created.add(key)
      } else if (parsed.id === 'skill.create') {
        const name = String(parsed.args.name)

        if (project || skills.has(name)) {
          throw new Error('技能必须在派发之前创建，且只能创建一次')
        }

        skills.add(name)
      } else {
        if (
          newProject !== undefined &&
          (parsed.args.project !== newProject || parsed.args.thread)
        ) {
          throw new Error('后续任务必须在新建项目的新会话中执行')
        }

        if (project && project !== parsed.args.project) {
          throw new Error('一次分工只能操作一个项目')
        }

        project = String(parsed.args.project)
        const key = promptNameKey(String(parsed.args.agent).trim())

        if (!existing.has(key) && !created.has(key)) {
          throw new Error('分工缺少对应智能体，请重试')
        }

        used.add(key)

        if (typeof parsed.args.skill === 'string') {
          usedSkills.add(parsed.args.skill)
        }
      }

      calls.push(parsed)
    }

    if (newProject !== undefined && !project) {
      throw new Error('新建项目后缺少任务。只建项目时请单独使用 project.add')
    }

    if (!calls.length) {
      return { reply: '智能体库已有同名智能体，未重复创建。' }
    }

    if (
      created.size > 6 ||
      calls.filter(({ id }) => id === 'project.task').length > 6 ||
      (project && [...created].some((name) => !used.has(name))) ||
      (calls.length !== 1 && [...skills].some((name) => !usedSkills.has(name)))
    ) {
      throw new Error('分工过多或存在无关的创建操作')
    }
    const call = calls.find((c) => c.id === 'project.task') ?? calls[0]

    if (modern && project) {
      const options = [
        'thread',
        'model',
        'compact',
        'knowledge',
        'showTaskCard',
      ]

      for (const step of calls.filter((step) => step.id === 'project.task')) {
        if (
          options.some(
            (key) =>
              step.args[key] !== undefined && step.args[key] !== call.args[key],
          )
        ) {
          throw new Error('同一任务要使用同一会话和执行配置')
        }
      }
    }

    return {
      feature: {
        call,
        sequence: calls,
        agentRevision: agents.revision,
        status: 'pending',
      },
      reply:
        modern &&
        automaticCalls(calls, turn.text) &&
        (!turn.workspace?.review || isDirectWorkspaceTask(calls, turn.text))
          ? '已整理任务。'
          : '请核对以下操作，确认后才会执行。',
    }
  }
  const feature = plan.feature

  if (
    isRecord(feature) &&
    typeof feature.id === 'string' &&
    !featuresFor(turn)?.some((item) => item.id === feature.id)
  ) {
    return { reply: unsupportedReply(feature.id) }
  }
  const call = prepareFeature(plan.feature, turn.text)

  if (typeof call === 'string') {
    return { reply: call }
  }

  if (call.id === 'settings.update') {
    changedGroup(call.args)
  }

  if (
    call.id === 'thread.status' &&
    (call.args.project || call.args.thread) &&
    turn.workspace?.version !== workspaceQueriesVersion &&
    !supportsWorkspacePermissions(turn.workspace?.version)
  ) {
    return { reply: '这个版本只能查询当前打开的会话，请先打开要查看的会话。' }
  }

  return {
    feature: { call, status: 'pending' },
    reply:
      modern && !turn.workspace?.review && automaticCalls([call], turn.text)
        ? '已找到对应操作。'
        : '请核对以下操作，确认后才会执行。',
  }
}

/** 按助手快照版本领取操作，避免多次执行或自动重试。
 * @param turns 当前对话快照副本。
 * @param request 客户端领取、取消或回报结果。
 */
export function updateFeature(
  turns: AssistantTurn[],
  request: Extract<AssistantOperation, { kind: 'feature' }>,
) {
  const turn = turns.find((t) => t.id === request.target)
  const feature = turn?.feature

  if (
    !turn?.workspace ||
    !feature ||
    turn.workspace.context !== request.context
  ) {
    throw new Error('操作已失效')
  }
  const status = request.status
  const modern = supportsAutomaticWorkspace(turn.workspace.version)
  const capture = request.knowledgeCapture

  if (capture !== undefined) {
    if (
      !capture ||
      feature.call.id !== 'knowledge.capture' ||
      feature.sequence ||
      feature.status !== 'pending' ||
      status !== 'running' ||
      request.automatic ||
      request.resumeTask ||
      typeof capture.markdown !== 'string' ||
      !Array.isArray(capture.attachmentIds)
    ) {
      throw new Error('只能在确认录入时修改正文')
    }
  }

  if (
    request.permissionMode !== undefined &&
    (!supportsWorkspacePermissions(turn.workspace.version) ||
      feature.call.id !== 'project.task' ||
      feature.status !== 'pending' ||
      status !== 'running' ||
      request.automatic ||
      request.resumeTask ||
      (request.permissionMode !== 'full' && request.permissionMode !== 'ask'))
  ) {
    throw new Error('任务访问权限无效，请重新确认')
  }

  if (
    request.automatic &&
    (request.taskEdits !== undefined ||
      !modern ||
      (turn.workspace.review &&
        !isDirectWorkspaceTask(
          feature.sequence ?? [feature.call],
          turn.text,
        )) ||
      feature.status !== 'pending' ||
      status !== 'running' ||
      !automaticCalls(feature.sequence ?? [feature.call], turn.text))
  ) {
    throw new Error('需要用户确认')
  }

  const renaming = feature.call.id === projectRename.id

  if (renaming || feature.call.id === projectRegistration.id) {
    if (
      (!supportsWorkspaceKnowledgeCapture(turn.workspace.version) &&
        turn.workspace.version !== workspaceProjectRenameVersion &&
        (renaming || turn.workspace.version !== workspaceDirectoriesVersion)) ||
      request.resumeTask
    ) {
      throw new Error('操作已失效')
    }

    if (
      feature.status !== 'pending' ||
      (status !== 'running' && status !== 'cancelled')
    ) {
      throw new Error('该操作已处理，请刷新')
    }

    if (
      status === 'running' &&
      ((renaming
        ? request.directoryIndex !== undefined ||
          !feature.projectsToRename?.some(({ id }) => id === request.projectId)
        : !Number.isSafeInteger(request.directoryIndex) ||
          !feature.directories?.[request.directoryIndex!]) ||
        !turn.completedAt ||
        Date.now() - turn.completedAt > assistantConfirmationLifetimeMs)
    ) {
      throw new Error('目录选项无效或已过期，请重新搜索')
    }

    if (
      (request.projectName !== undefined ||
        (renaming && status === 'running')) &&
      (status !== 'running' ||
        typeof request.projectName !== 'string' ||
        !request.projectName.trim() ||
        request.projectName.trim().length > 100 ||
        new RegExp('[\\p{Cc}\\p{Zl}\\p{Zp}]', 'u').test(request.projectName))
    ) {
      throw new Error('请输入 1 到 100 个字符的有效项目名称')
    }

    delete turn.presentation

    feature.status = status

    turn.reply =
      status === 'cancelled'
        ? '已取消操作。'
        : renaming
          ? '正在保存项目名称。'
          : '正在加入项目列表。'

    return
  }

  if (
    request.directoryIndex !== undefined ||
    request.projectName !== undefined
  ) {
    throw new Error('此操作无需选择文件夹')
  }

  delete turn.presentation

  if (request.resumeTask) {
    if (
      !supportsModels(turn.workspace.version) ||
      !['project.task', 'thread.send'].includes(feature.call.id) ||
      feature.status !== 'failed' ||
      status !== 'running' ||
      !feature.task?.projectId ||
      !feature.task.threadId ||
      !feature.task.checkpoint ||
      !request.modelProvider ||
      !request.model ||
      request.taskEdits !== undefined
    ) {
      throw new Error('无法继续这项任务，请先核对项目会话')
    }

    if (
      feature.task.block === 'quota' &&
      feature.task.execution?.provider === request.modelProvider &&
      feature.task.execution.model === request.model
    ) {
      throw new Error('当前模型额度不足，请选择其他模型')
    }

    feature.status = 'running'

    turn.reply = '正在继续项目任务。'

    return
  }

  if (feature.status === 'pending' && status === 'cancelled') {
    delete feature.information

    turn.reply = '已取消操作。'
  } else if (feature.status === 'pending' && status === 'running') {
    if (
      !featuresFor(turn) ||
      !turn.completedAt ||
      Date.now() - turn.completedAt > assistantConfirmationLifetimeMs
    ) {
      throw new Error('操作已过期，请重新发送')
    }

    if (capture) {
      feature.call = parseWorkspaceCall({
        ...feature.call,
        args: { ...feature.call.args, markdown: capture.markdown },
      })
    } else {
      parseWorkspaceCall(feature.call)
    }

    if (
      feature.call.id === 'agent.create' ||
      feature.call.id === 'agent.update'
    ) {
      if (!supportsTeam(turn.workspace.version)) {
        throw new Error('请更新客户端')
      }

      turn.reply = '正在保存智能体。'

      feature.status = status

      return
    }

    if (
      feature.call.id === 'project.task' ||
      feature.call.id === 'thread.send'
    ) {
      const newProject =
        feature.call.id === 'project.task' &&
        supportsNewProjectTask(turn.workspace.version) &&
        feature.sequence?.[0]?.id === 'project.add'

      if (
        !supportsTeam(turn.workspace.version) ||
        (newProject
          ? request.projectId !== undefined
          : !request.projectId || typeof request.projectId !== 'string')
      ) {
        throw new Error('项目不可用，请重新选择')
      }

      const existing = modern && Boolean(feature.call.args.thread)

      if (
        existing !== Boolean(request.threadId) ||
        (existing && typeof request.threadId !== 'string') ||
        (request.agentId !== undefined && typeof request.agentId !== 'string')
      ) {
        throw new Error('请重新选择会话和智能体')
      }

      feature.task = {
        projectId: request.projectId,
        ...(request.permissionMode && {
          permissionMode: request.permissionMode,
        }),
        ...(existing && {
          threadId: request.threadId,
          agentId: request.agentId,
        }),
        ...(request.modelProvider && {
          execution: {
            provider: request.modelProvider,
            model: request.model,
            effort: request.effort,
          },
        }),
      }

      turn.reply = newProject ? '正在新建项目。' : '正在准备项目会话。'

      feature.status = status

      return
    }

    if (feature.call.id === 'model.switch') {
      if (
        !supportsModels(turn.workspace.version) ||
        typeof request.projectId !== 'string' ||
        typeof request.threadId !== 'string' ||
        !request.modelProvider ||
        !Number.isSafeInteger(request.executionRevision)
      ) {
        throw new Error('请先打开要设置模型的会话')
      }

      turn.reply = '正在保存会话模型。'

      feature.status = status

      feature.execution = {
        provider: request.modelProvider,
        model: request.model,
        effort: request.effort,
      }

      return
    }

    turn.reply = '等待发起设备返回结果。如连接中断，请先核对实际状态。'
  } else if (
    !feature.sequence &&
    feature.call.id !== 'model.switch' &&
    feature.status === 'running' &&
    (status === 'completed' || status === 'failed' || status === 'cancelled')
  ) {
    const title = workspaceFeatures.find(
      (item) => item.id === feature.call.id,
    )?.title

    turn.reply =
      title +
      (status === 'completed'
        ? ' · 已完成'
        : status === 'cancelled'
          ? ' · 已取消'
          : ' · 未确认完成')

    if (typeof request.detail === 'string') {
      const limit =
        feature.call.id === 'skill.list' ||
        feature.call.id === 'skill.read' ||
        feature.call.id === 'project.list' ||
        feature.call.id === 'thread.status' ||
        feature.call.id === 'thread.usage'
          ? 16000
          : 600

      feature.detail =
        request.detail.length > limit
          ? request.detail.slice(0, limit) +
            (feature.call.id === 'project.list'
              ? '…（完整列表可在项目菜单查看）'
              : '…（内容较长，请在设置中查看完整内容）')
          : request.detail
    }
  } else {
    throw new Error('该操作已处理，请刷新')
  }

  feature.status = status
}

/** 只允许修改已展示分工的四个字段。项目、步骤顺序和智能体创建内容来自已保存的提议。
 * @param turn 已领取的任务。
 * @param edits 用户确认的修改。
 * @param library 当前智能体库。
 */
export function editProjectTask(
  turn: AssistantTurn,
  edits: unknown,
  library: PromptCategories,
) {
  const feature = turn.feature

  if (!feature?.sequence || !Array.isArray(edits) || edits.length > 6) {
    throw new Error('分工修改无效，请重新确认')
  }
  const steps = feature.sequence.slice()
  const agents = new Set(
    library.categories.map(({ name }) => promptNameKey(name)),
  )

  for (const step of steps) {
    if (step.id === 'agent.create') {
      agents.add(promptNameKey(String(step.args.name)))
    }
  }
  const edited = new Set<number>()

  for (const edit of edits) {
    if (
      !isRecord(edit) ||
      Object.keys(edit).length !== 5 ||
      typeof edit.index !== 'number' ||
      !Number.isSafeInteger(edit.index) ||
      edited.has(edit.index)
    ) {
      throw new Error('分工修改无效，请重新确认')
    }
    const { index, goal, agent, task, acceptance } = edit
    const step = steps[index]

    if (
      step?.id !== 'project.task' ||
      typeof agent !== 'string' ||
      !agents.has(promptNameKey(agent.trim()))
    ) {
      throw new Error('所选智能体或分工已不可用，请重新选择')
    }

    const args = { ...step.args }

    // 手动改过分工后，原先的选人理由可能已不适用。
    delete args.agentReason

    steps[index] = parseWorkspaceCall({
      id: step.id,
      args: { ...args, goal, agent, task, acceptance },
    })

    edited.add(index)
  }
  const used = new Set(
    steps
      .filter(({ id }) => id === 'project.task')
      .map(({ args }) => promptNameKey(String(args.agent))),
  )

  feature.sequence = steps.filter(
    ({ id, args }) =>
      id !== 'agent.create' || used.has(promptNameKey(String(args.name))),
  )

  feature.call = feature.sequence.find(({ id }) => id === 'project.task')!
}

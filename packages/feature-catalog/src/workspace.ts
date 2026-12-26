import {
  type FeatureDefinition,
  type FeatureArgs,
  type FeatureCall,
  type FeatureHost,
  createFeatureCatalog,
} from './index'
import { isRecord, validateArgs } from './schema'
import {
  automaticCalls,
  isToolCreationTask,
  automaticWorkspaceVersion,
  supportsNewProjectTask,
  supportsProjectWorkspace,
  threadUsageWorkspaceVersion,
  workspaceQueriesVersion,
  workspaceDirectoriesVersion,
  workspaceProjectRenameVersion,
  workspaceProjectRemoveVersion,
  supportsWorkspaceKnowledgeCapture,
  supportsWorkspacePermissions,
} from './automation'
import { promptCategoryDescriptionLimit } from '@coder/protocol/promptLibrary'
import { assistantWorkspaceLabel } from '@coder/protocol/assistant'
import { settingsFeatures } from './settings'
import { managementFeatures, workspaceManagementVersion } from './management'
export {
  workspaceManagementCapability,
  workspaceManagementVersion,
} from './management'
import {
  isKnowledgeEntryCategory,
  knowledgeEntryCategories,
  knowledgeNoteMaxLength,
  knowledgeSourceCategoriesForCapture,
} from '@coder/protocol/personalKnowledge'
export {
  automaticWorkspaceCapability,
  automaticWorkspaceVersion,
  automaticCalls,
  projectWorkspaceCapability,
  projectWorkspaceVersion,
  newProjectTaskCapability,
  newProjectTaskVersion,
  threadUsageCapability,
  threadUsageWorkspaceVersion,
  workspaceQueriesCapability,
  workspaceQueriesVersion,
  workspacePermissionsCapability,
  workspacePermissionsVersion,
  workspaceDirectoriesVersion,
  workspaceDirectoriesCapability,
  workspaceProjectRenameVersion,
  workspaceProjectRenameCapability,
  workspaceKnowledgeCaptureVersion,
  workspaceKnowledgeCaptureCapability,
  workspaceProjectRemoveVersion,
  workspaceProjectRemoveCapability,
  supportsWorkspaceKnowledgeCapture,
  supportsWorkspacePermissions,
  supportsNewProjectTask,
  supportsAutomaticWorkspace,
  supportsProjectWorkspace,
} from './automation'

export const workspaceVersion = 3
export const teamWorkspaceVersion = 2
export const workspaceModelCapability = 'assistant.session-model'
const toolDraft = {
  type: 'boolean',
  optional: true,
  description:
    '需要开发带独立授权配置、私有服务或其他超出内置工具创建能力的工具时设为 true。项目任务通过小R验收后自动安装并加入工具列表。',
} as const
export const assistantWorkProject = {
  id: 'assistant-workspace',
  name: '小R工作目录',
} as const

/** 将小R工作目录的显示名称转换为项目编号。
 * @param project 模型给出的项目名称或编号。
 * @param assistantName 当前小R的显示名称。
 */
export function isAssistantWorkProject(
  project: unknown,
  assistantName?: string,
) {
  const name = typeof project === 'string' ? project.trim() : ''

  return (
    name === assistantWorkProject.id ||
    name === assistantWorkProject.name ||
    name === assistantWorkspaceLabel() ||
    name === assistantWorkspaceLabel(assistantName)
  )
}

/** 判断单步任务是否符合自动交给小R工作目录的条件。
 * @param calls 本次计划的全部操作。
 * @param message 用户本轮原话。
 */
export function isSimpleWorkspaceTask(
  calls: readonly FeatureCall[],
  message: string,
) {
  const tasks = calls.filter(({ id }) => id === 'project.task')
  const [call] = tasks

  return (
    tasks.length === 1 &&
    calls.every(({ id }) =>
      ['project.task', 'agent.create', 'skill.create'].includes(id),
    ) &&
    call.args.toolDraft !== true &&
    isAssistantWorkProject(call.args.project) &&
    !call.args.thread &&
    call.args.showTaskCard === false &&
    automaticCalls(calls, message)
  )
}

/** 可沿用当前接入、无需再确认派发的任务。
 * @param calls 本轮完整分工。
 * @param message 用户原话。
 */
export function isDirectWorkspaceTask(
  calls: readonly FeatureCall[],
  message: string,
) {
  return (
    isSimpleWorkspaceTask(calls, message) ||
    (isToolCreationTask(calls) && automaticCalls(calls, message))
  )
}

export const runningTurnGuidance = {
  id: 'turn.steer',
  title: '引导执行中的会话',
  purpose: '根据 CLI 回执，将纠偏意见发送给原轮任务',
  scenario: '小R收到明确偏离分工的进展，且原轮仍可接收引导',
  effect: 'change',
  parameters: {
    text: {
      type: 'string',
      description: '需要纠正的具体操作',
      maxLength: 1200,
    },
  },
  example: { text: '请回到原分工，先复现页面问题并核对结果。' },
} as const satisfies FeatureDefinition

/** 校验从回执分析生成的引导内容，目标会话由分工固定。
 * @param args 引导内容，禁止模型指定会话或修改执行选项。
 */
export function parseRunningTurnGuidance(args: unknown) {
  return validateArgs(runningTurnGuidance.parameters, args) as FeatureArgs<
    typeof runningTurnGuidance.parameters
  >
}

const project = {
  type: 'string',
  description:
    '项目名称、关键词、ID或用户明确给出的完整目录路径。路径对应已有文件夹但尚未加入项目列表时，会先将该文件夹加入列表再执行任务',
  maxLength: 256,
} as const
const thread = {
  type: 'string',
  description: '该项目下的会话标题、关键词或ID',
  maxLength: 512,
} as const
const model = {
  type: 'string',
  description: '用户明确指定的模型名称，省略时在确认卡选择或跟随默认',
  maxLength: 256,
  optional: true,
} as const
const skillTarget = {
  skill: {
    type: 'string',
    description: '技能名称或有区分度的关键词',
    maxLength: 256,
  },
  source: {
    type: 'string',
    description: '用户明确指定的来源，CodeR 共享、桌面 Codex 或只读来源',
    enum: ['shared', 'desktop', 'external'],
    optional: true,
  },
} as const
const skillName = {
  type: 'string',
  description: '根据用途起英文小写短横线名称',
  maxLength: 64,
} as const
const description = {
  type: 'string',
  description: '技能用途和使用条件',
  maxLength: 1024,
} as const
const body = {
  type: 'string',
  description: '完整 Markdown 步骤，不含元数据',
  maxLength: 16000,
} as const
const selected = { project, thread }
const example = { project: '示例项目', thread: '接口设计' }
export const projectTaskFields = {
  goal: { type: 'string', description: '目标和限制', maxLength: 3000 },
  agent: {
    type: 'string',
    description: '库中已有或本次创建的智能体名称',
    maxLength: 40,
  },
  task: {
    type: 'string',
    description: '分配给该智能体的具体任务',
    maxLength: 3000,
  },
  acceptance: {
    type: 'string',
    description: '如何判断工作完成',
    maxLength: 2000,
  },
} as const

/** 只提供已核实的手动操作，不参与功能注册或执行。 */
export const workspaceGuides = [
  {
    id: 'thread.restore',
    title: '恢复归档会话',
    steps:
      '连接电脑后，打开「设置」→「归档会话」，搜索会话标题，点击对应会话旁的「恢复」。',
  },
  {
    id: 'thread.rename',
    title: '重命名会话',
    steps:
      '在侧栏找到会话，打开它的操作菜单，选择「重命名会话」，输入新名称并保存。',
  },
  {
    id: 'project.rename',
    title: '重命名项目',
    steps: '在侧栏打开项目的操作菜单，选择「重命名项目」，输入新名称并保存。',
  },
  {
    id: 'model.switch',
    title: '切换聊天模型',
    steps: '点击输入框下方的当前模型名称，在列表中选择要使用的模型。',
  },
] as const

const taskOptions = {
  agentReason: {
    type: 'string',
    optional: true,
    description: '一句话说明交付要求与所选岗位的匹配点，供项目进展展示',
    maxLength: 120,
  },
  thread: {
    ...thread,
    optional: true,
    description: '继续指定会话时填标题或标识，当前会话填“当前”，省略则新建',
  },
  knowledge: {
    type: 'boolean',
    optional: true,
    description: '将目标会话的知识库设为开启或关闭，省略沿用已有范围',
  },
  skill: {
    ...skillName,
    optional: true,
    description: '本步需要的技能名称，复用当前目录或本计划中先创建的技能',
  },
  compact: {
    type: 'boolean',
    optional: true,
    description: '发消息前压缩上下文，省略按占用自动决定',
  },
  showTaskCard: {
    type: 'boolean',
    optional: true,
    description:
      '一个小R工作目录会话能完成且无需创建工具时，与项目无关的单项只读查询、只需搜索并返回匹配内容、单纯读取或按要求修改已有本机文件内容的任务设 false。一次搜索可返回多条结果。涉及项目工作、额外流程、制作工具或需要先确认时设 true。',
  },
  confirm: {
    type: 'boolean',
    optional: true,
    description:
      '每一步都按实际影响填写布尔值。仅查询、核对资料等无需确认的操作填 false。实际删除或覆盖用户数据、付费、外发、发布、部署、改全局设置、用户要求先审阅或影响不确定时填 true。',
  },
} as const
export const sessionFeatures = [
  {
    id: 'project.list',
    title: '查看项目菜单',
    purpose: '读取当前电脑项目菜单中的项目名称和顺序',
    scenario: '用户询问当前有哪些项目时使用',
    effect: 'read',
    parameters: {},
    example: {},
  },
  {
    id: 'thread.status',
    title: '查看会话状态',
    purpose: '查看会话的运行状态、模型、知识库、额度与上下文',
    scenario: '检查是否需要压缩或换模型',
    effect: 'read',
    parameters: {
      project: { ...project, optional: true },
      thread: { ...thread, optional: true },
    },
    example: {},
  },
  {
    id: 'thread.context',
    title: '查询会话上下文',
    purpose: '读取指定会话已用上下文和窗口上限，用于判断是否需要压缩',
    scenario:
      '仅查看上下文用此项，同时要查看模型额度或运行状态用 thread.status。查询小R刚派发的任务时使用 workspaceState.lastTask 的项目和会话标识，查询当前打开的会话时可省略参数。',
    effect: 'read',
    parameters: {
      project: { ...project, optional: true },
      thread: { ...thread, optional: true },
    },
    example,
  },
  {
    id: 'thread.usage',
    title: '查询会话模型额度',
    purpose: '读取指定会话当前模型所用接入的额度与余额',
    scenario:
      '询问模型还剩多少额度、Key 余额、5 小时或一周额度时使用。查询刚派发的任务时可用 workspaceState.lastTask 的项目和会话标识。查询当前打开的项目会话时可省略参数。',
    effect: 'read',
    parameters: {
      project: { ...project, optional: true },
      thread: { ...thread, optional: true },
    },
    example,
  },
  {
    id: 'thread.stop',
    title: '停止指定会话',
    purpose: '停止项目中仍在运行的会话任务，并保留已有会话记录',
    scenario: '用户明确要求停止指定会话时使用',
    effect: 'change',
    parameters: {
      project: { ...project },
      thread: { ...thread },
    },
    example: { project: '示例项目', thread: '正在执行的会话' },
  },
  {
    id: 'thread.knowledge',
    title: '切换会话知识库',
    purpose: '启用或关闭会话输入框的知识库检索',
    scenario: '当前聊天或小R对话，首次启用须核对资料用途',
    effect: 'change',
    parameters: {
      enabled: { type: 'boolean', description: '是否启用检索' },
      target: {
        type: 'string',
        enum: ['chat', 'assistant'],
        description: '默认当前聊天，assistant 表示小R',
        optional: true,
      },
    },
    example: { enabled: true },
  },
  {
    id: 'thread.permission',
    title: '修改会话访问权限',
    purpose: '保存当前会话的访问权限',
    scenario: '用户明确要求修改当前打开的会话权限时使用，等待用户确认后保存',
    effect: 'change',
    parameters: {
      permissionMode: {
        type: 'string',
        enum: ['full', 'ask'],
        description: 'full 表示完全访问，ask 表示操作前询问',
      },
    },
    example: { permissionMode: 'ask' },
  },
  {
    id: 'agent.switch',
    title: '切换会话智能体',
    purpose: '切换当前聊天智能体',
    scenario: '从下一次发送生效，省略恢复默认',
    effect: 'change',
    parameters: {
      agent: {
        type: 'string',
        description: '智能体库中的名称',
        optional: true,
        maxLength: 40,
      },
    },
    example: { agent: 'AI全栈' },
  },
  {
    id: 'thread.compact',
    title: '压缩上下文',
    purpose: '压缩当前空闲会话的上下文',
    scenario: '只需要压缩时使用，压缩后继续工作用 project.task 或 thread.send',
    effect: 'change',
    parameters: {},
    example: {},
  },
  {
    id: 'thread.send',
    title: '发送会话消息',
    purpose: '在当前或指定会话发送消息，等待结果并按中断事件恢复',
    scenario:
      '原样发送给项目会话的内容，省略项目和会话时使用当前会话。指定项目时也指定已有会话。',
    effect: 'change',
    parameters: {
      project: { ...project, optional: true },
      ...taskOptions,
      model,
      agent: {
        type: 'string',
        description: '省略沿用会话智能体',
        maxLength: 40,
        optional: true,
      },
      text: { type: 'string', description: '发给会话的原文', maxLength: 12000 },
    },
    example: { text: '请检查上一步的验证结果' },
  },
  ...settingsFeatures,
] as const satisfies readonly FeatureDefinition[]
export const workspaceFeatures = [
  ...sessionFeatures,
  ...managementFeatures,
  {
    id: 'chat.new',
    title: '新聊天',
    purpose: '打开普通聊天草稿',
    scenario: '开始不指定项目的新聊天，首次发送时保存',
    effect: 'change',
    parameters: {},
    example: {},
  },
  {
    id: 'thread.new',
    title: '新会话',
    purpose: '在已有项目打开新会话草稿',
    scenario: '指定项目开始新会话，首次发送时保存',
    effect: 'change',
    parameters: { project },
    example: { project: example.project },
  },
  {
    id: 'model.switch',
    title: '选择会话模型',
    purpose: '设置当前已打开的项目或普通聊天会话使用的模型和思考强度',
    scenario: '在确认卡选择模型或跟随新会话默认设置，确认后保存到当前会话。',
    effect: 'change',
    parameters: { model },
    example: {},
  },
  {
    id: 'skill.list',
    title: '查询技能',
    purpose: '列出技能或按名称和说明搜索',
    scenario: '查看技能、来源和用途，不执行技能。',
    effect: 'read',
    parameters: {
      query: {
        type: 'string',
        description: '查找关键词，省略列出全部',
        maxLength: 256,
        optional: true,
      },
    },
    example: { query: '打包' },
  },
  {
    id: 'skill.read',
    title: '查看技能',
    purpose: '查看一个技能的正文',
    scenario: '只读取技能内容，不运行其中的步骤。',
    effect: 'read',
    parameters: skillTarget,
    example: { skill: 'daily-report' },
  },
  {
    id: 'skill.create',
    title: '新增技能',
    purpose: '在 CodeR 共享目录创建技能',
    scenario:
      '根据用户意图拟定名称、说明和步骤，直接创建共享技能，不覆盖已有技能。',
    effect: 'change',
    parameters: { name: skillName, description, body },
    example: {
      name: 'daily-report',
      description: '整理日报',
      body: '归纳当天工作和待办。',
    },
  },
  {
    id: 'skill.update',
    title: '修改技能',
    purpose: '修改现有可编辑技能，保留未指定的内容',
    scenario: '可改名、改说明、追加步骤或替换正文。追加和替换只能选一种。',
    effect: 'change',
    parameters: {
      ...skillTarget,
      newName: { ...skillName, optional: true },
      description: { ...description, optional: true },
      body: { ...body, optional: true },
      append: {
        type: 'string',
        description: '追加的步骤',
        maxLength: 16000,
        optional: true,
      },
    },
    example: { skill: 'daily-report', append: '列出未完成事项。' },
  },
  {
    id: 'skill.delete',
    title: '删除技能',
    purpose: '将可编辑技能及其随附资源移入回收目录',
    scenario: '仅在用户明确要求删除时使用，核对来源和名称后确认。',
    effect: 'destructive',
    parameters: skillTarget,
    example: { skill: 'daily-report' },
  },
  {
    id: 'agent.list',
    title: '获取智能体列表',
    purpose: '读取当前电脑智能体库，返回智能体名称和描述',
    scenario: '用户想查看有哪些智能体或了解可用分工时使用。',
    effect: 'read',
    parameters: {},
    example: {},
  },
  {
    id: 'agent.update',
    title: '修改智能体',
    purpose:
      '修改现有智能体的名称、描述或提示词，保留身份、默认状态、来源和记忆',
    scenario:
      '仅修改指定内容。追加要求用 append，完整替换用 instructions，两者不能同时使用。内置 AI全栈不可改名。',
    effect: 'change',
    parameters: {
      agent: { type: 'string', description: '库中原名称', maxLength: 40 },
      newName: {
        type: 'string',
        description: '修改后的名称',
        optional: true,
        maxLength: 40,
      },
      description: {
        type: 'string',
        description: '修改后的职责描述，清空描述时传空字符串',
        optional: true,
        allowEmpty: true,
        maxLength: promptCategoryDescriptionLimit,
      },
      append: {
        type: 'string',
        description: '用户要追加的要求，按原文保留，不改写含义',
        optional: true,
        maxLength: 4000,
      },
      instructions: {
        type: 'string',
        description: '完整替换的提示词，仅明确要求替换时填写',
        optional: true,
        maxLength: 16000,
      },
    },
    example: { agent: '日报助手', append: '最后列出待办。' },
  },
  {
    id: 'agent.create',
    title: '创建智能体',
    purpose: '按职责在现有智能体库创建可复用的智能体，同名不覆盖',
    scenario:
      '在设置的智能体列表标注“自动创建”，可以删除，只有当前会话正在使用时才显示在聊天右侧，不更改默认智能体。',
    effect: 'change',
    parameters: {
      name: { type: 'string', description: '可复用的岗位名称', maxLength: 40 },
      description: {
        type: 'string',
        description:
          '一句话说明岗位适合做什么，供小R以后分派任务时参考，可省略',
        optional: true,
        allowEmpty: true,
        maxLength: promptCategoryDescriptionLimit,
      },
      instructions: {
        type: 'string',
        description: '通用职责、工作方法、权限边界、交付要求，不含本次私人资料',
        maxLength: 4000,
      },
    },
    example: {
      name: '交互体验审查',
      description: '检查界面交互和可用性',
      instructions: '只读检查可用性，列出可复现的问题和改进建议。',
    },
  },
  {
    id: 'project.task',
    title: '派发项目任务',
    purpose:
      '让指定智能体在已有项目里工作，包含实际开发、运行、验证等，可分多步',
    scenario:
      '简单任务按 showTaskCard 的说明直接派发并隐藏任务卡。单独制作工具时自动派发，用户要求审核或有敏感操作时仍需确认。其他需要 CLI 完成的任务均显示任务卡。条件齐备时直接派发，不要求用户确认是否派发。用户明确指定会话时沿用该会话；简单任务未指定会话时，在小R工作目录创建新会话。按顺序执行并返回实际结果和核实方法。用户给出完整目录路径时，即使项目列表里没有，也会检查该路径；文件夹已存在就加入项目列表并继续，路径不存在时停止并提示，不创建空文件夹。可按需检索、压缩、使用技能、工具和电脑，额度耗尽时切换可用模型，反复排查后将已验证经验写入笔记。',
    effect: 'change',
    parameters: {
      project,
      model,
      ...projectTaskFields,
      ...taskOptions,
      toolDraft,
      useTool: {
        type: 'boolean',
        optional: true,
        description:
          '同时制作工具且用户还要求在本次用它读取真实结果时设为 true。仅制作工具时省略。',
      },
      replyInChat: {
        type: 'boolean',
        optional: true,
        description:
          '需要执行会话查找或整理真实图片、知识资料等，并将完成回执作为小R原聊天的答复时设为 true。',
      },
      captureResult: {
        type: 'boolean',
        optional: true,
        description:
          '用户明确要求先读取本机文件或附件、再将整理结果保存到知识库时设为 true。应用收到实际正文后会生成归档确认。',
      },
    },
    example: {
      project: '示例项目',
      goal: '实现并试用搜索',
      agent: 'AI全栈',
      task: '实现搜索界面并启动试搜',
      acceptance: '能看到匹配结果',
    },
  },
  {
    id: 'thread.open',
    title: '进入会话',
    purpose: '打开项目下的已有会话',
    scenario: '继续指定项目中的一次讨论',
    effect: 'change',
    parameters: selected,
    example,
  },
  {
    id: 'thread.archive',
    title: '归档会话',
    purpose: '将指定会话移到归档列表',
    scenario: '整理项目会话，可在设置中恢复',
    effect: 'change',
    parameters: selected,
    example,
  },
  {
    id: 'project.add',
    title: '添加项目目录',
    purpose: '注册目录并在项目中打开新会话',
    scenario:
      '用户明确要求新建项目时使用。已有绝对路径直接使用，路径末级不存在则新建。只有盘符或没给位置时，在该盘或用户目录下创建项目文件夹。仅要求打开并修改已有项目时，使用 project.task 并传入完整路径，不创建文件夹',
    effect: 'change',
    parameters: {
      name: {
        type: 'string',
        description: '项目或新文件夹名称，未指定时按用途命名',
        maxLength: 100,
      },
      path: {
        type: 'string',
        description: '用户明确给出的绝对路径或盘符，如 D:。未指定时省略',
        optional: true,
        maxLength: 2048,
      },
    },
    example: { name: '示例项目' },
  },
  {
    id: 'project.remove',
    title: '移除项目',
    purpose:
      '从 CodeR 的项目列表和工作目录菜单移除已有项目，保留电脑文件和历史会话',
    scenario:
      '用户明确要求移除 CodeR 项目时使用。核对项目目录并确认后移除，可通过添加电脑目录重新加入。',
    effect: 'change',
    parameters: {
      project: {
        type: 'string',
        description:
          '已有项目的名称、关键词、ID 或完整路径。用户明确指向当前项目且已选中项目时可填“当前”。目标无法确定时先询问项目名称。',
        maxLength: 2048,
      },
    },
    example: { project: '示例项目' },
  },
  {
    id: 'knowledge.import',
    title: '导入知识库',
    purpose: '选择CodeR备份ZIP，还原并替换整库',
    scenario: '恢复完整知识库，现有资料先备份，外部项目文件夹需重新添加',
    effect: 'destructive',
    parameters: {},
    example: {},
  },
  {
    id: 'knowledge.export',
    title: '导出知识库',
    purpose: '导出包含资料库和笔记的整库 ZIP',
    scenario: '用户要求导出或备份整库时使用，确认后生成 ZIP，包含私人资料',
    effect: 'change',
    parameters: {},
    example: {},
  },
  {
    id: 'knowledge.capture',
    title: '录入知识库',
    purpose: '保存分析结果或整理后的资料，并按现有知识库分类归档',
    scenario:
      '用户要求收录资料或分析后入库时使用，保留指定的模块和分类，仅自动补齐未指定的项',
    effect: 'change',
    parameters: {
      destination: {
        type: 'string',
        enum: [
          ...knowledgeSourceCategoriesForCapture,
          ...Object.keys(knowledgeEntryCategories),
        ],
        description: '现有归档分类 ID。source: 开头属于资料库，其余属于笔记',
      },
      section: {
        type: 'string',
        optional: true,
        description: '笔记下的分组。沿用用户指定名称，或从现有分组选择',
        maxLength: 100,
      },
      title: { type: 'string', description: '条目标题', maxLength: 160 },
      markdown: {
        type: 'string',
        description: '需要保存的完整正文，包含结论、证据及对应的材料来源',
        maxLength: knowledgeNoteMaxLength,
      },
      saveAttachments: {
        type: 'boolean',
        optional: true,
        description: '默认保留本轮原件，用户只要正文时设为 false',
      },
      attachmentNames: {
        type: 'string',
        optional: true,
        description: '指定只保留部分附件时填写本轮原件的完整文件名，每行一个',
        maxLength: 2048,
      },
    },
    example: {
      destination: 'source:document',
      title: '项目方案分析',
      markdown:
        '来源为项目方案.pptx。方案建议分阶段验收，并列出了各阶段交付物。',
    },
  },
  {
    id: 'note.add',
    title: '添加笔记',
    purpose: '把笔记写入知识库并自动建立或复用分类',
    scenario: '用户指定分类时沿用原文，否则按内容起一个简短分类名',
    effect: 'change',
    parameters: {
      title: { type: 'string', description: '笔记标题', maxLength: 160 },
      section: { type: 'string', description: '分类名称', maxLength: 100 },
      markdown: {
        type: 'string',
        description: '要记录的完整正文',
        maxLength: 12000,
      },
    },
    example: {
      title: '会议记录',
      section: '项目复盘',
      markdown: '本周完成了接口联调。',
    },
  },
] as const satisfies readonly FeatureDefinition[]

export const projectRegistration = {
  id: 'project.register',
  title: '加入项目列表',
  purpose: '查找已经存在的文件夹，用户选中后加入项目列表',
  scenario:
    '用户想把已有目录加入项目列表时使用。接受盘符、目录片段和关键词，例如「D盘 Project 503....」，应用会实际查找并在原聊天里列出可点击的路径。直接从用户原话提取 location。',
  effect: 'change',
  parameters: {
    location: {
      type: 'string',
      description:
        '用户原话中用来定位的路径或关键词，保留盘符、空格、路径分隔符和省略号，不要求完整路径',
      maxLength: 2048,
    },
  },
  example: { location: 'D盘 Project 503....' },
} as const satisfies FeatureDefinition

export const projectRename = {
  id: 'project.rename',
  title: '重命名项目',
  purpose: '修改项目列表中的显示名称',
  scenario:
    '用户要给项目改名时使用。只提交要改的项目，新名称由用户在聊天卡片里填写并确认。',
  effect: 'change',
  parameters: {
    project: {
      type: 'string',
      description:
        '已有项目的原名称、关键词、ID 或完整路径。只有用户明确说当前项目时填“当前”',
      maxLength: 2048,
    },
  },
  example: { project: 'CodeR' },
} as const satisfies FeatureDefinition

/** 供清单界面展示并校验操作的公开定义。 */
export const publishedWorkspaceFeatures: readonly FeatureDefinition[] = [
  ...workspaceFeatures,
  projectRegistration,
  projectRename,
]

const legacyFeatures = workspaceFeatures
  .filter(
    (feature) =>
      feature.id !== 'agent.list' &&
      feature.id !== 'knowledge.capture' &&
      feature.id !== 'project.remove' &&
      !managementFeatures.some(({ id }) => id === feature.id) &&
      !sessionFeatures.some((item) => item.id === feature.id),
  )
  .map<FeatureDefinition>((feature) => {
    if (feature.id !== 'project.task') {
      return feature
    }
    const parameters = Object.fromEntries(
      Object.entries(feature.parameters).filter(
        ([key]) =>
          key !== 'toolDraft' &&
          key !== 'useTool' &&
          key !== 'replyInChat' &&
          key !== 'captureResult' &&
          !Object.prototype.hasOwnProperty.call(taskOptions, key),
      ),
    )

    return {
      ...feature,
      parameters,
      scenario: '确认后新建项目会话，按顺序执行所列任务。',
    }
  })

/** 按工作区版本提供可用的操作及参数。
 * @param version 客户端声明支持的版本。
 */
export function workspaceFeaturesFor(
  version?: number,
): readonly FeatureDefinition[] | undefined {
  if (version === 1) {
    return legacyFeatures.filter(
      ({ id }) =>
        id !== 'project.task' &&
        id !== 'model.switch' &&
        !id.startsWith('agent.') &&
        !id.startsWith('skill.'),
    )
  }

  if (version === teamWorkspaceVersion) {
    return legacyFeatures.flatMap<FeatureDefinition>((item) => {
      if (item.id === 'model.switch') {
        return []
      }

      if (item.id === 'project.task') {
        const parameters = Object.fromEntries(
          Object.entries(item.parameters).filter(([key]) => key !== 'model'),
        )

        return [{ ...item, parameters }]
      }

      return [item]
    })
  }

  if (version === automaticWorkspaceVersion) {
    return workspaceFeatures
      .filter(
        ({ id }) =>
          id !== 'project.list' &&
          id !== 'project.remove' &&
          id !== 'knowledge.capture' &&
          id !== 'thread.stop' &&
          id !== 'thread.usage' &&
          id !== 'thread.context' &&
          id !== 'thread.permission' &&
          id !== 'agent.list',
      )
      .filter(
        ({ id }) => !managementFeatures.some((feature) => feature.id === id),
      )
      .map(legacyStatus)
      .map((feature) => withoutToolDraft(feature, false))
  }

  if (version === 5) {
    return workspaceFeatures
      .filter(
        ({ id }) =>
          id !== 'project.remove' &&
          id !== 'knowledge.capture' &&
          id !== 'thread.stop' &&
          id !== 'thread.usage' &&
          id !== 'thread.context' &&
          id !== 'thread.permission' &&
          id !== 'agent.list',
      )
      .filter(
        ({ id }) => !managementFeatures.some((feature) => feature.id === id),
      )
      .map(legacyStatus)
      .map((feature) =>
        feature.id === 'project.task'
          ? {
              ...feature,
              scenario:
                feature.scenario +
                ' 与具体项目无关的电脑操作或独立任务用 ' +
                assistantWorkProject.id +
                '。',
            }
          : feature,
      )
      .map((feature) => withoutToolDraft(feature, false))
  }

  if (supportsProjectWorkspace(version)) {
    const supportsQueries =
      version === workspaceQueriesVersion ||
      supportsWorkspacePermissions(version)
    const features = workspaceFeatures
      .filter(
        ({ id }) =>
          version === workspaceManagementVersion ||
          !managementFeatures.some((feature) => feature.id === id),
      )
      .filter(
        ({ id }) =>
          id !== 'knowledge.capture' ||
          supportsWorkspaceKnowledgeCapture(version),
      )
      .filter(
        ({ id }) =>
          id !== 'project.remove' ||
          version === workspaceProjectRemoveVersion ||
          version === workspaceManagementVersion,
      )
      .filter(
        ({ id }) =>
          id !== 'thread.permission' || supportsWorkspacePermissions(version),
      )
      .filter(
        ({ id }) =>
          supportsQueries ||
          (id !== 'thread.context' &&
            id !== 'agent.list' &&
            (id !== 'thread.usage' || version === threadUsageWorkspaceVersion)),
      )
      .map((feature) =>
        feature.id === 'project.task'
          ? {
              ...feature,
              parameters: supportsWorkspaceKnowledgeCapture(version)
                ? feature.parameters
                : Object.fromEntries(
                    Object.entries(feature.parameters).filter(
                      ([key]) => key !== 'captureResult',
                    ),
                  ),
              scenario:
                feature.scenario +
                ' 与具体项目无关的电脑操作或独立任务用 ' +
                assistantWorkProject.id +
                '。' +
                (supportsNewProjectTask(version)
                  ? ' 新建项目并在里面实际工作时，将 project.add 放在 features 首步，后续 project.task 的 project 填相同项目名，省略 thread。应用创建目录并自动启动任务会话，不需要 thread.new。'
                  : ''),
            }
          : feature,
      )

    const available = supportsQueries ? features : features.map(legacyStatus)

    if (
      version === workspaceProjectRenameVersion ||
      supportsWorkspaceKnowledgeCapture(version)
    ) {
      return [...available, projectRegistration, projectRename]
    }

    if (version === workspaceDirectoriesVersion) {
      return [...available, projectRegistration]
    }

    return supportsNewProjectTask(version)
      ? available
      : available.map((feature) => withoutToolDraft(feature, true))
  }

  return version === workspaceVersion ? legacyFeatures : undefined
}

/** 旧端的会话状态只接受当前会话。
 * @param feature 当前目录功能。
 */
function legacyStatus(feature: FeatureDefinition): FeatureDefinition {
  return feature.id === 'thread.status'
    ? { ...feature, parameters: {}, purpose: '查看当前会话的状态' }
    : feature
}

/** 保留不支持制作工具任务的旧客户端参数约定。
 * @param feature 当前目录功能。
 * @param supportsChatReply 客户端是否支持派发独立的资料会话。
 */
function withoutToolDraft(
  feature: FeatureDefinition,
  supportsChatReply: boolean,
): FeatureDefinition {
  if (feature.id !== 'project.task') {
    return feature
  }
  const parameters = Object.fromEntries(
    Object.entries(feature.parameters).filter(
      ([key]) =>
        key !== 'toolDraft' &&
        key !== 'useTool' &&
        key !== 'captureResult' &&
        (supportsChatReply || key !== 'replyInChat'),
    ),
  )

  return { ...feature, parameters }
}

type Definition = (typeof workspaceFeatures)[number]
export type WorkspaceHandlers = {
  [D in Definition as D['id']]: (
    args: FeatureArgs<D['parameters']>,
  ) => Promise<string>
}

/** 在代理和客户端使用同一份说明检查模型提议。
 * @param raw 模型返回的单个操作。
 */
export function parseWorkspaceCall(raw: unknown): FeatureCall {
  if (
    !isRecord(raw) ||
    Object.keys(raw).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(raw, 'id') ||
    !Object.prototype.hasOwnProperty.call(raw, 'args')
  ) {
    throw new Error('需要功能标识和参数')
  }
  const def = publishedWorkspaceFeatures.find(
    (item) => item.id === raw.id,
  )

  if (!def) {
    throw new Error('未知的工作区功能')
  }

  const args = validateArgs(def.parameters, raw.args)

  if (
    def.id === 'knowledge.capture' &&
    args.section !== undefined &&
    !isKnowledgeEntryCategory(args.destination)
  ) {
    throw new Error('只有笔记支持分组')
  }

  if (
    def.id === 'project.task' &&
    args.captureResult === true &&
    (args.toolDraft === true || args.replyInChat === false)
  ) {
    throw new Error('归档任务须直接返回整理正文')
  }

  if (
    def.id === 'project.task' &&
    args.useTool === true &&
    args.toolDraft !== true
  ) {
    throw new Error('试用后读取本次结果需要同时制作工具')
  }

  return { id: def.id, args }
}

/** 将本地实现逐一绑定到公开目录。
 * @param host 当前工作区权限及确认入口。
 * @param handlers 客户端提供的业务操作。
 */
export function workspaceCatalog(
  host: FeatureHost,
  handlers: WorkspaceHandlers,
) {
  const catalog = createFeatureCatalog(host)

  for (const definition of workspaceFeatures) {
    catalog.register(
      definition,
      handlers[definition.id] as (args: FeatureCall['args']) => Promise<string>,
    )
  }

  return catalog
}

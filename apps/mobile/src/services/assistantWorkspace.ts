import { skillManagementApi, skillSources as sources } from './skillManagement'
import type { ManagedSkillSummary } from '@coder/protocol/skillManagement'
import type {
  SettingChanges,
  SettingSection,
  SettingGroup,
} from '../../../../packages/feature-catalog/src/settings'
import {
  assistantWorkProject,
  isAssistantWorkProject,
  type WorkspaceHandlers,
} from '../../../../packages/feature-catalog/src/workspace'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import {
  isKnowledgeEntryCategory,
  knowledgeCaptureLocation,
  type KnowledgeBackupExport,
} from '@coder/protocol/personalKnowledge'
import { knowledgeCaptureDate } from '../pages/workspace/components/knowledge/knowledgeCapture'
import type {
  RemoteConversation,
  RemotePermissionMode,
  RemoteProject,
} from '../types/protocol'
import {
  addProject,
  createDirectory,
  listDirectories,
  listProjects,
  listThreads,
  removeProject,
  archiveThread,
  resumeThread,
} from './project'
import { interruptTurn } from './turn'
import { transport } from './transport'
import { usesChinaCalendar, type TaskScheduleList } from '@coder/protocol/taskSchedule'
import type { PluginInfo } from '../../../../packages/plugin-sdk/src/index'
import { downloadKnowledgeBackup, restoreKnowledgeFile } from './knowledgeFiles'
import type { PickedAttachment } from './attachmentPicker'
import { readThreadUsage } from './usage'
import { describeUsage } from './usageWindows'
import { cliLabel, type CliProvider } from './cliProfiles'
import type { PromptLibrarySnapshot } from '@coder/protocol/promptLibrary'
import { normalizePromptCategories } from './promptCategories'

/** 订阅后发起压缩，防止快速回执丢失。只处理当前会话的新事件。
 * @param thread 当前会话。
 * @param start 工作区压缩操作。
 * @param active 当前连接是否有效。
 */
export async function compactConversation(
  thread: RemoteConversation | null | undefined,
  start: () => Promise<boolean>,
  active: () => boolean,
) {
  if (!thread || thread.archived || thread.running || thread.readOnly) {
    return false
  }
  const previous = new Set(thread.turns.map((turn) => turn.id))
  let finish!: (error?: string) => void
  const completion = new Promise<string | undefined>((resolve) => {
    finish = resolve
  })
  const unsubscribe = transport.subscribe(({ action, payload }) => {
    const data = payload as {
      threadId?: string
      turn?: RemoteConversation['turns'][number]
      willRetry?: boolean
    }

    if (data?.threadId !== thread.id) {
      return
    }

    if (action === 'thread.compacted') {
      finish()
    }

    if (
      action === 'thread.runtimeOffline' ||
      action === 'workspace.error' ||
      (action === 'turn.error' && !data.willRetry)
    ) {
      finish('压缩未完成，请查看原会话。')
    }

    if (
      action === 'turn.completed' &&
      data.turn &&
      !previous.has(data.turn.id) &&
      data.turn.items.some(
        (item) =>
          item.type === 'contextCompaction' ||
          (item.type === 'userMessage' && item.text === '/compact'),
      )
    ) {
      finish(
        data.turn.status === 'completed' && !data.turn.error
          ? undefined
          : '压缩已停止',
      )
    }
  })
  const timer = setTimeout(
    () => finish('未收到压缩回执，请核对原会话。'),
    180000,
  )

  try {
    if (!(await start())) {
      return false
    }
    const error = await completion

    if (error) {
      throw new Error(error)
    }

    return active()
  } finally {
    clearTimeout(timer)

    unsubscribe()
  }
}

export interface WorkspaceActions {
  active: () => boolean
  operationId?: string
  choose?: (title: string, options: string[]) => Promise<number>
  confirmSkill?: (target: string, remove: boolean) => Promise<boolean>
  saveAgent?: () => Promise<void>
  currentProject?: string
  currentThread?: RemoteConversation | null
  originalConversation?: { projectId: string; threadId?: string }
  status?: (model?: string, context?: string) => string
  threadUsageEnabled?: boolean
  workspaceQueriesEnabled?: boolean
  providerName?: (provider: CliProvider) => string
  knowledge?: (enabled: boolean, assistant: boolean) => Promise<void>
  setPermission?: (mode: RemotePermissionMode) => Promise<void>
  switchAgent?: (name?: string) => string | Promise<string>
  compact?: () => Promise<boolean>
  readSettings?: (group: SettingGroup) => Promise<string>
  saveSettings?: (changes: SettingChanges) => Promise<string>
  openSettings?: (section: SettingSection) => void
  dispatchNewProject?: () => Promise<void>
  dispatch?: (
    project: RemoteProject,
    thread?: RemoteConversation,
  ) => Promise<void>
  saveModel?: () => Promise<void>
  confirmArchive?: (project: string, title: string) => Promise<boolean>
  confirmProjectRemoval?: (project: RemoteProject) => Promise<boolean>
  projectRemoved?: (id: string, remaining: RemoteProject[]) => void
  start: (projectId?: string) => Promise<void>
  open: (thread: RemoteConversation) => Promise<void>
  add: (project: RemoteProject) => void
  importedFile: () => PickedAttachment | undefined
  progress: (percent: number) => void
}

/** 优先精确匹配，多个结果由用户选择。
 * @param ui 当前工作区交互。
 * @param rows 同一范围内的可选对象。
 * @param target 用户提供的关键词或标识，省略时从所有候选项中选择。
 * @param label 侧栏名称。
 * @param kind 目标类型。
 * @param detail 区分同名结果的信息。
 * @param description 名称未命中时可检索的用途。
 */
async function resolveTarget<T extends { id: string }>(
  ui: WorkspaceActions,
  rows: T[],
  target: string | undefined,
  label: (item: T) => string,
  kind: string,
  detail: (item: T) => string,
  description?: (item: T) => string,
) {
  const key = target?.trim().toLowerCase()
  const exact = rows.filter(
    (item) => item.id === target || label(item) === target,
  )
  const named = exact.length
    ? exact
    : rows.filter(
        (item) =>
          target === undefined ||
          (key && label(item).toLowerCase().includes(key)),
      )

  const matches =
    named.length || !description
      ? named
      : rows.filter(
          (item) => key && description(item).toLowerCase().includes(key),
        )

  if (!matches.length) {
    throw new Error(
      target === undefined
        ? '没有可选的' + kind
        : '没有找到相关' + kind + '，换个关键词试试。',
    )
  }

  if (matches.length === 1) {
    return matches[0]
  }

  if (!ui.choose || matches.length > 6) {
    throw new Error(kind + '重名或匹配结果较多，换个更有区分度的关键词试试。')
  }
  const options = matches.map((item) =>
    [label(item), detail(item)].filter(Boolean).join(' · '),
  )

  if (new Set(options).size !== options.length) {
    throw new Error('有多个无法区分的同名' + kind + '，请先在侧栏核对。')
  }
  const index = await ui.choose('你指的是哪个' + kind + '？', options)

  if (!matches[index]) {
    throw new WorkspaceCancelled()
  }

  return matches[index]
}

export class WorkspaceCancelled extends Error {}

/** 绑定原工作区服务，所有目标在用户确认后重新解析。
 * @param ui 工作区导航、文件和状态接口。
 */
export function workspaceActions(ui: WorkspaceActions): WorkspaceHandlers {
  const check = () => {
    if (!ui.active()) {
      throw new Error('工作区已变化，请重新发起')
    }
  }
  const mcp = async (
    action: 'assistant-list' | 'assistant-manage',
    input?: object,
  ) => {
    const pluginId = 'mcp-connector'
    const list = (await transport.request('plugins.list')) as PluginInfo[]

    check()
    const plugin = list.find(({ manifest }) => manifest.id === pluginId)

    if (!plugin) {
      throw new Error('当前电脑没有 MCP 连接模块')
    }

    if (!plugin.enabled) {
      if (action === 'assistant-list') {
        return 'MCP 连接模块尚未启用'
      }

      await transport.request('plugins.enable', { pluginId, enabled: true })

      check()
    }
    const result = (await transport.request('plugins.invoke', {
      pluginId,
      action,
      input,
    })) as {
      servers: { name: string; status: string; tools: number }[]
    }

    check()
    const labels: Record<string, string> = {
      connecting: '正在连接',
      ready: '已连接',
      disabled: '已停用',
      error: '连接失败',
    }

    return (
      result.servers
        .map(
          ({ name, status, tools }) =>
            `${name} · ${labels[status] || '状态未知'}${status === 'ready' ? ` · ${tools} 个已启用工具` : ''}`,
        )
        .join('\n') || '暂无 MCP 服务'
    )
  }
  const schedules = async () => {
    const list = (await transport.request(
      'taskSchedules.list',
    )) as TaskScheduleList

    check()

    return list
  }
  const skillLabel = (item: ManagedSkillSummary) =>
    item.name + ' · ' + sources[item.source]
  const skillByName = async (
    { skill, source }: { skill: string; source?: string },
    edit?: 'delete' | 'update',
  ) => {
    const { skills } = await skillManagementApi.list()

    check()
    const item = await resolveTarget(
      ui,
      skills.filter((row) => !source || row.source === source),
      skill,
      (row) => row.name,
      '技能',
      (row) => sources[row.source],
      (row) => row.description,
    )

    check()

    if (edit && !item.editable) {
      throw new Error('该技能为只读，不能修改或删除')
    }
    const doc = await skillManagementApi.read(item.id)

    check()

    if (
      doc.id !== item.id ||
      doc.source !== item.source ||
      doc.name !== item.name
    ) {
      throw new Error('技能已变化，请重新发起')
    }

    if (edit) {
      if (!doc.editable || !doc.revision) {
        throw new Error('该技能不可编辑')
      }

      if (!(await ui.confirmSkill?.(skillLabel(doc), edit === 'delete'))) {
        throw new WorkspaceCancelled()
      }

      check()
    }

    return doc
  }
  const saveAgent = async () => {
    check()

    if (!ui.saveAgent) {
      throw new Error('智能体库不可用')
    }

    await ui.saveAgent()

    return '已提交智能体操作'
  }
  const projectByName = async (
    name: string,
    allowRegistration = true,
  ): Promise<RemoteProject> => {
    if (name === '当前' && ui.currentProject) {
      name = ui.currentProject
    }

    if (name === assistantWorkProject.id) {
      return assistantWorkProject
    }

    const projects = await listProjects()

    check()

    const pathLike = new RegExp('^(?:[a-z]:[\\\\/]|\\\\\\\\|\\/)', 'i').test(
      name,
    )

    if (pathLike) {
      const normalizedPath = name.replace(new RegExp('[\\\\/]+$'), '')
      const savedProject = projects.find(
        (item) =>
          item.path?.replace(new RegExp('[\\\\/]+$'), '').toLowerCase() ===
          normalizedPath.toLowerCase(),
      )

      if (savedProject) {
        return savedProject
      }

      if (!allowRegistration) {
        throw new Error('这个目录尚未加入项目列表')
      }

      let directory: Awaited<ReturnType<typeof listDirectories>>

      try {
        directory = await listDirectories(name)
      } catch (error) {
        throw new Error(
          '项目列表里没有这个项目，且无法在该路径找到现有文件夹。请检查路径。' +
            (error instanceof Error ? ' ' + error.message : ''),
        )
      }

      check()

      const projectName = normalizedPath.split(new RegExp('[\\\\/]')).pop()

      if (!projectName) {
        throw new Error('请提供项目文件夹的完整路径')
      }

      const added = await addProject(directory.path, projectName)

      check()

      ui.add(added)

      return added
    }

    return resolveTarget(
      ui,
      projects,
      name,
      (item) => item.name,
      '项目',
      (item) => item.path || '',
    )
  }
  const threadByName = async (
    { project, thread }: { project: string; thread?: string },
    allowRegistration = true,
  ) => {
    const target = await projectByName(project, allowRegistration)
    const { id, name } = target

    if (thread && (thread === '当前' || thread === ui.currentThread?.id)) {
      if (!ui.currentThread || ui.currentThread.projectId !== id) {
        throw new Error('请先打开目标会话')
      }

      return { item: ui.currentThread, name, target }
    }
    const rows = new Map<string, RemoteConversation>()
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      check()
      const page = await listThreads(id, cursor)

      for (const item of page.threads) {
        if (item.projectId === id && !item.archived) {
          rows.set(item.id, item)
        }
      }

      cursor = page.nextCursor ?? undefined

      if (cursor && cursors.has(cursor)) {
        throw new Error('会话分页异常，请刷新项目')
      }

      if (cursor) {
        cursors.add(cursor)
      }
    } while (cursor)

    check()

    const original = ui.originalConversation

    if (
      thread === undefined &&
      original?.projectId === id &&
      original.threadId
    ) {
      const item = rows.get(original.threadId)

      if (!item) {
        throw new Error('原会话已不在项目列表中，请指定要查询的会话')
      }

      return { item, name, target }
    }

    const item = await resolveTarget(
      ui,
      [...rows.values()],
      thread,
      conversationTitle,
      '会话',
      (item) =>
        item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '',
    )

    check()

    return { item, name, target }
  }
  const quotaFor = async (item: RemoteConversation) => {
    check()
    const { projectId, threadId, execution, usage } = await readThreadUsage(
      item.projectId,
      item.id,
    )

    check()

    if (projectId !== item.projectId || threadId !== item.id) {
      throw new Error('额度结果与目标会话不一致，请重新查询')
    }

    return {
      model: execution.model || '跟随接入默认模型',
      provider:
        ui.providerName?.(execution.provider) || cliLabel(execution.provider),
      lines: describeUsage(usage, execution.provider),
    }
  }
  const sessionFor = async ({
    project,
    thread,
  }: {
    project?: string
    thread?: string
  }) => {
    if (!project && (!thread || thread === '当前') && ui.currentThread) {
      return ui.currentThread
    }
    const targetProject = project || ui.currentProject

    if (!targetProject || (!project && !thread && !ui.currentThread)) {
      throw new Error('请指定项目和会话，或先打开要查询的会话')
    }

    return (
      await threadByName(
        {
          project: targetProject,
          thread: thread || (project === '当前' ? '当前' : undefined),
        },
        false,
      )
    ).item
  }
  const contextFor = async (item: RemoteConversation) => {
    check()
    const { threadId, context } = await transport.request<{
      threadId: string
      context: RemoteConversation['context']
    }>('thread.context', { projectId: item.projectId, threadId: item.id })

    check()

    if (threadId !== item.id) {
      throw new Error('上下文结果与目标会话不一致，请重新查询')
    }

    if (!context || !Number.isFinite(context.usedTokens)) {
      return '上下文 · 当前接入尚未返回用量'
    }

    return context.contextWindow
      ? '上下文 · ' +
          context.usedTokens +
          '/' +
          context.contextWindow +
          ' tokens'
      : '上下文 · 已用 ' + context.usedTokens + ' tokens，接入尚未返回上限'
  }
  const directory = async (name: string, path?: string) => {
    if (!path || new RegExp('^[a-z]:[\\\\/]?$', 'i').test(path)) {
      const parent = path
        ? path.slice(0, 2) + '\\'
        : (await listDirectories('~')).path

      check()

      return (await createDirectory(parent, name)).path
    }

    if (
      !new RegExp('^(?:[a-z]:[\\\\/]|\\/|\\\\\\\\)', 'i').test(path) ||
      new RegExp('(^|[\\\\/])\\.\\.?([\\\\/]|$)').test(path)
    ) {
      throw new Error('请提供绝对路径或盘符')
    }

    try {
      return (await listDirectories(path)).path
    } catch (error) {
      const parts = new RegExp('^(.*[\\\\/])([^\\\\/]+)[\\\\/]?$').exec(path)

      if (
        !parts ||
        !(error instanceof Error) ||
        !error.message.includes('目录不存在')
      ) {
        throw error
      }

      check()

      return (await createDirectory(parts[1], parts[2])).path
    }
  }

  const dispatch = async ({
    project,
    thread,
  }: {
    project?: string
    thread?: string
  }) => {
    if (ui.dispatchNewProject) {
      check()

      await ui.dispatchNewProject()

      return '已提交新项目任务'
    }

    if (!ui.dispatch || !project) {
      throw new Error('当前设备无法派发任务')
    }

    if (thread) {
      const { target, item } = await threadByName({ project, thread })

      check()

      if (item.running || item.readOnly || item.archived) {
        throw new Error('目标会话仍在运行或只读')
      }

      await ui.dispatch(target, item)

      return '已提交会话任务'
    }

    if (isAssistantWorkProject(project)) {
      check()

      await ui.dispatch(assistantWorkProject)

      return '已提交项目任务'
    }
    const target = await projectByName(project)

    check()

    if (target.id === 'general-chat') {
      throw new Error('请选择一个实际项目')
    }

    if (
      target.name !== project &&
      target.id !== project &&
      target.path !== project &&
      !new RegExp('^(?:[a-z]:[\\\\/]|\\\\\\\\|\\/)', 'i').test(project) &&
      project !== '当前'
    ) {
      if (
        !ui.choose ||
        (await ui.choose('确认在这个项目中执行？', [
          [target.name, target.path].filter(Boolean).join(' · '),
        ])) !== 0
      ) {
        throw new WorkspaceCancelled()
      }

      check()
    }

    await ui.dispatch(target)

    return '已提交项目任务'
  }

  return {
    'mcp.list': async () => mcp('assistant-list'),
    'mcp.manage': async (args) =>
      mcp('assistant-manage', { ...args, operationId: ui.operationId }),
    'schedule.list': async () => {
      const { tasks } = await schedules()

      return (
        tasks
          .map(
            (task) =>
              `${task.name} · ${task.nextAt ? '下次 ' + new Date(task.nextAt).toLocaleString() : task.enabled && usesChinaCalendar(task.repeat) ? '等待节假日安排更新' : '已停止排程'}${task.runBlocked ? ' · ' + task.runBlocked : ''}${task.runs[0] ? ' · ' + { starting: '正在提交', queued: '已排队', running: '执行中', completed: '已完成', failed: '执行失败' }[task.runs[0].state] : ''}`,
          )
          .join('\n') || '暂无定时任务'
      )
    },
    'schedule.create': async ({ name, text, at, repeat }) => {
      check()

      if (
        !new RegExp('(?:Z|[+-]\\d{2}:\\d{2})$').test(at) ||
        !Number.isFinite(Date.parse(at))
      ) {
        throw new Error('请提供带时区的首次执行时间')
      }

      if (!ui.operationId) {
        throw new Error('本次操作已失效，请重新发起')
      }

      if (usesChinaCalendar(repeat) && !(await schedules()).calendarYears?.length) {
        throw new Error('电脑代理需要更新后才能按法定工作日或节假日排程')
      }
      const { tasks } = (await transport.request('taskSchedules.create', {
        id: ui.operationId,
        name,
        text,
        at: Date.parse(at),
        repeat,
      })) as TaskScheduleList

      check()
      const task = tasks.find(({ id }) => id === ui.operationId)

      if (!task) {
        throw new Error('未确认定时任务已保存')
      }

      return '已保存定时任务「' + task.name + '」'
    },
    'schedule.manage': async ({ name, operation }) => {
      const { tasks } = await schedules()
      const matches = tasks.filter((task) => task.name === name)

      if (matches.length !== 1) {
        throw new Error(
          matches.length
            ? '有多个同名任务，请到定时任务面板选择'
            : '找不到此定时任务',
        )
      }
      const [{ id, revision }] = matches

      await transport.request('taskSchedules.' + operation, { id, revision })

      check()

      return operation === 'run'
        ? `已提交「${name}」，请查看执行记录`
        : `已${{ pause: '暂停', resume: '启用', remove: '删除' }[operation]}「${name}」`
    },
    'project.list': async () => {
      check()
      const projects = await listProjects()

      check()
      const visible = projects.filter(
        ({ id }) => id !== 'general-chat' && id !== assistantWorkProject.id,
      )

      return visible.length
        ? visible.map(({ name }) => '• ' + name).join('\n')
        : '项目菜单里还没有添加项目。'
    },
    'project.remove': async ({ project }) => {
      if (project === '当前' && !ui.currentProject) {
        throw new Error('请提供要移除的项目名称')
      }
      const target = await projectByName(project, false)

      check()

      if (
        target.id === 'general-chat' ||
        target.id === assistantWorkProject.id
      ) {
        throw new Error('请选择项目列表中的电脑项目')
      }

      if (!(await ui.confirmProjectRemoval?.(target))) {
        throw new WorkspaceCancelled()
      }

      check()
      const remaining = await removeProject(target.id, ui.active)

      if (ui.active()) {
        ui.projectRemoved?.(target.id, remaining)
      }

      return `已从项目列表移除“${target.name}”。电脑上的文件和历史会话已保留。`
    },
    'settings.read': async ({ group }) => {
      if (!ui.readSettings) {
        throw new Error('无法读取设置')
      }

      return ui.readSettings(group)
    },
    'settings.update': async (args) => {
      if (!ui.saveSettings) {
        throw new Error('无法保存设置')
      }

      return ui.saveSettings(args)
    },
    'settings.open': async ({ section }) => {
      if (!ui.openSettings) {
        throw new Error('设置入口不可用')
      }

      ui.openSettings(section)

      return '已打开设置，请在原表单中填写并保存。'
    },
    'thread.status': async (args) => {
      if (!args.project && !args.thread && !ui.currentThread) {
        return ui.status?.() ?? '当前没有打开的会话。'
      }
      const item = await sessionFor(args)
      const [context, quota] = await Promise.allSettled([
        ui.workspaceQueriesEnabled ? contextFor(item) : undefined,
        ui.threadUsageEnabled ? quotaFor(item) : undefined,
      ])

      check()

      const contextLine =
        context.status === 'fulfilled'
          ? context.value
          : '上下文读取失败 · ' +
            (context.reason instanceof Error
              ? context.reason.message
              : '请稍后重试')
      const usageLines =
        quota.status === 'fulfilled'
          ? quota.value
            ? ['额度接入 · ' + quota.value.provider, ...quota.value.lines]
            : []
          : [
              '额度读取失败 · ' +
                (quota.reason instanceof Error
                  ? quota.reason.message
                  : '请稍后重试'),
            ]
      const model =
        quota.status === 'fulfilled' ? quota.value?.model : undefined

      if (!args.project && !args.thread && ui.status) {
        return [ui.status(model, contextLine), ...usageLines].join('\n')
      }

      return [
        conversationTitle(item),
        item.running ? '执行中' : '空闲',
        '模型 · ' + (model || item.execution?.model || '跟随接入默认模型'),
        '知识库 · ' + (item.knowledgeScope?.length ? '开启' : '关闭'),
        ...(contextLine ? [contextLine] : []),
        ...usageLines,
      ].join('\n')
    },
    'thread.context': async (args) => {
      const item = await sessionFor(args)

      return conversationTitle(item) + '\n' + (await contextFor(item))
    },
    'thread.usage': async (args) => {
      if (!ui.threadUsageEnabled) {
        throw new Error('请更新电脑代理后查询会话额度')
      }
      const item = await sessionFor(args)
      const quota = await quotaFor(item)

      return [
        conversationTitle(item),
        '模型 · ' + quota.model,
        '额度接入 · ' + quota.provider,
        ...quota.lines,
      ].join('\n')
    },
    'thread.stop': async ({ project, thread }) => {
      const { item, target } = await threadByName({ project, thread })

      check()

      let snapshot = await resumeThread(target.id, item.id)

      check()

      if (!snapshot.activeTurnId) {
        if (!snapshot.thread.running) {
          return '目标会话已经停止'
        }

        throw new Error('目标会话仍显示运行中，但没有可停止的任务')
      }

      await interruptTurn(target.id, item.id, snapshot.activeTurnId)

      check()

      for (const wait of [0, 250, 500, 1000, 2000]) {
        if (wait) {
          await new Promise((resolve) => setTimeout(resolve, wait))
        }

        snapshot = await resumeThread(target.id, item.id, false, true)

        check()

        if (!snapshot.activeTurnId && !snapshot.thread.running) {
          return '目标会话已停止'
        }
      }

      throw new Error('已发送停止请求，但暂时无法确认目标会话已停止')
    },
    'agent.switch': async ({ agent }) => {
      if (!ui.switchAgent) {
        throw new Error('无法切换智能体')
      }

      return ui.switchAgent(agent)
    },
    'thread.compact': async () => {
      if (!(await ui.compact?.())) {
        throw new Error('当前会话暂时无法压缩，请检查接入和执行状态')
      }

      return '会话上下文已压缩。'
    },
    'thread.knowledge': async ({ enabled, target }) => {
      if (!ui.knowledge) {
        throw new Error('知识库不可用')
      }

      await ui.knowledge(enabled, target === 'assistant')

      return '知识库检索已' + (enabled ? '开启' : '关闭')
    },
    'thread.permission': async ({ permissionMode }) => {
      check()

      if (!ui.setPermission || !ui.currentThread) {
        throw new Error('请先打开要修改权限的会话')
      }

      await ui.setPermission(permissionMode)

      return (
        '会话访问权限已设为' +
        (permissionMode === 'full' ? '完全访问' : '操作前询问')
      )
    },
    'thread.send': dispatch,
    'chat.new': async () => {
      await ui.start()

      return '已打开新聊天草稿，首次发送时保存。'
    },
    'agent.create': saveAgent,
    'agent.update': saveAgent,
    'agent.list': async () => {
      check()
      const { library } =
        await transport.request<PromptLibrarySnapshot>('settings.agents')

      check()

      return (library ?? normalizePromptCategories(undefined)).categories
        .map(
          ({ name, description }) =>
            name + (description ? ' · ' + description : ' · 未填写描述'),
        )
        .join('\n')
    },
    'skill.list': async ({ query }) => {
      const { skills, warning } = await skillManagementApi.list()

      check()
      const key = query?.trim().toLowerCase() || ''
      const matches = skills.filter((row) =>
        (row.name + ' ' + row.description).toLowerCase().includes(key),
      )

      return (
        [
          warning,
          ...matches.map(
            (row) =>
              skillLabel(row) +
              (row.editable ? '' : ' · 只读') +
              '\n' +
              row.description,
          ),
        ]
          .filter(Boolean)
          .join('\n\n') || '未找到相关技能'
      )
    },
    'skill.read': async (args) => {
      const doc = await skillByName(args)

      return skillLabel(doc) + '\n' + doc.markdown
    },
    'skill.create': async (args) => {
      check()
      const doc = await skillManagementApi.save(args, null)

      if (!doc?.id || doc.source !== 'shared') {
        throw new Error('未确认技能保存结果')
      }

      return '已新增 ' + skillLabel(doc)
    },
    'skill.update': async (args) => {
      if (
        (args.append && args.body) ||
        !(args.append || args.body || args.newName || args.description)
      ) {
        throw new Error('请说明要修改的内容')
      }
      const doc = await skillByName(args, 'update')

      check()
      const saved = await skillManagementApi.save(
        {
          name: args.newName ?? doc.name,
          description: args.description ?? doc.description,
          body: args.append
            ? doc.body.trimEnd() + '\n\n' + args.append
            : (args.body ?? doc.body),
        },
        doc,
      )

      if (saved?.id !== doc.id) {
        throw new Error('未确认技能修改结果')
      }

      return '已修改 ' + skillLabel(saved)
    },
    'skill.delete': async (args) => {
      const doc = await skillByName(args, 'delete')

      check()

      if (!(await skillManagementApi.remove(doc))?.deleted) {
        throw new Error('未确认删除结果')
      }

      return '已移入回收目录 ' + skillLabel(doc)
    },
    'project.task': dispatch,
    'model.switch': async () => {
      if (!ui.saveModel) {
        throw new Error('当前设备无法保存会话模型')
      }

      check()

      await ui.saveModel()

      return '已提交会话模型'
    },
    'thread.new': async ({ project }) => {
      const target = await projectByName(project)

      check()

      await ui.start(target.id)

      return '已打开项目新会话草稿，首次发送时保存。'
    },
    'thread.open': async (args) => {
      const { item } = await threadByName(args)

      check()

      await ui.open(item)

      return '已进入会话'
    },
    'thread.archive': async (args) => {
      const { item, name } = await threadByName(args)

      check()

      if (item.running || item.readOnly) {
        throw new Error('运行中或只读的会话无法归档')
      }

      if (name !== args.project || conversationTitle(item) !== args.thread) {
        if (
          !ui.confirmArchive &&
          (args.project !== name || args.thread !== item.id)
        ) {
          throw new Error('请先核对归档对象')
        }

        if (
          ui.confirmArchive &&
          !(await ui.confirmArchive(name, conversationTitle(item)))
        ) {
          throw new WorkspaceCancelled()
        }

        check()
      }

      await archiveThread(item.projectId, item.id)

      return '可在设置的归档会话中恢复。'
    },
    'project.add': async ({ name, path }) => {
      const folder = await directory(name, path)

      check()
      let project: RemoteProject

      try {
        project = await addProject(folder, name)
      } catch (error) {
        throw new Error(
          '目录已就绪 ' +
            folder +
            '，添加项目未确认。' +
            (error instanceof Error ? error.message : '请检查项目列表'),
        )
      }

      check()

      ui.add(project)

      await ui.start(project.id)

      return project.name + ' · ' + folder
    },
    'note.add': async (args) => {
      const saved = await transport.request<{ id: string }>(
        'knowledge.createNote',
        { category: 'knowledge', ...args },
      )

      if (!saved?.id) {
        throw new Error('未收到笔记编号，请先核对知识库')
      }

      return '已保存到「' + args.section + '」'
    },
    'knowledge.capture': async ({ destination, section, title, markdown }) => {
      check()
      const note = isKnowledgeEntryCategory(destination)

      if (!note && section !== undefined) {
        throw new Error('只有笔记支持分组')
      }

      const saved = note
        ? await transport.request<{ id: string }>('knowledge.createNote', {
            category: destination,
            section,
            title,
            markdown,
          })
        : await transport.request<{ id: string }>('knowledge.import', {
            type: destination.slice(7),
            title,
            text: markdown,
            format: 'markdown',
            date: knowledgeCaptureDate(),
            daily: false,
          })

      if (!saved?.id) {
        throw new Error('未收到条目编号，请在知识库中核对保存结果')
      }

      return (
        '已录入「' +
        [knowledgeCaptureLocation(destination), section]
          .filter(Boolean)
          .join(' / ') +
        '」'
      )
    },
    'knowledge.export': async () => {
      const backup = await transport.request<
        KnowledgeBackupExport | { name: string }
      >('knowledge.export')

      if (!backup?.name) {
        throw new Error('未收到导出文件名')
      }

      if (!('id' in backup)) {
        return '已保存到电脑桌面 · ' + backup.name
      }

      check()

      if (!(await downloadKnowledgeBackup(backup, ui.progress, ui.active))) {
        throw new Error('未保存导出文件')
      }

      return '已导出 · ' + backup.name
    },
    'knowledge.import': async () => {
      const file = ui.importedFile()

      if (!file) {
        throw new Error('请选择知识库备份')
      }
      const result = await restoreKnowledgeFile(file, ui.progress, ui.active)

      return (
        '知识库已还原' +
        (result.previousBackup
          ? '。导入前备份 · ' +
            (result.previousBackupDirectory
              ? result.previousBackupDirectory + '/'
              : '电脑桌面 · ') +
            result.previousBackup
          : '') +
        (result.detachedFolders ? '。外部项目文件夹需重新添加。' : '')
      )
    },
  }
}

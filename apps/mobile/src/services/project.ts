import type {
  RemoteProject,
  RemoteConversation,
  RemoteDirectoryPage,
  RemoteDirectorySelection,
} from '../types/protocol'
import { transport } from './transport'
import { usePreferencesStore } from '../store/preferences'
import { conversationHistoryLimit } from './conversationHistory'
import { showDialog } from './dialog'

/** 获取电脑配置及历史发现的项目。
 * @param forceReload 是否强制重新发现历史目录。
 * @param sidebar 是否附带运行会话编号供侧栏自动展开。
 */
export function listProjects(forceReload = false, sidebar = false) {
  return transport.request<RemoteProject[]>('project.list', {
    forceReload,
    ...(sidebar && { sidebar, assistantWorkspace: true }),
  })
}

/** 使用电脑提供的独立聊天目录，旧代理会返回通用聊天目录。
 * @param projectId 可选的专用聊天目录标识。
 */
export function ensureChatProject(projectId?: string) {
  return transport.request<RemoteProject>(
    'project.chat',
    projectId ? { projectId } : undefined,
  )
}

/** 注册一个电脑目录为项目。
 * @param path 用户选择的电脑绝对路径。
 * @param name 用户填写的项目名称。
 */
export function addProject(path: string, name: string) {
  return transport.request<RemoteProject>('project.add', { path, name })
}

/** 在已连接电脑的桌面选择项目目录，取消时返回 null。 */
export function selectNativeDirectory() {
  return transport.request<RemoteDirectorySelection | null>('directory.select')
}

/** 浏览电脑上的目录，空路径读取电脑磁盘。
 * @param path 电脑绝对目录，~ 表示用户目录；旧代理不支持时回退到可浏览的磁盘。
 * @param cursor 上一页返回的目录游标。
 */
export async function listDirectories(path: string, cursor?: string) {
  try {
    return await transport.request<RemoteDirectoryPage>('directory.list', {
      path,
      cursor,
    })
  } catch (cause) {
    if (
      path !== '~' ||
      !(cause instanceof Error) ||
      !cause.message.includes('有效绝对目录')
    ) {
      throw cause
    }
    const roots = await transport.request<RemoteDirectoryPage>(
      'directory.list',
      { path: '' },
    )
    const home = roots.entries.find((entry) => entry.name === '用户目录')

    return home
      ? transport.request<RemoteDirectoryPage>('directory.list', {
          path: home.path,
        })
      : roots
  }
}

/** 在已浏览的电脑目录下创建一个子文件夹。
 * @param path 父目录的电脑绝对路径。
 * @param name 新文件夹名称。
 */
export function createDirectory(path: string, name: string) {
  return transport.request<RemoteDirectoryPage>('directory.create', {
    path,
    name,
  })
}

/**
 * 获取项目下的一页会话。
 * @param projectId 电脑端配置的项目标识。
 * @param cursor 上一页返回的游标，首次读取时不传。
 */
export function listThreads(projectId: string, cursor?: string) {
  return transport.request<{
    threads: RemoteConversation[]
    nextCursor: string | null
  }>('thread.list', { projectId, cursor })
}

/**
 * 为指定项目新建会话。
 * @param projectId 目标项目标识。
 * @param promptCategory 新聊天选中的提示词分类，留空时跟随默认。
 * @param knowledgeScope 新聊天首轮发送前选择的知识库范围。
 */
export function createThread(
  projectId: string,
  promptCategory = '',
  knowledgeScope?: RemoteConversation['knowledgeScope'],
) {
  return transport.request<RemoteConversation>('thread.start', {
    projectId,
    ...(knowledgeScope === undefined ? {} : { knowledgeScope }),
    settings: usePreferencesStore().settingsForPromptCategory(promptCategory),
  })
}

/**
 * 恢复会话、历史内容和未完成任务。
 * @param projectId 会话所属项目标识。
 * @param threadId 要恢复的会话标识。
 * @param archived 是否只读读取归档内容，不恢复任务。
 * @param forceReload 是否主动用桌面最新历史覆盖已加载的副本。
 */
export function resumeThread(
  projectId: string,
  threadId: string,
  archived = false,
  forceReload = false,
) {
  return transport.request<{
    thread: RemoteConversation
    historyCursor?: string | null
    historyReduced?: boolean
    activeTurnId: string
    forceReloaded?: boolean
    compacting?: boolean
    questions?: import('../types/protocol').RemoteInputRequest[]
    promptQueue?: import('../types/protocol').RemotePromptQueue
    approvals: import('../types/protocol').RemoteApproval[]
  }>(archived ? 'thread.archiveRead' : 'thread.resume', {
    historyLimit: conversationHistoryLimit(archived),
    projectId,
    threadId,
    forceReload,
    settings: usePreferencesStore().settingsForThread(threadId),
  })
}

/** 读取当前会话的一页更早内容。
 * @param thread 当前会话及项目标识。
 * @param historyCursor 上一页返回的历史位置。
 */
export function readOlderHistory(
  thread: RemoteConversation,
  historyCursor: string,
) {
  return transport.request<{
    thread: RemoteConversation
    historyCursor?: string | null
    historyReduced?: boolean
  }>('thread.read', {
    projectId: thread.projectId,
    threadId: thread.id,
    historyCursor,
    historyLimit: conversationHistoryLimit(thread.archived),
  })
}

/** 分页读取电脑上的归档会话。
 * @param cursor 上一页的归档游标。
 */
export function listArchivedThreads(cursor?: string) {
  return transport.request<{
    threads: RemoteConversation[]
    nextCursor: string | null
  }>('thread.archiveList', { cursor })
}

export type ArchivedSession = RemoteConversation & { projectName?: string }

export interface ArchivedSessionPage {
  threads: ArchivedSession[]
  page: number
  pageCount: number
}

/** 搜索电脑上所有归档，并读取一页会话。
 * @param page 目标页码，从 1 开始。
 * @param pageSize 每页条数。
 * @param query 会话或项目名称关键词。
 */
export function searchArchivedThreads(
  page: number,
  pageSize: number,
  query: string,
) {
  return transport.request<ArchivedSessionPage>('thread.archivePage', {
    page,
    pageSize,
    query,
  })
}

/** 修改已保存会话的名称。
 * @param projectId 会话所属项目。
 * @param threadId 目标会话标识。
 * @param name 新会话名称。
 */
export function renameThread(
  projectId: string,
  threadId: string,
  name: string,
) {
  return transport.request('thread.rename', { projectId, threadId, name })
}

/** 归档已保存会话，将其从默认列表移除。
 * @param projectId 会话所属项目。
 * @param threadId 目标会话标识。
 */
export function archiveThread(projectId: string, threadId: string) {
  return transport.request('thread.archive', { projectId, threadId })
}

export interface UnarchivedThread {
  thread: RemoteConversation
  project: RemoteProject | null
}

/** 将归档会话恢复到原项目。
 * @param thread 归档列表中的会话及项目标识。
 */
export function unarchiveThread(thread: RemoteConversation) {
  return transport.request<UnarchivedThread>('thread.unarchive', {
    projectId: thread.projectId,
    threadId: thread.id,
  })
}

/** 修改电脑代理内的项目名称，不重命名文件夹。
 * @param projectId 要修改的项目标识。
 * @param name 新展示名称。
 */
export function renameProject(projectId: string, name: string) {
  return transport.request<RemoteProject>('project.rename', { projectId, name })
}

/** 保存拖拽产生的项目顺序，避免依赖某个浏览器的本地存储。
 * @param ids 完整的无重复项目顺序。
 */
export async function reorderProjects(ids: string[]) {
  try {
    return await transport.request<RemoteProject[]>('project.reorder', { ids })
  } catch (error) {
    if (error instanceof Error && error.message === '项目不能为空') {
      throw new Error('电脑代理版本过旧，请重启电脑代理后重试排序')
    }

    throw error
  }
}

/** 显示侧栏和小R共用的移除确认。
 * @param project 用户要核对的项目名称和目录。
 */
export async function confirmProjectRemoval(project: RemoteProject) {
  return (
    await showDialog({
      title: '移除项目',
      content: `将“${project.name}”从项目列表移除？电脑上的文件和历史会话会保留，可通过“添加电脑目录”重新加入。${project.path ? '\n目录：' + project.path : ''}`,
      confirmText: '移除',
      fontSizeOffset: 1,
    })
  ).confirm
}

/** 从电脑代理的项目列表移除目录，保留电脑文件及历史会话。
 * @param projectId 要移除的项目标识。
 * @param active 确认时的工作区在发出请求前是否仍然有效。
 */
export async function removeProject(projectId: string, active?: () => boolean) {
  const preferences = usePreferencesStore()
  const agentUrl = preferences.agentContext
  const agentToken = preferences.agentToken
  const device = await transport.request<{ capabilities?: string[] }>(
    'device.status',
  )

  if (
    preferences.agentContext !== agentUrl ||
    preferences.agentToken !== agentToken
  ) {
    throw new Error('电脑连接已变化，请重试')
  }

  if (!device.capabilities?.includes('project.remove')) {
    throw new Error('电脑代理版本过旧，请重启电脑代理后重试移除项目')
  }

  if (active && !active()) {
    throw new Error('工作区已变化，请重新发起')
  }

  return transport.request<RemoteProject[]>('project.remove', { projectId })
}

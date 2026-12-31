import { usePreferencesStore } from './preferences'
import { defineStore, acceptHMRUpdate } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { RemoteConversation, RemoteProject } from '../types/protocol'
import type { RemoteConversationProgress } from '@coder/protocol/remote'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import {
  listProjects,
  listThreads,
  listArchivedThreads,
  type UnarchivedThread,
} from '../services/project'
import { transport } from '../services/transport'
import {
  projectListCacheEnabled,
  projectListIdentity,
  normalizeProjectList,
  readProjectListCache,
  writeProjectListCache,
} from '../services/projectListCache'
import { usePersistenceStore } from './persistence'
import { assistantWorkProject } from '../../../../packages/feature-catalog/src/workspace'

export interface ProjectGroup extends RemoteProject {
  threads: RemoteConversation[]
  nextCursor: string | null
  loading: boolean
  loaded: boolean
  collapsed: boolean
  error: string
}

export interface CompletedConversation {
  threadId: string
  projectId: string
  title: string
  expiresAt: number
}

type FinishedConversation = Omit<CompletedConversation, 'expiresAt'> & {
  status: 'completed' | 'failed'
  updatedAt: number
}

/** 管理项目分组、分页会话和展开状态。 */
export const useProjectStore = defineStore('project', () => {
  const preferences = usePreferencesStore()
  const runningIds = ref<string[]>([])
  const knownRunning = new Map<string, boolean>()
  const runningProjects = new Map<string, string>()
  const completedTurns = new Set<string>()
  const runningProgress = ref(new Map<string, RemoteConversationProgress>())
  const completedConversations = ref<CompletedConversation[]>([])
  const finishedConversations = ref(new Map<string, FinishedConversation>())
  const recentMessages = new Map<string, number>()
  const manuallyToggledProjects = new Set<string>()
  const groups = ref<ProjectGroup[]>([])
  const groupsById = computed(
    () => new Map(groups.value.map((group) => [group.id, group])),
  )
  const projectGroups = computed(() =>
    groups.value.filter(({ id }) => id !== assistantWorkProject.id),
  )
  const assistantWorkspaceGroup = computed(() =>
    groupsById.value.get(assistantWorkProject.id),
  )

  /** 小R工作目录只由用户手动展开或收起。
   * @param projectId 要判断是否可以自动展开的项目。
   */
  function canAutoExpand(projectId: string) {
    return (
      projectId !== assistantWorkProject.id &&
      !manuallyToggledProjects.has(projectId)
    )
  }

  /** 新增和刷新项目使用相同的分组初始状态。
   * @param project 已验证的项目资料。
   */
  function createGroup(project: RemoteProject): ProjectGroup {
    return {
      ...project,
      threads: [],
      nextCursor: null,
      loading: false,
      loaded: false,
      collapsed: true,
      error: '',
      runningThreadIds: [],
    }
  }

  const currentProjectId = ref('')
  let automaticSelection = true
  let automaticProjectId = ''
  const error = ref('')
  let revision = 0
  const refreshing = ref(false)
  const cached = ref(false)
  const cacheEnabled = projectListCacheEnabled()
  let cacheIdentity = projectListIdentity(
    preferences.agentUrl,
    preferences.agentToken,
    preferences.cliProvider,
  )
  let cacheSuspended = false
  let cacheText = ''
  let cacheTimer: ReturnType<typeof setTimeout> | undefined
  const pendingLoads = new Set<string>()
  let archiveReadRevision = 0
  const archiveChange = ref(0)
  const archives = ref({
    supported: false,
    threads: [] as RemoteConversation[],
    nextCursor: null as string | null,
    loading: false,
    loaded: false,
    error: '',
    collapsed: false,
  })

  /** 记录用户明确打开的项目或未选择目录的新会话。
   * @param projectId 当前项目，空字符串表示未选择。
   */
  function selectProject(projectId: string) {
    automaticProjectId = ''

    currentProjectId.value = projectId
  }

  /** 在基础模式中恢复列表默认选项，全能模式等待用户选择。
   * @param projectId 第一个可用项目。
   */
  function selectDefaultProject(projectId = '') {
    automaticProjectId = automaticSelection ? projectId : ''

    currentProjectId.value = automaticProjectId
  }

  /** 随工作区模式切换默认选项的行为。
   * @param enabled 是否允许自动选择项目。
   * @param preserveSelection 是否保留当前打开的会话或草稿所在项目。
   */
  function setAutomaticSelection(enabled: boolean, preserveSelection: boolean) {
    automaticSelection = enabled

    if (
      !enabled &&
      !preserveSelection &&
      currentProjectId.value === automaticProjectId
    ) {
      selectProject('')
    } else if (enabled && !currentProjectId.value) {
      selectDefaultProject(projectGroups.value[0]?.id)
    }
  }

  /** 合并元数据写入，缓存不包含运行状态和会话正文。 */
  function saveCache() {
    clearTimeout(cacheTimer)

    if (!cacheEnabled || cacheSuspended || !cached.value) {
      return
    }

    try {
      const snapshot = normalizeProjectList({
        groups: groups.value,
        currentProjectId: currentProjectId.value,
      })
      const text = JSON.stringify(snapshot)

      if (text === cacheText) {
        return
      }

      writeProjectListCache(cacheIdentity, snapshot)

      cacheText = text

      usePersistenceStore().report('projectLists', '')
    } catch {
      usePersistenceStore().report(
        'projectLists',
        '项目列表缓存暂未保存，请检查设备存储空间',
      )
    }
  }

  /** 恢复当前连接的元数据；未读标记继续以本机已读偏好为准。 */
  function restoreCache() {
    if (!cacheEnabled) {
      return
    }

    try {
      const snapshot = readProjectListCache(cacheIdentity)

      if (snapshot) {
        groups.value = snapshot.groups

        selectDefaultProject(snapshot.currentProjectId)

        for (const group of groups.value) {
          for (const thread of group.threads) {
            thread.unread = Boolean(
              preferences.completedThreads[preferences.agentContext]?.includes(
                thread.id,
              ),
            )
          }
        }

        cached.value = true
      }

      usePersistenceStore().report('projectLists', '')
    } catch {
      usePersistenceStore().report(
        'projectLists',
        '项目列表缓存读取失败，将从电脑重新加载',
      )
    }
  }

  /** 分页读取归档；连接切换后丢弃迟到结果，旧代理不展示不可用入口。
   * @param append 是否追加下一页。
   */
  async function loadArchives(append = false) {
    if (archives.value.loading || (append && !archives.value.nextCursor)) {
      return
    }

    const ticket = revision
    const readTicket = ++archiveReadRevision
    const state = archives.value
    const cursor = append ? state.nextCursor || undefined : undefined

    state.loading = true

    state.error = ''

    try {
      const device = await transport.request<{ capabilities?: string[] }>(
        'device.status',
      )

      if (ticket !== revision || readTicket !== archiveReadRevision) {
        return
      }

      state.supported = Boolean(
        device?.capabilities?.includes('thread.archiveList'),
      )

      if (!state.supported) {
        return
      }

      const result = await listArchivedThreads(cursor)

      if (ticket !== revision || readTicket !== archiveReadRevision) {
        return
      }

      state.threads = [
        ...new Map(
          [...(append ? state.threads : []), ...result.threads].map(
            (thread) => [thread.id, thread],
          ),
        ).values(),
      ]

      state.nextCursor = result.nextCursor === cursor ? null : result.nextCursor

      state.loaded = true
    } catch (cause) {
      if (ticket === revision && readTicket === archiveReadRevision) {
        state.error = cause instanceof Error ? cause.message : '归档读取失败'
      }
    } finally {
      if (readTicket === archiveReadRevision) {
        state.loading = false
      }
    }
  }

  /** 同步恢复结果，废弃恢复前的归档分页游标。
   * @param result 代理响应或来自其他窗口的恢复事件。
   */
  function applyUnarchived(result: UnarchivedThread) {
    const { thread, project } = result
    const state = archives.value
    const wasArchived = state.threads.some((entry) => entry.id === thread.id)
    const alreadyListed = groupsById.value
      .get(thread.projectId)
      ?.threads.some((entry) => entry.id === thread.id)

    if (project) {
      add(project)

      upsert(thread)

      const group = groupsById.value.get(project.id)

      group?.threads.sort(compareActivity)
    }

    if (wasArchived) {
      state.threads = state.threads.filter((entry) => entry.id !== thread.id)
    }

    if (
      !alreadyListed &&
      (state.loading || (wasArchived && state.nextCursor))
    ) {
      state.loading = false

      state.nextCursor = null

      void loadArchives()
    }

    if (!alreadyListed || wasArchived) {
      archiveChange.value++
    }
  }

  /** 获取全部已发现项目并创建会话分组。
   * @param forceReload 是否重新扫描电脑历史目录。
   */
  async function refresh(forceReload = true) {
    if (refreshing.value) {
      return
    }

    refreshing.value = true

    error.value = ''
    const ticket = revision

    try {
      const projects = await listProjects(forceReload, true)

      if (ticket !== revision) {
        return
      }
      const previous = groupsById.value

      groups.value = projects.map((project) => {
        const existing = previous.get(project.id)

        const group = existing ?? createGroup(project)

        Object.assign(group, project)

        if (project.runningThreadIds) {
          group.runningThreadIds = [
            ...new Set([
              ...project.runningThreadIds.filter(
                (id) =>
                  knownRunning.get(id) !== false &&
                  (!runningProjects.has(id) ||
                    runningProjects.get(id) === group.id),
              ),
              ...runningIds.value.filter(
                (id) => runningProjects.get(id) === group.id,
              ),
            ]),
          ]
        } else {
          group.runningThreadIds = runningIds.value.filter(
            (id) => runningProjects.get(id) === group.id,
          )
        }

        for (const progress of project.runningProgress ?? []) {
          if (
            progress.projectId === group.id &&
            group.runningThreadIds?.includes(progress.threadId)
          ) {
            updateRunningProgress(progress)
          }
        }

        if (group.runningThreadIds?.length && canAutoExpand(group.id)) {
          group.collapsed = false
        }

        return group
      })

      cached.value = cacheEnabled

      if (!groupsById.value.has(currentProjectId.value)) {
        selectDefaultProject(projectGroups.value[0]?.id)
      }

      const expanded = groups.value.filter((group) => !group.collapsed)

      for (let offset = 0; offset < expanded.length; offset += 4) {
        if (ticket !== revision) {
          return
        }

        await Promise.allSettled(
          expanded
            .slice(offset, offset + 4)
            .filter((group) => !group.collapsed)
            .map((group) => load(group.id, false, true)),
        )
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = cause instanceof Error ? cause.message : '项目读取失败'
      }
    } finally {
      if (ticket === revision) {
        refreshing.value = false
      }
    }
  }

  /** 将手机添加的项目立即放入列表，避免等待全量刷新完成。
   * @param project 电脑端校验并保存的项目。
   */
  function add(project: RemoteProject) {
    const existing = groupsById.value.get(project.id)

    if (existing) {
      Object.assign(existing, project)

      return
    }

    groups.value.unshift(createGroup(project))
  }

  /**
   * 加载或追加指定项目的历史会话。
   * @param projectId 要读取的项目标识。
   * @param append 是否使用游标加载下一页。
   * @param all 展开分组时持续读取该组剩余页面。
   */
  async function load(projectId: string, append = false, all = false) {
    const group = groupsById.value.get(projectId)

    if (
      !group ||
      pendingLoads.has(projectId) ||
      (append && !group.nextCursor)
    ) {
      return
    }

    const ticket = revision

    pendingLoads.add(projectId)

    group.loading = !cached.value || !group.loaded || append

    group.error = ''
    let cursor = append ? group.nextCursor || undefined : undefined
    const seen = new Set<string | undefined>()

    try {
      do {
        seen.add(cursor)
        const result = await listThreads(projectId, cursor)

        if (ticket !== revision || groupsById.value.get(projectId) !== group) {
          return
        }
        const threads = cursor
          ? [...group.threads, ...result.threads]
          : [
              ...group.threads.filter((thread) =>
                recentMessages.has(thread.id),
              ),
              ...result.threads,
            ]

        for (const thread of threads) {
          thread.running =
            knownRunning.get(thread.id) ?? Boolean(thread.running)

          thread.unread = Boolean(
            preferences.completedThreads[preferences.agentContext]?.includes(
              thread.id,
            ),
          )
        }

        group.threads = [
          ...new Map(threads.map((thread) => [thread.id, thread])).values(),
        ].sort(compareActivity)

        group.nextCursor = seen.has(result.nextCursor ?? undefined)
          ? null
          : result.nextCursor

        group.loaded = true

        cursor = group.nextCursor ?? undefined
      } while (all && cursor && !group.collapsed)
    } catch (cause) {
      if (ticket === revision && groupsById.value.get(projectId) === group) {
        group.error = cause instanceof Error ? cause.message : '会话加载失败'
      }
    } finally {
      if (ticket === revision) {
        pendingLoads.delete(projectId)

        group.loading = false
      }
    }
  }

  /** 按最近消息和电脑历史时间排序，保留同秒发送顺序及刷新期间的本机更新。
   * @param left 待比较的第一个会话。
   * @param right 待比较的第二个会话。
   */
  function compareActivity(
    left: RemoteConversation,
    right: RemoteConversation,
  ) {
    return (
      Math.max(right.updatedAt, recentMessages.get(right.id) || 0) -
      Math.max(left.updatedAt, recentMessages.get(left.id) || 0)
    )
  }

  /**
   * 将新建或更新的会话放回它所属的分组。
   * @param thread 规范化会话对象。
   * @param newMessage 是否刚成功发送新消息，普通打开或重命名不会触发置顶。
   */
  function upsert(thread: RemoteConversation, newMessage = false) {
    const group = groupsById.value.get(thread.projectId)

    if (!group) {
      return
    }

    if (newMessage) {
      let latest = Date.now() / 1000

      for (const item of group.threads) {
        latest = Math.max(
          latest,
          item.updatedAt,
          recentMessages.get(item.id) || 0,
        )
      }

      recentMessages.set(thread.id, latest + 0.001)
    }

    const existing = group.threads.find((item) => item.id === thread.id)

    if (existing) {
      existing.name = thread.name

      if (typeof thread.desktopAvailable === 'boolean') {
        existing.desktopAvailable = thread.desktopAvailable
      }

      if (newMessage) {
        existing.updatedAt = thread.updatedAt
      }
    } else {
      group.threads.push({
        ...thread,
        running: knownRunning.get(thread.id) ?? Boolean(thread.running),
        unread: Boolean(
          preferences.completedThreads[preferences.agentContext]?.includes(
            thread.id,
          ),
        ),
        turns: [],
      })
    }

    if (
      canAutoExpand(group.id) &&
      (newMessage ||
        (group.id !== 'general-chat' &&
          (knownRunning.get(thread.id) || thread.running)))
    ) {
      if (group.collapsed) {
        group.collapsed = false

        if (!group.loaded) {
          void load(group.id, false, true)
        }
      }
    }

    if (newMessage) {
      group.threads.sort(compareActivity)
    }
  }

  /** 从分组移除已归档会话。
   * @param threadId 要移除的会话标识。
   */
  function remove(threadId: string) {
    recentMessages.delete(threadId)

    finishedConversations.value.delete(threadId)

    archiveChange.value++

    for (const group of groups.value) {
      group.threads = group.threads.filter((thread) => thread.id !== threadId)
    }
  }

  /** 移除项目分组并为已删除的选择指定下一项目，迟到刷新不能恢复列表项。
   * @param projectId 要移除的项目标识。
   */
  function removeProject(projectId: string) {
    revision++

    pendingLoads.clear()

    for (const group of groups.value) {
      group.loading = false
    }

    refreshing.value = false

    groups.value = groups.value.filter((group) => group.id !== projectId)

    for (const [threadId, conversation] of finishedConversations.value) {
      if (conversation.projectId === projectId) {
        finishedConversations.value.delete(threadId)
      }
    }

    for (const [threadId, owner] of runningProjects) {
      if (owner === projectId) {
        runningProjects.delete(threadId)

        knownRunning.delete(threadId)
      }
    }

    manuallyToggledProjects.delete(projectId)

    if (currentProjectId.value === projectId) {
      selectDefaultProject(groups.value[0]?.id)
    }
  }

  /**
   * 展开或收起项目。
   * @param projectId 目标项目标识。
   */
  function toggle(projectId: string) {
    const group = groupsById.value.get(projectId)

    if (group) {
      manuallyToggledProjects.add(projectId)

      group.collapsed = !group.collapsed

      if (!group.collapsed) {
        return group.loaded ? undefined : load(group.id, false, true)
      }
    }
  }

  /** 更新任意已加载会话的运行指示，不要求当前正在查看它。
   * @param threadId 开始或完成任务的会话标识。
   * @param running 是否仍在执行任务。
   * @param projectId 代理给出的任务所属项目，分组还没展开时也可定位。
   */
  function setRunning(threadId: string, running: boolean, projectId?: string) {
    if (projectId && running) {
      runningProjects.set(threadId, projectId)
    } else if (!running) {
      runningProjects.delete(threadId)

      runningProgress.value.delete(threadId)
    }

    knownRunning.set(threadId, running)

    runningIds.value = running
      ? [...new Set([...runningIds.value, threadId])]
      : runningIds.value.filter((id) => id !== threadId)

    for (const group of groups.value) {
      const thread = group.threads.find((item) => item.id === threadId)

      if (
        thread ||
        projectId === group.id ||
        group.runningThreadIds?.includes(threadId)
      ) {
        const belongs = running && (!projectId || projectId === group.id)

        if (thread) {
          thread.running = belongs
        }
        const ids = (group.runningThreadIds ?? []).filter(
          (id) => id !== threadId,
        )

        group.runningThreadIds = belongs ? [...ids, threadId] : ids

        if (belongs && group.collapsed && canAutoExpand(group.id)) {
          group.collapsed = false

          void load(group.id, false, true)
        }
      }
    }
  }

  /** 接收后台会话的进展，忽略晚到的旧快照。
   * @param progress 电脑代理发来的会话短进展。
   */
  function updateRunningProgress(progress: RemoteConversationProgress) {
    if (
      !progress?.threadId ||
      !progress.projectId ||
      typeof progress.title !== 'string' ||
      typeof progress.text !== 'string' ||
      !Number.isFinite(progress.updatedAt) ||
      knownRunning.get(progress.threadId) === false ||
      (runningProgress.value.get(progress.threadId)?.updatedAt ?? 0) >
        progress.updatedAt
    ) {
      return
    }

    runningProgress.value.set(progress.threadId, progress)
  }

  /** 同步全局任务状态，完成的旧快照和重复事件不能重启转圈或重新点亮蓝点。
   * @param payload 电脑代理的全局会话状态。
   * @param currentThreadId 当前正在查看的会话。
   */
  function applyStatus(
    payload: {
      threadId: string
      projectId?: string
      running: boolean
      turnId?: string
      status?: string
      title?: string
      newMessage?: boolean
      thread?: RemoteConversation
    },
    currentThreadId: string,
  ) {
    const completed =
      payload.turnId &&
      completedTurns.has(payload.threadId + ':' + payload.turnId)

    if (
      (payload.newMessage ||
        (!completed && payload.projectId === assistantWorkProject.id)) &&
      payload.thread?.id === payload.threadId &&
      payload.thread.projectId === payload.projectId
    ) {
      if (
        payload.projectId === assistantWorkProject.id &&
        !assistantWorkspaceGroup.value
      ) {
        add(assistantWorkProject)
      }
      const existing = groupsById.value
        .get(payload.thread.projectId)
        ?.threads.find(({ id }) => id === payload.threadId)

      if (
        !existing ||
        payload.thread.updatedAt > existing.updatedAt ||
        !payload.newMessage
      ) {
        upsert(payload.thread, !existing || payload.newMessage)
      }
    }

    if (
      completed ||
      (payload.running &&
        !payload.turnId &&
        !payload.status &&
        knownRunning.get(payload.threadId) === false)
    ) {
      return
    }

    const progress = runningProgress.value.get(payload.threadId)
    const projectId =
      payload.projectId ||
      runningProjects.get(payload.threadId) ||
      progress?.projectId ||
      groups.value.find(
        (group) =>
          group.runningThreadIds?.includes(payload.threadId) ||
          group.threads.some(({ id }) => id === payload.threadId),
      )?.id

    const group = projectId ? groupsById.value.get(projectId) : undefined
    const thread = group?.threads.find(({ id }) => id === payload.threadId)
    const failed =
      payload.status === 'failed' ||
      (payload.status === 'systemError' &&
        (knownRunning.get(payload.threadId) === true ||
          group?.runningThreadIds?.includes(payload.threadId) ||
          thread?.running))

    setRunning(payload.threadId, payload.running, projectId)

    if (payload.running) {
      finishedConversations.value.delete(payload.threadId)

      return
    }

    if (
      payload.turnId &&
      (failed || ['completed', 'interrupted'].includes(payload.status || ''))
    ) {
      const key = payload.threadId + ':' + payload.turnId

      completedTurns.add(key)

      if (completedTurns.size > 1000) {
        completedTurns.delete(completedTurns.values().next().value!)
      }
    }

    const succeeded = payload.turnId && payload.status === 'completed'

    if (projectId && (failed || succeeded)) {
      const conversation = {
        threadId: payload.threadId,
        projectId,
        title: payload.title || progress?.title || conversationTitle(thread),
      }

      finishedConversations.value.set(payload.threadId, {
        ...conversation,
        status: failed ? 'failed' : 'completed',
        updatedAt: Date.now(),
      })

      if (succeeded) {
        completedConversations.value = [
          { ...conversation, expiresAt: Date.now() + 30000 },
          ...completedConversations.value.filter(
            ({ threadId }) => threadId !== payload.threadId,
          ),
        ]
      }
    }

    if (succeeded) {
      preferences.setCompletedThread(
        payload.threadId,
        currentThreadId !== payload.threadId,
      )

      for (const group of groups.value) {
        const thread = group.threads.find(
          (item) => item.id === payload.threadId,
        )

        if (thread) {
          thread.unread = currentThreadId !== payload.threadId
        }
      }
    }
  }

  /** 关闭单条完成提示。
   * @param threadId 提示所属的会话。
   */
  function dismissCompletion(threadId: string) {
    completedConversations.value = completedConversations.value.filter(
      (notice) => notice.threadId !== threadId,
    )
  }

  /** 近期收到明确的停止状态时，列表优先采用代理事件。
   * @param threadId 要查的会话。
   */
  function hasStopped(threadId: string) {
    return knownRunning.get(threadId) === false
  }

  /** 点击会话即清除已完成蓝点。
   * @param threadId 用户点击的会话标识。
   */
  function markRead(threadId: string) {
    preferences.setCompletedThread(threadId, false)

    for (const group of groups.value) {
      const thread = group.threads.find((item) => item.id === threadId)

      if (thread) {
        thread.unread = false
      }
    }
  }

  /** 代理退出后清除转圈，保留完成未读标识。 */
  function clearRunning() {
    const ids = new Set([
      ...runningIds.value,
      ...groups.value.flatMap((group) =>
        group.threads
          .filter((thread) => thread.running)
          .map((thread) => thread.id),
      ),
    ])

    for (const id of ids) {
      setRunning(id, false)
    }

    knownRunning.clear()

    runningProgress.value.clear()

    completedConversations.value = []
  }

  /** 按电脑端确认的元数据更新排序，保留分组的加载对象。
   * @param projects 已保存的项目顺序及名称。
   */
  function applyMetadata(projects: RemoteProject[]) {
    const existing = groupsById.value
    const workspace = existing.get(assistantWorkProject.id)

    groups.value = projects.flatMap((project) => {
      const group = existing.get(project.id)

      if (!group) {
        return []
      }

      Object.assign(group, project)

      return [group]
    })

    if (workspace && !groupsById.value.has(workspace.id)) {
      groups.value.push(workspace)
    }
  }

  /** 切换代理时清除项目和会话分组。 */
  function reset() {
    saveCache()

    const wasSuspended = cacheSuspended

    cacheSuspended = true

    pendingLoads.clear()

    cached.value = false

    cacheText = ''

    knownRunning.clear()

    runningProjects.clear()

    recentMessages.clear()

    manuallyToggledProjects.clear()

    completedTurns.clear()

    runningProgress.value.clear()

    completedConversations.value = []

    finishedConversations.value.clear()

    runningIds.value = []

    revision++

    refreshing.value = false

    error.value = ''

    groups.value = []

    selectProject('')

    archives.value = {
      supported: false,
      threads: [],
      nextCursor: null,
      loading: false,
      loaded: false,
      error: '',
      collapsed: false,
    }

    restoreCache()

    cacheSuspended = wasSuspended
  }

  restoreCache()

  if (cacheEnabled) {
    watch(
      [groups, currentProjectId],
      () => {
        if (!cacheSuspended && cached.value) {
          clearTimeout(cacheTimer)

          cacheTimer = setTimeout(saveCache, 200)
        }
      },
      { deep: true, flush: 'sync' },
    )

    watch(
      () => [
        preferences.agentUrl,
        preferences.agentToken,
        preferences.cliProvider,
      ],
      (values, previous) => {
        saveCache()

        cacheIdentity = projectListIdentity(...values)

        cacheText = ''

        if (
          preferences.unifiedWorkspace &&
          values[0] === previous[0] &&
          values[1] === previous[1]
        ) {
          saveCache()

          return
        }

        cacheSuspended = true

        reset()

        cacheSuspended = false
      },
      { flush: 'sync' },
    )

    onScopeDispose(saveCache)
  }

  return {
    groups,
    projectGroups,
    assistantWorkspaceGroup,
    cached,
    archives,
    archiveChange,
    loadArchives,
    applyUnarchived,
    runningIds,
    runningProgress,
    updateRunningProgress,
    completedConversations,
    finishedConversations,
    dismissCompletion,
    hasStopped,
    setRunning,
    applyStatus,
    markRead,
    clearRunning,
    applyMetadata,
    currentProjectId,
    selectProject,
    setAutomaticSelection,
    error,
    refreshing,
    refresh,
    add,
    load,
    upsert,
    remove,
    removeProject,
    toggle,
    reset,
  }
})

// #ifdef H5
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useProjectStore, import.meta.hot))
}
// #endif

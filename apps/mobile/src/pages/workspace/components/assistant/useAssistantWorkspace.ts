import { computed, ref, shallowReactive, watch, onScopeDispose } from 'vue'
import {
  assistantKnowledgeCaptureEditCapability,
  type AssistantTaskEdit,
  type AssistantTurn,
} from '@coder/protocol/assistant'
import type { useWorkspace } from '@/composables/useWorkspace'
import { usePreferencesStore } from '@/store/preferences'
import { modelSelectionEffort } from '@/services/modelSettings'
import { cliAccountLabel } from '@/services/cliProfiles'
import type {
  RemoteConversation,
  RemotePermissionMode,
} from '@coder/protocol/remote'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import {
  workspaceActions,
  WorkspaceCancelled,
} from '@/services/assistantWorkspace'
import {
  assistantSettings,
  type AssistantSettingsHost,
} from '@/services/assistantSettings'
import { preferencesStorageError } from '@/store/preferencesPersistence'
import { promptNameKey } from '@coder/protocol/promptLibrary'
import { automaticProvider } from '../../../../../../../packages/feature-catalog/src/automation'
import { compactConversation } from '@/services/assistantWorkspace'
import { describeUsage } from '@/services/usageWindows'
import { showDialog } from '@/services/dialog'
import { confirmProjectRemoval } from '@/services/project'
import {
  pickAttachments,
  type PickedAttachment,
} from '@/services/attachmentPicker'
import {
  workspaceCatalog,
  isDirectWorkspaceTask,
  automaticCalls,
  automaticWorkspaceCapability,
  automaticWorkspaceVersion,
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
  supportsWorkspacePermissions,
  workspaceDirectoriesCapability,
  workspaceDirectoriesVersion,
  projectRegistration,
  projectRename,
  workspaceProjectRenameCapability,
  workspaceProjectRenameVersion,
  workspaceKnowledgeCaptureCapability,
  workspaceKnowledgeCaptureVersion,
  workspaceProjectRemoveCapability,
  workspaceProjectRemoveVersion,
  workspaceManagementCapability,
  workspaceManagementVersion,
  workspaceModelCapability,
  assistantWorkProject,
  workspaceVersion,
  teamWorkspaceVersion,
} from '../../../../../../../packages/feature-catalog/src/workspace'
import { identifier, type AssistantClient } from './useAssistant'
import type { useKnowledgeImages } from '../knowledge/useKnowledgeImages'

interface ModelChoice {
  id: string
  effort: string
}

/** 绑定发起操作的工作区。日常操作按清单执行，其余等待用户确认。
 * @param client 当前助手。
 * @param workspace 原有会话和项目操作。
 * @param available 是否允许工作区操作。
 * @param showChat 显示已成功打开的聊天。
 * @param connections 当前可用接入的名称。
 * @param host 平台设置与知识库授权入口。
 * @param standalone 小R全能模式是否独立于项目对话。
 */
export function useAssistantWorkspace(
  client: AssistantClient,
  workspace: ReturnType<typeof useWorkspace>,
  available: () => boolean,
  showChat: () => void,
  connections: () => ApiConnection[] = () => [],
  host?: AssistantSettingsHost & {
    ensureKnowledge: (active: () => boolean) => Promise<boolean>
  },
  standalone: () => boolean = () => false,
) {
  const running = ref('')
  const progress = ref<number>()
  const automaticAttempts = shallowReactive(new Set<string>())
  const { projects, threads } = workspace
  const currentThread = computed(() => (standalone() ? null : threads.current))
  const currentProjectId = computed(() =>
    standalone()
      ? assistantWorkProject.id
      : currentThread.value?.projectId || projects.currentProjectId,
  )
  const preferences = usePreferencesStore()
  const modelEnabled = computed(
    () =>
      workspace.cliCapabilities?.value.includes(workspaceModelCapability) ===
      true,
  )
  const automaticEnabled = computed(
    () =>
      modelEnabled.value &&
      workspace.cliCapabilities.value.includes(automaticWorkspaceCapability),
  )
  const captureEditingEnabled = computed(
    () =>
      workspace.cliCapabilities?.value.includes(
        assistantKnowledgeCaptureEditCapability,
      ) === true,
  )
  const version = computed(() => {
    if (!automaticEnabled.value) {
      return modelEnabled.value ? workspaceVersion : teamWorkspaceVersion
    }
    const capabilities = workspace.cliCapabilities.value

    if (capabilities.includes(workspaceManagementCapability)) {
      return workspaceManagementVersion
    }

    if (capabilities.includes(workspaceProjectRemoveCapability)) {
      return workspaceProjectRemoveVersion
    }

    if (capabilities.includes(workspaceKnowledgeCaptureCapability)) {
      return workspaceKnowledgeCaptureVersion
    }

    if (capabilities.includes(workspaceProjectRenameCapability)) {
      return workspaceProjectRenameVersion
    }

    if (capabilities.includes(workspaceDirectoriesCapability)) {
      return workspaceDirectoriesVersion
    }

    if (capabilities.includes(workspacePermissionsCapability)) {
      return workspacePermissionsVersion
    }

    if (capabilities.includes(workspaceQueriesCapability)) {
      return workspaceQueriesVersion
    }

    if (capabilities.includes(threadUsageCapability)) {
      return threadUsageWorkspaceVersion
    }

    if (capabilities.includes(newProjectTaskCapability)) {
      return newProjectTaskVersion
    }

    return capabilities.includes(projectWorkspaceCapability)
      ? projectWorkspaceVersion
      : automaticWorkspaceVersion
  })
  const modelOptions = computed(() => {
    const provider = preferences.cliProvider
    const entries = workspace.modelCatalog?.value ?? []
    const current = entries.find((entry) => entry.provider === provider)

    return [
      {
        provider,
        models: workspace.models?.value.length
          ? workspace.models.value
          : (current?.models ?? []),
      },
      ...entries.filter(
        (entry) =>
          entry.provider !== provider &&
          !entry.dormant &&
          !entry.error &&
          (!entry.authentication || entry.authentication === 'authenticated'),
      ),
    ].flatMap((entry) => {
      const sourceLabel =
        connections().find((connection) => connection.id === entry.provider)
          ?.name || cliAccountLabel(entry.provider)

      return entry.models.map((model) => ({
        ...model,
        id: entry.provider + ':' + model.id,
        model: model.id,
        provider: entry.provider,
        displayName: model.name,
        sourceLabel,
        label: model.name + ' · ' + sourceLabel,
        defaultEffort: modelSelectionEffort(model) ?? model.defaultEffort,
      }))
    })
  })
  const defaultModel = computed(() => {
    const provider = preferences.cliProvider
    const profile = preferences.modelProfile(provider)
    const selected = modelOptions.value.find(
      (item) => item.provider === provider && item.model === profile.modelId,
    )

    return {
      modelProvider: provider,
      model: selected?.model,
      effort: selected?.efforts.includes(profile.effort)
        ? profile.effort
        : undefined,
    }
  })
  const suggestedModel = (turn: AssistantTurn) => {
    const name = turn.feature?.call.args.model

    if (typeof name !== 'string') {
      return undefined
    }
    const key = name.normalize('NFKC').toLowerCase()
    const exact = modelOptions.value.filter((item) =>
      [item.id, item.name, item.model, item.label].some(
        (value) => value.normalize('NFKC').toLowerCase() === key,
      ),
    )

    return exact.length === 1 ? exact[0] : undefined
  }
  let connection = 0
  let navigation = 0
  const issued = new Map<string, { projectId: string; threadId?: string }>()

  watch(
    [workspace.connected, client.owner],
    () => {
      connection++

      issued.clear()
    },
    { flush: 'sync' },
  )

  watch(
    [
      workspace.connected,
      client.owner,
      client.session,
      version,
      currentProjectId,
      () => currentThread.value?.id,
      standalone,
    ],
    () => {
      navigation++

      if (!workspace.connected.value) {
        client.featureContext.value = undefined

        return
      }
      const projectId = currentProjectId.value
      const threadId = currentThread.value?.id
      const context = {
        version: version.value,
        context: identifier(),
        ...(automaticEnabled.value && { projectId, threadId }),
      }

      issued.set(context.context, { projectId, threadId })

      client.featureContext.value = context
    },
    { immediate: true, flush: 'sync' },
  )

  onScopeDispose(() => {
    connection++

    client.featureContext.value = undefined
  })
  const owned = (turn: AssistantTurn) =>
    !!turn.workspace &&
    turn.workspace.version === version.value &&
    turn.session === client.session.value
  const current = (turn: AssistantTurn) => {
    if (!owned(turn)) {
      return false
    }
    const call = turn.feature?.call
    const tiedToChat = (turn.feature?.sequence ?? (call ? [call] : [])).some(
      ({ id, args }) =>
        [
          'thread.compact',
          'model.switch',
          'agent.switch',
          'thread.permission',
        ].includes(id) ||
        (['thread.status', 'thread.context', 'thread.usage'].includes(id) &&
          !args.project) ||
        (id === 'thread.knowledge' && args.target !== 'assistant') ||
        args.project === '当前' ||
        args.thread === '当前',
    )

    if (!tiedToChat) {
      return true
    }
    const target = issued.get(turn.workspace!.context) ?? {
      projectId: turn.workspace!.projectId,
      threadId: turn.workspace!.threadId,
    }

    return (
      target?.projectId === currentProjectId.value &&
      target?.threadId === currentThread.value?.id
    )
  }
  const decide = async (
    turn: AssistantTurn,
    accept: boolean,
    choice?: ModelChoice,
    taskEdits?: AssistantTaskEdit[],
    automatic = false,
    recoveringStop = false,
    permissionMode?: RemotePermissionMode,
    captureDraft?: ReturnType<ReturnType<typeof useKnowledgeImages>['draft']>,
  ) => {
    if (
      !(accept ? current(turn) : owned(turn)) ||
      !turn.workspace ||
      (turn.feature?.status !== 'pending' &&
        !(
          recoveringStop &&
          turn.feature?.status === 'running' &&
          turn.feature.call.id === 'thread.stop'
        )) ||
      running.value ||
      client.saving.value ||
      !available()
    ) {
      return
    }
    const { context } = turn.workspace
    const { call, sequence = [call] } = turn.feature
    const directTask = isDirectWorkspaceTask(sequence, turn.text)
    const ticket = connection
    const position = navigation
    const action = {
      kind: 'feature',
      target: turn.id,
      context,
      ...(automatic && { automatic: true }),
    } as const

    if (!accept) {
      await client.apply({ ...action, status: 'cancelled' })

      return
    }

    running.value = turn.id

    client.setSessionError(turn.session, '')
    let file: PickedAttachment | undefined
    let claimed = false
    const active = () =>
      ticket === connection &&
      position === navigation &&
      current(turn) &&
      available()
    const report = async (status: 'failed' | 'completed', detail: string) => {
      if (ticket !== connection) {
        return
      }

      if (
        !(await client.apply({
          kind: 'feature',
          target: turn.id,
          context,
          status,
          detail,
        })) &&
        ticket === connection
      ) {
        client.setSessionError(
          turn.session,
          detail + '。结果未同步，请先检查实际状态。',
        )
      }
    }

    try {
      const operation = turn.feature.call.id

      if (operation === 'knowledge.capture' && captureDraft) {
        if (!captureEditingEnabled.value) {
          throw new Error('当前电脑代理无法保存正文修改，请重新连接后确认')
        }
        const images = await captureDraft.upload()

        if (active()) {
          await client.apply({
            ...action,
            status: 'running',
            knowledgeCapture: {
              markdown: captureDraft.markdown,
              attachmentIds: images.map(({ id }) => id),
            },
          })
        }

        return
      }

      if (
        operation === 'knowledge.capture' &&
        call.args.saveAttachments === true
      ) {
        if (active()) {
          await client.apply({ ...action, status: 'running' })
        }

        return
      }

      const thread = operation === 'model.switch' ? threads.current : undefined
      let selection: {
        modelProvider?: typeof preferences.cliProvider
        model?: string
        effort?: string
      } = {
        model: workspace.model.value || undefined,
        effort: workspace.effort.value || undefined,
      }

      if (
        modelEnabled.value &&
        (operation === 'project.task' ||
          operation === 'thread.send' ||
          operation === 'model.switch')
      ) {
        const requested = choice?.id ?? suggestedModel(turn)?.id
        const selected = modelOptions.value.find(({ id }) => id === requested)

        if (requested ? !selected : !choice && turn.feature.call.args.model) {
          throw new Error('请重新选择会话模型，或选择跟随默认')
        }

        selection = selected
          ? {
              modelProvider: selected.provider,
              model: selected.model,
              effort: choice?.effort || selected.defaultEffort || undefined,
            }
          : defaultModel.value
      }

      if (operation === 'model.switch' && !thread) {
        throw new Error('请先打开要设置模型的会话')
      }
      const ensureKnowledge = async () => {
        if (!host || !(await host.ensureKnowledge(active))) {
          throw new WorkspaceCancelled()
        }

        if (!active()) {
          throw new Error('工作区已切换')
        }
      }
      const workspaceQueriesEnabled =
        version.value === workspaceQueriesVersion ||
        supportsWorkspacePermissions(version.value)
      const threadUsageEnabled =
        workspaceQueriesEnabled || version.value === threadUsageWorkspaceVersion
      const dispatchTask = async (
        projectId?: string,
        target?: RemoteConversation,
      ) => {
        const args = turn.feature!.call.args

        if (args.knowledge === true) {
          await ensureKnowledge()
        }

        if (target?.execution?.model && !choice && !args.model) {
          selection = {
            modelProvider: target.execution.provider,
            model: target.execution.model,
            effort: target.execution.effort,
          }
        }

        if (automatic && !selection.modelProvider) {
          selection = {
            ...selection,
            ...defaultModel.value,
          }
        }

        if (
          automatic &&
          !directTask &&
          (!selection.modelProvider ||
            !automaticProvider(selection.modelProvider, connections()))
        ) {
          throw new Error(
            '当前接入可能计费或不支持逐次审批，请先核对权限和费用。',
          )
        }

        if (
          !active() ||
          !(await client.apply({
            ...action,
            status: 'running',
            ...(projectId && { projectId }),
            ...(target && {
              threadId: target.id,
              agentId: preferences.threadPromptCategory(
                target.id,
                target.agentId,
              ),
            }),
            ...selection,
            ...(modelEnabled.value && taskEdits?.length && { taskEdits }),
            ...(permissionMode && { permissionMode }),
          }))
        ) {
          throw new Error('派发未确认，请先检查项目会话。')
        }
      }
      const catalog = workspaceCatalog(
        {
          scope: () => (active() ? context : null),
          allowed: () => active(),
          confirm: async (_, call) => {
            if (recoveringStop && call.id === 'thread.stop') {
              claimed = true

              return true
            }

            if (call.id === 'knowledge.import') {
              const files = await pickAttachments('file', {
                accept: '.zip,application/zip',
                multiple: false,
              })

              file = files[0]

              if (!file) {
                return false
              }

              if (!new RegExp('\\.zip$', 'i').test(file.name)) {
                throw new Error('请选择CodeR导出的知识库ZIP')
              }

              if (
                !active() ||
                !(
                  await showDialog({
                    title: '导入知识库',
                    content:
                      '将用「' +
                      file.name +
                      '」替换整库。现有资料会先备份，外部项目文件夹需重新添加。',
                    confirmText: '确认导入',
                  })
                ).confirm
              ) {
                return false
              }
            }

            if (!active()) {
              return false
            }

            // 此处先放行目标定位，再由对应操作领取执行。
            if (
              call.id === 'project.task' ||
              call.id === 'thread.send' ||
              call.id === 'project.remove' ||
              call.id === 'model.switch' ||
              call.id === 'agent.create' ||
              call.id === 'agent.update'
            ) {
              return true
            }

            claimed = await client.apply({ ...action, status: 'running' })

            return claimed
          },
        },
        workspaceActions({
          active,
          operationId: turn.id,
          threadUsageEnabled,
          workspaceQueriesEnabled,
          providerName: (provider) =>
            connections().find(({ id }) => id === provider)?.name ||
            cliAccountLabel(provider),
          ...assistantSettings(client, active, host),
          currentProject: currentProjectId.value,
          currentThread: currentThread.value,
          originalConversation: issued.get(context),
          compact: () =>
            compactConversation(
              threads.current,
              () => threads.compact(),
              active,
            ),
          setPermission: async (mode) => {
            if (!(await threads.setPermission(mode))) {
              throw new Error(threads.error || '请先打开可编辑的空闲会话')
            }
          },
          switchAgent: async (name) => {
            const entry = preferences.promptCategories.categories.find(
              (row) =>
                name && promptNameKey(row.name) === promptNameKey(name.trim()),
            )

            if (name && !entry) {
              throw new Error('没有找到这个智能体')
            }

            if (threads.current?.archived || threads.current?.readOnly) {
              throw new Error('当前会话只读')
            }

            await workspace.selectPromptCategory(entry?.id || '')

            if (preferencesStorageError.value) {
              throw new Error(preferencesStorageError.value)
            }

            if (workspace.currentPromptCategory.value !== (entry?.id || '')) {
              throw new Error('智能体未确认切换，请核对当前会话')
            }

            return '会话智能体 · ' + (entry?.name || '跟随默认')
          },
          status: (reportedModel, reportedContext) => {
            const current = threads.current
            const context = current?.context
            const snapshot = workspace.usage?.snapshot
            const existingQuota =
              !threadUsageEnabled &&
              current?.execution?.provider === preferences.cliProvider &&
              snapshot?.fetchedAt
                ? describeUsage(snapshot, preferences.cliProvider)
                : []
            const id =
              workspace.currentPromptCategory.value ||
              preferences.promptCategories.activeId

            return [
              current?.name || '新会话草稿',
              current?.running ? '执行中' : '空闲',
              '模型 · ' +
                (reportedModel ||
                  current?.execution?.model ||
                  workspace.model.value ||
                  '默认'),
              '智能体 · ' +
                (preferences.promptCategories.categories.find(
                  (row) => row.id === id,
                )?.name || '默认'),
              '知识库 · ' +
                (workspace.currentKnowledgeScope.value.length
                  ? '开启'
                  : '关闭'),
              reportedContext ??
                '上下文 · ' +
                  (context?.contextWindow
                    ? context.usedTokens + '/' + context.contextWindow
                    : current
                      ? '当前接入尚未返回用量'
                      : '尚未开启会话'),
              ...existingQuota,
            ].join('\n')
          },
          knowledge: async (enabled, assistant) => {
            if (enabled) {
              await ensureKnowledge()
            }

            if (assistant) {
              await client.setKnowledgeEnabled(enabled)

              if (client.knowledgeEnabled.value !== enabled) {
                throw new Error('小R知识库切换未成功')
              }
            } else {
              await workspace.setKnowledgeScope(enabled ? 'all' : [])

              if (
                (workspace.currentKnowledgeScope.value === 'all') !==
                enabled
              ) {
                throw new Error('会话知识库切换未成功')
              }
            }
          },
          confirmSkill: async (target, remove) =>
            (
              await showDialog({
                title: remove ? '删除技能' : '修改技能',
                content: remove
                  ? '将「' + target + '」和随附资源移入回收目录，继续吗？'
                  : '将修改「' + target + '」，继续吗？',
                confirmText: remove ? '确认删除' : '确认修改',
              })
            ).confirm,
          saveAgent: async () => {
            if (
              !active() ||
              !(await client.apply({ ...action, status: 'running' }))
            ) {
              throw new Error('保存未确认，请核对智能体库。')
            }
          },
          dispatch: (project, target) => dispatchTask(project.id, target),
          dispatchNewProject:
            turn.feature.sequence?.[0]?.id === 'project.add'
              ? () => dispatchTask()
              : undefined,
          saveModel: async () => {
            if (
              !thread ||
              !active() ||
              !(await client.apply({
                ...action,
                status: 'running',
                threadId: thread.id,
                projectId: thread.projectId,
                executionRevision: thread.executionRevision || 0,
                ...selection,
              }))
            ) {
              throw new Error('会话模型未确认保存，请重试')
            }
          },
          choose: (title, itemList) =>
            new Promise((resolve, reject) => {
              uni.showActionSheet({
                title,
                itemList,
                success: (result) => resolve(result.tapIndex),
                fail: (error) =>
                  reject(
                    new RegExp('cancel', 'i').test(error.errMsg)
                      ? new WorkspaceCancelled()
                      : new Error(error.errMsg),
                  ),
              })
            }),
          confirmArchive: async (project, title) =>
            (
              await showDialog({
                title: '确认归档会话',
                content: '要归档「' + project + '」中的「' + title + '」吗？',
                confirmText: '归档',
              })
            ).confirm,
          confirmProjectRemoval: async (project) => {
            if (!(await confirmProjectRemoval(project))) {
              return false
            }

            if (
              !active() ||
              !(await client.apply({ ...action, status: 'running' }))
            ) {
              throw new Error('移除操作未确认，请重新发起')
            }

            claimed = true

            return true
          },
          projectRemoved: (id, remaining) => {
            workspace.removeProject(id)

            projects.applyMetadata(remaining)
          },
          importedFile: () => file,
          progress: (value) => {
            progress.value = value
          },
          add: (project) => projects.add(project),
          start: async (id) => {
            if (!(await workspace.newThread(id))) {
              throw new Error('未打开草稿，请检查项目列表和连接状态')
            }

            if (ticket === connection) {
              showChat()
            }
          },
          open: async (item) => {
            if (!(await workspace.selectThread(item.projectId, item.id))) {
              throw new Error(threads.error || '无法进入会话')
            }

            if (ticket === connection) {
              showChat()
            }
          },
        }),
      )
      const plan = catalog.prepare(turn.feature.call)

      if (plan.definition.effect === 'read') {
        claimed = await client.apply({ ...action, status: 'running' })

        if (!claimed) {
          return
        }
      }
      const result = await plan.execute()

      if (claimed) {
        await report('completed', String(result))
      }
    } catch (error) {
      if (error instanceof WorkspaceCancelled) {
        if (ticket === connection) {
          await client.apply({
            kind: 'feature',
            target: turn.id,
            context,
            status: 'cancelled',
          })
        }

        return
      }
      const detail =
        error instanceof Error
          ? error.message
          : '操作结果未知，请先检查实际状态'

      if (claimed) {
        await report('failed', detail)
      } else if (ticket === connection) {
        client.setSessionError(turn.session, detail)
      }
    } finally {
      file?.dispose()

      running.value = ''

      progress.value = undefined
    }
  }

  const latestTurn = computed(() => {
    const turns = client.state?.value?.turns

    return turns?.[turns.length - 1]
  })

  /** 判断待执行任务是否仍会自动派发。
   * @param turn 需要显示操作入口的助手轮次。
   */
  function waitingForAutomaticDispatch(turn: AssistantTurn) {
    if (automaticAttempts.has(turn.id)) {
      return running.value === turn.id
    }

    if (
      turn.id !== latestTurn.value?.id ||
      !automaticEnabled.value ||
      !available() ||
      !current(turn) ||
      turn.workspace?.context !== client.featureContext.value?.context ||
      turn.feature?.status !== 'pending' ||
      !turn.completedAt
    ) {
      return false
    }

    const { call, sequence = [call] } = turn.feature
    const directTask = isDirectWorkspaceTask(sequence, turn.text)

    if (
      !directTask &&
      (turn.workspace?.review || !automaticCalls(sequence, turn.text))
    ) {
      return false
    }

    const requestedModel = suggestedModel(turn)
    const usesDefaultModel =
      call.id === 'project.task' && !call.args.thread && !call.args.model

    return (
      (!(call.args.model || call.id === 'model.switch') || !!requestedModel) &&
      (directTask ||
        (!usesDefaultModel && !requestedModel) ||
        automaticProvider(
          requestedModel?.provider ?? preferences.cliProvider,
          connections(),
        ))
    )
  }

  // 只尝试当前连接新收到的提议，失败后等待用户处理。
  watch(
    [
      latestTurn,
      client.saving,
      running,
      () => available(),
      automaticEnabled,
      () => client.featureContext.value?.context,
      () => preferences.cliProvider,
      () => modelOptions.value.map(({ id }) => id).join('\0'),
      () =>
        connections()
          .map(({ id, kind }) => id + ':' + kind)
          .join('\0'),
    ],
    ([turn, saving, busy]) => {
      if (
        !turn ||
        saving ||
        busy ||
        automaticAttempts.has(turn.id) ||
        !waitingForAutomaticDispatch(turn)
      ) {
        return
      }

      automaticAttempts.add(turn.id)

      void decide(turn, true, undefined, undefined, true)
    },
  )

  let stopRecoveryAttempted = ''

  watch(
    [
      () => {
        const turns = client.state?.value?.turns

        return turns?.[turns.length - 1]
      },
      client.saving,
      running,
      available,
    ],
    ([turn, saving, busy, connected]) => {
      if (
        !turn ||
        saving ||
        busy ||
        !connected ||
        turn.feature?.status !== 'running' ||
        turn.feature.call.id !== 'thread.stop' ||
        !turn.completedAt ||
        turn.workspace?.review ||
        turn.workspace?.context !== client.featureContext.value?.context ||
        !current(turn)
      ) {
        return
      }

      const attempt = String(connection) + ':' + turn.id

      if (stopRecoveryAttempted === attempt) {
        return
      }

      stopRecoveryAttempted = attempt

      void decide(turn, true, undefined, undefined, false, true)
    },
  )

  const openTask = async (turn: AssistantTurn) => {
    const task = turn.feature?.task

    if (
      !task?.projectId ||
      !task.threadId ||
      !available() ||
      running.value ||
      client.session.value !== turn.session
    ) {
      return
    }
    const ticket = connection

    running.value = turn.id

    try {
      const opened = await workspace.selectThread(task.projectId, task.threadId)

      if (ticket !== connection || client.session.value !== turn.session) {
        return
      }

      if (opened) {
        showChat()
      } else {
        client.setSessionError(
          turn.session,
          threads.error || '无法打开项目会话',
        )
      }
    } finally {
      running.value = ''
    }
  }

  const resumeTask = async (turn: AssistantTurn, choice?: ModelChoice) => {
    const task = turn.feature?.task
    const selected = modelOptions.value.find(({ id }) => id === choice?.id)

    if (
      !modelEnabled.value ||
      !task?.threadId ||
      !task.checkpoint ||
      !turn.workspace ||
      turn.session !== client.session.value ||
      turn.feature?.status !== 'failed' ||
      !available() ||
      running.value ||
      client.saving.value
    ) {
      return
    }

    if (choice?.id && !selected) {
      client.setSessionError(turn.session, '所选模型已不可用，请重新选择。')

      return
    }
    const execution = selected
      ? {
          modelProvider: selected.provider,
          model: selected.model,
          effort: choice?.effort || selected.defaultEffort || undefined,
        }
      : {
          modelProvider: task.execution?.provider,
          model: task.execution?.model,
          effort: task.execution?.effort,
        }

    if (
      !execution.modelProvider ||
      (task.block === 'quota' &&
        (!selected ||
          (selected.model === task.execution?.model &&
            selected.provider === task.execution?.provider)))
    ) {
      client.setSessionError(turn.session, '请先选择一个可用的新模型。')

      return
    }

    running.value = turn.id

    try {
      await client.apply({
        kind: 'feature',
        target: turn.id,
        context: turn.workspace.context,
        status: 'running',
        resumeTask: true,
        ...execution,
      })
    } finally {
      running.value = ''
    }
  }

  /** 保存用户在项目卡片上填写的名称。
   * @param turn 展示候选目录的消息。
   * @param index 用户点选的项目或目录的位置。
   * @param projectName 用户确认的项目显示名称。
   */
  async function saveProjectName(
    turn: AssistantTurn,
    index: number,
    projectName: string,
  ) {
    const feature = turn.feature
    const renaming = feature?.call.id === projectRename.id
    const project = feature?.projectsToRename?.[index]

    if (
      !current(turn) ||
      !available() ||
      running.value ||
      feature?.status !== 'pending' ||
      (renaming
        ? !project
        : feature.call.id !== projectRegistration.id ||
          !feature.directories?.[index])
    ) {
      return
    }

    await client.apply({
      kind: 'feature',
      target: turn.id,
      context: turn.workspace!.context,
      status: 'running',
      ...(renaming ? { projectId: project!.id } : { directoryIndex: index }),
      projectName,
    })
  }

  return {
    decide,
    saveProjectName,
    running,
    current,
    owned,
    progress,
    openTask,
    resumeTask,
    modelEnabled,
    captureEditingEnabled,
    taskPermissionsEnabled: computed(() =>
      supportsWorkspacePermissions(version.value),
    ),
    automaticEnabled,
    waitingForAutomaticDispatch,
    modelOptions,
    suggestedModel,
    refreshModels: workspace.refreshModelCatalog,
    mayCharge: (id: string) =>
      !automaticProvider(
        modelOptions.value.find((entry) => entry.id === id)?.provider ??
          preferences.cliProvider,
        connections(),
      ),
    hasThread: computed(() => Boolean(currentThread.value)),
    agents: computed(() => preferences.promptCategories.categories),
    modelsLoading: workspace.modelCatalogLoading,
  }
}
export type AssistantWorkspaceControl = ReturnType<typeof useAssistantWorkspace>

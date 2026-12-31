import { defineStore } from 'pinia'
import { preferencesStorageError } from './preferencesPersistence'
import {
  defaultConversationKnowledgeScope,
  type ConversationKnowledgeScope,
} from '@coder/protocol/personalKnowledge'
import type { RemoteUserSettings } from '../types/protocol'
import { DEFAULT_MODEL, DEFAULT_EFFORT } from '../services/modelSettings'
import {
  DEFAULT_THEME,
  type ThemeColor,
  type ThemeMode,
} from '../services/theme'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '../services/defaultInstructions'
import {
  normalizePromptCategories,
  type PromptCategories,
} from '../services/promptCategories'
import {
  defaultCliProfile,
  normalizeCliProfile,
  type CliProvider,
  type CliProfile,
} from '../services/cliProfiles'

export interface StoredModelSettings {
  modelId: string
  effort: string
  fast: boolean
}

export interface KnowledgeAnalysisSelection {
  modelId?: string
  effort?: string
  agentId?: string
}

export interface SavedConnection {
  url: string
  token: string
}

export interface WorkspaceRightPanelPreferences {
  memory: boolean
  prompts: boolean
  memoryCollapsed: boolean
  promptsCollapsed: boolean
}

export type WorkspaceEffect = 'default' | 'bright' | 'glass' | 'crystal'

export interface PreferencesState {
  unifiedWorkspace: boolean
  cliProvider: CliProvider
  cliProfiles: Record<CliProvider, CliProfile>
  agentUrl: string
  agentToken: string
  connectionAddresses: { local: string; relay: string }
  connectionHistory: SavedConnection[]
  modelId: string
  effort: string
  fast: boolean
  threadModelSettings: Record<string, Record<string, StoredModelSettings>>
  themeMode: ThemeMode
  themeColor: ThemeColor
  workspaceEffect: WorkspaceEffect
  codexUsageWarningEnabled: boolean
  mixedAnswerEnabled: boolean
  conciseAnswerEnabled: boolean
  assistantVisible: boolean
  assistantWorkspaceVisible: boolean
  completionNotificationsEnabled: boolean
  knowledgeRetrievalConfirmed: boolean
  chatKnowledgeEnabled: Record<string, boolean>
  knowledgeAnalysisSelections: Record<string, KnowledgeAnalysisSelection>
  richTextFormat: {
    modelId: string
    effort: string
    agentId?: string
  }
  codexUsageWarningCycles: Record<string, number>
  sidebarCollapsed: boolean
  sidebarWidths: { medium: number; expanded: number }
  rightPanel: WorkspaceRightPanelPreferences
  collapsedProjects: Record<string, string[]>
  completedThreads: Record<string, string[]>
  userSettings: RemoteUserSettings
  promptCategories: PromptCategories
  legacyPromptsMigrated: boolean
  threadPromptCategories: Record<string, Record<string, string>>
}

/** 统一管理可持久化的连接及界面配置，会话全文和运行状态仅留在内存。 */
export const usePreferencesStore = defineStore('preferences', {
  state: (): PreferencesState => ({
    unifiedWorkspace: false,
    cliProvider: 'codex',
    cliProfiles: {
      codex: defaultCliProfile('codex'),
      codex2: defaultCliProfile('codex2'),
      codex3: defaultCliProfile('codex3'),
      deepseek: defaultCliProfile('deepseek'),
      grok: defaultCliProfile('grok'),
      claude: defaultCliProfile('claude'),
      gemini: defaultCliProfile('gemini'),
    },
    agentUrl: '',
    agentToken: '',
    connectionAddresses: { local: '', relay: '' },
    connectionHistory: [],
    modelId: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
    fast: false,
    threadModelSettings: {},
    themeMode: DEFAULT_THEME,
    themeColor: 'default',
    workspaceEffect: 'default',
    codexUsageWarningEnabled: true,
    mixedAnswerEnabled: true,
    conciseAnswerEnabled: false,
    assistantVisible: true,
    assistantWorkspaceVisible: true,
    completionNotificationsEnabled: true,
    knowledgeRetrievalConfirmed: false,
    chatKnowledgeEnabled: {},
    knowledgeAnalysisSelections: {},
    richTextFormat: { modelId: '', effort: '' },
    codexUsageWarningCycles: {},
    sidebarCollapsed: false,
    sidebarWidths: { medium: 216, expanded: 256 },
    rightPanel: {
      memory: true,
      prompts: true,
      memoryCollapsed: false,
      promptsCollapsed: false,
    },
    collapsedProjects: {},
    completedThreads: {},
    userSettings: {
      customInstructions: DEFAULT_CUSTOM_INSTRUCTIONS,
      emailEnabled: false,
      emailAddress: '',
    },
    promptCategories: normalizePromptCategories(undefined),
    legacyPromptsMigrated: false,
    threadPromptCategories: {},
  }),
  getters: {
    /** 读取当前电脑的知识库偏好。未设置时沿用会话原有范围。 */
    chatKnowledgeScope: (state): ConversationKnowledgeScope | undefined => {
      const enabled = state.chatKnowledgeEnabled[state.agentUrl]

      if (typeof enabled === 'boolean') {
        return enabled ? 'all' : defaultConversationKnowledgeScope
      }
    },
    /** 非默认特效复用输入框和底栏的透明装饰层。 */
    glassEnabled: (state): boolean => state.workspaceEffect !== 'default',
    /** 两档玻璃共用模糊背景和材质底色。 */
    fullGlassEnabled: (state): boolean =>
      state.workspaceEffect === 'glass' || state.workspaceEffect === 'crystal',
    /** 为会话、草稿和模型配置生成 CLI 隔离键，保留旧 Codex 存储键。
     * @param state 当前连接地址与 CLI 选择。
     */
    agentContext: (state): string =>
      state.agentUrl +
      (state.unifiedWorkspace || state.cliProvider === 'codex'
        ? ''
        : '#' + state.cliProvider),
    /** 模型偏好仍按执行接入隔离，草稿与项目使用统一会话键。
     * @param state 当前电脑与执行接入。
     */
    modelContext: (state): string =>
      state.agentUrl +
      (state.cliProvider === 'codex' ? '' : '#' + state.cliProvider),
  },
  actions: {
    /** 保存当前电脑的新建及续聊知识库开关。
     * @param enabled 是否使用本机知识库。
     */
    setChatKnowledgeEnabled(enabled: boolean) {
      const previous = this.chatKnowledgeEnabled

      this.chatKnowledgeEnabled = {
        ...this.chatKnowledgeEnabled,
        [this.agentUrl]: enabled,
      }
      const error = preferencesStorageError.value

      if (error) {
        this.chatKnowledgeEnabled = previous

        throw new Error(error)
      }
    },
    /** 保存当前连接的画像分析选择，保留本次未编辑的字段。
     * @param selection 模型及推理强度，或智能体选择。
     */
    setKnowledgeAnalysisSelection(selection: KnowledgeAnalysisSelection) {
      this.knowledgeAnalysisSelections = {
        ...this.knowledgeAnalysisSelections,
        [this.agentUrl]: {
          ...this.knowledgeAnalysisSelections[this.agentUrl],
          ...selection,
        },
      }
    },
    /** 认证成功后保存地址和对应口令，最近使用的连接排在前面。
     * @param url 已通过认证的地址。
     * @param token 此地址对应的连接口令。
     */
    rememberConnection(url: string, token: string) {
      const entry = { url: url.trim(), token: token.trim() }

      this.connectionHistory = [
        entry,
        ...this.connectionHistory.filter((item) => item.url !== entry.url),
      ].slice(0, 20)
    },
    /** 删除本地连接记录，不断开当前连接。
     * @param url 要忘记的连接地址。
     */
    forgetConnection(url: string) {
      this.connectionHistory = this.connectionHistory.filter(
        (item) => item.url !== url,
      )
    },
    /** 读取目标 CLI 的模型偏好，活动配置使用当前已编辑的值。
     * @param provider 要读取的 CLI。
     */
    modelProfile(provider: CliProvider) {
      return normalizeCliProfile(
        provider === this.cliProvider
          ? this.$state
          : this.cliProfiles[provider],
        provider,
      )
    },
    /** 切换活动 CLI，保存各自模型默认值，共用连接地址和口令。
     * @param provider 目标 CLI。
     */
    activateCli(provider: CliProvider) {
      const previous = this.modelProfile(this.cliProvider)
      const next = this.modelProfile(provider)

      this.$patch((state) => {
        state.cliProfiles[state.cliProvider] = previous

        state.cliProfiles[provider] = next

        state.modelId = next.modelId

        state.effort = next.effort

        state.fast = next.fast

        state.cliProvider = provider
      })
    },
    /** 保存当前电脑的会话模型配置，不改变新会话默认值。
     * @param threadId 会话标识。
     * @param settings 模型、推理强度与 Fast 的完整配置。
     */
    setThreadModelSettings(threadId: string, settings: StoredModelSettings) {
      const agent = this.modelContext

      this.$patch((state) => {
        const saved = state.threadModelSettings[agent] || {}

        saved[threadId] = { ...settings }

        state.threadModelSettings[agent] = saved
      })
    },
    /** 读取会话固定的分类，空值表示跟随应用默认。
     * @param threadId 当前电脑中的会话标识。
     * @param sharedAgentId 电脑已保存的选择，旧会话可省略。
     */
    threadPromptCategory(threadId: string, sharedAgentId?: string) {
      const id =
        sharedAgentId ??
        this.threadPromptCategories[this.agentContext]?.[threadId]

      return this.promptCategories.categories.some(
        (category) => category.id === id,
      )
        ? id
        : ''
    },
    /** 立即保存当前会话的提示词选择。
     * @param threadId 当前电脑中的会话标识。
     * @param categoryId 所选分类标识，空串恢复跟随默认。
     */
    setThreadPromptCategory(threadId: string, categoryId: string) {
      if (
        !threadId ||
        (categoryId &&
          !this.promptCategories.categories.some(({ id }) => id === categoryId))
      ) {
        return
      }
      const choices = { ...this.threadPromptCategories[this.agentContext] }

      if (categoryId) {
        choices[threadId] = categoryId
      } else {
        delete choices[threadId]
      }

      this.threadPromptCategories[this.agentContext] = choices
    },
    /** 为提交时所属的会话解析智能体标识及提示词。
     * @param threadId 当前电脑中的会话标识。
     * @param sharedAgentId 电脑已保存的选择。
     */
    settingsForThread(threadId: string, sharedAgentId?: string) {
      return this.settingsForPromptCategory(
        this.threadPromptCategory(threadId, sharedAgentId),
      )
    },
    /** 读取分类对应的设置，空值或已删除的分类使用当前默认设置。
     * @param categoryId 所选提示词分类标识。
     */
    settingsForPromptCategory(categoryId: string) {
      const category = this.promptCategories.categories.find(
        ({ id }) => id === categoryId,
      )

      const agentId = category?.id ?? this.promptCategories.activeId

      return {
        ...this.userSettings,
        agentId,
        customInstructions:
          category && category.id !== this.promptCategories.activeId
            ? category.instructions
            : this.userSettings.customInstructions,
      }
    },
    /** 保存当前电脑的完成未读标识，点击会话后移除。
     * @param threadId 会话标识。
     * @param unread 是否保留完成蓝点。
     */
    setCompletedThread(threadId: string, unread: boolean) {
      const ids = this.completedThreads[this.agentContext] || []

      this.completedThreads[this.agentContext] = unread
        ? [...new Set([...ids, threadId])].slice(-500)
        : ids.filter((id) => id !== threadId)

      for (const key of Object.keys(this.completedThreads).slice(0, -8)) {
        delete this.completedThreads[key]
      }
    },
    /** 保存当前电脑的项目折叠状态，限制电脑及项目数量。
     * @param ids 当前收起的项目标识。
     */
    setCollapsedProjects(ids: string[]) {
      this.collapsedProjects[this.agentContext] = [...new Set(ids)].slice(
        0,
        500,
      )
      const keys = Object.keys(this.collapsedProjects)

      for (const key of keys.slice(0, Math.max(0, keys.length - 8))) {
        delete this.collapsedProjects[key]
      }
    },
  },
})

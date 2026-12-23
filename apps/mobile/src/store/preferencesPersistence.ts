import { getActivePinia } from 'pinia'
import { createPersistedStatePlugin, usePersistenceStore } from './persistence'
import { STORE_STORAGE_KEYS } from './storage'
import { readSetting } from '../services/platform'
import type { PreferencesState, StoredModelSettings } from './preferences'
import { toRef } from 'vue'
import {
  isCliProvider,
  normalizeCliProfile,
  type CliProvider,
  type CliProfile,
} from '../services/cliProfiles'
import { isApiProvider } from '@coder/protocol/apiConnections'
import { richTextFormatRequirementsLimit } from '@coder/protocol/richText'
import { normalizeThemeColor, normalizeThemeMode } from '../services/theme'
import {
  activePromptInstructions,
  normalizePromptCategories,
} from '../services/promptCategories'

export const preferencesStorageError = toRef(() => {
  const pinia = getActivePinia()

  return pinia ? usePersistenceStore(pinia).errors.preferences || '' : ''
})

/** 校验持久化偏好，损坏字段不传播到布局及连接状态。
 * @param value 从存储解析的旧配置对象。
 */
export function normalizePreferences(
  value: unknown,
): Partial<PreferencesState> {
  if (!value || typeof value !== 'object') {
    return {}
  }
  const state = value as Partial<PreferencesState> & {
    brightGlassEnabled?: unknown
  }
  const effect =
    state.workspaceEffect ??
    (state.brightGlassEnabled === true ? 'bright' : 'default')
  const promptCategories = normalizePromptCategories(
    state.promptCategories,
    state.userSettings?.customInstructions,
  )
  const availablePrompts = new Set(
    promptCategories.categories.map(({ id }) => id),
  )
  const threadPromptCategories = Object.fromEntries(
    Object.entries(state.threadPromptCategories || {}).flatMap(
      ([agent, threads]) => {
        if (!threads || typeof threads !== 'object' || Array.isArray(threads)) {
          return []
        }
        const valid = Object.entries(threads).filter(
          ([thread, category]) => thread && availablePrompts.has(category),
        )

        return valid.length ? [[agent, Object.fromEntries(valid)]] : []
      },
    ),
  )
  const cliProvider = isCliProvider(state.cliProvider)
    ? state.cliProvider
    : 'codex'
  const cliProfiles: Record<CliProvider, CliProfile> = {
    codex: normalizeCliProfile(state.cliProfiles?.codex, 'codex'),
    codex2: normalizeCliProfile(state.cliProfiles?.codex2, 'codex2'),
    codex3: normalizeCliProfile(state.cliProfiles?.codex3, 'codex3'),
    deepseek: normalizeCliProfile(state.cliProfiles?.deepseek, 'deepseek'),
    grok: normalizeCliProfile(state.cliProfiles?.grok, 'grok'),
    claude: normalizeCliProfile(state.cliProfiles?.claude, 'claude'),
    gemini: normalizeCliProfile(state.cliProfiles?.gemini, 'gemini'),
  }

  for (const [id, profile] of Object.entries(state.cliProfiles || {}).slice(
    0,
    105,
  )) {
    if (isApiProvider(id)) {
      cliProfiles[id] = normalizeCliProfile(profile, id)
    }
  }
  const activeProfile = normalizeCliProfile(
    { ...cliProfiles[cliProvider], ...state },
    cliProvider,
  )

  cliProfiles[cliProvider] = activeProfile
  const widths = state.sidebarWidths
  const collapsed: Record<string, string[]> = {}
  const completed: Record<string, string[]> = {}
  const threadModels: [string, Record<string, StoredModelSettings>][] = []

  if (
    state.threadModelSettings &&
    typeof state.threadModelSettings === 'object' &&
    !Array.isArray(state.threadModelSettings)
  ) {
    for (const [agent, sessions] of Object.entries(state.threadModelSettings)) {
      if (
        !sessions ||
        typeof sessions !== 'object' ||
        Array.isArray(sessions)
      ) {
        continue
      }

      const valid: [string, StoredModelSettings][] = []

      for (const [id, settings] of Object.entries(sessions)) {
        if (
          !id ||
          !settings ||
          typeof settings.modelId !== 'string' ||
          !settings.modelId ||
          typeof settings.effort !== 'string'
        ) {
          continue
        }

        valid.push([
          id,
          {
            modelId: settings.modelId.slice(0, 200),
            effort: settings.effort.slice(0, 30),
            fast: settings.fast === true,
          },
        ])
      }

      threadModels.push([agent, Object.fromEntries(valid)])
    }
  }

  if (state.completedThreads && typeof state.completedThreads === 'object') {
    for (const [key, ids] of Object.entries(state.completedThreads).slice(-8)) {
      if (Array.isArray(ids)) {
        completed[key] = [
          ...new Set(ids.filter((id) => typeof id === 'string')),
        ].slice(-500)
      }
    }
  }

  if (state.collapsedProjects && typeof state.collapsedProjects === 'object') {
    for (const [key, ids] of Object.entries(state.collapsedProjects).slice(
      -8,
    )) {
      if (Array.isArray(ids)) {
        collapsed[key] = [
          ...new Set(ids.filter((id) => typeof id === 'string')),
        ].slice(0, 500)
      }
    }
  }

  return {
    connectionHistory: Array.isArray(state.connectionHistory)
      ? state.connectionHistory
          .filter(
            (item, index, entries) =>
              item &&
              typeof item.url === 'string' &&
              new RegExp('^wss?:\\/\\/[^\\s/@?#]+(?:\\/[^\\s?#]*)?$').test(
                item.url,
              ) &&
              item.url.length <= 2048 &&
              typeof item.token === 'string' &&
              Boolean(item.token.trim()) &&
              item.token.length <= 2048 &&
              entries.findIndex((entry) => entry?.url === item.url) === index,
          )
          .slice(0, 20)
          .map(({ url, token }) => ({ url, token }))
      : [],
    agentUrl:
      typeof state.agentUrl === 'string' ? state.agentUrl.slice(0, 2048) : '',
    agentToken:
      typeof state.agentToken === 'string'
        ? state.agentToken.slice(0, 2048)
        : '',
    connectionAddresses: {
      local:
        typeof state.connectionAddresses?.local === 'string'
          ? state.connectionAddresses.local.slice(0, 2048)
          : '',
      relay:
        typeof state.connectionAddresses?.relay === 'string'
          ? state.connectionAddresses.relay.slice(0, 2048)
          : '',
    },
    ...activeProfile,
    cliProvider,
    cliProfiles,
    threadModelSettings: Object.fromEntries(threadModels),
    themeMode: normalizeThemeMode(state.themeMode),
    themeColor: normalizeThemeColor(state.themeColor),
    workspaceEffect:
      effect === 'bright' || effect === 'glass' || effect === 'crystal'
        ? effect
        : 'default',
    codexUsageWarningEnabled: state.codexUsageWarningEnabled !== false,
    mixedAnswerEnabled: state.mixedAnswerEnabled !== false,
    conciseAnswerEnabled: state.conciseAnswerEnabled === true,
    assistantVisible: state.assistantVisible !== false,
    assistantWorkspaceVisible: state.assistantWorkspaceVisible !== false,
    completionNotificationsEnabled:
      state.completionNotificationsEnabled !== false,
    knowledgeRetrievalConfirmed: state.knowledgeRetrievalConfirmed === true,
    knowledgeAnalysisSelections: Object.fromEntries(
      Object.entries(state.knowledgeAnalysisSelections || {}).flatMap(
        ([url, selection]) => {
          if (url.length > 2048 || !selection) {
            return []
          }

          const { modelId, effort, agentId } = selection

          return [
            [
              url,
              {
                ...(typeof modelId === 'string' &&
                  modelId && {
                    modelId: modelId.slice(0, 220),
                    effort:
                      typeof effort === 'string' ? effort.slice(0, 48) : '',
                  }),
                ...(typeof agentId === 'string' && {
                  agentId: agentId.slice(0, 64),
                }),
              },
            ],
          ]
        },
      ),
    ),
    richTextFormat: {
      ...(typeof state.richTextFormat?.agentId === 'string' && {
        agentId: state.richTextFormat.agentId.slice(0, 64),
      }),
      modelId:
        typeof state.richTextFormat?.modelId === 'string'
          ? state.richTextFormat.modelId.slice(0, 256)
          : '',
      effort:
        typeof state.richTextFormat?.effort === 'string'
          ? state.richTextFormat.effort.slice(0, 48)
          : '',
      requirements:
        typeof state.richTextFormat?.requirements === 'string'
          ? state.richTextFormat.requirements.slice(
              0,
              richTextFormatRequirementsLimit,
            )
          : '',
    },
    codexUsageWarningCycles: Object.fromEntries(
      Object.entries(state.codexUsageWarningCycles || {})
        .filter(
          ([key, reset]) =>
            key.length <= 2100 &&
            typeof reset === 'number' &&
            Number.isFinite(reset) &&
            reset > Date.now() / 1000,
        )
        .slice(-30),
    ),
    sidebarCollapsed: state.sidebarCollapsed === true,
    rightPanel: {
      memory: state.rightPanel?.memory !== false,
      prompts: state.rightPanel?.prompts !== false,
      memoryCollapsed: state.rightPanel?.memoryCollapsed === true,
      promptsCollapsed: state.rightPanel?.promptsCollapsed === true,
    },
    sidebarWidths: {
      medium:
        typeof widths?.medium === 'number' && Number.isFinite(widths.medium)
          ? Math.min(420, Math.max(180, widths.medium))
          : 216,
      expanded:
        typeof widths?.expanded === 'number' && Number.isFinite(widths.expanded)
          ? Math.min(420, Math.max(180, widths.expanded))
          : 256,
    },
    collapsedProjects: collapsed,
    completedThreads: completed,
    promptCategories,
    legacyPromptsMigrated: state.legacyPromptsMigrated === true,
    threadPromptCategories,
    userSettings: {
      customInstructions: activePromptInstructions(promptCategories),
      emailEnabled: state.userSettings?.emailEnabled === true,
      emailAddress:
        typeof state.userSettings?.emailAddress === 'string'
          ? state.userSettings.emailAddress.trim().slice(0, 254)
          : '',
    },
  }
}

/** Persist only normalized preference fields and preserve legacy storage keys. */
export const persistPreferences = createPersistedStatePlugin({
  preferences: {
    key: STORE_STORAGE_KEYS.preferences,
    normalize: normalizePreferences,
    fallback: () => ({ agentUrl: readSetting('codex-agent-url') }),
  },
})

import { onScopeDispose, ref, watch } from 'vue'
import type { RemoteUserSettings } from '../types/protocol'
import { transport } from '../services/transport'
import { validEmail } from '@coder/protocol/settings'
import { useMessageError } from './useMessageError'
import { normalizeCustomInstructions } from '../services/defaultInstructions'
import {
  activePromptInstructions,
  normalizePromptCategories,
  type PromptCategories,
} from '../services/promptCategories'

/** 管理设置草稿与发信服务检查，保存通过页面统一的偏好 Store 完成。
 * @param options 当前偏好、弹层状态、连接状态与保存回调。
 */
export function useUserSettings(options: {
  settings: () => RemoteUserSettings
  visible: () => boolean
  connected: () => boolean
  promptCategories?: () => PromptCategories | undefined
  saveDefaultPrompt?: (
    categories: PromptCategories,
    base: PromptCategories,
  ) => Promise<PromptCategories | undefined> | undefined
  save: (
    settings: RemoteUserSettings,
    automatic?: boolean,
    promptCategories?: PromptCategories,
    promptBase?: PromptCategories,
  ) => void
}) {
  const draft = ref<RemoteUserSettings>({ ...options.settings() })
  const promptDraft = ref(
    normalizePromptCategories(
      options.promptCategories?.(),
      draft.value.customInstructions,
    ),
  )
  let promptBase = normalizePromptCategories(promptDraft.value)
  const configured = ref(false)
  const loading = ref(false)
  const error = ref('')
  const configurationDirectory = ref('')
  const configurationFile = ref('')
  const desktopAvailable = ref(true)
  const desktopPetAvailable = ref(false)
  const dockerAvailable = ref(false)
  const openingConfiguration = ref(false)
  const configurationError = ref('')

  useMessageError(error)

  let revision = 0

  onScopeDispose(() => {
    revision++
  })

  /** 查看电脑端发信配置完整性，不向手机读取授权码。 */
  async function checkMail() {
    const ticket = ++revision

    configured.value = false

    configurationDirectory.value = ''

    configurationFile.value = ''

    desktopAvailable.value = true

    desktopPetAvailable.value = false

    dockerAvailable.value = false

    configurationError.value = ''

    loading.value = false

    if (!options.connected()) {
      return
    }

    loading.value = true

    try {
      const result = await transport.request<{
        configured: boolean
        defaultRecipient: string
        configurationDirectory?: string
        configurationFile?: string
        desktopAvailable?: boolean
        desktopPetAvailable?: boolean
        dockerAvailable?: boolean
      }>('settings.status')

      if (ticket === revision && options.visible()) {
        configured.value = result.configured

        desktopAvailable.value = result.desktopAvailable !== false

        desktopPetAvailable.value = result.desktopPetAvailable === true

        dockerAvailable.value = result.dockerAvailable === true

        configurationDirectory.value =
          typeof result.configurationDirectory === 'string'
            ? result.configurationDirectory
            : ''

        configurationFile.value =
          typeof result.configurationFile === 'string'
            ? result.configurationFile
            : ''

        if (
          !draft.value.emailAddress &&
          validEmail(result.defaultRecipient || '')
        ) {
          draft.value.emailAddress = result.defaultRecipient
        }
      }
    } catch {
      if (ticket === revision) {
        configurationError.value = '无法读取电脑配置，请重新获取或更新电脑代理'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  watch(
    options.visible,
    (visible) => {
      revision++

      loading.value = false

      configurationError.value = ''

      configurationDirectory.value = ''

      configurationFile.value = ''

      if (visible) {
        draft.value = { ...options.settings() }

        promptDraft.value = normalizePromptCategories(
          options.promptCategories?.(),
          draft.value.customInstructions,
        )

        promptBase = normalizePromptCategories(promptDraft.value)

        error.value = ''

        void checkMail()
      }
    },
    { immediate: true },
  )

  watch(options.connected, () => {
    if (options.visible()) {
      error.value = ''

      void checkMail()
    }
  })

  if (options.promptCategories) {
    watch(options.promptCategories, (value) => {
      if (
        options.visible() &&
        JSON.stringify(promptDraft.value) === JSON.stringify(promptBase)
      ) {
        promptBase = normalizePromptCategories(value)

        promptDraft.value = normalizePromptCategories(promptBase)
      }
    })
  }

  /** 校验启用邮件所需的邮箱和发信服务，关闭不受连接状态影响。
   * @param enabled 是否准备启用任务完成邮件。
   */
  function validateMail(enabled: boolean) {
    if (enabled && !validEmail(draft.value.emailAddress.trim())) {
      return '请输入有效的收信邮箱'
    }

    if (enabled && !configured.value) {
      return '请先连接电脑并配置发信服务'
    }

    return ''
  }

  /** 即时提交邮件开关，其他分类尚未保存的草稿保持原样。
   * @param enabled 用户选择的邮件通知开关状态。
   */
  function toggleEmail(enabled: boolean) {
    error.value = validateMail(enabled)

    if (error.value) {
      return
    }

    const settings = { ...options.settings(), emailEnabled: enabled }

    if (enabled) {
      settings.emailAddress = draft.value.emailAddress.trim().slice(0, 254)
    }

    draft.value.emailEnabled = enabled

    options.save(settings, true)
  }

  /** 即时保存默认智能体，保留已有智能体的其他草稿改动。
   * @param id 要设为默认的智能体标识。
   */
  async function setDefaultPrompt(id: string) {
    const base = promptBase
    const current = options.promptCategories?.() ?? base
    const selected = promptDraft.value.categories.find(
      (entry) => entry.id === id,
    )

    if (!selected || current.activeId === id) {
      return
    }

    const exists = current.categories.some((entry) => entry.id === id)
    const inBase = base.categories.some((entry) => entry.id === id)

    if (!exists && inBase) {
      error.value = '该智能体已在另一设备删除，请重新打开设置'

      return
    }

    const categories = exists
      ? current.categories
      : [...current.categories, selected]
    const next = normalizePromptCategories({ activeId: id, categories })

    if (next.activeId !== id) {
      error.value = '请先保存智能体的名称变更，再设为默认'

      return
    }

    error.value = ''
    const saved = await options.saveDefaultPrompt?.(next, current)

    if (saved && options.visible() && promptBase === base) {
      const added = saved.categories.find((entry) => entry.id === id)

      promptBase = normalizePromptCategories({
        activeId: saved.activeId,
        categories:
          added && !inBase ? [...base.categories, added] : base.categories,
      })

      promptDraft.value = { ...promptDraft.value, activeId: saved.activeId }
    }
  }

  /** 提交提示词草稿，智能体页沿用已保存的邮件设置。
   * @param promptsOnly 是否从提示词页提交。
   */
  function save(promptsOnly = false) {
    const mail = promptsOnly ? options.settings() : draft.value

    error.value = promptsOnly ? '' : validateMail(mail.emailEnabled)

    if (error.value) {
      return
    }

    const categories = options.promptCategories
      ? normalizePromptCategories(promptDraft.value)
      : undefined

    options.save(
      {
        customInstructions: categories
          ? activePromptInstructions(categories)
          : normalizeCustomInstructions(draft.value.customInstructions),
        emailEnabled: mail.emailEnabled,
        emailAddress: mail.emailAddress.trim().slice(0, 254),
      },
      undefined,
      categories,
      categories ? promptBase : undefined,
    )
  }

  /** 打开电脑上的配置目录，不将电脑密钥加载到手机表单。 */
  async function openConfiguration() {
    if (!options.connected() || openingConfiguration.value) {
      return
    }

    openingConfiguration.value = true

    configurationError.value = ''
    const ticket = revision

    try {
      await transport.request('settings.openConfiguration')
    } catch (cause) {
      if (ticket === revision) {
        configurationError.value =
          cause instanceof Error ? cause.message : '无法打开电脑配置目录'
      }
    } finally {
      openingConfiguration.value = false
    }
  }

  return {
    draft,
    promptDraft,
    configured,
    loading,
    error,
    save,
    setDefaultPrompt,
    toggleEmail,
    configurationDirectory,
    desktopAvailable,
    desktopPetAvailable,
    dockerAvailable,
    configurationFile,
    openingConfiguration,
    openConfiguration,
    configurationError,
    checkConfiguration: checkMail,
  }
}

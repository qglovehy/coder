import { validEmail } from '@coder/protocol/settings'
import { validResourceMonitor } from '@coder/protocol/computerMemory'
import {
  mailConfigurationError,
  type MailConfigurationStatus,
} from '@coder/protocol/mailConfiguration'
import {
  promptNameKey,
  type PromptCategories,
} from '@coder/protocol/promptLibrary'
import { activePromptInstructions } from './promptCategories'
import { taskPickerModels } from './taskModelPicker'
import { transport } from './transport'
import {
  usePreferencesStore,
  type PreferencesState,
} from '../store/preferences'
import {
  preferencesStorageError,
  normalizePreferences,
} from '../store/preferencesPersistence'
import { STORE_STORAGE_KEYS, storeStorage } from '../store/storage'
import type { AssistantClient } from '../pages/workspace/components/assistant/useAssistant'
import {
  changedGroup,
  settingFields,
  type SettingChanges,
  type SettingGroup,
  type SettingSection,
} from '../../../../packages/feature-catalog/src/settings'

export interface AssistantSettingsHost {
  open: (section: SettingSection) => void
  saveDefault: (
    next: PromptCategories,
    base: PromptCategories,
  ) => Promise<PromptCategories | undefined>
  phone: (changes?: SettingChanges) => Promise<SettingChanges>
  reminders: (value: boolean) => void
}

const remote = {
  startup: [
    'device.startupStatus',
    'device.setStartup',
    { startup: 'enabled' },
  ],
  desktop: [
    'device.desktopMode',
    'device.setDesktopMode',
    { desktopMode: 'enabled' },
  ],
  resources: [
    'device.resourceMonitorStatus',
    'device.setResourceMonitor',
    { resourceMonitor: 'enabled', intervalSeconds: 'intervalSeconds' },
  ],
  computer: [
    'device.serverProjectDirectory',
    'device.setServerProjectDirectory',
    { projectDirectory: 'path' },
  ],
  reminders: [
    'mail.configuration',
    'mail.configure',
    {
      recipient: 'recipient',
      temperatureReminderEnabled: 'temperatureReminderEnabled',
      batteryReminderEnabled: 'batteryReminderEnabled',
    },
  ],
  desktopPet: [
    'device.desktopPetStatus',
    'device.configureDesktopPet',
    {
      petName: 'name',
      petEnabled: 'enabled',
      color: 'color',
      glowColor: 'glowColor',
      glowEnabled: 'glowEnabled',
      motionEnabled: 'motionEnabled',
      blinkEnabled: 'blinkEnabled',
      scale: 'scale',
      opacity: 'opacity',
      layer: 'layer',
    },
  ],
} as const

/** 只读写清单列出的选项，不把授权码、密钥或配置全文带入助手历史。
 * @param client 小R设置接口。
 * @param active 发起设备是否仍在原工作区。
 * @param host 平台专用选项。
 */
export function assistantSettings(
  client: AssistantClient,
  active: () => boolean,
  host?: AssistantSettingsHost,
) {
  const prefs = usePreferencesStore()
  const check = () => {
    if (!active()) {
      throw new Error('工作区已切换，请重新发起')
    }
  }
  const agent = (name: string) => {
    const entry = prefs.promptCategories.categories.find(
      (row) =>
        !row.autoCreated &&
        promptNameKey(row.name) === promptNameKey(name.trim()),
    )

    if (!entry) {
      throw new Error('未找到可选智能体，请核对名称')
    }

    return entry.id
  }
  const agentName = (id?: string) =>
    prefs.promptCategories.categories.find((row) => row.id === id)?.name ||
    '默认'
  const local = (group: SettingGroup, state: PreferencesState) => {
    if (group === 'appearance') {
      return { themeColor: state.themeColor, themeMode: state.themeMode }
    }
    const {
      mixedAnswerEnabled,
      conciseAnswerEnabled,
      codexUsageWarningEnabled,
      rightPanel: { memory, prompts },
      userSettings: { emailAddress, emailEnabled },
    } = state

    return {
      memory,
      prompts,
      mixedAnswerEnabled,
      conciseAnswerEnabled,
      codexUsageWarningEnabled,
      emailEnabled,
      emailAddress,
    }
  }
  const verify = (changes: SettingChanges, result: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(changes)) {
      if (result[key] !== value) {
        throw new Error(
          '未确认保存「' +
            settingFields[key as keyof SettingChanges].description +
            '」，请查看设置',
        )
      }
    }
  }
  const remoteSettings = async (
    group: keyof typeof remote,
    changes?: SettingChanges,
  ) => {
    const [read, save, fields] = remote[group]
    const before = await transport.request<Record<string, unknown>>(read)

    check()

    if (
      !before ||
      before.supported === false ||
      (group === 'desktopPet' && before.available === false)
    ) {
      throw new Error('当前设备不支持该设置')
    }
    const patch: Record<string, unknown> = {}

    for (const [key, field] of Object.entries(fields)) {
      if (changes && Object.prototype.hasOwnProperty.call(changes, key)) {
        patch[field] = changes[key as keyof SettingChanges]
      }
    }
    let state = before

    if (changes) {
      if (group === 'resources') {
        const update = {
          enabled: before.enabled,
          intervalSeconds: before.intervalSeconds,
          ...patch,
        }

        if (!validResourceMonitor(update)) {
          throw new Error('请检查资源读取间隔')
        }

        Object.assign(patch, update)
      }

      if (group === 'reminders') {
        const current = before as unknown as MailConfigurationStatus
        const {
          host,
          port,
          user,
          from,
          recipient,
          batteryReminderEnabled,
          temperatureReminderEnabled,
        } = current
        const input = {
          host,
          port,
          user,
          from,
          recipient,
          batteryReminderEnabled,
          temperatureReminderEnabled,
          password: '',
          ...patch,
        }
        const problem = mailConfigurationError(input, current)

        if (problem) {
          throw new Error(problem)
        }

        Object.assign(patch, input)
      }

      if (group === 'startup' && before.busy) {
        throw new Error('开机设置正在保存，请稍后再试')
      }

      await transport.request(save, patch)

      check()

      state = await transport.request<Record<string, unknown>>(read)

      check()

      if (group === 'reminders') {
        host?.reminders(state.temperatureReminderEnabled === true)
      }
    }
    const result = Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [key, state[field]]),
    )

    if (changes) {
      verify(changes, result)
    }

    return result
  }
  const assistantValues = () => {
    const state = client.state.value

    if (!state) {
      throw new Error('无法读取小R设置')
    }

    return {
      displayName: client.displayName.value,
      assistantAgent: agentName(state.model.agentId),
      assistantModel: state.model.id || '默认',
      assistantEffort: state.model.effort || '默认',
    }
  }
  const readSettings = async (group: SettingGroup) => {
    check()
    let values: Record<string, unknown>
    switch (group) {
      case 'appearance':
      case 'workspace':
        values = local(group, prefs.$state)
        break
      case 'assistant':
        values = assistantValues()
        break
      case 'agents':
        values = { defaultAgent: agentName(prefs.promptCategories.activeId) }
        break
      case 'phone':
        values = (await host?.phone()) ?? {}
        break
      default:
        values = await remoteSettings(group)
    }

    return (
      Object.entries(values)
        .filter(([, value]) => value !== undefined)
        .map(
          ([key, value]) =>
            settingFields[key as keyof SettingChanges].description +
            ' · ' +
            (typeof value === 'boolean'
              ? value
                ? '开启'
                : '关闭'
              : !value
                ? '未设置'
                : [
                      'emailAddress',
                      'recipient',
                      'projectDirectory',
                      'petName',
                    ].includes(key)
                  ? '已设置'
                  : value),
        )
        .join('\n') || '当前设备没有可用选项'
    )
  }
  const saveSettings = async (changes: SettingChanges) => {
    const group = changedGroup(changes)

    check()
    switch (group) {
      case 'assistant': {
        const state = client.state.value

        if (!state) {
          throw new Error('无法读取小R设置')
        }
        const model = { ...state.model }

        if (changes.assistantModel) {
          const key = changes.assistantModel
          const matches = taskPickerModels(client.models.value).filter((item) =>
            [item.id, item.name, item.displayName].includes(key),
          )

          if (key !== '默认' && matches.length !== 1) {
            throw new Error('模型不存在或重名，请在小R设置中选择')
          }

          model.id = key === '默认' ? '' : matches[0].id

          model.effort = ''
        }

        if (changes.assistantAgent) {
          model.agentId =
            changes.assistantAgent === '默认'
              ? ''
              : agent(changes.assistantAgent)
        }

        if (changes.assistantEffort) {
          model.effort =
            changes.assistantEffort === '默认' ? '' : changes.assistantEffort
        }

        if (
          !(await client.apply({
            kind: 'model',
            model,
            displayName: changes.displayName,
          }))
        ) {
          throw new Error(client.error.value || '小R设置未保存')
        }

        check()
        const saved = assistantValues()

        verify(
          {
            ...changes,
            assistantModel: model.id || '默认',
            assistantEffort: model.effort || '默认',
          },
          saved,
        )
        break
      }
      case 'agents': {
        const base = prefs.promptCategories
        const activeId = agent(changes.defaultAgent!)

        if (activeId !== base.activeId) {
          const result = await host?.saveDefault({ ...base, activeId }, base)

          check()

          if (
            result?.activeId !== activeId ||
            prefs.userSettings.customInstructions !==
              activePromptInstructions(result)
          ) {
            throw new Error('默认智能体未确认保存')
          }
        }
        break
      }
      case 'phone': {
        if (!host) {
          throw new Error('当前设备不支持手机权限')
        }

        verify(changes, await host.phone(changes))
        break
      }
      case 'appearance':
      case 'workspace': {
        const before = local(group, prefs.$state)

        if (
          changes.emailAddress !== undefined &&
          !validEmail(changes.emailAddress)
        ) {
          throw new Error('请提供有效的收信邮箱')
        }

        if (
          changes.emailEnabled ||
          (changes.emailAddress &&
            prefs.userSettings.emailEnabled &&
            changes.emailEnabled !== false)
        ) {
          const status = await transport.request<{
            configured: boolean
            defaultRecipient?: string
          }>('settings.status')

          check()
          const address =
            changes.emailAddress ||
            prefs.userSettings.emailAddress ||
            status.defaultRecipient

          if (!status.configured || !address || !validEmail(address)) {
            throw new Error('请先配置发信服务和收信邮箱')
          }

          changes = { ...changes, emailAddress: address }
        }

        verify(before, local(group, prefs.$state))
        const patch = (fields: SettingChanges) =>
          prefs.$patch((state) => {
            const { memory, prompts, emailAddress, emailEnabled, ...rest } =
              fields

            Object.assign(state, rest)

            if (memory !== undefined) {
              state.rightPanel.memory = memory
            }

            if (prompts !== undefined) {
              state.rightPanel.prompts = prompts
            }

            if (emailAddress !== undefined) {
              state.userSettings.emailAddress = emailAddress
            }

            if (emailEnabled !== undefined) {
              state.userSettings.emailEnabled = emailEnabled
            }
          })

        patch(changes)

        try {
          if (preferencesStorageError.value) {
            throw new Error(preferencesStorageError.value)
          }
          const raw = storeStorage.read(STORE_STORAGE_KEYS.preferences)

          if (!raw) {
            throw new Error('未找到已保存的设置')
          }

          verify(
            changes,
            local(
              group,
              normalizePreferences(JSON.parse(raw)) as PreferencesState,
            ),
          )
        } catch (error) {
          patch(before)
          throw error
        }
        break
      }
      default:
        await remoteSettings(group, changes)
    }

    return '已保存并核对设置。'
  }

  return { readSettings, saveSettings, openSettings: host?.open }
}

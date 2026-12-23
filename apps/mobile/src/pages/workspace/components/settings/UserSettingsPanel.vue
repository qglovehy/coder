<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { assistantWorkspaceLabel } from '@coder/protocol/assistant'
import type { RemoteBattery, RemoteUserSettings } from '@/types/protocol'
import type { PromptCategories } from '@/services/promptCategories'
import { useUserSettings } from '@/composables/useUserSettings'
import { useAgentStartup } from '@/composables/useAgentStartup'
import type { AgentStartupStatus } from '@coder/protocol/agentStartup'
import { useUninstaller } from '@/composables/useUninstaller'
import { transport } from '@/services/transport'
import {
  canOpenUninstaller,
  navigateToUninstaller,
  prepareUninstallerNavigation,
} from '@/services/uninstaller'
import { useTheme } from '@/composables/useTheme'
import { usePreferencesStore } from '@/store/preferences'
import { usePhoneNotificationSettings } from '@/composables/usePhoneNotificationSettings'
import {
  THEME_COLOR_OPTIONS,
  themeAccent,
  type ThemeMode,
} from '@/services/theme'
import type { useScreenshotSuggestion } from '@/composables/useScreenshotSuggestion'
import { useAppLockStore } from '@/store/appLock'
import { isAndroidApp } from '@/services/platform'
import {
  openAttachmentPermissionSettings,
  showFileAccessGuide,
} from '@/services/attachmentPermissions'
import { message } from '@/services/message'
import ComputerConfigurationCard from './ComputerConfigurationCard.vue'
import ServerProjectDirectoryCard from './ServerProjectDirectoryCard.vue'
// #ifdef H5
import DockerBackupCard from './DockerBackupCard.vue'
// #endif
import CliUpdatesCard from './CliUpdatesCard.vue'
import KnowledgeEmbeddingCard from './KnowledgeEmbeddingCard.vue'
import SpeechSettingsCard from './SpeechSettingsCard.vue'
import PromptSettingsSection from './PromptSettingsSection.vue'
import MailConfigurationCard from './MailConfigurationCard.vue'
import ActivityLogPanel from './ActivityLogPanel.vue'
import ResourceMonitorSetting from './ResourceMonitorSetting.vue'
import type { useComputerMemory } from '@/composables/useComputerMemory'
import type {
  WorkspaceEffect,
  WorkspaceRightPanelPreferences,
} from '@/store/preferences'
import AssistantMark from '../assistant/AssistantMark.vue'
import StorageMigrationCard from './StorageMigrationCard.vue'
import SkillSettingsSection from './SkillSettingsSection.vue'
import ArchivedSessionsSection from './ArchivedSessionsSection.vue'
import type { useSkillManagement } from '@/composables/useSkillManagement'
// #ifdef H5
import DesktopPetSettings from './DesktopPetSettings.vue'
// #endif

const props = defineProps<{
  settings: RemoteUserSettings
  promptCategories?: PromptCategories
  visible: boolean
  initialSection?: SettingsSection
  assistantName?: string
  assistantAvatar?: string
  assistantVisible?: boolean
  assistantWorkspaceVisible?: boolean
  desktopModeAvailable?: boolean
  storageMigrationAvailable?: boolean
  connected: boolean
  saving?: boolean
  saveDefaultPrompt?: (
    categories: PromptCategories,
    base: PromptCategories,
  ) => Promise<PromptCategories | undefined>
  battery?: RemoteBattery | null
  configurationRevision?: number
  codexUsageWarningEnabled?: boolean
  screenshot: ReturnType<typeof useScreenshotSuggestion>
  resourceMonitor?: ReturnType<typeof useComputerMemory>
  rightPanel?: WorkspaceRightPanelPreferences
  mixedAnswerEnabled?: boolean
  conciseAnswerEnabled?: boolean
  skillManagement?: ReturnType<typeof useSkillManagement>
}>()
const emit = defineEmits<{
  save: [
    settings: RemoteUserSettings,
    automatic?: boolean,
    promptCategories?: PromptCategories,
    promptBase?: PromptCategories,
  ]
  configureSpeech: []
  configureMail: []
  requestUninstall: []
  openDockerUninstall: []
  toggleCodexUsageWarning: [enabled: boolean]
  updateRightPanel: [section: 'memory' | 'prompts', enabled: boolean]
  toggleMixedAnswer: [enabled: boolean]
  toggleConciseAnswer: [enabled: boolean]
  toggleAssistant: [visible: boolean]
  toggleAssistantWorkspace: [visible: boolean]
}>()
const categories = [
  { value: 'appearance', label: '外观', icon: 'eye' },
  { value: 'assistant', label: '小R同学' },
  // #ifdef H5
  { value: 'desktopPet', label: '桌面宠物', icon: 'desktop-pet' },
  // #endif
  { value: 'features', label: '功能', icon: 'tool-settings' },
  { value: 'instructions', label: '智能体', icon: 'file' },
  { value: 'skills', label: '技能', icon: 'plugin' },
  { value: 'archives', label: '归档会话', icon: 'clock' },
  { value: 'logs', label: '日志', icon: 'archive' },
  { value: 'cli', label: '工具', icon: 'terminal' },
  { value: 'backup', label: '备份与恢复', icon: 'backup' },
  { value: 'storage', label: '存储迁移', icon: 'archive' },
  { value: 'computer', label: '配置', icon: 'settings' },
] as const
type SettingsSection = (typeof categories)[number]['value']
const section = ref<SettingsSection>('appearance')
const scroll = ref<InstanceType<typeof AppScrollView> | null>(null)
const promptSettings = ref<InstanceType<typeof PromptSettingsSection> | null>(
  null,
)
const startupVisible = computed(
  () =>
    props.visible && (section.value === 'features' || section.value === 'cli'),
)
const startup = useAgentStartup({
  visible: () => startupVisible.value,
  connected: () => props.connected,
  busy: () => false,
  request: (action, payload) =>
    transport.request<AgentStartupStatus>(action, payload),
})

const desktop = ref<{ supported: boolean; enabled: boolean }>()
const desktopBusy = ref(false)
const desktopError = ref('')
let desktopRevision = 0

/** 同步桌面模式并忽略过期响应。
 * @param enabled 是否启用该功能。
 */
async function syncDesktop(enabled?: boolean) {
  if (desktopBusy.value || !props.connected) {
    return
  }
  const revision = desktopRevision

  desktopBusy.value = true

  desktopError.value = ''

  try {
    const result = await transport.request<{
      supported: boolean
      enabled: boolean
      browserMissing?: boolean
    }>(
      enabled === undefined ? 'device.desktopMode' : 'device.setDesktopMode',
      enabled === undefined ? undefined : { enabled },
    )

    if (revision === desktopRevision) {
      desktop.value = result

      if (result.browserMissing) {
        message.warning(
          '未检测到 Chrome 或 Edge 浏览器，请安装后再开启桌面模式',
        )
      }
    }
  } catch {
    if (revision === desktopRevision) {
      desktopError.value = '无法确认桌面模式，请重新读取'
    }
  } finally {
    if (revision === desktopRevision) {
      desktopBusy.value = false
    }
  }
}

watch(
  () =>
    props.visible &&
    section.value === 'features' &&
    props.connected &&
    props.desktopModeAvailable,
  (active) => {
    desktopRevision++

    desktop.value = undefined

    desktopBusy.value = false

    desktopError.value = ''

    if (active) {
      void syncDesktop()
    }
  },
  { immediate: true },
)

const theme = useTheme()
const preferences = usePreferencesStore()
const appLock = useAppLockStore()
const nativeAttachments = isAndroidApp()
const phoneNotifications = usePhoneNotificationSettings()
const themeOptions: { value: ThemeMode; label: string }[] = [
  { value: 'light', label: '明亮' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
]
const effectOptions: { value: WorkspaceEffect; label: string }[] = [
  { value: 'default', label: '默认' },
  { value: 'bright', label: '柔光磨砂' },
  { value: 'glass', label: '玻璃质感' },
  { value: 'crystal', label: '晶莹玻璃' },
]
const form = useUserSettings({
  settings: () => props.settings,
  visible: () => props.visible,
  connected: () => props.connected,
  promptCategories: () => props.promptCategories,
  saveDefaultPrompt: (categories, base) =>
    props.saveDefaultPrompt?.(categories, base),
  save: (settings, automatic, categories, base) =>
    emit('save', settings, automatic, categories, base),
})
const dockerAvailable = computed(() => form.dockerAvailable.value)
const backupAvailable = computed(() => {
  // #ifdef H5
  if (dockerAvailable.value) {
    return true
  }

  // #endif
  return false
})
const visibleCategories = computed(() =>
  categories.filter(
    ({ value }) =>
      (value !== 'skills' || props.skillManagement) &&
      (value !== 'storage' || props.storageMigrationAvailable) &&
      (value !== 'backup' ||
        backupAvailable.value ||
        section.value === 'backup') &&
      (value !== 'desktopPet' ||
        form.desktopPetAvailable.value ||
        section.value === 'desktopPet'),
  ),
)
const uninstallAvailable = computed(() =>
  canOpenUninstaller(dockerAvailable.value || !form.desktopAvailable.value),
)
const uninstaller = useUninstaller({
  connected: () => props.connected,
  visible: () => props.visible,
  available: () => uninstallAvailable.value,
  request: () => transport.request<{ url: string }>('device.openUninstaller'),
  navigate: navigateToUninstaller,
  prepareNavigation: () =>
    prepareUninstallerNavigation(!form.desktopAvailable.value),
})

/** Docker 卸载交由宿主机执行，其他平台沿用各自的卸载页。 */
function openUninstall() {
  if (!props.visible || !props.connected || !uninstallAvailable.value) {
    return
  }

  if (dockerAvailable.value) {
    emit('openDockerUninstall')

    return
  }

  return uninstaller.open()
}

defineExpose({ openUninstall })

watch(
  () => props.configurationRevision,
  () => {
    if (props.visible) {
      void form.checkConfiguration()
    }
  },
)

/** 切换设置分类并将右侧内容滚回顶部。
 * @param value 用户选择的设置分类标识。
 */
async function selectCategory(value: SettingsSection) {
  section.value =
    value === 'storage' && !props.storageMigrationAvailable
      ? 'appearance'
      : value

  await nextTick()

  await scroll.value?.scrollTo?.(0)
}

watch(
  [() => props.visible, () => props.initialSection],
  ([visible, initialSection]) => {
    if (visible) {
      void selectCategory(initialSection ?? 'appearance')
    }
  },
  { immediate: true },
)

watch(
  () => props.storageMigrationAvailable,
  (available) => {
    if (!available && section.value === 'storage') {
      void selectCategory('appearance')
    }
  },
)

/** 进入安装包权限设置，无法打开时保留明确错误，不把宿主文件权限当作已授权。 */
function openFileSettings() {
  try {
    openAttachmentPermissionSettings()
  } catch (error) {
    message.warning(error instanceof Error ? error.message : '无法打开权限设置')
  }
}

/** 保存设置前校验并加入正在填写的新智能体。 */
function saveSettings() {
  const promptsOnly = section.value === 'instructions'

  if (promptsOnly && promptSettings.value?.applyNewPrompt() === false) {
    return
  }

  form.save(promptsOnly)
}
</script>

<template>
  <view class="user-settings-panel" role="region" aria-label="应用与电脑设置">
    <view class="settings-categories" aria-label="设置分类">
      <button
        v-for="category in visibleCategories"
        :key="category.value"
        hover-class="none"
        class="settings-category text-button"
        :aria-label="
          category.value === 'assistant'
            ? assistantName || category.label
            : category.label
        "
        :aria-pressed="section === category.value"
        :data-tooltip="
          category.value === 'assistant'
            ? assistantName || category.label
            : category.label
        "
        @click="selectCategory(category.value)"
      >
        <AssistantMark
          v-if="category.value === 'assistant'"
          class="settings-category-avatar"
          :avatar="assistantAvatar"
        />
        <AppIcon v-else :name="category.icon" :size="16" />

        <text class="settings-category-label">{{
          category.value === 'assistant'
            ? assistantName || category.label
            : category.label
        }}</text>
      </button>
    </view>

    <view class="settings-body">
      <PromptSettingsSection
        v-show="section === 'instructions'"
        ref="promptSettings"
        v-model="form.promptDraft.value"
        class="settings-prompts"
        :visible="visible && section === 'instructions'"
        :connected="connected"
        :saving="saving"
        :default-id="promptCategories?.activeId"
        @set-default="form.setDefaultPrompt"
      />

      <SkillSettingsSection
        v-if="visible && section === 'skills' && skillManagement"
        class="settings-list-section"
        :management="skillManagement"
      />

      <ArchivedSessionsSection
        v-if="visible && section === 'archives'"
        class="settings-list-section"
        :connected="connected"
      />

      <AppScrollView
        v-show="!['instructions', 'skills', 'archives'].includes(section)"
        ref="scroll"
        scroll-y
        class="settings-scroll"
      >
        <view class="settings-content">
          <template v-if="visible && section === 'assistant'">
            <view class="settings-toggle-row">
              <text class="settings-label"
                >在侧栏显示{{ assistantName || '小R同学' }}</text
              >
              <AppSwitch
                :model-value="assistantVisible !== false"
                :label="'在侧栏显示' + (assistantName || '小R同学')"
                @update:model-value="emit('toggleAssistant', $event)"
              />
            </view>
            <view class="settings-toggle-row">
              <text class="settings-label"
                >在侧栏显示{{ assistantWorkspaceLabel(assistantName) }}</text
              >
              <AppSwitch
                :model-value="assistantWorkspaceVisible !== false"
                :label="'在侧栏显示' + assistantWorkspaceLabel(assistantName)"
                @update:model-value="emit('toggleAssistantWorkspace', $event)"
              />
            </view>
            <view class="settings-toggle-row">
              <text class="settings-label">右上角会话完成通知</text>
              <AppSwitch
                v-model="preferences.completionNotificationsEnabled"
                label="右上角会话完成通知"
              />
            </view>
            <slot name="assistant" />
          </template>
          <!-- #ifdef H5 -->
          <DesktopPetSettings
            v-if="visible && section === 'desktopPet'"
            :connected="connected"
            :battery="battery"
          />
          <!-- #endif -->

          <ActivityLogPanel
            v-show="section === 'logs'"
            :visible="visible && section === 'logs'"
            :connected="connected"
          />

          <KnowledgeEmbeddingCard
            v-if="visible && section === 'cli'"
            :connected="connected"
          />
          <CliUpdatesCard
            v-show="section === 'cli'"
            :visible="visible && section === 'cli'"
            :connected="connected"
            :server-mode="!form.desktopAvailable.value"
            :startup-busy="startup.state.value?.busy"
          />

          <StorageMigrationCard
            v-if="visible && section === 'storage' && storageMigrationAvailable"
            :connected="connected"
          />

          <!-- #ifdef H5 -->
          <DockerBackupCard
            v-if="backupAvailable || section === 'backup'"
            v-show="section === 'backup'"
            :connected="connected && backupAvailable"
          />
          <!-- #endif -->

          <ServerProjectDirectoryCard
            v-if="visible && section === 'computer' && dockerAvailable"
            :connected="connected"
          />

          <ComputerConfigurationCard
            v-show="section === 'computer'"
            :directory="form.configurationDirectory.value"
            :file="form.configurationFile.value"
            :connected="connected"
            :loading="form.loading.value"
            :opening="form.openingConfiguration.value"
            :desktop-available="form.desktopAvailable.value"
            :uninstall-available="uninstallAvailable"
            :uninstalling="uninstaller.busy.value"
            :error="uninstaller.error.value || form.configurationError.value"
            @open="form.openConfiguration"
            @uninstall="emit('requestUninstall')"
            @retry="form.checkConfiguration"
          />

          <view
            v-show="section === 'appearance'"
            class="settings-field appearance-settings"
            role="region"
            aria-label="外观设置"
          >
            <text class="settings-label">外观主题</text>

            <AppSegmentedControl
              :model-value="theme.mode.value"
              :options="themeOptions"
              label="外观主题"
              @update:model-value="theme.setMode"
            />

            <view class="settings-field theme-color-field">
              <text class="settings-label">主题颜色</text>

              <view class="theme-colors" role="group" aria-label="主题颜色">
                <button
                  v-for="color in THEME_COLOR_OPTIONS"
                  :key="color.value"
                  class="theme-color text-button workspace-surface-control"
                  hover-class="none"
                  role="button"
                  tabindex="0"
                  :aria-pressed="theme.color.value === color.value"
                  :style="{
                    '--theme-swatch': themeAccent(
                      theme.name.value,
                      color.value,
                    ),
                  }"
                  @click="theme.setColor(color.value)"
                  @keydown.enter.prevent="theme.setColor(color.value)"
                  @keydown.space.prevent="theme.setColor(color.value)"
                >
                  <view class="theme-color-swatch" aria-hidden="true" />

                  <text class="theme-color-label">{{ color.label }}</text>

                  <AppIcon
                    v-if="theme.color.value === color.value"
                    name="check"
                    :size="14"
                    class="theme-color-check"
                  />
                </button>
              </view>
            </view>

            <view class="settings-field">
              <text class="settings-label">特效效果</text>
              <AppSegmentedControl
                v-model="preferences.workspaceEffect"
                :options="effectOptions"
                label="特效效果"
              />
              <text class="settings-note"
                >应用于全能模式的聊天、引导列表、知识库和各面板</text
              >
            </view>
          </view>

          <view v-show="section === 'features'" class="settings-features">
            <view class="settings-group" role="group" aria-label="电脑服务">
              <text class="settings-group-heading">电脑服务</text>

              <view class="settings-field">
                <view class="settings-toggle-row">
                  <view class="settings-toggle-copy">
                    <text class="settings-label">开机自启动</text>

                    <text class="settings-note">{{
                      !connected
                        ? '连接电脑后查看自启动设置'
                        : startup.loading.value
                          ? '正在读取电脑自启动状态…'
                          : startup.state.value?.busy
                            ? '正在设置，请在电脑确认可能出现的管理员提示…'
                            : startup.state.value?.message ||
                              '尚未获取自启动状态'
                    }}</text>
                  </view>

                  <AppSwitch
                    :model-value="Boolean(startup.state.value?.enabled)"
                    :disabled="
                      !connected ||
                      !startup.state.value?.supported ||
                      startup.loading.value ||
                      startup.state.value?.busy
                    "
                    label="开机自启动"
                    @update:model-value="startup.toggle"
                  />
                </view>

                <text
                  v-if="startup.error.value"
                  class="error-text"
                  role="alert"
                  >{{ startup.error.value }}</text
                >

                <button
                  v-if="startup.error.value && startup.state.value?.enabled"
                  class="settings-test settings-retry"
                  :disabled="
                    startup.state.value.busy ||
                    startup.loading.value ||
                    !connected
                  "
                  @click="startup.retry"
                >
                  重试启动服务
                </button>

                <button
                  v-if="
                    connected && !startup.state.value && !startup.loading.value
                  "
                  class="settings-test settings-retry"
                  @click="startup.read"
                >
                  重新读取自启动状态
                </button>
              </view>
              <view
                v-if="desktop?.supported || desktopError"
                class="settings-field"
              >
                <view class="settings-toggle-row">
                  <view class="settings-toggle-copy">
                    <text class="settings-label">桌面模式</text>
                    <text class="settings-note"
                      >需要安装 Chrome 或 Edge
                      浏览器。开启后，双击桌面快捷方式将在独立窗口中打开。</text
                    >
                  </view>
                  <AppSwitch
                    label="桌面模式"
                    :model-value="!!desktop?.enabled"
                    :disabled="desktopBusy || !desktop || !!desktopError"
                    @update:model-value="syncDesktop"
                  />
                </view>
                <button
                  v-if="desktopError"
                  class="settings-test settings-retry"
                  @click="syncDesktop()"
                >
                  {{ desktopError }}
                </button>
              </view>
            </view>

            <view class="settings-group" role="group" aria-label="工作区">
              <text class="settings-group-heading">工作区</text>

              <ResourceMonitorSetting
                v-if="resourceMonitor"
                :monitor="resourceMonitor"
              />

              <view v-if="rightPanel" class="settings-toggle-row">
                <text class="settings-label">常驻内存监控</text>

                <AppSwitch
                  :model-value="rightPanel.memory"
                  label="常驻内存监控"
                  @update:model-value="
                    emit('updateRightPanel', 'memory', $event)
                  "
                />
              </view>

              <view v-if="rightPanel" class="settings-toggle-row">
                <text class="settings-label">智能体切换</text>

                <AppSwitch
                  :model-value="rightPanel.prompts"
                  label="智能体切换"
                  @update:model-value="
                    emit('updateRightPanel', 'prompts', $event)
                  "
                />
              </view>

              <view class="settings-toggle-row">
                <view class="settings-toggle-copy">
                  <text class="settings-label">混排答复</text>
                  <text class="settings-note"
                    >开启后会增加一定的 Token 消耗</text
                  >
                </view>
                <AppSwitch
                  :model-value="mixedAnswerEnabled === true"
                  label="混排答复"
                  @update:model-value="emit('toggleMixedAnswer', $event)"
                />
              </view>

              <view class="settings-toggle-row">
                <text class="settings-label">简要答复</text>

                <AppSwitch
                  :model-value="conciseAnswerEnabled === true"
                  label="简要答复"
                  @update:model-value="emit('toggleConciseAnswer', $event)"
                />
              </view>

              <SpeechSettingsCard
                :visible="visible && section === 'features'"
                :connected="connected"
                :revision="configurationRevision || 0"
                @configure="emit('configureSpeech')"
              />
            </view>

            <view
              v-if="
                nativeAttachments ||
                appLock.native ||
                screenshot.supported.value
              "
              class="settings-group"
              role="group"
              aria-label="手机与权限"
            >
              <text class="settings-group-heading">手机与权限</text>

              <view v-if="nativeAttachments" class="settings-field">
                <view class="settings-toggle-row file-permission-row">
                  <text class="settings-label">文件访问</text>

                  <view class="file-permission-actions">
                    <button
                      hover-class="none"
                      class="settings-test"
                      @click="showFileAccessGuide"
                    >
                      查看授权说明
                    </button>

                    <button
                      hover-class="none"
                      class="settings-test"
                      @click="openFileSettings"
                    >
                      应用权限设置
                    </button>
                  </view>
                </view>

                <text class="settings-note"
                  >选文件时授权；鸿蒙需在卓易通开启文件权限。</text
                >
              </view>

              <view v-if="appLock.native" class="settings-field">
                <view class="settings-toggle-row">
                  <view class="settings-toggle-copy">
                    <text class="settings-label">指纹解锁</text>

                    <text class="settings-note"
                      >每天首次进入验证一次，当天重开免验证。</text
                    >
                  </view>

                  <AppSwitch
                    :model-value="appLock.enabled"
                    :disabled="
                      appLock.busy || (!appLock.enabled && !appLock.ready)
                    "
                    label="指纹解锁"
                    @update:model-value="appLock.toggle"
                  />
                </view>

                <text v-if="appLock.reason" class="settings-note">{{
                  appLock.reason
                }}</text>

                <button
                  v-if="!appLock.ready"
                  hover-class="none"
                  class="settings-test"
                  @click="appLock.refresh"
                >
                  重新检测指纹能力
                </button>
              </view>

              <view
                v-if="screenshot.supported.value"
                class="settings-toggle-row"
              >
                <view class="settings-toggle-copy">
                  <text class="settings-label">截图提醒</text>

                  <text class="settings-note"
                    >截图后提示添加到输入框。开关立即生效，自动保存在本机。</text
                  >
                </view>

                <AppSwitch
                  :model-value="screenshot.enabled.value"
                  :disabled="screenshot.requesting.value"
                  label="截图提醒"
                  @update:model-value="screenshot.toggle"
                />
              </view>

              <text
                v-if="screenshot.supported.value && screenshot.error.value"
                class="error-text"
                role="alert"
                >{{ screenshot.error.value }}</text
              >
            </view>

            <view class="settings-group" role="group" aria-label="通知与提醒">
              <text class="settings-group-heading">通知与提醒</text>

              <view class="settings-toggle-row">
                <text class="settings-label">Codex 5 小时额度提醒（≤10%）</text>

                <AppSwitch
                  :model-value="codexUsageWarningEnabled !== false"
                  label="Codex 额度提醒"
                  @update:model-value="emit('toggleCodexUsageWarning', $event)"
                />
              </view>

              <view
                v-if="phoneNotifications.visible.value"
                class="settings-field"
              >
                <view class="settings-toggle-row">
                  <text class="settings-label">手机系统通知</text>

                  <button
                    hover-class="none"
                    class="settings-test"
                    :disabled="phoneNotifications.sending.value"
                    aria-label="发送测试通知"
                    @click="phoneNotifications.sendTest"
                  >
                    {{
                      phoneNotifications.sending.value
                        ? '发送中…'
                        : '发送测试通知'
                    }}
                  </button>
                </view>

                <text class="settings-note"
                  >会话正常完成后发送系统通知，可直接测试通知栏是否收到消息。</text
                >

                <text
                  v-if="phoneNotifications.result.value.error"
                  class="error-text"
                  role="alert"
                  >{{ phoneNotifications.result.value.error }}</text
                >

                <text
                  v-else-if="phoneNotifications.result.value.message"
                  class="settings-note"
                  role="status"
                  >{{ phoneNotifications.result.value.message }}</text
                >
              </view>

              <view class="settings-toggle-row">
                <view class="settings-toggle-copy">
                  <text class="settings-label">任务完成邮件</text>

                  <text class="settings-note"
                    >每轮正常完成后发送结果摘要，默认关闭。</text
                  >
                </view>

                <AppSwitch
                  :model-value="form.draft.value.emailEnabled"
                  label="任务完成邮件"
                  :disabled="saving"
                  @update:model-value="form.toggleEmail"
                />
              </view>

              <view class="settings-field">
                <text class="settings-label">收信邮箱</text>

                <AppInput
                  v-model="form.draft.value.emailAddress"
                  label="收信邮箱"
                  class="settings-email"
                  placeholder="name@example.com"
                />

                <text class="settings-note">{{
                  form.loading.value
                    ? '正在检查发信服务…'
                    : form.configured.value
                      ? '电脑发信服务已配置'
                      : '可在下方配置电脑发信服务'
                }}</text>
              </view>

              <MailConfigurationCard
                :connected="connected"
                :configured="form.configured.value"
                @configure="emit('configureMail')"
              />
            </view>
          </view>

          <text v-if="form.error.value" class="error-text" role="alert">{{
            form.error.value
          }}</text>
        </view>
      </AppScrollView>

      <text
        v-if="section === 'instructions' && form.error.value"
        class="error-text settings-prompt-error"
        role="alert"
        >{{ form.error.value }}</text
      >

      <view
        v-if="section === 'instructions' || section === 'features'"
        class="settings-footer"
      >
        <button
          hover-class="none"
          class="primary-button settings-save"
          :disabled="saving || (section === 'features' && form.loading.value)"
          @click="saveSettings"
        >
          保存设置
        </button>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.user-settings-panel {
  display: grid;
  grid-template-columns: clamp(57px, 17%, 132px) minmax(0, 1fr);
  width: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.settings-body {
  --settings-content-inset: clamp(8px, 3.5vw, 18px);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.settings-scroll {
  flex: 1;
  height: 0;
  min-height: 0;
}
.settings-prompts {
  flex: 1;
  padding-inline-start: var(--settings-content-inset);
}
.settings-list-section {
  flex: 1;
  padding: 0 var(--settings-content-inset) 16px;
}
.settings-content {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 0 16px 16px;
}
.settings-features,
.settings-group {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.settings-group + .settings-group {
  border-top: 1px solid var(--neutral-38);
  padding-top: 16px;
}
.settings-group-heading {
  font-size: 12px;
  font-weight: 600;
  color: var(--neutral-aa);
}
.settings-retry {
  align-self: flex-start;
}
.settings-categories {
  padding: 0 6px;
  border-right: 1px solid var(--neutral-38);
  overflow-y: auto;
}
.settings-category.text-button {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  min-height: 42px;
  padding: 0 6px 0 18px;
  border-left: 2px solid transparent;
  border-radius: var(--radius-8);
  text-align: left;
  color: var(--neutral-bb);
  font-size: 13px;
}
.settings-category-label {
  overflow-wrap: anywhere;
}
.settings-category-avatar {
  font-size: 16px;
}
.appearance-settings {
  container: appearance-settings / inline-size;
}
.theme-color-field {
  margin-top: 6px;
}
.theme-colors {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.theme-color {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) 14px;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 44px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--radius-9);
  background: var(--surface-dialog);
  color: var(--neutral-dd);
  text-align: left;
  font-size: 13px;
  line-height: 1.2;
}
.theme-color:not([aria-pressed='true']):hover {
  background: var(--theme-option-hover);
}
.theme-color[aria-pressed='true'] {
  background: color-mix(in srgb, var(--theme-swatch) 12%, var(--surface-panel));
  color: var(--neutral-ff);
}
.theme-color:focus-visible {
  outline: 2px solid var(--theme-swatch);
  outline-offset: 2px;
}
.theme-color-label {
  overflow-wrap: anywhere;
}
.theme-color-swatch {
  width: 16px;
  height: 16px;
  border-radius: var(--radius-circle);
  background: var(--theme-swatch);
}
.theme-color-check {
  justify-self: end;
}
@container appearance-settings (max-width: 440px) {
  .theme-colors {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .theme-color {
    gap: 6px;
    padding-inline: 8px;
  }
}
.settings-category[aria-pressed='true'] {
  border-left-color: var(--control-accent);
  background: var(--hover-08);
  color: var(--neutral-ee);
}
@media (max-width: 600px) {
  .user-settings-panel {
    grid-template-columns: 46px minmax(0, 1fr);
  }
  .settings-categories {
    padding: 0 3px;
  }
  .settings-category.text-button {
    justify-content: center;
    padding: 0 2px;
  }
  .settings-category-label {
    display: none;
  }
}
.file-permission-row {
  flex-wrap: wrap;
}
.file-permission-row > .settings-label {
  flex-shrink: 0;
}
.file-permission-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  flex-shrink: 0;
  max-width: 100%;
  margin-left: auto;
  gap: 8px;
}
.file-permission-actions > .settings-test {
  white-space: nowrap;
}
.settings-footer {
  flex-shrink: 0;
  padding: 16px;
  display: flex;
  justify-content: flex-end;
}
.settings-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.settings-content,
.settings-prompt-error,
.settings-footer {
  padding-inline: var(--settings-content-inset);
}
.settings-field,
.settings-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.settings-label {
  font-size: 13px;
  color: var(--neutral-dd);
}
.settings-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
}
.settings-email {
  width: 100%;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-9);
  box-sizing: border-box;
}
.settings-save {
  align-self: flex-end;
  flex-shrink: 0;
  min-height: 44px;
  font-weight: 700;
}
.settings-test {
  flex-shrink: 0;
  padding: 6px 10px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-8);
  color: var(--neutral-ee);
  font-size: 12px;
}
</style>

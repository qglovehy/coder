<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { PluginInfo, PluginView } from '../../plugin-sdk/src/index'
import PluginFields from './PluginFields.vue'
import PluginSurface from './PluginSurface.vue'
import { pluginView } from './view'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  pickAttachments,
  type PickedAttachment,
} from '@/services/attachmentPicker'
import { uploadPluginPackage } from '@/services/pluginPackage'
import type { AttachmentDraft } from '@/composables/useAttachments'

const props = defineProps<{
  connected: boolean
  dedicated?: string
  dedicatedTitle?: string
  excluded?: string[]
  agentKey: string
  personal?: boolean
  assistantName?: string
  projectId?: string
  projectName?: string
  threadId?: string
  threadName?: string
  draft?: string
  draftAttachments?: AttachmentDraft[]
  settings?: object
  disabled?: boolean
  prepareThread?: (projectId: string) => Promise<void>
  request: (action: string, payload?: unknown) => Promise<unknown>
  subscribe: (listener: (event: { action: string }) => void) => () => void
}>()
const opened = ref(false)
const choosing = ref(true)
const dialog = ref<{ id: string; action: 'settings' | 'remove' }>()
const dialogError = ref('')
const plugins = ref<PluginInfo[]>([])
const selected = ref('')
const view = ref<PluginView | null>(null)
const error = ref('')
const feedback = ref('')
const busy = ref(false)
const preparing = ref(false)
const openingSession = ref(false)
const locked = computed(
  () => busy.value || preparing.value || openingSession.value,
)
const loading = ref(false)
const switching = ref(new Set<string>())
const validView = ref(false)
const packageName = ref('')
const packageProgress = ref(0)
let packageFile: PickedAttachment | undefined
const search = ref('')
const config = ref<Record<string, string>>({})
const selectedPlugin = computed(() =>
  plugins.value.find((plugin) => plugin.manifest.id === selected.value),
)
const standalone = computed(
  () =>
    Boolean(props.dedicated) ||
    (selectedPlugin.value?.standalone && !props.projectId && !props.threadId),
)
const toolDisabled = computed(() =>
  Boolean(props.disabled && !standalone.value),
)
const visiblePlugins = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()

  return plugins.value.filter((plugin) =>
    plugin.manifest.name.toLocaleLowerCase().includes(query),
  )
})
const title = computed(() =>
  props.dedicatedTitle
    ? view.value?.title || props.dedicatedTitle
    : choosing.value
      ? '工具'
      : selectedPlugin.value?.manifest.name || '工具',
)
const dialogPlugin = computed(() =>
  plugins.value.find((plugin) => plugin.manifest.id === dialog.value?.id),
)

/** 关闭当前工具弹窗。 */
function closeDialog() {
  dialog.value = undefined

  dialogError.value = ''

  config.value = {}
}

let generation = 0
let refreshRevision = 0
let timer: ReturnType<typeof setTimeout> | undefined
let resetDedicatedView = false
const attempts = new Map<string, string>()

/** 获取当前视图请求的会话参数，绝不把签名授权交给前端插件。 */
function scope() {
  if (props.personal) {
    return { scope: 'personal' }
  }

  return props.disabled
    ? {}
    : {
        projectId: props.projectId,
        threadId: props.threadId,
        draft: props.draft,
        settings: props.settings,
      }
}

/** 读取插件及其自己的视图，拒绝旧连接、旧会话的迟到响应。
 * @param preserve 是否保留当前表单输入。
 * @param background 后台通知刷新时保留操作错误。
 */
async function refresh(preserve = true, background = false) {
  if (!opened.value || !props.connected || locked.value) {
    return
  }
  const epoch = generation
  const revision = ++refreshRevision

  loading.value = !choosing.value || !plugins.value.length

  try {
    const list = (await props.request('plugins.list')) as PluginInfo[]

    if (epoch !== generation || revision !== refreshRevision) {
      return
    }

    const available = list.filter(({ manifest }) =>
      props.dedicated
        ? manifest.id === props.dedicated
        : !props.excluded?.includes(manifest.id),
    )

    plugins.value = available

    if (!available.some((plugin) => plugin.manifest.id === selected.value)) {
      selected.value =
        props.dedicated ||
        available.find((plugin) => plugin.enabled)?.manifest.id ||
        available[0]?.manifest.id ||
        ''

      preserve = false
    }
    const current = selectedPlugin.value

    if (
      current?.status === 'ready' &&
      !choosing.value &&
      !toolDisabled.value &&
      (standalone.value || !props.prepareThread || props.threadId)
    ) {
      const next = pluginView(
        await props.request('plugins.view', {
          ...scope(),
          pluginId: selected.value,
          ...(props.dedicated && {
            module: 'mcp',
            resetView: resetDedicatedView,
          }),
        }),
      )

      if (epoch !== generation || revision !== refreshRevision) {
        return
      }

      resetDedicatedView = false

      if (preserve && view.value) {
        next.fields = view.value.fields

        next.attachments = view.value.attachments

        next.acceptAttachments = view.value.acceptAttachments

        next.composerDraftField = view.value.composerDraftField

        for (const card of next.cards || []) {
          const content = card.disclosure?.content
          const previous = view.value.cards?.find(
            (entry) => entry.id === card.id,
          )?.disclosure?.content

          if (content && previous) {
            content.fields = previous.fields
          }
        }
      }

      view.value = next

      validView.value = true
    } else {
      view.value = null

      validView.value = false
    }

    if (!background || !choosing.value) {
      error.value = ''
    }
  } catch (cause) {
    if (epoch === generation && revision === refreshRevision) {
      error.value = (cause as Error).message

      validView.value = false
    }
  } finally {
    if (epoch === generation && revision === refreshRevision) {
      loading.value = false
    }
  }
}

/** 切换插件时释放旧视图及其草稿，避免跨插件提交。
 * @param id 新选择的插件标识。
 */
function select(id: string) {
  if (locked.value || (id === selected.value && !choosing.value)) {
    return
  }

  generation++

  selected.value = id

  choosing.value = false

  view.value = null

  config.value = {}

  feedback.value = ''

  void refresh(false)
}

/** 返回完整工具列表，保留当前会话且丢弃旧工具的迟到视图。 */
function showTools() {
  if (locked.value) {
    return
  }

  generation++

  refreshRevision++

  choosing.value = true

  loading.value = false

  validView.value = false

  view.value = null

  config.value = {}

  error.value = ''

  feedback.value = ''
}

/** 项目草稿首次打开工具时建立可订阅的会话，再读取工具视图。
 * @param id 要打开的工具标识。
 */
async function openReadyTool(id: string) {
  if (locked.value) {
    return
  }
  const { projectId, agentKey, prepareThread } = props

  if (props.threadId || !projectId || !prepareThread) {
    select(id)

    return
  }

  openingSession.value = true

  error.value = ''

  try {
    await prepareThread(projectId)

    if (!props.threadId) {
      throw new Error('无法创建工具会话，请重试')
    }
  } catch (cause) {
    if (props.agentKey === agentKey && props.projectId === projectId) {
      error.value = (cause as Error).message
    }

    return
  } finally {
    openingSession.value = false
  }

  if (
    props.connected &&
    props.agentKey === agentKey &&
    props.projectId === projectId
  ) {
    select(id)
  }
}

/** 开关只更新对应的工具，后台刷新期间保持原列表和滚动位置。
 * @param plugin 当前选中的工具。
 * @param enabled 是否启用该功能。
 */
async function switchTool(plugin: PluginInfo, enabled: boolean) {
  const pluginId = plugin.manifest.id

  if (locked.value || !props.connected || switching.value.has(pluginId)) {
    return
  }

  const epoch = generation
  const pending = switching.value

  pending.add(pluginId)

  refreshRevision++

  loading.value = false

  error.value = ''

  try {
    const result = await props.request('plugins.enable', { pluginId, enabled })

    if (epoch !== generation) {
      return
    }

    const updated = Array.isArray(result)
      ? (result as PluginInfo[]).find((item) => item.manifest.id === pluginId)
      : undefined

    if (!updated) {
      await refresh()

      return
    }

    // 其他开关可能仍在提交，只接收本次操作对应的状态。
    refreshRevision++

    plugins.value = plugins.value.map((item) =>
      item.manifest.id === pluginId ? updated : item,
    )

    if (enabled && updated.status !== 'ready') {
      error.value = updated.error || '工具启动失败'
    }
  } catch (cause) {
    if (epoch === generation) {
      error.value = (cause as Error).message
    }
  } finally {
    pending.delete(pluginId)
  }
}

/** 从工具列表直接打开表单，启动失败的工具可点击重试。
 * @param plugin 用户选择的工具及其运行状态。
 */
function openTool(plugin: PluginInfo) {
  const pluginId = plugin.manifest.id

  if (plugin.status === 'ready') {
    void openReadyTool(pluginId)
  } else {
    void manage('enable', { pluginId, enabled: true }, pluginId)
  }
}

/** 执行管理操作，不自动重放任何写请求。
 * @param action 插件管理动作。
 * @param input 操作参数。
 * @param openAfterSuccess 启动成功后直接打开的工具。
 */
async function manage(
  action: string,
  input: Record<string, unknown>,
  openAfterSuccess?: string,
) {
  if (locked.value || !props.connected) {
    return
  }
  const epoch = generation

  busy.value = true

  refreshRevision++

  loading.value = false

  error.value = ''

  dialogError.value = ''

  feedback.value = openAfterSuccess ? '正在启动工具…' : ''

  try {
    if (action === 'remove') {
      const plugin = plugins.value.find(
        ({ manifest }) => manifest.id === input.pluginId,
      )

      if (!plugin || plugin.builtin) {
        throw new Error('该工具无法删除')
      }

      if (plugin.enabled) {
        await props.request('plugins.enable', {
          pluginId: input.pluginId,
          enabled: false,
        })

        if (epoch !== generation || !props.connected) {
          return
        }

        plugin.enabled = false

        plugin.status = 'disabled'
      }
    }
    const result = await props.request('plugins.' + action, input)

    if (epoch === generation) {
      if (action === 'remove') {
        closeDialog()

        plugins.value = plugins.value.filter(
          ({ manifest }) => manifest.id !== input.pluginId,
        )
      }

      if (openAfterSuccess && Array.isArray(result)) {
        const updated = result as PluginInfo[]
        const started = updated.find(
          (plugin) => plugin.manifest.id === input.pluginId,
        )

        if (started) {
          plugins.value = plugins.value.map((item) =>
            item.manifest.id === started.manifest.id ? started : item,
          )

          if (started.status !== 'ready') {
            throw new Error(started.error || '工具启动失败')
          }
        }
      }

      feedback.value =
        action === 'configure'
          ? '配置已保存'
          : action === 'remove'
            ? '工具已删除'
            : ''

      if (action === 'configure') {
        closeDialog()
      }
    }
  } catch (cause) {
    if (epoch === generation) {
      feedback.value = ''

      if (dialog.value) {
        dialogError.value = (cause as Error).message
      } else {
        error.value = (cause as Error).message
      }
    }
  } finally {
    if (epoch === generation) {
      busy.value = false

      if (!error.value && !dialogError.value) {
        if (openAfterSuccess) {
          await openReadyTool(openAfterSuccess)
        } else {
          await refresh(false)
        }
      }
    }
  }
}

/** 将插件界面操作发往当前插件，迟到结果不能覆盖其他会话。
 * @param action 插件定义的动作。
 * @param input 插件表单或自定义视图参数。
 */
async function invoke(action: string, input: Record<string, unknown>) {
  if (busy.value || !props.connected || !validView.value) {
    throw new Error('插件当前不可操作')
  }
  const epoch = generation
  const pluginId = selected.value
  const operationKey = JSON.stringify([
    props.agentKey,
    props.projectId,
    props.threadId,
    pluginId,
    action,
    input,
  ])
  const operationId =
    attempts.get(operationKey) ||
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)

  if (attempts.size >= 100 && !attempts.has(operationKey)) {
    attempts.delete(attempts.keys().next().value!)
  }

  attempts.set(operationKey, operationId)

  busy.value = true

  refreshRevision++

  loading.value = false

  error.value = ''

  feedback.value = ''

  try {
    const result = await props.request('plugins.invoke', {
      ...scope(),
      pluginId,
      action,
      ...(props.dedicated && { module: 'mcp' }),
      input: { ...input, _coderOperationId: operationId },
    })

    attempts.delete(operationKey)

    if (epoch !== generation) {
      throw new Error('会话已切换，请在原会话查看操作结果')
    }

    if (result && typeof result === 'object' && 'title' in result) {
      view.value = pluginView(result)
    } else {
      busy.value = false

      await refresh(false)

      feedback.value = '操作已完成'
    }

    return result
  } finally {
    if (epoch === generation) {
      busy.value = false
    }
  }
}

/** 展开或关闭插件区域，关闭时销毁自定义视图。 */
function toggle() {
  if (locked.value) {
    return
  }

  opened.value = !opened.value

  if (opened.value) {
    error.value = ''

    choosing.value = !props.dedicated

    resetDedicatedView = Boolean(props.dedicated)

    if (props.dedicated) {
      selected.value = props.dedicated
    }

    void refresh()
  } else {
    generation++

    view.value = null

    busy.value = false

    loading.value = false

    packageFile?.dispose()

    packageFile = undefined

    packageName.value = ''

    search.value = ''

    config.value = {}
  }
}

/** 关闭工具弹窗，写入过程中保留当前操作。 */
function close() {
  if (dialog.value && !locked.value) {
    closeDialog()
  } else if (opened.value) {
    toggle()
  }
}

/** 从助手回复直接打开该工具，沿用现有工具面板。
 * @param id 代理返回的已登记工具标识。
 */
function openToolById(id: string) {
  if (
    locked.value ||
    props.excluded?.includes(id) ||
    (props.dedicated && props.dedicated !== id)
  ) {
    return
  }

  opened.value = true

  choosing.value = true

  void nextTick(() => select(id))
}

/** 打开系统文件选择器并安装 ZIP，失败时保留文件供重试。
 * @param retry 是否直接使用上次选择的文件。
 */
async function addTool(retry = false) {
  if (locked.value || !props.connected) {
    return
  }
  const epoch = generation

  busy.value = true

  packageProgress.value = 0

  error.value = ''

  feedback.value = ''

  try {
    if (!retry || !packageFile) {
      const files = await pickAttachments('file', {
        accept: '.zip,application/zip',
        multiple: false,
      })
      const file = files.shift()

      files.forEach((extra) => extra.dispose())

      if (epoch !== generation) {
        file?.dispose()

        return
      }

      if (!file) {
        return
      }

      packageFile?.dispose()

      packageFile = file

      packageName.value = file.name
    }

    const versions = new Map(
      plugins.value.map(({ manifest }) => [manifest.id, manifest.version]),
    )
    const installed = (await uploadPluginPackage(
      packageFile!,
      props.request,
      (percent) => {
        if (epoch !== generation || !props.connected) {
          throw new Error('连接已切换，请重新添加工具')
        }

        packageProgress.value = percent
      },
    )) as PluginInfo[] | undefined

    if (epoch === generation) {
      feedback.value =
        Array.isArray(installed) &&
        installed.some(
          ({ manifest }) =>
            versions.has(manifest.id) &&
            versions.get(manifest.id) !== manifest.version,
        )
          ? '工具已更新'
          : '工具已添加，启用后可使用'

      packageFile?.dispose()

      packageFile = undefined

      packageName.value = ''
    }
  } catch (cause) {
    if (epoch === generation) {
      error.value = (cause as Error).message
    }
  } finally {
    if (epoch === generation) {
      busy.value = false

      if (!error.value) {
        await refresh()
      }
    }
  }
}

/** 筛选已加载的工具，不因输入重复请求电脑。
 * @param event uni-app 输入事件。
 */
function updateSearch(event: Event) {
  search.value =
    (event as CustomEvent<{ value: string }>).detail?.value ??
    (event.target as HTMLInputElement)?.value ??
    ''
}

defineExpose({ opened, busy: locked, close, toggle, openToolById })

watch(
  [opened, choosing, search, () => props.agentKey, () => props.connected],
  closeDialog,
)

watch(
  [
    opened,
    choosing,
    () => props.agentKey,
    () => props.connected,
    () => props.projectId,
    () => props.threadId,
    () => props.disabled,
  ],
  () => {
    switching.value = new Set()
  },
)

watch(dialogPlugin, (plugin) => {
  if (!plugin) {
    closeDialog()
  }
})

watch(
  () => [
    props.agentKey,
    props.projectId,
    props.threadId,
    props.connected,
    props.disabled,
  ],
  () => {
    generation++

    refreshRevision++

    busy.value = false

    preparing.value = false

    loading.value = false

    validView.value = false

    view.value = null

    error.value = ''

    feedback.value = ''

    void refresh(false)
  },
)

watch(
  () => props.agentKey,
  () => {
    packageFile?.dispose()

    packageFile = undefined

    packageName.value = ''

    plugins.value = []

    selected.value = ''

    config.value = {}

    choosing.value = !props.dedicated

    if (props.dedicated) {
      selected.value = props.dedicated
    }

    search.value = ''
  },
)

const unsubscribe = props.subscribe((event) => {
  if (event.action === 'plugins.changed' && opened.value) {
    clearTimeout(timer)

    timer = setTimeout(() => {
      void refresh(true, true)
    }, 150)
  }
})

onBeforeUnmount(() => {
  generation++

  packageFile?.dispose()

  clearTimeout(timer)

  unsubscribe()
})
</script>

<template>
  <AppFormDialog
    style="--app-form-dialog-drawer-width: 600px; --app-form-dialog-border: 0"
    :visible="opened"
    :title="title"
    :busy="locked"
    :escape-enabled="!dialog"
    :inert="dialog ? true : undefined"
    placement="right"
    @close="close"
  >
    <view v-if="opened" class="plugin-panel">
      <view
        v-if="(!choosing && !dedicated) || error"
        class="plugin-toolbar plugin-navigation"
      >
        <button
          v-if="!choosing && !dedicated"
          class="plugin-nav-button plugin-back workspace-surface-control"
          hover-class="none"
          :disabled="locked"
          @click="showTools"
        >
          <AppIcon name="arrow-left" :size="17" />

          <text>全部工具</text>
        </button>

        <button
          v-if="error"
          class="icon-button plugin-refresh"
          :disabled="locked || loading || !connected"
          aria-label="刷新工具"
          data-tooltip="刷新"
          @click="refresh()"
        >
          <AppIcon name="refresh" :size="17" />
        </button>
      </view>

      <template v-if="connected">
        <view v-if="projectId" class="plugin-context" aria-label="工具执行位置">
          <text class="plugin-muted">项目</text>
          <text class="plugin-context-value">{{
            projectName || projectId
          }}</text>
          <text class="plugin-muted">会话</text>
          <text class="plugin-context-value">{{
            threadName || (threadId ? threadId : '新会话')
          }}</text>
        </view>

        <text v-else-if="personal" class="plugin-muted plugin-context-note"
          >{{ assistantName || '小R同学' }} · 个人空间</text
        >
        <text
          v-else-if="choosing || !standalone"
          class="plugin-muted plugin-context-note"
          >请先选择项目目录</text
        >
      </template>

      <text v-if="openingSession" class="plugin-muted" role="status"
        >正在创建项目会话…</text
      >

      <text v-else-if="loading" class="plugin-muted" role="status"
        >加载中…</text
      >

      <text v-if="!connected" class="plugin-error">电脑未连接</text>

      <text v-if="error" class="plugin-error" role="alert">{{ error }}</text>

      <text v-if="feedback" class="plugin-muted" role="status">{{
        feedback
      }}</text>

      <view v-if="packageName && choosing" class="plugin-package">
        <AppIcon name="file" :size="18" />

        <text class="plugin-package-name">{{ packageName }}</text>

        <text v-if="busy" class="plugin-muted" role="status">{{
          packageProgress === 100 ? '正在安装…' : packageProgress + '%'
        }}</text>

        <button
          v-else-if="error"
          class="text-button"
          :disabled="!connected"
          @click="addTool(true)"
        >
          重试添加
        </button>
      </view>

      <view v-if="choosing" class="plugin-list plugin-grid">
        <input
          v-if="plugins.length > 6 || search"
          class="plugin-search workspace-surface-control"
          aria-label="搜索工具"
          placeholder="搜索工具"
          :value="search"
          :maxlength="100"
          @input="updateSearch"
        />

        <view
          v-for="plugin in visiblePlugins"
          :key="plugin.manifest.id"
          class="plugin-list-row workspace-surface-control"
          :class="{ 'plugin-removable': !plugin.builtin }"
        >
          <button
            class="plugin-choice"
            hover-class="none"
            role="button"
            :title="plugin.manifest.name + ' · ' + plugin.manifest.version"
            :disabled="locked || !connected || !plugin.enabled"
            :aria-disabled="locked || !connected || !plugin.enabled"
            :aria-busy="switching.has(plugin.manifest.id)"
            @click="!switching.has(plugin.manifest.id) && openTool(plugin)"
          >
            <text class="plugin-name">{{ plugin.manifest.name }}</text>

            <text
              v-if="plugin.enabled && plugin.status !== 'ready'"
              class="plugin-muted"
              >重试</text
            >
          </button>
          <button
            v-if="plugin.manifest.configFields?.length"
            class="icon-button plugin-settings"
            :aria-label="'设置' + plugin.manifest.name"
            :disabled="locked || !connected"
            @click="
              !switching.has(plugin.manifest.id) &&
              (dialog = { id: plugin.manifest.id, action: 'settings' })
            "
          >
            <AppIcon name="tool-settings" :size="17" />
          </button>
          <AppSwitch
            :label="'启用' + plugin.manifest.name"
            :model-value="plugin.enabled"
            :disabled="locked || !connected"
            :aria-busy="switching.has(plugin.manifest.id)"
            @update:model-value="switchTool(plugin, $event)"
          />
          <button
            v-if="!plugin.builtin"
            class="icon-button plugin-remove"
            :aria-label="'删除' + plugin.manifest.name"
            :disabled="locked || !connected"
            @click="
              !switching.has(plugin.manifest.id) &&
              (dialog = { id: plugin.manifest.id, action: 'remove' })
            "
          >
            <text aria-hidden="true">×</text>
          </button>
        </view>

        <text
          v-if="!visiblePlugins.length && !loading && connected"
          class="plugin-muted"
          role="status"
          >{{ plugins.length ? '没有匹配的工具' : '暂无可用工具' }}</text
        >
      </view>

      <template v-if="!choosing">
        <PluginSurface
          v-if="view && !toolDisabled"
          :key="selected + ':' + (threadId || '')"
          :view="view"
          :busy="locked"
          :disabled="!connected || toolDisabled || !validView"
          :project-id="projectId"
          :draft="draft"
          :draft-attachments="draftAttachments"
          :invoke="invoke"
          @error="error = $event"
          @preparing="preparing = $event"
        />

        <view v-else-if="selectedPlugin && !loading" class="plugin-empty">
          <text
            v-if="
              selectedPlugin.error ||
              selectedPlugin.status !== 'ready' ||
              projectId
            "
            class="plugin-muted"
            >{{
              selectedPlugin.error ||
              (selectedPlugin.status === 'ready' && disabled
                ? '请打开可编辑会话后使用'
                : selectedPlugin.enabled
                  ? '工具暂不可用'
                  : '尚未启用')
            }}</text
          >

          <button
            v-if="!selectedPlugin.enabled || selectedPlugin.status === 'error'"
            :disabled="locked || !connected"
            @click="manage('enable', { pluginId: selected, enabled: true })"
          >
            {{ selectedPlugin.enabled ? '重试' : '启用并使用' }}
          </button>
        </view>

        <text v-else-if="!loading && connected" class="plugin-muted"
          >暂无可用工具</text
        >
      </template>
    </view>
    <template v-if="choosing" #footer>
      <button
        class="primary-button plugin-add workspace-surface-control"
        hover-class="none"
        :disabled="locked || !connected"
        @click="addTool()"
      >
        <AppIcon name="plus" :size="18" />

        <text>添加工具</text>
      </button>
    </template>
  </AppFormDialog>

  <AppFormDialog
    v-if="dialog && dialogPlugin"
    visible
    :title="dialog.action === 'remove' ? '删除工具' : '工具设置'"
    :busy="locked"
    @close="closeDialog"
  >
    <text v-if="dialog.action === 'remove'" class="plugin-remove-note">
      删除「{{
        dialogPlugin.manifest.name
      }}」及配置？这台电脑的所有会话都将无法使用它。
    </text>
    <view v-else class="plugin-settings-form">
      <text class="plugin-name">{{ dialogPlugin.manifest.name }}</text>
      <view class="plugin-settings-heading">
        <text class="plugin-muted"
          >版本 {{ dialogPlugin.manifest.version }}</text
        >
      </view>

      <text v-if="dialogPlugin.error" class="plugin-error">{{
        dialogPlugin.error
      }}</text>

      <PluginFields
        :fields="dialogPlugin.manifest.configFields || []"
        :values="config"
        :disabled="locked || !connected"
        @change="(key, value) => (config[key] = value)"
      />

      <button
        v-if="dialogPlugin.manifest.configFields?.length"
        class="primary-button plugin-save"
        :disabled="locked || !connected"
        @click="
          manage('configure', {
            pluginId: dialogPlugin.manifest.id,
            config: { ...config },
          })
        "
      >
        保存配置
      </button>
    </view>
    <text v-if="dialogError || error" class="plugin-error" role="alert">{{
      dialogError || error
    }}</text>
    <template v-if="dialog.action === 'remove'" #footer>
      <view class="plugin-remove-actions">
        <button class="text-button" :disabled="locked" @click="closeDialog">
          取消
        </button>
        <button
          class="text-button plugin-confirm-remove"
          :disabled="locked || !connected"
          @click="manage('remove', { pluginId: dialogPlugin.manifest.id })"
        >
          确认删除
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped>
.plugin-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.plugin-toolbar {
  min-height: 32px;
}
.plugin-navigation {
  justify-content: flex-end;
  gap: 8px;
  margin-bottom: 12px;
}
.plugin-navigation .plugin-nav-button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--neutral-44);
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--neutral-ee);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}
.plugin-navigation .plugin-nav-button:not(:disabled):hover {
  background: var(--surface-model);
}
.plugin-navigation .plugin-nav-button:not(:disabled):active {
  background: var(--neutral-44);
}
.plugin-navigation .plugin-nav-button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.plugin-navigation .plugin-nav-button:disabled {
  opacity: 0.45;
}
.plugin-navigation .plugin-back {
  margin-right: auto;
}
.plugin-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.plugin-grid .plugin-search,
.plugin-grid > .plugin-muted {
  grid-column: 1 / -1;
}
.plugin-grid .plugin-list-row {
  display: flex;
  position: relative;
  min-width: 0;
  align-items: center;
  background: var(--surface-model);
  border-radius: var(--radius-12);
}
.plugin-grid .plugin-choice .plugin-muted {
  flex-shrink: 0;
}
.plugin-search {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: var(--radius-8);
  color: var(--neutral-ee);
  background: var(--surface-input);
  font-size: 13px;
}
.plugin-grid .plugin-list-row .plugin-choice {
  --button-disabled-background: var(--transparent);
  display: flex;
  align-self: stretch;
  flex: 1;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  min-height: 46px;
  padding: 10px 4px 10px 12px;
  border-radius: var(--radius-12);
  background: transparent;
  color: var(--neutral-ee);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}
.plugin-grid .plugin-list-row .plugin-choice:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.plugin-name {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--neutral-ee);
}
.plugin-panel {
  min-width: 0;
  box-sizing: border-box;
  font-size: 13px;
  color: var(--neutral-ee);
}
.plugin-context-note {
  display: block;
  margin-bottom: 12px;
}
.plugin-context {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 4px 12px;
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
  overflow-wrap: anywhere;
}
.plugin-context-value {
  min-width: 0;
  color: var(--neutral-ee);
  font-weight: 500;
}
.plugin-settings-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.plugin-add.primary-button,
.plugin-save.primary-button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 10px 16px;
  background: var(--neutral-e4);
  color: var(--surface-dialog);
  font-size: 13px;
  font-weight: 600;
}
.plugin-add :deep(.app-icon) {
  filter: var(--icon-inverse-filter);
}
.plugin-navigation .plugin-refresh {
  width: 44px;
  height: 44px;
  padding: 0;
}
.plugin-grid .plugin-settings {
  flex: none;
  background: transparent;
  width: 32px;
  height: 40px;
  padding: 0;
}
.plugin-grid .app-switch {
  --control-accent: var(--plugin-switch-accent);
  --switch-thumb: var(--plugin-switch-thumb);
  padding: 0;
  margin-right: 8px;
}
.plugin-grid .plugin-remove {
  position: absolute;
  top: -8px;
  right: -7px;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: var(--radius-circle);
  background: var(--plugin-remove-background);
  color: var(--plugin-remove-color);
  font:
    20px/1 Arial,
    sans-serif;
  border: 0;
}
.plugin-grid .plugin-settings:focus-visible,
.plugin-grid .plugin-remove:focus-visible {
  outline: 2px solid var(--focus-ring);
}
@media (max-width: 480px) {
  .plugin-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (hover: hover) and (pointer: fine) {
  .plugin-grid .plugin-list-row:not(:hover):not(:focus-within) .plugin-remove {
    opacity: 0;
    pointer-events: none;
  }
}
@media (hover: none), (pointer: coarse) {
  .plugin-grid .plugin-removable {
    padding-right: 24px;
  }
  .plugin-grid .plugin-remove {
    width: 30px;
    height: 30px;
    top: -4px;
    right: -3px;
  }
}
.plugin-remove-note {
  font-size: 14px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.plugin-remove-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
.plugin-remove-actions button {
  padding: 8px 16px;
  border-radius: var(--radius-pill);
  font-size: 14px;
}
.plugin-remove-actions .plugin-confirm-remove {
  color: var(--text-error);
  background: var(--surface-model);
}
.plugin-package {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 16px;
  min-height: 36px;
}
.plugin-package-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.plugin-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 0;
}
button {
  margin: 0;
  padding: 3px 8px;
  border-radius: var(--radius-6);
  background: var(--transparent);
  color: var(--neutral-aa);
  font-size: 12px;
  line-height: 24px;
}
button.selected,
button:hover {
  color: var(--neutral-ee);
  background: var(--hover-08);
}
button:disabled {
  opacity: 0.45;
}
.plugin-muted {
  color: var(--neutral-aa);
  font-size: 12px;
}
.plugin-error {
  display: block;
  padding: 6px 0;
  color: var(--text-error);
  overflow-wrap: anywhere;
}
</style>

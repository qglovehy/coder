<script setup lang="ts">
import { computed, ref, watch, onScopeDispose } from 'vue'
import AppInput from '@/components/AppInput.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import { transport } from '@/services/transport'
import { pickAttachments } from '@/services/attachmentPicker'
import { showDialog } from '@/services/dialog'
import { useAgentRestart } from '@/composables/useAgentRestart'
import type { DockerProxyConfiguration } from '@coder/protocol/dockerProxy'

const props = defineProps<{
  visible: boolean
  connected: boolean
  desktop?: boolean
}>()
const enabled = ref(false)
const subscription = ref('')
const fileName = ref('')
const uploadedFile = ref<{ name: string; content: string }>()
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const saved = ref(false)
const nodes = ref<string[]>([])
const selectedNode = ref('')
const restartRequired = ref(false)
const runtimeError = ref('')
const agent = useAgentRestart({
  connected: () => props.connected,
  updating: () => loading.value || saving.value,
  request: () => transport.request<{ restarting: true }>('device.restart'),
  confirm: async () =>
    (
      await showDialog({
        title: '重启电脑代理',
        content:
          '重启后应用已保存的代理配置。正在执行的 CLI 任务会中断，连接会自动恢复。确定重启？',
        confirmText: '重启代理',
      })
    ).confirm,
})
const controlsDisabled = computed(
  () => loading.value || saving.value || agent.busy.value || !props.connected,
)
let revision = 0

/** 同步内核确认的可用节点及当前选择。
 * @param value 容器返回的代理状态。
 */
function applyNodes(value: DockerProxyConfiguration) {
  nodes.value = value.nodes || []

  selectedNode.value = value.selectedNode || ''

  restartRequired.value = value.restartRequired === true

  runtimeError.value = value.runtimeError || ''
}

/** 切换代理开关，并清除上次保存提示。
 * @param value 用户选择的启用状态。
 */
function setEnabled(value: boolean) {
  enabled.value = value

  saved.value = false
}

/** 选择一份 Clash 配置并在保存前保留文件内容。 */
async function chooseFile() {
  const ticket = revision

  try {
    const [file] = await pickAttachments('file', {
      accept: '.yml,.yaml',
      multiple: false,
    })

    if (!file) {
      return
    }

    try {
      if (
        !new RegExp('\\.ya?ml$', 'i').test(file.name) ||
        !file.size ||
        file.size > 96 * 1024
      ) {
        throw new Error('请选择 96 KB 以内的 .yml 或 .yaml 文件')
      }
      const content = file.blob
        ? await file.blob.text()
        : decodeURIComponent(
            Array.from(
              new Uint8Array(uni.base64ToArrayBuffer(await file.read())),
              (byte) => '%' + byte.toString(16).padStart(2, '0'),
            ).join(''),
          )

      if (ticket === revision && !saving.value) {
        uploadedFile.value = { name: file.name, content }

        fileName.value = file.name

        error.value = ''

        saved.value = false
      }
    } finally {
      file.dispose()
    }
  } catch (cause) {
    if (ticket === revision) {
      error.value = cause instanceof Error ? cause.message : '文件读取失败'
    }
  }
}

/** 清除文件选择，恢复使用订阅地址。 */
function useSubscription() {
  fileName.value = ''

  uploadedFile.value = undefined

  saved.value = false
}

onScopeDispose(() => {
  revision++
})

/** 进入设置时读取容器内的当前配置，过期响应不覆盖新界面。 */
async function load() {
  const ticket = ++revision

  if (!props.visible || !props.connected) {
    loading.value = false

    return
  }

  loading.value = true

  restartRequired.value = false

  runtimeError.value = ''

  error.value = ''

  saved.value = false

  try {
    const value =
      await transport.request<DockerProxyConfiguration>('device.proxyStatus')

    if (ticket === revision) {
      enabled.value = value.enabled

      subscription.value = value.subscription

      fileName.value = value.fileName || ''

      uploadedFile.value = undefined

      applyNodes(value)
    }
  } catch (cause) {
    if (ticket === revision) {
      error.value = cause instanceof Error ? cause.message : '读取代理配置失败'
    }
  } finally {
    if (ticket === revision) {
      loading.value = false
    }
  }
}

/** 保存并重载代理，失败时保留草稿以便重试。 */
async function save() {
  if (controlsDisabled.value) {
    return
  }

  saving.value = true

  error.value = ''

  saved.value = false
  const ticket = revision

  try {
    const value = await transport.request<DockerProxyConfiguration>(
      'device.configureProxy',
      {
        enabled: enabled.value,
        subscription: subscription.value,
        ...(uploadedFile.value
          ? { file: uploadedFile.value }
          : fileName.value
            ? { useSavedFile: true }
            : {}),
      },
    )

    if (ticket === revision) {
      uploadedFile.value = undefined

      applyNodes(value)

      saved.value = true
    }
  } catch (cause) {
    if (ticket === revision) {
      error.value = cause instanceof Error ? cause.message : '保存失败，请重试'
    }
  } finally {
    saving.value = false
  }
}

/** 立即切换到指定节点。
 * @param name 用户选择的节点名称。
 */
async function selectNode(name: string) {
  if (name === selectedNode.value || controlsDisabled.value) {
    return
  }
  const ticket = revision

  saving.value = true

  saved.value = false

  error.value = ''

  try {
    const value = await transport.request<DockerProxyConfiguration>(
      'device.selectProxy',
      { name },
    )

    if (ticket === revision) {
      applyNodes(value)
    }
  } catch (cause) {
    if (ticket === revision) {
      error.value =
        cause instanceof Error ? cause.message : '切换节点失败，请重试'
    }
  } finally {
    saving.value = false
  }
}

watch(() => [props.visible, props.connected], load, { immediate: true })
</script>

<template>
  <view class="proxy-settings" aria-label="代理配置">
    <AppScrollView class="proxy-scroll" scroll-y>
      <view class="proxy-content">
        <view class="proxy-heading">
          <text>代理配置</text>
          <AppSwitch
            :model-value="enabled"
            label="启用代理"
            :disabled="controlsDisabled"
            @update:model-value="setEnabled"
          />
        </view>

        <AppInput
          v-if="!fileName"
          v-model="subscription"
          label="Clash 订阅地址"
          placeholder="Clash 订阅地址"
          password
          :disabled="controlsDisabled"
          @update:model-value="saved = false"
        />

        <view class="proxy-file">
          <text v-if="fileName" class="proxy-file-name" :title="fileName">{{
            fileName
          }}</text>

          <view class="proxy-file-actions">
            <button
              class="secondary-button proxy-file-button"
              :disabled="controlsDisabled"
              @click="chooseFile"
            >
              {{ fileName ? '更换 .yml 文件' : '上传 .yml 文件' }}
            </button>

            <button
              v-if="fileName"
              class="secondary-button proxy-file-button"
              :disabled="controlsDisabled"
              @click="useSubscription"
            >
              改用订阅地址
            </button>
          </view>
        </view>

        <template v-if="enabled && nodes.length">
          <text>代理节点</text>

          <view class="proxy-nodes" role="group" aria-label="代理节点">
            <button
              v-for="name in nodes"
              :key="name"
              class="proxy-node"
              hover-class="none"
              role="button"
              :tabindex="controlsDisabled ? -1 : 0"
              :aria-pressed="name === selectedNode"
              :aria-disabled="controlsDisabled"
              :disabled="controlsDisabled"
              @click="selectNode(name)"
              @keydown.enter.prevent="selectNode(name)"
              @keydown.space.prevent="selectNode(name)"
            >
              <text>{{ name === 'Auto' ? '自动选择' : name }}</text>
            </button>
          </view>
        </template>
      </view>
    </AppScrollView>

    <view class="proxy-footer">
      <view v-if="error" class="proxy-feedback">
        <text class="proxy-error" role="alert">{{ error }}</text>

        <button v-if="!controlsDisabled" class="text-button" @click="load">
          重新读取
        </button>
      </view>

      <text
        v-else-if="agent.error.value || runtimeError"
        class="proxy-error"
        role="alert"
      >
        {{ agent.error.value || runtimeError }}
      </text>

      <text
        v-else-if="agent.note.value || restartRequired || saved"
        role="status"
      >
        {{
          agent.note.value ||
          (restartRequired
            ? '配置已保存，重启 CodeR 后生效'
            : desktop
              ? '已保存'
              : '已保存并重新加载代理')
        }}
      </text>

      <button
        v-if="desktop && (restartRequired || runtimeError)"
        class="secondary-button"
        :disabled="controlsDisabled"
        @click="agent.restart()"
      >
        重启电脑代理
      </button>

      <button
        class="secondary-button proxy-save"
        :disabled="
          controlsDisabled || (enabled && !fileName && !subscription.trim())
        "
        @click="save"
      >
        {{
          loading
            ? '读取中…'
            : saving
              ? '处理中…'
              : desktop
                ? '保存配置'
                : '保存并应用'
        }}
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.proxy-settings {
  --proxy-padding: clamp(8px, 3.5vw, 18px);

  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.proxy-scroll {
  flex: 1;
  height: 0;
  min-height: 0;
}
.proxy-content,
.proxy-footer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 var(--proxy-padding) 16px;
}
.proxy-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.proxy-nodes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.proxy-node {
  min-width: 0;
  min-height: 44px;
  padding: 6px 8px;
  border: 1px solid var(--neutral-38);
  font-size: 13px;
  text-align: center;
  overflow-wrap: anywhere;
}
.proxy-node[aria-pressed='true'] {
  border-color: var(--control-accent);
  background: var(--hover-08);
  font-weight: 700;
}
.proxy-node:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
@media (max-width: 600px) {
  .proxy-node {
    padding-inline: 4px;
  }
}
.proxy-footer {
  flex-shrink: 0;
  border-top: 1px solid var(--neutral-38);
  padding-block: 12px 0;
}
.proxy-feedback {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: 8px;
}
.proxy-feedback .text-button {
  flex-shrink: 0;
}
.proxy-save {
  width: 100%;
}
.proxy-error {
  color: var(--text-error);
  overflow-wrap: anywhere;
}
.proxy-file {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.proxy-file-name {
  flex: 1 1 7ch;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proxy-file-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  max-width: 100%;
  margin-inline-start: auto;
  gap: 6px;
}
.proxy-file .proxy-file-button {
  min-height: 32px;
  padding: 4px 10px;
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
  white-space: nowrap;
}
</style>

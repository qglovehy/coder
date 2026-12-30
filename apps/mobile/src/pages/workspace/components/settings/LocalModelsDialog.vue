<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppInput from '@/components/AppInput.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  apiCliTypes,
  isApiCliType,
  localModelProtocols,
  type ApiCliType,
  type ApiConnection,
  type CliProvider,
  type LocalModelProtocol,
} from '@coder/protocol/apiConnections'
import type { useApiConnections } from '@/composables/useApiConnections'
import { cliToolLabel } from '@/services/cliProfiles'
import { showDialog } from '@/services/dialog'
import { message } from '@/services/message'

const props = defineProps<{
  state: ReturnType<typeof useApiConnections>
  activeProvider: CliProvider
  stacked?: boolean
}>()
const emit = defineEmits<{ use: [id: CliProvider] }>()
const defaultBaseUrl = 'http://127.0.0.1:11434/v1'
const cliOptions = apiCliTypes.map((value) => ({
  value,
  label: cliToolLabel(value),
}))
const protocolLabels: Record<LocalModelProtocol, string> = {
  chat_completions: 'Chat Completions',
  responses: 'Responses',
  messages: 'Anthropic Messages',
  generate_content: 'Gemini generateContent',
}
const editing = ref<ApiConnection | null>(null)
const name = ref('')
const type = ref<ApiCliType>('codex')
const baseUrl = ref(defaultBaseUrl)
const model = ref('')
const apiKey = ref('')
const clearApiKey = ref(false)
const localProtocol = ref<LocalModelProtocol>(localModelProtocols.codex[0])
const protocolOptions = computed(() => localModelProtocols[type.value])
const hasContextWindow = computed(
  () =>
    type.value === 'codex' ||
    type.value === 'deepseek' ||
    type.value === 'grok',
)
const defaultContextWindow = '262144'
const contextWindow = ref(defaultContextWindow)
const models = ref<string[]>([])
const probing = ref(false)
const probeError = ref('')
const probeSuccess = ref(false)
const connections = computed(() =>
  props.state.connections.value.filter(({ kind }) => kind === 'local'),
)
const busy = computed(() => props.state.saving.value)
let generation = 0

/** 编辑已有服务或清空为默认的 Ollama 接入。
 * @param value 已有本地模型，省略时新增。
 */
function edit(value: ApiConnection | null = null) {
  generation++

  editing.value = value

  name.value = value?.name || ''

  type.value = value?.type ?? 'codex'

  baseUrl.value = value?.baseUrl ?? defaultBaseUrl

  model.value = value?.model || ''

  localProtocol.value = value?.localProtocol ?? protocolOptions.value[0]

  contextWindow.value = value
    ? String(value.contextWindow ?? 32768)
    : defaultContextWindow

  apiKey.value = ''

  clearApiKey.value = false

  models.value = []

  probing.value = false

  probeError.value = ''

  probeSuccess.value = false

  props.state.clearError()
}

/** 切换 CLI 时选择它支持的协议，并保留用户填写的服务地址。
 * @param value 用户选择的 CLI。
 */
function selectCli(value: string) {
  if (!isApiCliType(value) || value === type.value || editing.value) {
    return
  }

  const previous = type.value

  type.value = value

  if (!protocolOptions.value.includes(localProtocol.value)) {
    localProtocol.value = protocolOptions.value[0]
  }

  if (value === 'gemini' && baseUrl.value === defaultBaseUrl) {
    baseUrl.value = ''
  } else if (previous === 'gemini' && !baseUrl.value.trim()) {
    baseUrl.value = defaultBaseUrl
  }
}

/** 关闭弹窗并清理本次输入的密钥。 */
function close() {
  if (!busy.value) {
    props.state.closeLocal()

    edit()
  }
}

/** 从电脑访问填写的服务，过期结果不能覆盖新地址或另一个编辑对象。 */
async function probe() {
  if (probing.value || busy.value || !baseUrl.value.trim()) {
    return
  }
  const ticket = ++generation

  probing.value = true

  probeError.value = ''

  probeSuccess.value = false

  try {
    const result = await props.state.readLocalModels({
      ...(editing.value ? { id: editing.value.id } : {}),
      baseUrl: baseUrl.value.trim(),
      localProtocol: localProtocol.value,
      apiKey: apiKey.value.trim(),
      clearApiKey: clearApiKey.value,
    })

    if (ticket !== generation) {
      return
    }

    models.value = result.models

    if (!model.value && result.models.length === 1) {
      model.value = result.models[0]
    }

    probeSuccess.value = true
  } catch (error) {
    if (ticket === generation) {
      probeError.value =
        error instanceof Error ? error.message : '读取模型失败，请重试'
    }
  } finally {
    if (ticket === generation) {
      probing.value = false
    }
  }
}

/** 保存独立的本地接入，成功后交由工作区切换会话。 */
async function save() {
  if (
    busy.value ||
    probing.value ||
    !name.value.trim() ||
    !baseUrl.value.trim() ||
    !model.value.trim()
  ) {
    return
  }

  try {
    const result = await props.state.save({
      ...(editing.value ? { id: editing.value.id } : {}),
      kind: 'local',
      type: type.value,
      name: name.value.trim(),
      baseUrl: baseUrl.value.trim(),
      model: model.value.trim(),
      apiKey: apiKey.value.trim(),
      localProtocol: localProtocol.value,
      ...(hasContextWindow.value
        ? { contextWindow: Number(contextWindow.value) }
        : {}),
      clearApiKey: clearApiKey.value,
    })

    close()

    if (result.id) {
      emit('use', result.id)
    }

    message.success('本地模型已保存')
  } catch {
    // 保留表单，由共享接入状态展示服务端错误。
  }
}

/** 删除配置前确认；会话历史由现有接入服务保留。
 * @param value 待删除的本地模型。
 */
async function remove(value: ApiConnection) {
  if (busy.value) {
    return
  }
  const result = await showDialog({
    title: '删除本地模型',
    content: '删除「' + value.name + '」的接入配置？会话历史仍会保留。',
    confirmText: '删除',
  })

  if (!result.confirm) {
    return
  }

  try {
    await props.state.remove(value.id)

    if (editing.value?.id === value.id) {
      edit()
    }
  } catch {
    // 运行中的服务无法删除，保留列表并显示共享错误。
  }
}

watch(
  [type, localProtocol, baseUrl, apiKey, clearApiKey],
  () => {
    generation++

    models.value = []

    probing.value = false

    probeSuccess.value = false

    probeError.value = ''
  },
  { flush: 'sync' },
)

watch(
  () => props.state.localVisible.value,
  () => edit(),
)
</script>

<template>
  <AppFormDialog
    :visible="state.localVisible.value"
    title="本地模型管理"
    class="api-connections-dialog local-models-dialog"
    :busy="busy"
    :close-on-backdrop="false"
    :scroll-body="false"
    @close="close"
  >
    <view class="api-connections" :class="{ 'api-stacked': stacked }">
      <view class="api-panel api-list-panel">
        <view class="api-panel-heading"><text>已接入</text></view>

        <view
          class="api-list api-scroll"
          role="region"
          aria-label="本地模型列表"
          tabindex="0"
        >
          <text v-if="state.loading.value" class="api-model" role="status"
            >读取中…</text
          >

          <text v-else-if="!connections.length" class="api-model"
            >暂无本地模型</text
          >

          <view v-for="item in connections" :key="item.id" class="api-row">
            <AppIcon class="api-provider-icon" name="link" :size="18" />

            <view class="api-info">
              <text class="api-name">{{ item.name }}</text>

              <text class="api-model">{{ item.model }}</text>

              <text class="api-model"
                >{{ cliToolLabel(item.type) }} ·
                {{
                  protocolLabels[
                    item.localProtocol ?? localModelProtocols[item.type][0]
                  ]
                }}</text
              >

              <text class="api-model">{{ item.baseUrl }}</text>

              <text v-if="item.id === activeProvider" class="api-active"
                >使用中</text
              >
            </view>

            <view class="api-row-actions">
              <button
                class="icon-button"
                hover-class="none"
                :aria-label="'编辑' + item.name"
                :disabled="busy"
                @click="edit(item)"
              >
                <AppIcon name="edit" :size="17" />
              </button>

              <button
                class="icon-button"
                hover-class="none"
                :aria-label="'删除' + item.name"
                :disabled="busy"
                @click="remove(item)"
              >
                <AppIcon name="trash" :size="17" />
              </button>
            </view>
          </view>
        </view>
      </view>

      <view class="api-panel">
        <view class="api-panel-heading">
          <text>{{ editing ? '编辑本地模型' : '新增本地模型' }}</text>

          <button
            v-if="editing"
            class="text-button api-text-button"
            hover-class="none"
            :disabled="busy"
            @click="edit()"
          >
            新增
          </button>
        </view>

        <view :key="editing?.id" class="api-form api-scroll">
          <AppInput
            v-model="name"
            label="接入名称"
            placeholder="名称，例如 本机 Qwen"
            :disabled="busy"
          />

          <text class="api-model">CLI 工具</text>
          <AppSelect
            :model-value="type"
            :options="cliOptions"
            label="CLI 工具"
            inline
            floating
            positioning="fixed"
            :disabled="busy || Boolean(editing)"
            @update:model-value="selectCli"
          />

          <view class="api-types" role="group" aria-label="接口协议">
            <button
              v-for="protocol in protocolOptions"
              :key="protocol"
              class="api-type-button"
              :class="{ selected: localProtocol === protocol }"
              :aria-pressed="localProtocol === protocol"
              :disabled="busy"
              hover-class="none"
              @click="localProtocol = protocol"
            >
              {{ protocolLabels[protocol] }}
            </button>
          </view>

          <AppInput
            v-model="baseUrl"
            label="服务地址"
            :placeholder="
              type === 'gemini'
                ? 'http://127.0.0.1:8000/v1beta'
                : defaultBaseUrl
            "
            :disabled="busy"
          />

          <AppInput
            v-model="apiKey"
            label="API Key（可选）"
            :placeholder="
              clearApiKey
                ? '已清除，保存后不使用密钥'
                : editing?.keyConfigured
                  ? '留空保留已有 Key'
                  : 'API Key（无鉴权可留空）'
            "
            :password="true"
            :disabled="busy"
          />

          <button
            v-if="editing?.keyConfigured"
            class="text-button api-text-button"
            :disabled="busy"
            hover-class="none"
            @click="clearApiKey = !clearApiKey"
          >
            {{ clearApiKey ? '保留已有密钥' : '清除已存密钥' }}
          </button>

          <button
            class="secondary-button"
            hover-class="none"
            :disabled="busy || probing || !baseUrl.trim()"
            @click="probe"
          >
            {{ probing ? '读取中…' : '读取可用模型' }}
          </button>

          <text v-if="probeError" class="error-text api-model" role="alert">{{
            probeError
          }}</text>

          <text v-else-if="probeSuccess" class="api-model" role="status"
            >服务已连接，读取到 {{ models.length }} 个模型</text
          >

          <AppSelect
            v-if="models.length"
            v-model="model"
            label="选择可用模型"
            positioning="fixed"
            :options="models.map((value) => ({ value, label: value }))"
            :disabled="busy"
          />

          <AppInput
            v-if="!models.length"
            v-model="model"
            label="模型名称"
            placeholder="填写服务中已加载的完整模型名称"
            :disabled="busy"
          />

          <button
            v-else
            class="text-button api-text-button api-more"
            hover-class="none"
            :disabled="busy"
            @click="models = []"
          >
            手动填写模型名称
          </button>

          <text v-if="hasContextWindow" class="api-model"
            >上下文窗口（Token）</text
          >

          <AppInput
            v-if="hasContextWindow"
            v-model="contextWindow"
            label="上下文窗口（Token）"
            :placeholder="
              editing
                ? '填写上下文窗口'
                : `上下文窗口，默认 ${defaultContextWindow}`
            "
            type="number"
            :disabled="busy"
          />

          <text class="api-model"
            >地址由运行 CodeR 的电脑访问。文件操作需要模型支持工具调用。</text
          >
        </view>
      </view>
    </view>

    <template #footer>
      <text
        v-if="state.error.value"
        class="api-error error-text"
        role="alert"
        >{{ state.error.value }}</text
      >

      <view class="api-actions">
        <button
          class="secondary-button"
          hover-class="none"
          :disabled="busy"
          @click="close"
        >
          关闭
        </button>

        <button
          class="primary-button"
          hover-class="none"
          :disabled="
            busy ||
            probing ||
            state.loading.value ||
            !name.trim() ||
            !baseUrl.trim() ||
            !model.trim()
          "
          @click="save"
        >
          {{ busy ? '保存中…' : '保存并使用' }}
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
@use './connectionManager';

.local-models-dialog.app-form-dialog-backdrop
  :deep(.app-form-dialog.dialog-surface) {
  // 下拉菜单以全屏遮罩为定位参照，避免被弹窗和表单的滚动区域裁切。
  transform: none;
}
</style>

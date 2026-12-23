<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppInput from '@/components/AppInput.vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  apiCliTypes,
  type ApiConnection,
  type ApiCliType,
  type CliProvider,
} from '@coder/protocol/apiConnections'
import type { useApiConnections } from '@/composables/useApiConnections'
import { useCliUpdates } from '@/composables/useCliUpdates'
import { cliToolLabel } from '@/services/cliProfiles'
import { showDialog } from '@/services/dialog'
import { message } from '@/services/message'
import { transport } from '@/services/transport'

const props = defineProps<{
  state: ReturnType<typeof useApiConnections>
  activeProvider: CliProvider
  connected: boolean
  stacked?: boolean
}>()
const emit = defineEmits<{ use: [id: CliProvider] }>()
const editing = ref<ApiConnection | null>(null)
const name = ref('')
const apiKey = ref('')
const advanced = ref(true)
const type = ref<ApiCliType | ''>('')
const baseUrl = ref('')
const model = ref('')
const usageUrl = ref('')
let usageUrlCustomized = false
const connections = computed(() =>
  props.state.connections.value.filter(({ kind }) => kind !== 'local'),
)
const {
  states: cliStates,
  checking,
  error: cliError,
  read,
  update,
} = useCliUpdates(
  {
    visible: () => props.state.visible.value,
    connected: () => props.connected,
    followCatalog: true,
  },
  transport,
)
const tools = computed(() =>
  apiCliTypes.map((provider) => ({
    provider,
    label: cliToolLabel(provider),
    status: cliStates.value.find((item) => item.provider === provider),
  })),
)
const canUseType = computed(
  () =>
    Boolean(editing.value) ||
    cliStates.value.some(
      (item) => item.provider === type.value && item.installed,
    ),
)

/** 将服务前缀拼接为完整额度地址，避免重复的版本号和斜杠。
 * @param value 用户输入的服务地址。
 */
function generatedUsageUrl(value: string) {
  try {
    const url = new URL(value.trim())

    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return ''
    }

    url.pathname =
      url.pathname
        .replace(new RegExp('\\/+$'), '')
        .replace(new RegExp('\\/(?:v1|v1beta)$'), '') + '/v1/usage'

    return url.href
  } catch {
    return ''
  }
}

/** 修改服务地址时更新自动生成的接口，保留用户手动输入的地址。
 * @param value 服务地址的新值。
 */
function updateBaseUrl(value: string) {
  baseUrl.value = value

  if (!usageUrlCustomized) {
    usageUrl.value = generatedUsageUrl(value)
  }
}

/** 记录手动修改；恢复为生成值后重新跟随服务地址。
 * @param value 额度查询接口的新值，空值沿用后端默认接口。
 */
function updateUsageUrl(value: string) {
  usageUrl.value = value

  usageUrlCustomized = value.trim() !== generatedUsageUrl(baseUrl.value)
}

/** 切换编辑对象并清理本次输入的密钥，不从服务端回填 Key。
 * @param value 要编辑的已有接入；省略时新增。
 */
function edit(value: ApiConnection | null = null) {
  editing.value = value

  name.value = value?.name || ''

  apiKey.value = ''

  type.value = value?.type || ''

  baseUrl.value = value?.baseUrl || ''

  model.value = value?.model || ''

  usageUrl.value = value?.usageUrl || ''

  usageUrlCustomized = Boolean(
    usageUrl.value && usageUrl.value !== generatedUsageUrl(baseUrl.value),
  )

  advanced.value = true

  props.state.clearError()
}

/** 关闭前清除 Key 草稿，保存期间沿用公共表单保护。 */
function close() {
  if (!props.state.saving.value) {
    edit()

    props.state.close()
  }
}

/** 选择 CLI 类型。
 * @param value 选中的 CLI 类型。
 */
function selectChatType(value: ApiCliType) {
  type.value = value
}

/** 保存后清理密钥并让新增接入立即出现在品牌下拉中。 */
async function save() {
  if (!type.value || !canUseType.value) {
    message.error('请先选择已安装的 CLI 工具')

    return
  }

  try {
    const result = await props.state.save({
      ...(editing.value ? { id: editing.value.id } : {}),
      name: name.value.trim(),
      apiKey: apiKey.value,
      type: type.value as ApiCliType,
      baseUrl: baseUrl.value.trim(),
      model: model.value.trim(),
      usageUrl: usageUrl.value.trim(),
    })

    edit()

    props.state.close()

    if (result.id) {
      emit('use', result.id)
    }

    message.success('接入已保存')
  } catch {
    // 失败原因由公共状态展示，保留本次草稿以便修正，关闭时清理密钥。
  }
}

/** 确认删除单条配置，历史数据继续保留。
 * @param value 待移除的接入。
 */
async function remove(value: ApiConnection) {
  const result = await showDialog({
    title: '删除接入',
    content: '删除「' + value.name + '」的接入配置？会话历史保留。',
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
    // 公共状态展示具体失败原因，保留配置以供重试。
  }
}

watch(
  () => props.state.visible.value,
  (visible) => {
    if (!visible) {
      edit()
    }
  },
)
</script>

<template>
  <AppFormDialog
    :visible="state.visible.value"
    title="API接入管理"
    class="api-connections-dialog"
    :busy="state.saving.value"
    :close-on-backdrop="false"
    :scroll-body="false"
    @close="close"
  >
    <view class="api-connections" :class="{ 'api-stacked': stacked }">
      <view class="api-panel api-list-panel">
        <view class="api-panel-heading">
          <text>已接入</text>
        </view>

        <view
          class="api-list api-scroll"
          role="region"
          aria-label="已接入列表"
          tabindex="0"
        >
          <text v-if="state.loading.value" class="api-model" role="status">
            读取中…
          </text>

          <text v-else-if="!connections.length" class="api-model">
            暂无接入
          </text>

          <view v-for="item in connections" :key="item.id" class="api-row">
            <AppIcon class="api-provider-icon" :name="item.type" :size="18" />

            <view class="api-info">
              <text class="api-name">{{ item.name }}</text>

              <text class="api-model">{{ item.model }}</text>

              <text v-if="item.id === activeProvider" class="api-active">
                使用中
              </text>
            </view>

            <view class="api-row-actions">
              <button
                class="icon-button"
                hover-class="none"
                :aria-label="'编辑' + item.name"
                :disabled="state.saving.value"
                data-tooltip="编辑接入"
                @click="edit(item)"
              >
                <AppIcon name="edit" :size="17" />
              </button>

              <button
                class="icon-button"
                hover-class="none"
                :aria-label="'删除' + item.name"
                :disabled="state.saving.value"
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
          <text>{{ editing ? '编辑接入' : '新增接入' }}</text>

          <button
            v-if="editing"
            class="text-button api-text-button"
            hover-class="none"
            :disabled="state.saving.value"
            @click="edit()"
          >
            新增
          </button>
        </view>

        <view :key="editing?.id" class="api-form api-scroll">
          <AppInput
            v-model="name"
            class="api-credential-input"
            label="接入名称"
            placeholder="名称，例如 Opus"
            :disabled="state.saving.value"
          />

          <AppInput
            v-model="apiKey"
            class="api-credential-input"
            label="API Key"
            :placeholder="editing ? '留空保留已有 Key' : 'API Key'"
            :password="true"
            :disabled="state.saving.value"
          />

          <view class="api-types" role="group" aria-label="CLI 工具">
            <view class="api-tools-heading">
              <text>CLI 工具</text>
              <button
                class="api-more api-text-button"
                hover-class="none"
                :disabled="!connected || checking"
                @click="read(true)"
              >
                {{ checking ? '同步中…' : '同步状态' }}
              </button>
            </view>

            <view class="api-tools-grid">
              <view
                v-for="item in tools"
                :key="item.provider"
                class="api-tool"
                :class="{ selected: type === item.provider }"
              >
                <button
                  class="api-type-button api-tool-choice"
                  hover-class="none"
                  :aria-label="item.label + ' 模型'"
                  :aria-pressed="type === item.provider"
                  :disabled="
                    state.saving.value ||
                    Boolean(editing) ||
                    !item.status?.installed
                  "
                  @click="selectChatType(item.provider)"
                >
                  <AppIcon :name="item.provider" :size="18" />
                  <view class="api-tool-copy">
                    <text>{{ item.label }}</text>
                    <text class="api-model">
                      {{
                        item.status?.installed
                          ? item.status.current
                            ? 'v' + item.status.current
                            : '已安装'
                          : item.status
                            ? '未安装'
                            : connected
                              ? '等待同步'
                              : '未连接代理'
                      }}
                    </text>
                  </view>
                </button>

                <button
                  v-if="item.status && !item.status.installed"
                  class="secondary-button api-download"
                  hover-class="none"
                  :aria-label="'下载 ' + item.label"
                  :disabled="
                    !connected ||
                    checking ||
                    state.saving.value ||
                    item.status.updating
                  "
                  @click="update(item.status)"
                >
                  {{
                    item.status.updating
                      ? item.status.progress === undefined
                        ? '下载中…'
                        : '下载中 ' + item.status.progress + '%'
                      : '下载'
                  }}
                </button>

                <text
                  v-if="item.status?.error && !item.status.installed"
                  class="api-model error-text api-tool-error"
                  role="alert"
                >
                  {{ item.status.error }}
                </text>
              </view>
            </view>
            <text v-if="cliError" class="api-model error-text" role="alert">{{
              cliError
            }}</text>
          </view>

          <button
            class="api-more api-text-button"
            hover-class="none"
            :aria-expanded="advanced"
            :disabled="state.saving.value"
            @click="advanced = !advanced"
          >
            {{ advanced ? '收起更多设置' : '更多设置' }}
          </button>

          <template v-if="advanced">
            <AppInput
              :model-value="baseUrl"
              label="服务地址"
              :placeholder="
                type === 'gemini'
                  ? '默认 Gemini 官方服务，可填写其他服务地址'
                  : '请填写 API 服务地址，例如 https://api.example.com/v1'
              "
              :disabled="state.saving.value"
              @update:model-value="updateBaseUrl"
            />

            <AppInput
              v-model="model"
              label="模型名称"
              placeholder="留空自动读取可用模型"
              :disabled="state.saving.value"
            />

            <AppInput
              :model-value="usageUrl"
              label="额度查询接口"
              placeholder="自动拼接 /v1/usage，可修改"
              :disabled="state.saving.value"
              @update:model-value="updateUsageUrl"
            />
          </template>
        </view>
      </view>
    </view>

    <template #footer>
      <text v-if="state.error.value" class="api-error error-text" role="alert">
        {{ state.error.value }}
      </text>

      <view class="api-actions">
        <button
          class="secondary-button api-close-button"
          hover-class="none"
          :disabled="state.saving.value"
          @click="close"
        >
          关闭
        </button>

        <button
          class="primary-button"
          hover-class="none"
          :disabled="
            state.saving.value ||
            state.loading.value ||
            !name.trim() ||
            !type ||
            !canUseType ||
            (!editing && !apiKey.trim())
          "
          @click="save"
        >
          {{ state.saving.value ? '保存中…' : '保存并使用' }}
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
@use './connectionManager';

.api-close-button {
  border: 0;
}

.api-types {
  flex-direction: column;
}

.api-tools-heading,
.api-tool-choice {
  display: flex;
  align-items: center;
}

.api-tools-heading {
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
}

.api-tool {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px 6px;
}

.api-form {
  gap: 10px;
}

// 自动填充时保留外层输入框材质，避免浏览器和内阴影叠加底色。
.api-credential-input :deep(.input-control:-webkit-autofill) {
  background-clip: text;
  box-shadow: none;
}

.api-types {
  gap: 4px;
}

.api-tools-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.api-tool-choice {
  flex: 1 1 0;
  gap: 6px;
  min-width: 0;
  min-height: 30px;
  padding: 2px 8px;
  border: 0;
  background: transparent;
  justify-content: flex-start;
  text-align: left;
  white-space: normal;
}

.api-tool {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
  gap: 2px;
  padding: 2px 4px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-14);
  background: var(--surface-input);
}

.api-tool:hover,
.api-tool:focus-within {
  background-color: var(--hover-08);
}

.api-tool.selected {
  background-color: var(--neutral-33);
}

.api-tool button:not(:disabled):hover {
  background-color: transparent;
}

.api-tool-copy {
  display: flex;
  flex-direction: column;
  gap: 0;
  overflow-wrap: anywhere;
}

.api-tool-copy > text:first-child {
  font-size: 12px;
}

.api-tool-copy > .api-model {
  font-size: 10px;
}

.api-download {
  flex: none;
  min-height: 26px;
  padding: 2px 6px;
  border: 0;
  background: transparent;
  font-size: 11px;
}

.api-tool-error {
  flex: 0 0 100%;
  padding: 0 4px 4px;
}

.api-connections-dialog :deep(.app-form-dialog-body) {
  padding-right: 0;
}

.api-connections-dialog .api-form {
  padding-right: 12px;
}
</style>

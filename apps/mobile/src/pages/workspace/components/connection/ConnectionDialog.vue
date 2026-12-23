<script setup lang="ts">
import MotionPresence from '@/components/MotionPresence.vue'
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import { useConnectionAddress } from '@/composables/useConnectionAddress'
import { usePreferencesStore, type SavedConnection } from '@/store/preferences'
import { connectionDiagnosticReport } from '@/services/connectionDiagnostics'
import { message } from '@/services/message'

const props = defineProps<{
  visible: boolean
  loading: boolean
  error: string
  connected: boolean
  restartRequired?: boolean
  restartBusy?: boolean
  restartNote?: string
  restartError?: string
}>()
const emit = defineEmits<{
  connect: [url: string, token: string]
  restart: []
  close: []
}>()
const { url, switchingLabel, rememberAddress, switchAddress, selectAddress } =
  useConnectionAddress()
const preferences = usePreferencesStore()
const token = ref(preferences.agentToken)
const tokenVisible = ref(false)
const historyVisible = ref(false)
const history = computed(() => preferences.connectionHistory || [])

// 关闭弹窗时恢复口令遮罩，避免再次打开时暴露口令。
watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      tokenVisible.value = false

      historyVisible.value = false
    }
  },
)

/** 展开本地保存的成功连接，连接过程中禁止切换。 */
function openHistory() {
  if (!props.loading) {
    historyVisible.value = true
  }
}

/** 清除地址输入，保留已保存的连接记录。 */
function clearAddress() {
  if (!props.loading) {
    url.value = ''

    historyVisible.value = false
  }
}

/** 恢复地址对应的口令并立即连接。
 * @param entry 本地保存的成功连接。
 */
function selectConnection(entry: SavedConnection) {
  if (props.loading) {
    return
  }

  selectAddress(entry.url)

  token.value = entry.token

  tokenVisible.value = false

  submit()
}

/** 提交连接信息，由连接逻辑记住地址和口令。 */
function submit() {
  if (props.loading || !url.value.trim() || !token.value.trim()) {
    return
  }

  rememberAddress()

  historyVisible.value = false

  emit('connect', url.value.trim(), token.value.trim())
}

/** 复制当前连接的原生错误、关闭码和请求耗时。 */
function copyDiagnostics() {
  uni.setClipboardData({
    data: connectionDiagnosticReport(),
    showToast: false,
    success: () => message.success('连接诊断已复制'),
    fail: () => message.error('复制失败，请重试'),
  })
}
</script>

<template>
  <MotionPresence :visible="visible" class="dialog-backdrop">
    <view
      class="connection-dialog dialog-surface workspace-surface"
      role="dialog"
      aria-modal="true"
      aria-label="连接电脑"
      @click.stop="historyVisible = false"
    >
      <view class="workspace-surface-layer" aria-hidden="true" />

      <view class="connection-dialog-content">
        <view class="dialog-heading">
          <view>
            <text class="eyebrow">多 CLI 工作台</text>

            <text class="dialog-title">连接你的电脑</text>
          </view>

          <button
            v-if="connected"
            hover-class="none"
            class="icon-button"
            aria-label="关闭"
            @click="emit('close')"
          >
            <AppIcon name="close" />
          </button>
        </view>

        <text class="muted"
          >输入电脑地址和连接口令，只需连接一次，即可在右上角切换 Codex、Deep
          Code 和 Grok。</text
        >

        <view class="field">
          <text>WebSocket 地址</text>

          <view class="address-control">
            <AppInput
              v-model="url"
              class="text-input"
              label="WebSocket 地址"
              placeholder="请输入电脑代理提供的连接地址"
              :disabled="loading"
              @focus="openHistory"
              @click.stop="openHistory"
              @confirm="submit"
            >
              <template #suffix>
                <button
                  v-if="url"
                  type="button"
                  hover-class="none"
                  class="icon-button token-visibility-button"
                  aria-label="清空地址"
                  :disabled="loading"
                  @click.stop="clearAddress"
                >
                  <AppIcon name="close" :size="18" />
                </button>
              </template>
            </AppInput>

            <scroll-view
              v-if="historyVisible && history.length && !loading"
              scroll-y
              class="connection-history"
              :style="{ height: Math.min(history.length * 44, 180) + 'px' }"
              aria-label="已保存的连接"
              @click.stop
            >
              <view
                v-for="entry in history"
                :key="entry.url"
                class="history-row"
              >
                <button
                  type="button"
                  hover-class="none"
                  class="history-address"
                  :aria-label="'连接 ' + entry.url"
                  @click="selectConnection(entry)"
                >
                  {{ entry.url }}
                </button>

                <button
                  type="button"
                  hover-class="none"
                  class="icon-button history-remove"
                  :aria-label="'删除已保存连接 ' + entry.url"
                  @click="preferences.forgetConnection(entry.url)"
                >
                  <AppIcon name="close" :size="16" />
                </button>
              </view>
            </scroll-view>
          </view>

          <button
            hover-class="none"
            class="remote-address-action"
            :disabled="loading"
            @click="switchAddress"
          >
            {{ switchingLabel }}
          </button>
        </view>

        <view class="field">
          <text>连接口令</text>

          <AppInput
            v-model="token"
            class="text-input"
            label="连接口令"
            :password="!tokenVisible"
            placeholder="电脑代理终端显示的口令"
            :disabled="loading"
            @confirm="submit"
          >
            <template #suffix>
              <button
                type="button"
                hover-class="none"
                class="icon-button token-visibility-button"
                :aria-label="tokenVisible ? '隐藏口令' : '显示口令'"
                :aria-pressed="tokenVisible"
                :disabled="loading"
                @click="tokenVisible = !tokenVisible"
              >
                <AppIcon :name="tokenVisible ? 'eye-off' : 'eye'" :size="20" />
              </button>
            </template>
          </AppInput>
        </view>

        <text v-if="error" class="error-text" role="alert">{{ error }}</text>

        <text v-if="restartNote" class="muted" role="status">{{
          restartNote
        }}</text>

        <text v-if="restartError" class="error-text" role="alert">{{
          restartError
        }}</text>

        <button
          hover-class="none"
          class="primary-button"
          :disabled="
            loading || restartBusy || (restartRequired ? false : !url || !token)
          "
          @click="restartRequired ? emit('restart') : submit()"
        >
          {{
            loading
              ? '正在连接…'
              : restartBusy
                ? '重启中…'
                : restartRequired
                  ? '重启并连接'
                  : '连接电脑'
          }}
        </button>

        <button
          hover-class="none"
          class="remote-address-action"
          aria-label="复制连接诊断"
          @click="copyDiagnostics"
        >
          复制连接诊断
        </button>

        <view class="connection-tip">
          <AppIcon name="link" :size="16" />

          <text>任务在电脑执行，手机随时查看与控制。</text>
        </view>
      </view>
    </view>
  </MotionPresence>
</template>

<style scoped lang="scss">
.connection-dialog {
  width: min(420px, calc(100vw - 40px));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--neutral-34);
  border-radius: var(--radius-20);
  background: var(--surface-dialog);
  box-shadow: 0 24px 80px var(--overlay-0008);
}
.connection-dialog.dialog-surface.workspace-surface {
  overflow: hidden;
}
.connection-dialog-content {
  min-height: 0;
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 22px;
  overflow-y: auto;
}
.connection-dialog-content > * {
  flex-shrink: 0;
}
.dialog-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}
.dialog-heading > view {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.eyebrow {
  color: var(--neutral-88);
  font-size: 12px;
  letter-spacing: 2px;
}
.dialog-title {
  font-size: 24px;
  font-weight: 600;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: 13px;
  color: var(--neutral-aa);
}
.text-input {
  font-size: 15px;
}
.address-control {
  position: relative;
}
.connection-history {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 2;
  max-height: 180px;
  overflow-y: auto;
  border: 1px solid var(--neutral-34);
  border-radius: var(--radius-12);
  background: var(--surface-dialog);
  box-sizing: border-box;
}
.history-row {
  display: flex;
  align-items: center;
  min-width: 0;
}
.history-address {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding: 12px;
  text-align: left;
  overflow-wrap: anywhere;
  font-size: 13px;
  color: var(--neutral-dd);
}
.history-address:hover {
  background: var(--hover-06);
}
.history-remove {
  flex-shrink: 0;
  width: 36px;
  height: 40px;
}
.token-visibility-button {
  width: 36px;
  height: 42px;
  margin-right: -13px;
}
.connection-tip {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--neutral-77);
  font-size: 12px;
}
.omni-effects .connection-dialog :is(.eyebrow, .muted, .field, .connection-tip) {
  color: var(--neutral-bb);
}
</style>

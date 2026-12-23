<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue'
import { transport } from '@/services/transport'
import type { RemoteCliAuthentication } from '@/types/protocol'
import { cliIcon, cliLabel, type CliProvider } from '@/services/cliProfiles'
import { isCodexProvider } from '@coder/protocol/apiConnections'
import { openWebBrowser } from '@/services/resourceLinks'
import AppIcon from '@/components/AppIcon.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import AppInput from '@/components/AppInput.vue'

const props = withDefaults(
  defineProps<{
    provider: CliProvider
    state: RemoteCliAuthentication
    busy: boolean
    connected: boolean
    layout?: 'compact' | 'medium' | 'expanded'
  }>(),
  { layout: 'compact' },
)
const emit = defineEmits<{ login: []; refresh: []; setup: [] }>()
const apiKey = ref('')
const authorizationCode = ref('')
const saving = ref(false)
const configurationError = ref('')
let configurationRevision = 0

watch(
  () => [props.provider, props.connected],
  () => {
    configurationRevision++

    apiKey.value = ''

    authorizationCode.value = ''

    configurationError.value = ''
  },
)

onBeforeUnmount(() => {
  configurationRevision++

  apiKey.value = ''

  authorizationCode.value = ''
})

/** 将用户输入的一次性授权码交回当前服务器 CLI，不在前端持久化。 */
async function submitAuthorizationCode() {
  if (
    saving.value ||
    props.busy ||
    !props.connected ||
    !authorizationCode.value.trim()
  ) {
    return
  }

  saving.value = true
  const ticket = configurationRevision

  configurationError.value = ''

  try {
    await transport.request(
      'auth.configure',
      props.state.authorizationCallbackRequired
        ? { callbackUrl: authorizationCode.value.trim() }
        : { authorizationCode: authorizationCode.value.trim() },
    )

    authorizationCode.value = ''

    if (ticket === configurationRevision) {
      emit('refresh')
    }
  } catch (cause) {
    if (ticket === configurationRevision) {
      configurationError.value =
        cause instanceof Error ? cause.message : '授权码提交失败，请重试'
    }
  } finally {
    saving.value = false
  }
}

/** Verify and save the key only on the currently connected computer. */
async function configureDeepCode() {
  if (
    saving.value ||
    !props.connected ||
    props.provider !== 'deepseek' ||
    !apiKey.value.trim()
  ) {
    return
  }

  saving.value = true
  const ticket = configurationRevision

  configurationError.value = ''

  try {
    await transport.request('auth.configure', { apiKey: apiKey.value.trim() })

    apiKey.value = ''

    if (
      ticket === configurationRevision &&
      props.provider === 'deepseek' &&
      props.connected
    ) {
      emit('refresh')
    }
  } catch (cause) {
    if (ticket === configurationRevision) {
      configurationError.value =
        cause instanceof Error ? cause.message : '配置失败，请重试'
    }
  } finally {
    saving.value = false
  }
}

/** 将设备授权码交给平台剪贴板，供手机或电脑浏览器粘贴。
 * @param code CLI 返回的用户授权码。
 */
function copyCode(code: string) {
  uni.setClipboardData({ data: code })
}
</script>

<template>
  <AppScrollView class="cli-login-scroll" scroll-y>
    <view
      class="cli-login"
      :class="[
        'cli-login--' + layout,
        { 'cli-login--deepcode': provider === 'deepseek' },
      ]"
      role="region"
      :aria-label="cliLabel(provider) + ' 登录'"
    >
      <view class="cli-login-heading">
        <AppIcon class="cli-login-logo" :name="cliIcon(provider)" :size="48" />

        <text class="cli-login-title">{{
          state.state === 'unavailable'
            ? cliLabel(provider) + ' 暂不可用'
            : state.state === 'preparing'
              ? '正在准备 ' + cliLabel(provider)
              : (provider === 'deepseek' ? '配置 ' : '登录 ') +
                cliLabel(provider)
        }}</text>
      </view>

      <text
        v-if="
          provider !== 'grok' &&
          (provider !== 'deepseek' || state.state !== 'required') &&
          !(state.state === 'unavailable' && state.message)
        "
        class="cli-login-description"
        >{{
          state.state === 'unavailable'
            ? state.installRequired
              ? '请在电脑设置的 CLI 工具中下载。'
              : '请检查电脑端 CLI 后重新检查。'
            : state.state === 'preparing'
              ? '授权已完成，模型就绪后自动进入工作区。'
              : state.state === 'pending'
                ? state.loginTarget === 'computer'
                  ? provider === 'claude' || provider === 'gemini'
                    ? '请在电脑终端完成授权，成功后自动继续。'
                    : '请在电脑浏览器完成登录，成功后自动继续。'
                  : state.authorizationCallbackRequired
                    ? '授权后若提示无法连接，复制地址栏完整地址，回到这里提交。'
                    : state.authorizationCodeRequired
                      ? '在浏览器授权后，将一次性授权码粘贴到下方。'
                      : '在浏览器完成授权后自动继续。'
                : provider === 'deepseek'
                  ? '使用 DeepSeek API，按量付费。'
                  : state.loginTarget === 'browser'
                    ? '在当前浏览器完成授权。'
                    : isCodexProvider(provider)
                      ? '当前电脑未登录，点击后在电脑浏览器登录。'
                      : '当前电脑未登录，请先完成授权。'
        }}</text
      >

      <text
        v-if="
          state.message &&
          (provider !== 'deepseek' || state.state !== 'required')
        "
        class="cli-login-message"
        role="status"
        >{{ state.message }}</text
      >

      <view
        v-if="provider === 'deepseek' && state.state === 'required'"
        class="deepcode-setup"
      >
        <view class="deepcode-setup-field">
          <AppInput
            v-model="apiKey"
            class="deepcode-setup-input"
            password
            :disabled="saving || busy || !connected"
            placeholder="输入 DeepSeek API Key"
            label="DeepSeek API Key"
            @confirm="configureDeepCode"
          />

          <button
            class="deepcode-setup-refresh"
            hover-class="none"
            :disabled="saving || busy || !connected"
            :aria-label="busy ? '检查中' : '重新检查'"
            :data-tooltip="busy ? '检查中' : '重新检查'"
            :aria-busy="busy"
            @click="emit('refresh')"
          >
            <AppIcon name="refresh" :size="18" :class="{ spinning: busy }" />
          </button>
        </view>

        <text
          v-if="configurationError"
          class="cli-login-message"
          role="alert"
          >{{ configurationError }}</text
        >

        <button
          v-if="!apiKey.trim()"
          class="primary-button"
          @click="openWebBrowser('https://platform.deepseek.com/api_keys')"
        >
          获取 API Key
        </button>

        <button
          v-else
          class="primary-button"
          :disabled="saving || busy || !connected"
          @click="configureDeepCode"
        >
          {{ saving ? '验证并保存中…' : '验证并开始使用' }}
        </button>

        <button
          v-if="apiKey.trim()"
          class="deepcode-setup-link"
          hover-class="none"
          @click="openWebBrowser('https://platform.deepseek.com/api_keys')"
        >
          获取 API Key
        </button>
      </view>

      <view v-if="state.userCode" class="cli-login-code">
        <text class="cli-login-description">授权码</text>

        <text selectable class="authorization-code">{{ state.userCode }}</text>

        <button
          hover-class="none"
          class="copy-code"
          aria-label="复制授权码"
          data-tooltip="复制授权码"
          @click="copyCode(state.userCode)"
        >
          <AppIcon name="copy" :size="20" />
        </button>
      </view>

      <view
        v-if="
          state.authorizationCodeRequired || state.authorizationCallbackRequired
        "
        class="deepcode-setup"
      >
        <button
          v-if="state.authorizationCallbackRequired && state.authorizationUrl"
          hover-class="none"
          class="primary-button"
          :disabled="!connected || saving"
          @click="openWebBrowser(state.authorizationUrl)"
        >
          前往登录
        </button>

        <AppInput
          v-model="authorizationCode"
          :password="!state.authorizationCallbackRequired"
          :label="
            state.authorizationCallbackRequired
              ? '登录回调地址'
              : '一次性授权码'
          "
          :placeholder="
            state.authorizationCallbackRequired
              ? '粘贴 localhost 或 127.0.0.1 开头的完整回调地址'
              : '粘贴授权页面返回的授权码'
          "
          :disabled="saving || busy || !connected"
          @confirm="submitAuthorizationCode"
        />

        <text
          v-if="configurationError"
          class="cli-login-message"
          role="alert"
          >{{ configurationError }}</text
        >

        <button
          class="primary-button"
          :disabled="saving || busy || !connected || !authorizationCode.trim()"
          @click="submitAuthorizationCode"
        >
          {{
            saving
              ? '提交中…'
              : state.authorizationCallbackRequired
                ? '完成登录'
                : '提交授权码'
          }}
        </button>
      </view>

      <view
        v-if="provider !== 'deepseek' || state.state !== 'required'"
        class="cli-login-actions"
      >
        <button
          v-if="state.installRequired"
          hover-class="none"
          class="primary-button"
          :disabled="!connected"
          @click="emit('setup')"
        >
          {{
            provider === 'claude' ||
            provider === 'grok' ||
            provider === 'gemini'
              ? '前往设置下载'
              : '打开 CLI 工具'
          }}
        </button>

        <button
          v-else-if="
            state.state === 'pending' && state.loginTarget === 'computer'
          "
          hover-class="none"
          class="primary-button"
          :disabled="busy || !connected"
          @click="emit('login')"
        >
          {{ busy ? '打开中…' : '重新打开登录' }}
        </button>

        <button
          v-else-if="
            state.authorizationUrl && !state.authorizationCallbackRequired
          "
          hover-class="none"
          class="primary-button"
          :disabled="!connected"
          @click="openWebBrowser(state.authorizationUrl)"
        >
          前往登录
        </button>

        <button
          v-else-if="
            (state.state === 'required' ||
              (state.state === 'unavailable' &&
                (isCodexProvider(provider) ||
                  provider === 'grok' ||
                  provider === 'claude' ||
                  provider === 'gemini'))) &&
            provider !== 'deepseek' &&
            !state.loginDisabled
          "
          hover-class="none"
          class="primary-button"
          :disabled="busy || saving || !connected"
          @click="emit('login')"
        >
          {{
            busy
              ? '打开中…'
              : state.loginTarget === 'browser'
                ? '开始登录'
                : isCodexProvider(provider) ||
                    provider === 'claude' ||
                    provider === 'gemini'
                  ? '在电脑登录'
                  : '开始登录'
          }}
        </button>

        <button
          hover-class="none"
          class="secondary-button"
          :disabled="busy || !connected"
          @click="emit('refresh')"
        >
          {{ busy ? '检查中…' : '重新检查' }}
        </button>
      </view>
    </view>
  </AppScrollView>
</template>

<style scoped lang="scss">
.deepcode-setup {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  text-align: left;
}
.deepcode-setup .primary-button {
  width: 100%;
  min-height: 44px;
  line-height: 20px;
}
.deepcode-setup .primary-button:disabled,
.deepcode-setup .primary-button[disabled] {
  background: var(--neutral-e4) !important;
  color: var(--surface-dialog) !important;
  opacity: 0.45;
}
.deepcode-setup-field {
  display: flex;
  align-items: center;
  gap: 8px;
}
.deepcode-setup-input {
  flex: 1;
  min-width: 0;
}
.deepcode-setup-refresh {
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  color: var(--neutral-98);
}
.deepcode-setup-refresh:disabled,
.deepcode-setup-refresh[disabled] {
  opacity: 0.45;
}
.spinning {
  animation: deepcode-refresh 1s linear infinite;
}
@keyframes deepcode-refresh {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinning {
    animation: none;
  }
}
.deepcode-setup-link {
  align-self: center;
  min-height: 44px;
  padding: 0 12px;
  color: var(--neutral-98);
  background: var(--transparent);
  font-size: 13px;
}
.cli-login--deepcode {
  gap: 24px;
}
.cli-login-scroll {
  flex: 1;
  min-height: 0;
  height: 0;
}
.cli-login {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  width: 100%;
  max-width: 420px;
  margin: 0 auto;
  padding: 20px 16px;
  // 随实时可用高度增加顶部留白，让登录区落在视口中上部。
  padding-top: clamp(
    16px,
    calc(var(--viewport-height, 100vh) * 0.24 - 70px),
    180px
  );
  box-sizing: border-box;
  text-align: center;
}
.cli-login-title {
  font-size: 22px;
  font-weight: 600;
  color: var(--neutral-dd);
}
.cli-login-description {
  color: var(--neutral-98);
  font-size: 14px;
  line-height: 1.6;
}
.cli-login-message {
  color: var(--text-error);
  font-size: 14px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.cli-login-code,
.cli-login-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
}
.cli-login-heading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.authorization-code {
  font-size: 24px;
  font-weight: 600;
  letter-spacing: 1px;
  overflow-wrap: anywhere;
}
.cli-login-actions button {
  flex: 1 1 100px;
  min-height: 44px;
  min-width: 0;
  padding: 11px 16px;
  border: 0;
  font-size: 14px;
  line-height: 22px;
  white-space: normal;
}
.cli-login-code .copy-code {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-width: 36px;
  min-height: 36px;
  margin: 0;
  padding: 6px;
  border: none;
  border-radius: var(--radius-6);
  background: var(--transparent);
  line-height: 1;
}
.copy-code::after {
  border: none;
}
.cli-login--compact {
  padding-left: 12px;
  padding-right: 12px;
}
@media (max-height: 500px) {
  .cli-login {
    padding-top: 12px;
    padding-bottom: 12px;
    gap: 8px;
  }
  .cli-login-logo {
    max-width: 36px;
    max-height: 36px;
  }
  .cli-login-heading {
    gap: 8px;
  }
  .cli-login-title {
    font-size: 20px;
  }
  .cli-login-description,
  .cli-login-message {
    font-size: 13px;
  }
  .cli-login-actions button {
    min-height: 40px;
    padding-top: 9px;
    padding-bottom: 9px;
  }
}
</style>

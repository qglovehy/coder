<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import { transport } from '@/services/transport'
import { showDialog } from '@/services/dialog'
import type { BuiltinCliProvider } from '@coder/protocol/apiConnections'
import { cliAccountLabel, cliToolLabel } from '@/services/cliProfiles'
import { useAgentRestart } from '@/composables/useAgentRestart'
import { useCliUpdates } from '@/composables/useCliUpdates'
import type { CliRunningStatus } from '@coder/protocol/cliStartup'

const props = defineProps<{
  visible: boolean
  connected: boolean
  serverMode?: boolean
  startupBusy?: boolean
}>()
const cliStartup = ref<CliRunningStatus>()
const cliStartupBusy = ref(false)
const cliStartupError = ref('')
const agent = useAgentRestart({
  connected: () => props.connected,
  updating: () =>
    checking.value ||
    cliStartupBusy.value ||
    states.value.some((state) => state.updating) ||
    props.startupBusy === true,
  request: () => transport.request<{ restarting: true }>('device.restart'),
  confirm: confirmRestart,
})
const { states, checking, error, read, update } = useCliUpdates(
  {
    visible: () => props.visible,
    connected: () => props.connected,
    blocked: () => agent.busy.value,
  },
  transport,
)
let cliRevision = 0

/** 使用公共弹窗说明重启对执行中任务和连接的影响。 */
async function confirmRestart() {
  const result = await showDialog({
    title: props.serverMode ? '重启服务器代理' : '重启电脑代理',
    content:
      '将中断所有 CLI 正在执行的任务，并短暂断开连接。重启后会自动重连，是否继续？',
    confirmText: '重启代理',
  })

  return result.confirm
}

/** 与代理同步开关状态，切换连接后忽略旧响应。
 * @param change 省略时查询，传入时启动或关闭对应接入。
 */
async function readCliStartup(change?: {
  provider: BuiltinCliProvider
  enabled: boolean
}) {
  if (
    !props.visible ||
    !props.connected ||
    cliStartupBusy.value ||
    agent.busy.value
  ) {
    return
  }
  const ticket = ++cliRevision

  if (change || !cliStartup.value) {
    cliStartupBusy.value = true

    cliStartupError.value = ''
  }

  try {
    const result = await transport.request<CliRunningStatus>(
      change ? 'device.setCliRunning' : 'device.cliStartupStatus',
      change,
    )

    if (ticket === cliRevision) {
      if (typeof result?.supported !== 'boolean') {
        throw new Error('代理未返回 CLI 运行状态')
      }

      cliStartup.value =
        result.supported && Array.isArray(result.running) ? result : undefined
    }
  } catch (cause) {
    if (ticket === cliRevision && (change || !cliStartup.value)) {
      cliStartupError.value =
        cause &&
        typeof cause === 'object' &&
        'message' in cause &&
        typeof cause.message === 'string'
          ? cause.message
          : '无法完成 CLI 启停操作'
    }
  } finally {
    if (ticket === cliRevision) {
      cliStartupBusy.value = false
    }
  }
}

/** 向代理提交单个 CLI 的启停意图。
 * @param provider 本次修改的内置接入。
 * @param enabled 是否立即启动接入。
 */
function toggleCliStartup(provider: BuiltinCliProvider, enabled: boolean) {
  void readCliStartup({ provider, enabled })
}

/** 说明当前开关被保护的原因。
 * @param provider 对应开关的内置接入。
 */
function cliStopReason(provider: BuiltinCliProvider) {
  const state = cliStartup.value

  if (!state?.running.includes(provider)) {
    return ''
  }

  if (state.protected.includes(provider)) {
    return state.current === provider ? '当前 CLI' : '其他连接正在使用'
  }

  return state.running.length === 1 ? '至少保留一个 CLI' : ''
}

watch(
  () => [props.visible, props.connected, props.serverMode],
  (_value, _previous, onCleanup) => {
    cliRevision++

    cliStartup.value = undefined

    cliStartupBusy.value = false

    cliStartupError.value = ''

    if (props.serverMode && props.visible && props.connected) {
      void readCliStartup()

      let poll: ReturnType<typeof setTimeout>

      /** 只在设置可见时检查运行状态和其他连接的使用状态。 */
      function pollCliStatus() {
        if (!cliStartupBusy.value && cliStartup.value) {
          void readCliStartup()
        }

        poll = setTimeout(pollCliStatus, 3000)
      }

      poll = setTimeout(pollCliStatus, 3000)
      const unsubscribe = transport.subscribe?.((message) => {
        if (!cliStartupBusy.value && message.action === 'cli.catalogChanged') {
          void readCliStartup()
        }
      })

      onCleanup(() => {
        clearTimeout(poll)

        unsubscribe?.()
      })
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  cliRevision++
})
</script>

<template>
  <view class="cli-updates-card workspace-surface workspace-card">
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="updates-heading"
      ><text>CLI 工具</text
      ><button
        class="updates-check"
        :disabled="checking || !connected || agent.busy.value"
        @click="read(true)"
      >
        {{ checking ? '检查中…' : '检查更新' }}
      </button></view
    >

    <text v-if="!connected" class="updates-note">连接电脑后检查版本</text>

    <view v-for="state in states" :key="state.provider" class="updates-row">
      <AppIcon :name="state.provider" :size="18" />

      <view class="updates-copy"
        ><text>{{ cliToolLabel(state.provider) }}</text
        ><text class="updates-note">{{
          state.error ||
          (state.restartRequired
            ? '已更新，重启代理后生效'
            : state.current
              ? 'v' +
                state.current +
                (state.available ? ' → v' + state.latest : '')
              : state.installed
                ? '已安装'
                : '未安装')
        }}</text></view
      >

      <button
        class="updates-button workspace-surface-control"
        :disabled="
          checking ||
          !connected ||
          (!state.available && !state.installable) ||
          state.updating ||
          agent.busy.value
        "
        @click="update(state)"
      >
        <view v-if="state.available && !state.updating" class="updates-dot" />{{
          state.updating
            ? !state.installed
              ? state.progress === undefined
                ? '下载中…'
                : '下载中 ' + state.progress + '%'
              : '更新中…'
            : state.installable
              ? '下载'
              : state.available
                ? '有更新'
                : state.error
                  ? '检查失败'
                  : state.restartRequired
                    ? '待重启'
                    : state.installed
                      ? '已是最新'
                      : '未安装'
        }}
      </button>
    </view>

    <text v-if="error" class="error-text updates-note">{{ error }}</text>

    <view class="agent-restart-row">
      <view class="updates-copy">
        <text class="agent-restart-label">{{
          serverMode ? '服务器代理' : '电脑代理'
        }}</text>

        <text class="updates-note">{{
          serverMode
            ? '重新加载服务器配置与已更新的 CLI'
            : '重新加载电脑配置与已更新的 CLI'
        }}</text>
      </view>

      <button
        hover-class="none"
        class="updates-button workspace-surface-control"
        :disabled="
          !connected ||
          checking ||
          cliStartupBusy ||
          states.some((state) => state.updating) ||
          startupBusy ||
          agent.busy.value
        "
        @click="agent.restart"
      >
        {{ agent.busy.value ? '重启中…' : '重启代理' }}
      </button>
    </view>

    <text v-if="agent.note.value" class="updates-note" role="status">{{
      agent.note.value
    }}</text>

    <text
      v-if="agent.error.value"
      class="error-text updates-note"
      role="alert"
      >{{ agent.error.value }}</text
    >

    <view v-if="cliStartup?.supported" class="cli-startup-settings">
      <text class="agent-restart-label">运行中的 CLI</text>

      <text class="updates-note"
        >开关立即启停，手动开启的 CLI 会随代理启动。</text
      >

      <view
        v-for="provider in cliStartup.available"
        :key="provider"
        class="agent-startup-row cli-startup-choice"
      >
        <view class="updates-copy">
          <text>{{
            provider === 'codex' ? 'Codex 1' : cliAccountLabel(provider)
          }}</text>

          <text v-if="cliStopReason(provider)" class="updates-note">{{
            cliStopReason(provider)
          }}</text>
        </view>

        <AppSwitch
          :model-value="cliStartup.running.includes(provider)"
          :disabled="
            !connected ||
            cliStartupBusy ||
            agent.busy.value ||
            Boolean(cliStopReason(provider))
          "
          :label="
            '启停 ' +
            (provider === 'codex' ? 'Codex 1' : cliAccountLabel(provider))
          "
          @update:model-value="toggleCliStartup(provider, $event)"
        />
      </view>
    </view>

    <text v-if="cliStartupError" class="error-text updates-note" role="alert">{{
      cliStartupError
    }}</text>

    <button
      v-if="cliStartupError && !cliStartup && !cliStartupBusy"
      class="updates-check startup-retry"
      :disabled="!connected || agent.busy.value"
      @click="readCliStartup()"
    >
      重新读取 CLI 运行状态
    </button>
  </view>
</template>

<style scoped lang="scss">
.cli-startup-settings {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cli-startup-choice {
  justify-content: space-between;
}

.cli-updates-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  border-radius: var(--radius-12);
  background: var(--surface-raised);
}
.updates-heading,
.updates-row,
.agent-restart-row,
.agent-startup-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--neutral-ee);
}
.updates-heading {
  justify-content: space-between;
  font-weight: 600;
}
.updates-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}
.agent-restart-row {
  flex-wrap: wrap;
  padding-top: 14px;
  border-top: 1px solid var(--neutral-50);
}
.agent-restart-row > .updates-copy {
  flex-basis: 150px;
}
.agent-restart-label {
  font-size: 13px;
}
.startup-retry {
  align-self: flex-start;
}
.updates-note {
  font-size: 11px;
  line-height: 1.5;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
}
.updates-copy > text {
  overflow-wrap: anywhere;
}
.updates-button {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  padding: 6px 10px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-8);
  color: var(--neutral-ee);
  font-size: 11px;
}
.updates-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-circle);
  background: var(--text-link);
}
.updates-check {
  color: var(--text-link);
  font-size: 11px;
}
.updates-button[disabled] {
  --workspace-material-shadow: none;
  opacity: 0.65;
  border-color: transparent;
  box-shadow: none;
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import type { RemoteUsage } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import RefreshButton from '@/components/RefreshButton.vue'
import {
  usageWindows,
  usageRemainingPercent,
  quotaColor,
} from '@/services/usageWindows'
import { cliLabel, type CliProvider } from '@/services/cliProfiles'
import { formatClock, formatQuotaReset } from '@/services/timeFormat'
import { useTheme } from '@/composables/useTheme'
import DeepCodeBillingPanel from './DeepCodeBillingPanel.vue'
import ApiUsagePanel from './ApiUsagePanel.vue'
import { isApiProvider } from '@coder/protocol/apiConnections'
import { cliRechargeUrl } from '@/services/cliRecharge'
import { openWebBrowser } from '@/services/resourceLinks'
import {
  resetExpiryGroups,
  formatResetExpiry,
} from '@/services/usageResetCredits'

const props = withDefaults(
  defineProps<{
    snapshot: RemoteUsage
    loading: boolean
    manuallyRefreshing: boolean
    error: string
    compact?: boolean
    localModel?: boolean
    redeeming?: boolean
    resetError?: string
    resetPending?: boolean
    resetDisabled?: boolean
    provider?: CliProvider
  }>(),
  { provider: 'codex', resetError: '' },
)
const emit = defineEmits<{ refresh: []; reset: [] }>()
const theme = useTheme()
const rechargeUrl = computed(() =>
  cliRechargeUrl(props.snapshot, props.provider),
)
const quotaWindows = computed(() =>
  usageWindows(props.snapshot, props.provider),
)
const hasUsageData = computed(
  () =>
    quotaWindows.value.some((item) => item.window) ||
    Boolean(
      props.snapshot.balances ||
      props.snapshot.billing ||
      props.snapshot.apiUsage ||
      props.snapshot.usagePeriod,
    ),
)
const showFetching = computed(
  () =>
    !props.localModel &&
    (props.manuallyRefreshing ||
      (!props.snapshot.fetchedAt && !hasUsageData.value && !props.error)),
)
// 首次与手动查询仅显示一条进度提示，后续自动刷新保留已有真实窗口。
const showEmptyState = computed(() =>
  Boolean(
    !showFetching.value &&
    (props.error || (!props.loading && props.snapshot.fetchedAt > 0)),
  ),
)
const windows = computed(() =>
  quotaWindows.value
    .filter((item) => item.window || item.unavailable || showEmptyState.value)
    .map((item) => ({
      ...item,
      remaining:
        item.window?.usedPercent != null
          ? usageRemainingPercent(item.window.usedPercent, props.provider)
          : null,
    })),
)
const emptyQuotaStatus = computed(() => (props.error ? '读取失败' : '--'))
const expiryGroups = computed(() =>
  resetExpiryGroups(props.snapshot.rateLimitResetCredits),
)
const missingExpiryCount = computed(() =>
  Math.max(
    0,
    (props.snapshot.rateLimitResetCredits?.availableCount || 0) -
      expiryGroups.value.reduce((total, group) => total + group.count, 0),
  ),
)
const cannotReset = computed(
  () =>
    props.resetDisabled ||
    props.loading ||
    props.redeeming ||
    (!props.resetPending &&
      !props.snapshot.rateLimitResetCredits?.availableCount),
)
const showReset = computed(
  () =>
    (props.snapshot.rateLimitResetCredits?.availableCount ?? 0) > 0 ||
    props.resetPending ||
    props.redeeming,
)

/** 刷新或重置期间禁止提交，兼容原生按钮仍触发点击回调的平台。 */
function reset() {
  if (!cannotReset.value) {
    emit('reset')
  }
}

/**
 * 将侧栏重置时间显示为五小时窗口的时分或一周窗口的月日。
 * @param timestamp 服务返回的秒级重置时间。
 * @param minutes 额度窗口的持续分钟数。
 */
function compactReset(timestamp: number | null, minutes: number | null) {
  if (timestamp === null) {
    return '--'
  }

  const date = new Date(timestamp * 1000)

  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    return '--'
  }

  return minutes === 300
    ? formatClock(timestamp * 1000)
    : `${date.getMonth() + 1}月${date.getDate()}日`
}
</script>

<template>
  <view
    class="usage-panel"
    :class="{ 'usage-compact': compact, 'usage-fetching': showFetching }"
  >
    <view class="usage-heading">
      <view class="usage-title">
        <AppIcon name="quota" :size="17" />

        <text>{{
          localModel
            ? '本地模型额度'
            : isApiProvider(provider)
              ? 'Key 用量与额度'
              : provider === 'deepseek'
                ? '余额与计费'
                : '使用额度'
        }}</text>
      </view>

      <text v-if="localModel" class="quota-period">不限额</text>

      <RefreshButton
        v-else
        :loading="showFetching && loading"
        :disabled="loading || redeeming"
        label="刷新额度"
        @refresh="emit('refresh')"
      />
    </view>

    <view
      v-if="showFetching"
      class="quota-fetching quota-time"
      role="status"
      :aria-busy="loading"
    >
      <view v-if="loading" class="quota-spinner" aria-hidden="true" />

      <text>正在获取额度</text>
    </view>

    <template v-else-if="!localModel">
      <text
        v-if="provider === 'grok' && snapshot.planName"
        class="quota-plan"
        >{{ snapshot.planName }}</text
      >

      <text v-if="error" class="usage-error">{{ error }}</text>

      <ApiUsagePanel
        v-if="isApiProvider(provider) && snapshot.apiUsage"
        :usage="snapshot.apiUsage"
        :compact="compact"
      />

      <DeepCodeBillingPanel
        v-if="
          provider === 'deepseek' && (snapshot.balances || snapshot.billing)
        "
        :snapshot="snapshot"
        :compact="compact"
        :hide-recharge="Boolean(rechargeUrl)"
      />

      <text
        v-if="
          showEmptyState &&
          !windows.length &&
          !snapshot.balances &&
          !snapshot.billing &&
          !snapshot.apiUsage &&
          !error
        "
        class="quota-time"
        >暂无额度数据</text
      >

      <view v-for="item in windows" :key="item.key" class="quota-row">
        <view v-if="compact" class="quota-summary">
          <text class="quota-period">{{
            item.minutes === 10080 ? '1 周' : item.label
          }}</text>
          <text
            class="quota-percent"
            :data-tooltip="item.unavailable ? '官方未提供额度用量' : ''"
            :style="{
              color:
                item.remaining !== null
                  ? quotaColor(item.remaining, theme.name.value)
                  : 'var(--neutral-bb)',
            }"
            >{{ item.remaining !== null ? item.remaining + '%' : '--' }}</text
          >
          <text
            class="quota-reset"
            :data-tooltip="
              item.resetsAt != null
                ? formatQuotaReset(item.resetsAt) + ' 重置'
                : ''
            "
            >{{
              item.window || item.unavailable
                ? compactReset(item.resetsAt, item.minutes)
                : emptyQuotaStatus
            }}</text
          >
        </view>

        <view v-else class="quota-label">
          <text
            >{{ provider === 'codex' ? 'codex' : cliLabel(provider) }} ·
            {{ item.label }}</text
          >

          <text
            :class="{ 'quota-remaining': item.remaining !== null }"
            :style="{
              color:
                item.remaining !== null
                  ? quotaColor(item.remaining, theme.name.value)
                  : 'var(--neutral-bb)',
            }"
            >{{
              item.remaining !== null
                ? item.remaining + '% 剩余'
                : item.unavailable
                  ? '用量未提供'
                  : '暂无数据'
            }}</text
          >
        </view>

        <view v-if="!compact" class="quota-detail">
          <view v-if="!item.unavailable" class="quota-track">
            <view
              class="quota-fill"
              :style="{
                backgroundColor: quotaColor(
                  item.remaining ?? 0,
                  theme.name.value,
                ),
                width: (item.remaining ?? 0) + '%',
              }"
            />
          </view>

          <text class="quota-reset">{{
            item.window || item.unavailable
              ? item.resetsAt === null
                ? '暂无重置时间'
                : formatQuotaReset(item.resetsAt) + ' 重置'
              : emptyQuotaStatus
          }}</text>
        </view>
      </view>

      <view v-if="showReset || rechargeUrl" class="quota-reset-row">
        <text v-if="showReset" class="quota-reset"
          >可用重置
          {{ snapshot.rateLimitResetCredits?.availableCount ?? '—' }} 次</text
        >

        <view class="quota-reset-actions">
          <button
            v-if="rechargeUrl"
            hover-class="none"
            class="quota-reset-button"
            :aria-label="'前往 ' + cliLabel(provider) + ' 官网充值'"
            @click="openWebBrowser(rechargeUrl)"
          >
            充值
          </button>

          <button
            v-if="showReset"
            hover-class="none"
            class="quota-reset-button"
            :disabled="cannotReset"
            @click="reset"
          >
            {{ redeeming ? '重置中…' : resetPending ? '重试确认' : '使用重置' }}
          </button>
        </view>
      </view>

      <view
        v-if="!compact && snapshot.rateLimitResetCredits?.availableCount"
        class="reset-expiries"
      >
        <text
          v-for="group in expiryGroups"
          :key="group.expiresAt ?? 'no-expiry'"
          class="quota-reset"
        >
          {{ group.count }} 次 · {{ formatResetExpiry(group.expiresAt) }}
        </text>

        <text v-if="missingExpiryCount" class="quota-reset">
          {{ missingExpiryCount }} 次 · 暂无可用有效期明细
        </text>

        <text class="quota-time">{{
          expiryGroups.length
            ? missingExpiryCount
              ? '优先使用已知最早到期资格'
              : '优先使用最早到期资格'
            : '有效期未提供，由服务选择资格'
        }}</text>
      </view>

      <text v-if="resetError" class="usage-error">{{ resetError }}</text>

      <text v-if="!compact && snapshot.fetchedAt" class="quota-time"
        >更新于
        {{ formatClock(snapshot.fetchedAt) }}
        ·
        {{
          provider === 'deepseek'
            ? '任务完成及定时同步'
            : isApiProvider(provider)
              ? '服务商查询'
              : '推送 + 定时同步'
        }}</text
      >
    </template>
  </view>
</template>

<style scoped lang="scss">
.usage-panel {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.usage-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.quota-fetching {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 80px;
  gap: 6px;
}
.quota-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--neutral-32);
  border-top-color: var(--neutral-bb);
  border-radius: var(--radius-circle);
  animation: spin 900ms linear infinite;
}
.usage-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
}
.quota-row,
.quota-detail {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.quota-reset-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.quota-reset-actions {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
  margin-inline-start: auto;
}
.reset-expiries {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.quota-reset-button {
  margin: 0;
  padding: 3px 8px;
  font-size: calc(11px + var(--popup-font-size-offset, 0px));
  line-height: 20px;
  color: var(--neutral-ee);
  border-radius: var(--radius-4);
}
.quota-reset-button,
.quota-reset-button:not(:disabled):hover {
  background: var(--neutral-32);
}
.usage-panel .quota-reset-button:disabled,
.usage-panel .quota-reset-button[disabled] {
  background: var(--neutral-32) !important;
  color: var(--neutral-ee) !important;
  opacity: 1;
}
.quota-label {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: calc(11px + var(--popup-font-size-offset, 0px));
  color: var(--neutral-bb);
}
.quota-track {
  height: 4px;
  border-radius: var(--radius-4);
  background: var(--neutral-32);
  overflow: hidden;
}
.quota-fill {
  height: 100%;
  background: var(--quota-full);
  border-radius: inherit;
  transition:
    width 220ms ease,
    background-color 220ms ease;
}
.quota-reset,
.quota-time,
.quota-plan {
  font-size: calc(11px + var(--popup-font-size-offset, 0px));
  color: var(--neutral-70);
}
.quota-plan {
  color: var(--neutral-bb);
  overflow-wrap: anywhere;
}
.quota-reset {
  color: var(--neutral-bb);
}
.usage-error {
  font-size: calc(11px + var(--popup-font-size-offset, 0px));
  color: var(--text-warning);
  overflow-wrap: anywhere;
}
.usage-compact {
  padding: 10px 12px;
  gap: 8px;
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
}
.usage-compact.usage-fetching {
  height: 100%;
  min-height: 0;
}
.usage-compact.usage-fetching .quota-fetching {
  flex: 1;
  min-height: 0;
}
.usage-compact :deep(.refresh-button) {
  width: 24px;
  height: 24px;
}
.usage-compact .quota-reset-button {
  padding-block: 0;
}
.quota-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 64px;
  align-items: center;
  gap: 8px;
  color: var(--neutral-bb);
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
  line-height: 18px;
}
.quota-period {
  font-weight: 600;
  color: var(--neutral-ff);
}
.quota-percent {
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
}
.quota-summary .quota-percent,
.quota-summary .quota-reset {
  text-align: right;
  white-space: nowrap;
}
.usage-compact .usage-error,
.usage-compact .quota-reset,
.usage-compact .quota-time,
.usage-compact .quota-plan {
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
  line-height: 18px;
}
</style>

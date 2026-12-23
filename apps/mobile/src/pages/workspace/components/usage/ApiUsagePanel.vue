<script setup lang="ts">
import type { RemoteUsage } from '@/types/protocol'
import { formatQuotaReset } from '@/services/timeFormat'
import { formatApiQuotaAmount } from '@/services/usageWindows'

const props = defineProps<{
  usage: NonNullable<RemoteUsage['apiUsage']>
  compact?: boolean
}>()

/** 按服务商声明的单位显示计费额度，不将未知倍率转换为金额。
 * @param value 服务商返回的已换算金额或原始额度。
 */
function amount(value: number | null) {
  return formatApiQuotaAmount(value, props.usage.unit)
}
</script>

<template>
  <view class="api-usage">
    <view v-if="usage.account" class="api-usage-row">
      <text>账户余额</text>

      <text class="api-usage-value">{{ amount(usage.account.remaining) }}</text>
    </view>

    <view
      v-if="usage.remaining !== null || usage.unlimited"
      class="api-usage-row"
    >
      <text>Key 剩余额度</text>

      <text class="api-usage-value">{{
        usage.unlimited ? '不限额' : amount(usage.remaining)
      }}</text>
    </view>

    <view v-if="usage.used !== null" class="api-usage-row">
      <text>Key 已用额度</text>

      <text>{{ amount(usage.used) }}</text>
    </view>

    <view
      v-for="window in usage.windows"
      :key="window.name"
      class="api-usage-row"
    >
      <text>{{ window.name }}</text>

      <text>{{ amount(window.used) }} / {{ amount(window.total) }}</text>
    </view>

    <template v-if="!compact">
      <view
        v-if="!usage.unlimited && usage.total !== null"
        class="api-usage-row"
      >
        <text>Key 总额度</text>

        <text>{{ amount(usage.total) }}</text>
      </view>

      <view v-if="usage.account?.used !== undefined" class="api-usage-row">
        <text>账户累计消耗</text>

        <text>{{ amount(usage.account.used) }}</text>
      </view>

      <view v-if="usage.expiresAt !== null" class="api-usage-row">
        <text>到期时间</text>

        <text>{{ formatQuotaReset(usage.expiresAt) }}</text>
      </view>

      <text v-if="!usage.account" class="api-usage-note"
        >服务商未返回账户余额</text
      >
    </template>

    <text v-if="usage.unit === 'quota'" class="api-usage-note"
      >单位：服务商计费额度</text
    >
  </view>
</template>

<style scoped lang="scss">
.api-usage {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
}
.api-usage-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  color: var(--neutral-bb);
}
.api-usage-row > :last-child {
  text-align: right;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.api-usage-value {
  color: var(--neutral-ff);
  font-weight: 600;
}
.api-usage-note {
  font-size: calc(11px + var(--popup-font-size-offset, 0px));
  color: var(--neutral-70);
}
</style>

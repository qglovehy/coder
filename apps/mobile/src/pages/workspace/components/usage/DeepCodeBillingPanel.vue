<script setup lang="ts">
import { ref } from 'vue'
import type { RemoteUsage } from '@/types/protocol'
import { openWebBrowser } from '@/services/resourceLinks'
import { formatDecimal } from '@coder/mixed-answer/source'

defineProps<{
  snapshot: RemoteUsage
  compact?: boolean
  hideRecharge?: boolean
}>()
const pricingExpanded = ref(false)
const notesExpanded = ref(false)

/** Keep missing native usage distinct from a measured zero.
 * @param value Native CLI token or request counter.
 */
function count(value: number | null) {
  return value === null ? '未提供' : formatDecimal(value, 0, 3)
}

/** Display small estimated amounts without rounding them to zero.
 * @param value Estimated cost.
 * @param currency Account currency for the estimate.
 */
function cost(value: number, currency: 'CNY' | 'USD') {
  const symbol = currency === 'CNY' ? '¥' : '$'

  return value === 0
    ? symbol + '0'
    : value < 0.000001
      ? '< ' + symbol + '0.000001'
      : symbol + value.toFixed(6)
}
</script>

<template>
  <view class="deepcode-billing">
    <view
      v-for="balance in snapshot.balances || []"
      :key="balance.currency"
      class="balance-block"
    >
      <view class="billing-row">
        <text>可用余额 · {{ balance.currency }}</text>

        <text class="balance-total"
          >{{ balance.currency === 'CNY' ? '¥' : '$' }}{{ balance.total }}</text
        >
      </view>

      <view v-if="!compact" class="billing-row muted">
        <text>赠送 {{ balance.granted }}</text>

        <text>充值 {{ balance.toppedUp }}</text>
      </view>
    </view>

    <text v-if="snapshot.accountAvailable === false" class="billing-warning"
      >账户不可用，请检查余额或账户状态。</text
    >

    <template v-if="!compact">
      <template v-if="snapshot.billing">
        <text class="billing-heading">本机用量 · 参考统计</text>

        <text v-if="!snapshot.billing.models.length" class="muted"
          >暂无用量记录</text
        >

        <view
          v-for="item in snapshot.billing.models"
          :key="item.model"
          class="billing-block"
        >
          <text class="billing-heading">{{ item.model }}</text>

          <view class="billing-row"
            ><text>请求次数</text><text>{{ count(item.requests) }}</text></view
          >

          <view class="billing-row"
            ><text>输入 token</text><text>{{ count(item.input) }}</text></view
          >

          <view class="billing-row"
            ><text>缓存命中 / 未命中</text
            ><text
              >{{ count(item.cacheHit) }} / {{ count(item.cacheMiss) }}</text
            ></view
          >

          <view class="billing-row"
            ><text>输出 token</text><text>{{ count(item.output) }}</text></view
          >

          <view class="billing-row"
            ><text>其中思考 token</text
            ><text>{{ count(item.reasoning) }}</text></view
          >

          <view class="billing-row"
            ><text>参考费用</text
            ><text>{{
              item.estimatedMin === null || item.estimatedMax === null
                ? '暂无法估算'
                : cost(
                    item.estimatedMin,
                    snapshot.billing.pricing?.currency || 'USD',
                  ) +
                  '–' +
                  cost(
                    item.estimatedMax,
                    snapshot.billing.pricing?.currency || 'USD',
                  )
            }}</text></view
          >
        </view>
      </template>

      <view class="billing-price-actions">
        <button
          v-if="snapshot.billing?.pricing"
          class="billing-price-button"
          hover-class="none"
          :aria-expanded="pricingExpanded"
          @click="pricingExpanded = !pricingExpanded"
        >
          参考单价
        </button>

        <button
          v-if="!hideRecharge"
          class="billing-price-button billing-recharge"
          hover-class="none"
          @click="openWebBrowser('https://platform.deepseek.com/usage')"
        >
          去充值
        </button>
      </view>

      <template v-if="snapshot.billing?.pricing">
        <view v-if="pricingExpanded" class="billing-details">
          <text class="muted">低峰 / 高峰 · 每百万 token</text>

          <view
            v-for="rate in snapshot.billing.pricing.rates"
            :key="rate.model + rate.currency"
            class="billing-block"
          >
            <text class="billing-heading"
              >{{ rate.model }} · {{ rate.currency }}</text
            >

            <view class="billing-row"
              ><text>输入 · 缓存命中</text
              ><text
                >{{ rate.currency === 'CNY' ? '¥' : '$'
                }}{{ rate.cacheHit[0] }} /
                {{ rate.currency === 'CNY' ? '¥' : '$'
                }}{{ rate.cacheHit[1] }}</text
              ></view
            >

            <view class="billing-row"
              ><text>输入 · 缓存未命中</text
              ><text
                >{{ rate.currency === 'CNY' ? '¥' : '$'
                }}{{ rate.cacheMiss[0] }} /
                {{ rate.currency === 'CNY' ? '¥' : '$'
                }}{{ rate.cacheMiss[1] }}</text
              ></view
            >

            <view class="billing-row"
              ><text>输出</text
              ><text
                >{{ rate.currency === 'CNY' ? '¥' : '$' }}{{ rate.output[0] }} /
                {{ rate.currency === 'CNY' ? '¥' : '$'
                }}{{ rate.output[1] }}</text
              ></view
            >
          </view>

          <text class="muted">{{ snapshot.billing.pricing.peakHours }}</text>

          <text class="muted">{{ snapshot.billing.pricing.tools }}</text>

          <text class="muted"
            >单价核对于 {{ snapshot.billing.pricing.checkedAt }}</text
          >

          <button
            class="billing-link"
            hover-class="none"
            @click="openWebBrowser(snapshot.billing.pricing.source)"
          >
            官方价格
          </button>
        </view>
      </template>

      <view v-if="snapshot.billing" class="billing-actions">
        <button
          class="billing-link"
          hover-class="none"
          :aria-expanded="notesExpanded"
          @click="notesExpanded = !notesExpanded"
        >
          统计说明
        </button>

        <button
          class="billing-link"
          hover-class="none"
          @click="openWebBrowser('https://platform.deepseek.com/usage')"
        >
          官方账单
        </button>
      </view>

      <view
        v-if="notesExpanded && snapshot.billing"
        class="billing-details muted"
      >
        <text>{{ snapshot.billing.scope }}</text>

        <text v-if="snapshot.billing.pricing"
          >人民币与美元单独计价，不作汇率换算。</text
        >

        <text v-for="warning in snapshot.billing.warnings" :key="warning">{{
          warning
        }}</text>
      </view>
    </template>
  </view>
</template>

<style scoped lang="scss">
.deepcode-billing,
.balance-block,
.billing-block,
.billing-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.deepcode-billing {
  gap: 14px;
  font-size: calc(12px + var(--popup-font-size-offset, 0px));
  line-height: 1.6;
  color: var(--neutral-bb);
  overflow-wrap: anywhere;
}
.billing-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 12px;
}
.billing-heading,
.balance-total {
  color: var(--neutral-ee);
  font-weight: 600;
}
.billing-block {
  padding-block: 10px;
  border-block: 1px solid var(--neutral-32);
}
.muted {
  color: var(--neutral-98);
}
.billing-warning {
  color: var(--text-warning);
}
.billing-link {
  margin: 0;
  padding: 4px 0;
  min-height: 32px;
  color: var(--neutral-98);
  background: var(--transparent);
  font-size: inherit;
  line-height: 1.6;
}
.billing-link:not(:disabled):is(:hover, :active) {
  background: var(--transparent);
}
.billing-price-actions,
.billing-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.billing-price-actions {
  flex-wrap: wrap;
}
.billing-recharge {
  margin-left: auto;
}
.billing-price-button {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 5px 12px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-8);
  color: var(--neutral-ee);
  background: var(--surface-raised);
  font-size: inherit;
  line-height: 1.6;
}
</style>

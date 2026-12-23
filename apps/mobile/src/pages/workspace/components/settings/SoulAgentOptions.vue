<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  soulSaveTriggers,
  type SoulAgentSettings,
  type SoulSaveTrigger,
} from '@coder/protocol/remote'
import AppInput from '@/components/AppInput.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import { transport } from '@/services/transport'

const props = defineProps<{ agentId: string; available: boolean }>()
const levels = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
] as const
const triggerLabels: Record<SoulSaveTrigger, string> = {
  messageAccepted: '提交消息',
  questionAnswered: '回复提问',
  turnCompleted: '本轮结束',
  manualCompaction: '手动压缩',
  automaticCompaction: '自动压缩',
  archived: '归档会话',
}
const settings = ref<SoulAgentSettings>()
const days = ref('')
const error = ref('')
const valid = computed(
  () =>
    days.value === '' ||
    (new RegExp('^\\d+$').test(days.value) &&
      Number(days.value) >= 1 &&
      Number.isSafeInteger(Number(days.value))),
)
let revision = 0
let saved: SoulAgentSettings | undefined
let lastSuccessful = 0

/** 读取或即时提交当前智能体修改的字段。
 * @param patch 本次变更的字段，省略时只读取。
 */
async function sync(patch?: Partial<SoulAgentSettings>) {
  if (!props.available || (patch && !settings.value)) {
    return
  }
  const ticket = ++revision
  const agentId = props.agentId

  error.value = ''

  if (patch && settings.value) {
    settings.value = { ...settings.value, ...patch }
  }

  try {
    const result = await transport.request<SoulAgentSettings>(
      'soul.agentSettings',
      {
        agentId,
        ...(patch && { settings: patch }),
      },
    )

    if (
      !props.available ||
      agentId !== props.agentId ||
      ticket < lastSuccessful
    ) {
      return
    }

    if (!Array.isArray(result?.saveOn)) {
      throw new Error('无法读取记忆设置')
    }

    lastSuccessful = ticket

    saved = result

    if (ticket === revision) {
      settings.value = result

      if (!patch) {
        days.value = result.retentionDays?.toString() ?? ''
      }
    }
  } catch {
    if (ticket === revision && props.available && agentId === props.agentId) {
      settings.value = saved

      error.value = patch ? '记忆设置保存失败' : '无法读取记忆设置'

      if (patch && 'retentionDays' in patch) {
        days.value = saved?.retentionDays?.toString() ?? ''
      }
    }
  }
}

/** 数字输入结束时保存，留空代表长期保留。 */
function saveDays() {
  if (settings.value && valid.value) {
    const retentionDays = days.value === '' ? null : Number(days.value)

    if (retentionDays !== settings.value.retentionDays) {
      void sync({ retentionDays })
    }
  }
}

/** 切换选择的保存时机，其他时机保留原选择。
 * @param trigger 用户点击的时机。
 */
function toggleTrigger(trigger: SoulSaveTrigger) {
  if (!settings.value) {
    return
  }
  const current = settings.value.saveOn

  void sync({
    saveOn: current.includes(trigger)
      ? current.filter((value) => value !== trigger)
      : [...current, trigger],
  })
}

watch(
  [() => props.agentId, () => props.available],
  () => {
    revision++

    lastSuccessful = revision

    saved = undefined

    settings.value = undefined

    error.value = ''

    void sync()
  },
  { immediate: true },
)
</script>

<template>
  <slot name="heading" :settings="settings" :sync="sync" />

  <view v-if="settings || error" class="soul-options">
    <template v-if="settings">
      <view class="soul-option-row">
        <view class="soul-option">
          <text>记忆量</text>

          <AppSegmentedControl
            :model-value="settings.level"
            label="记忆量"
            :options="levels"
            @update:model-value="sync({ level: $event })"
          />
        </view>

        <view
          class="soul-option"
          data-tooltip="离开输入框后保存，过期记忆将自动清理"
        >
          <text>保留天数</text>

          <AppInput
            v-model="days"
            class="soul-days"
            numeric
            :maxlength="16"
            label="记忆保留天数"
            placeholder="长期"
            @confirm="saveDays"
            @blur="saveDays"
          >
            <template #suffix><text>天</text></template>
          </AppInput>
        </view>

        <view class="soul-option">
          <text>保存记忆提示</text>

          <AppSwitch
            class="soul-notice-switch"
            label="保存记忆提示"
            :model-value="settings.showSaveNotice"
            @update:model-value="sync({ showSaveNotice: $event })"
          />
        </view>
      </view>

      <text v-if="!valid" class="soul-option-error" role="alert"
        >请输入正整数，留空为长期保留。</text
      >

      <view class="soul-triggers">
        <text>保存时机</text>

        <view class="soul-trigger-list" role="group" aria-label="保存时机">
          <button
            v-for="trigger in soulSaveTriggers"
            :key="trigger"
            hover-class="none"
            class="soul-trigger"
            :aria-pressed="settings.saveOn.includes(trigger)"
            @click="toggleTrigger(trigger)"
          >
            {{ triggerLabels[trigger] }}
          </button>
        </view>
      </view>
    </template>

    <view v-if="error" class="soul-option-error" role="alert">
      <text>{{ error }}</text>

      <button
        v-if="!settings"
        class="text-button"
        hover-class="none"
        @click="sync()"
      >
        重试
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.soul-options {
  display: grid;
  gap: 8px;
  font-size: 12px;
  color: var(--neutral-dd);
}
.soul-option-row,
.soul-option,
.soul-trigger-list,
.soul-option-error {
  display: flex;
  align-items: center;
  gap: 8px;
}
.soul-option-row,
.soul-trigger-list {
  flex-wrap: wrap;
}
.soul-option-row {
  column-gap: 12px;
}
.soul-option {
  flex-shrink: 0;
}
.soul-triggers {
  display: grid;
  gap: 4px;
}
.soul-trigger-list {
  gap: 6px;
}
.soul-option :deep(.segment-option) {
  min-height: 24px;
  min-width: 26px;
  padding: 2px 4px;
}
.soul-days {
  width: 84px;
  min-height: 32px;
  padding: 0 9px;
}
.soul-days :deep(.input-control) {
  height: 30px;
}
.soul-notice-switch {
  height: 32px;
}
.soul-trigger {
  min-height: 26px;
  padding: 2px 8px;
  border: 1px solid var(--neutral-38);
  background: var(--hover-06);
  color: var(--neutral-99);
  font-size: 12px;
}
.soul-trigger[aria-pressed='true'] {
  border-color: color-mix(in srgb, var(--control-accent) 48%, transparent);
  background: color-mix(in srgb, var(--control-accent) 18%, transparent);
  color: var(--control-accent);
}
.soul-option-error {
  color: var(--toast-error-text);
}
</style>

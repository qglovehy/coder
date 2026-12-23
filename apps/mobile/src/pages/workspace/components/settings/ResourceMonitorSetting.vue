<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppInput from '@/components/AppInput.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import type { useComputerMemory } from '@/composables/useComputerMemory'
import {
  maxResourceInterval,
  minResourceInterval,
} from '@coder/protocol/computerMemory'

const props = defineProps<{ monitor: ReturnType<typeof useComputerMemory> }>()
const interval = ref('')
const seconds = computed(() =>
  new RegExp('^\\d+$').test(interval.value.trim())
    ? Number(interval.value)
    : NaN,
)
const invalid = computed(
  () =>
    !Number.isInteger(seconds.value) ||
    seconds.value < minResourceInterval ||
    seconds.value > maxResourceInterval,
)

watch(
  () => props.monitor.status.value?.intervalSeconds,
  (value) => {
    interval.value = value === undefined ? '' : String(value)
  },
  { immediate: true },
)

/** 提交开关变更，同时保留服务器已确认的间隔。
 * @param enabled 是否采集资源数据。
 */
function toggle(enabled: boolean) {
  const state = props.monitor.status.value

  if (state) {
    void props.monitor.configure({ ...state, enabled })
  }
}

/** 保存已校验的读取间隔。 */
function save() {
  const state = props.monitor.status.value

  if (state && !invalid.value && seconds.value !== state.intervalSeconds) {
    void props.monitor.configure({ ...state, intervalSeconds: seconds.value })
  }
}
</script>

<template>
  <view class="resource-settings">
    <view class="resource-settings-row">
      <text>资源监控</text>

      <AppSwitch
        label="资源监控"
        :model-value="monitor.status.value?.enabled === true"
        :disabled="!monitor.status.value || monitor.saving.value"
        @update:model-value="toggle"
      />
    </view>

    <view v-if="monitor.status.value" class="resource-settings-row">
      <text>读取间隔（秒）</text>

      <AppInput
        v-model="interval"
        class="resource-interval"
        label="读取间隔（秒）"
        :placeholder="`${minResourceInterval}–${maxResourceInterval}`"
        :disabled="monitor.saving.value"
        @confirm="save"
      />

      <button
        class="resource-action"
        :disabled="
          invalid ||
          seconds === monitor.status.value.intervalSeconds ||
          monitor.saving.value
        "
        @click="save"
      >
        保存
      </button>
    </view>

    <text
      v-if="monitor.status.value && invalid"
      class="resource-error"
      role="status"
      >请输入 {{ minResourceInterval }} 到
      {{ maxResourceInterval }} 秒之间的整数</text
    >
    <text
      v-else-if="monitor.error.value"
      class="resource-error"
      role="status"
      >{{ monitor.error.value }}</text
    >

    <button
      v-if="!monitor.status.value && monitor.error.value"
      class="resource-action"
      @click="monitor.load()"
    >
      重试
    </button>
  </view>
</template>

<style scoped>
.resource-settings {
  padding: 8px 0;
  border-bottom: 1px solid var(--hover-08);
  font-size: 13px;
}
.resource-settings-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.resource-settings-row > text {
  margin-right: auto;
}
.resource-interval {
  width: 74px;
}
.resource-action {
  flex-shrink: 0;
  padding: 6px 10px;
  border-radius: var(--radius-pill);
  background: var(--hover-08);
  white-space: nowrap;
}
.resource-error {
  display: block;
  padding-top: 6px;
  color: var(--text-error);
  font-size: 12px;
}
</style>

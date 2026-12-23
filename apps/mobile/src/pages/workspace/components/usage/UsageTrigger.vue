<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  anchorId: string
  remaining: { period: string; label: string; color: string }
  localModel?: boolean
  omni?: boolean
  compact?: boolean
  expanded: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <button
    :id="anchorId"
    hover-class="none"
    class="icon-button header-metric-button quota-trigger"
    :class="{ 'header-metric-icon': compact }"
    :role="omni ? 'button' : undefined"
    :tabindex="omni ? 0 : undefined"
    :data-omni-keyboard="omni ? '' : undefined"
    :aria-expanded="expanded"
    :aria-label="
      localModel
        ? '查看使用额度 · 本地模型不限额'
        : '查看使用额度 · ' + remaining.period + '剩余 ' + remaining.label
    "
    @click="emit('toggle')"
  >
    <AppIcon name="quota" :size="18" />
    <text
      v-if="!compact"
      class="quota-percent"
      :style="{ color: remaining.color }"
    >
      {{ remaining.label }}
    </text>
  </button>
</template>

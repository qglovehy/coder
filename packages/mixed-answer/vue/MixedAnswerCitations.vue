<script setup lang="ts">
defineProps<{ numbers: number[] }>()
</script>

<template>
  <view v-if="numbers.length" class="mixed-citations" aria-label="来源引用">
    <text v-for="number in numbers" :key="number">[{{ number }}]</text>
  </view>
</template>

<style scoped>
.mixed-citations {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--neutral-aa);
}
</style>

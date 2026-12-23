<script setup lang="ts">
defineProps<{ message: string }>()
</script>

<template>
  <view class="app-empty-state" role="status">
    <text class="app-empty-message">{{ message }}</text>
  </view>
</template>

<style scoped>
.app-empty-state {
  display: grid;
  flex: 1;
  place-items: center;
  min-height: 96px;
  text-align: center;
  color: var(--neutral-aa);
  font-size: 13px;
}
</style>

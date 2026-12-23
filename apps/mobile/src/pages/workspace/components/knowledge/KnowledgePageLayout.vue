<script setup lang="ts">
defineProps<{ profile: boolean; fill?: boolean }>()
</script>

<template>
  <view v-if="profile" class="knowledge-profile-layout">
    <view class="knowledge-page"><slot /></view>
    <slot name="aside" />
  </view>
  <view v-else class="knowledge-page" :class="{ 'knowledge-page-fill': fill }">
    <slot />
  </view>
</template>

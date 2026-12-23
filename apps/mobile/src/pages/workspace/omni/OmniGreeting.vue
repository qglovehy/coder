<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <view class="omni-greeting">
    <view class="omni-greeting-art" aria-hidden="true">
      <view class="omni-greeting-icon">
        <slot />
      </view>
    </view>
    <text class="omni-greeting-title">{{ title }}</text>
  </view>
</template>

<style scoped>
.omni-greeting {
  --omni-greeting-art-size: clamp(92px, 18vh, 128px);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  gap: 9px;
  margin-inline: 12px;
  margin-block-end: 14px;
  font-size: clamp(19px, 4vw, 22px);
  font-weight: 680;
  line-height: 1.3;
  text-align: center;
}

.omni-greeting-art {
  position: relative;
  width: var(--omni-greeting-art-size);
  height: var(--omni-greeting-art-size);
}

/* 图标只在共用的展示区域内绘制，图形大小不参与标题和输入框的排版。 */
.omni-greeting-icon {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: var(--omni-greeting-art-size);
}

.omni-greeting-title {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-height: 520px) {
  .omni-greeting {
    --omni-greeting-art-size: 64px;
  }
}

@media (max-height: 420px) {
  .omni-greeting {
    gap: 3px;
    margin-bottom: 6px;
  }
}
</style>

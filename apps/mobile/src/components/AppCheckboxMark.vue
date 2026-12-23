<script setup lang="ts">
defineProps<{ checked: boolean | 'mixed' }>()
</script>

<template>
  <view
    class="checkbox-mark"
    :class="{ active: checked !== false }"
    aria-hidden="true"
  >
    <view v-if="checked === true" class="checkbox-tick" />
    <view v-else-if="checked === 'mixed'" class="checkbox-mixed" />
  </view>
</template>

<style scoped lang="scss">
.checkbox-mark {
  display: grid;
  flex: 0 0 18px;
  place-items: center;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border: 1px solid var(--neutral-60);
  border-radius: var(--radius-4);
}
.checkbox-mark.active {
  border-color: var(--control-accent);
  color: var(--control-accent);
}
.checkbox-tick {
  width: 5px;
  height: 10px;
  border: solid var(--control-accent);
  border-width: 0 2px 2px 0;
  transform: translateY(-1px) rotate(45deg);
}
.checkbox-mixed {
  width: 9px;
  height: 2px;
  background: var(--control-accent);
}
</style>

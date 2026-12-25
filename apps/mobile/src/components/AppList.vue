<script setup lang="ts">
withDefaults(defineProps<{ items: string[]; ordered?: boolean; start?: number; nested?: boolean }>(), {
  ordered: false,
  start: 1,
})
</script>

<template>
  <!-- #ifdef H5 -->
  <component
    :is="ordered ? 'ol' : 'ul'"
    :start="ordered ? start : undefined"
    class="app-list app-list-web"
    :class="{ 'app-list-nested': nested }"
    role="list"
  >
    <li v-for="(item, index) in items" :key="index" class="app-list-item">
      <text v-if="ordered" class="app-list-number" aria-hidden="true">{{ start + index }}</text>
      <view v-else class="app-list-symbol" aria-hidden="true" />
      <slot :item="item" :index="index">
        <text selectable>{{ item }}</text>
      </slot>
    </li>
  </component>
  <!-- #endif -->
  <!-- #ifndef H5 -->
  <view class="app-list app-list-native" :class="{ 'app-list-nested': nested }" role="list">
    <view
      v-for="(item, index) in items"
      :key="index"
      class="app-list-item"
      role="listitem"
    >
      <text v-if="ordered" class="app-list-number">{{ start + index }}</text>
      <view v-else class="app-list-symbol" aria-hidden="true" />
      <slot :item="item" :index="index">
        <text selectable>{{ item }}</text>
      </slot>
    </view>
  </view>
  <!-- #endif -->
</template>

<style scoped>
.app-list {
  min-width: 0;
  margin: 0;
  padding: 0 14px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  background: var(--surface-raised);
  list-style: none;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.app-list-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 10px;
  padding-block: 10px;
}

.app-list-item + .app-list-item {
  border-top: 1px solid var(--neutral-33);
}

.app-list-symbol,
.app-list-number {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  min-width: 22px;
  height: 22px;
  margin-top: calc(0.8em - 11px);
  border-radius: var(--radius-6);
  background: color-mix(in srgb, var(--control-accent) 13%, transparent);
}

.app-list-symbol::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: var(--radius-2);
  background: var(--control-accent);
  transform: rotate(45deg);
}

.app-list-number {
  padding-inline: 4px;
  color: color-mix(in srgb, var(--control-accent) 65%, var(--neutral-dd));
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.app-list-nested {
  padding-inline: 10px 0;
  border: 0;
  border-inline-start: 2px solid var(--neutral-77);
  border-radius: 0;
  background: transparent;
}
.app-list-nested > .app-list-item {
  gap: 6px;
  padding-block: 3px;
  border: 0;
}
.app-list-nested > .app-list-item > :is(.app-list-symbol, .app-list-number) {
  min-width: 16px;
  background: transparent;
  color: var(--neutral-bb);
}
.app-list-nested > .app-list-item > .app-list-symbol::before {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--neutral-aa);
  transform: none;
}
</style>

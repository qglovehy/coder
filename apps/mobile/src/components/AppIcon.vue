<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{ name: string; size?: number; svg?: boolean }>(),
  {
    size: 20,
  },
)
const names = new Set([
  'codex',
  'codex1',
  'codex2',
  'codex3',
  'deepseek',
  'grok',
  'claude',
  'gemini',
  'sidebar',
  'fullscreen',
  'fullscreen-exit',
  'terminal',
  'local-model',
  'attachment',
  'picture',
  'microphone',
  'file',
  'grip',
  'menu',
  'folder',
  'folder-open',
  'folder-plus',
  'chat-plus',
  'knowledge',
  'plus',
  'edit',
  'chevron',
  'close',
  'arrow',
  'stop',
  'power-off',
  'power',
  'settings',
  'tool-settings',
  'arrow-left',
  'home',
  'clock',
  'calendar',
  'link',
  'table',
  'eye',
  'eye-off',
  'refresh',
  'loading',
  'download',
  'backup',
  'backup-download',
  'backup-upload',
  'proxy',
  'fast',
  'shield-alert',
  'fingerprint',
  'context-compact',
  'quota',
  'check',
  'copy',
  'check-bold',
  'more',
  'steer',
  'queued',
  'trash',
  'pin',
  'arrow-up',
  'arrow-down',
  'archive',
  'archive-restore',
  'plugin',
  'desktop-pet',
  'thermometer',
  'memory',
  'network-traffic',
])
let extension = 'png'

// #ifdef H5
extension = 'svg'
// #endif
const source = computed(
  () =>
    '/static/icons/' +
    (props.name === 'claude'
      ? 'terminal'
      : names.has(props.name)
        ? props.name
        : 'folder') +
    '.' +
    (props.svg ? 'svg' : extension),
)
</script>

<template>
  <view
    v-if="name === 'loading'"
    class="app-icon app-icon--loading"
    :style="{ width: size + 'px', height: size + 'px' }"
    aria-hidden="true"
  />
  <image
    v-else
    class="app-icon"
    :class="{
      'app-icon--account':
        name === 'codex1' || name === 'codex2' || name === 'codex3',
      'app-icon--monochrome':
        name === 'codex' ||
        name === 'deepseek' ||
        name === 'grok' ||
        name === 'claude' ||
        name === 'gemini',
    }"
    :src="source"
    :style="{ width: size + 'px', height: size + 'px' }"
    mode="aspectFit"
    aria-hidden="true"
  />
</template>

<style scoped>
.app-icon {
  display: block;
  flex-shrink: 0;
  vertical-align: middle;
  filter: var(--icon-filter);
}
.app-icon--monochrome {
  filter: var(--icon-monochrome-filter);
}
.app-icon--account {
  filter: none;
}
.app-icon--loading {
  background: var(--control-accent);
  mask: url('/static/icons/loading.svg') center / contain no-repeat;
  filter: none;
}
</style>

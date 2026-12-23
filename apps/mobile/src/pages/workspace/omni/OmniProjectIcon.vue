<script setup lang="ts">
import { computed } from 'vue'
import { useTheme } from '@/composables/useTheme'

const theme = useTheme()
const source = computed(() => {
  const accent = theme.value('--control-accent')
  const artwork = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" shape-rendering="geometricPrecision">
    <g stroke="${accent}" stroke-linecap="round" stroke-linejoin="round">
      <path d="M5.5 34.5V14Q5.5 10 9.5 10H16.5Q18.1 10 19.3 11.2L20.9 12.8Q22.1 14 23.7 14H37Q41 14 41 18V20.5" fill="none" stroke-opacity=".66" stroke-width="2.4"/>
      <path d="M10.5 19.5H38.5Q42.9 19.5 42 23.6L38.7 34.8Q37.8 38 34.4 38H9.5Q5.5 38 6 34L7.4 23Q7.8 19.5 10.5 19.5Z" fill="${accent}" fill-opacity=".17" stroke-width="2.6"/>
      <path d="M11.7 25H27.7" fill="none" stroke-opacity=".6" stroke-width="1.9"/>
    </g>
  </svg>`

  return 'data:image/svg+xml,' + encodeURIComponent(artwork)
})
</script>

<template>
  <image
    class="omni-project-icon"
    :src="source"
    mode="aspectFit"
    aria-hidden="true"
  />
</template>

<style scoped>
.omni-project-icon {
  display: block;
  width: 100%;
  height: 100%;
}
</style>

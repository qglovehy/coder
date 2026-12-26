<script setup lang="ts">
import { computed } from 'vue'
import { cliConnectionLabel, type CliProvider } from '@/services/cliProfiles'
import type { ApiConnection } from '@coder/protocol/apiConnections'

const props = defineProps<{
  provider?: CliProvider
  connections?: readonly Pick<ApiConnection, 'id' | 'name'>[]
}>()
const label = computed(() =>
  props.provider && cliConnectionLabel(props.provider, props.connections),
)
</script>

<template>
  <text v-if="label" class="execution-source" :title="label">{{ label }}</text>
</template>

<style scoped>
.execution-source {
  flex-shrink: 0;
  max-width: 40%;
  margin-left: auto;
  overflow: hidden;
  color: var(--neutral-88);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>

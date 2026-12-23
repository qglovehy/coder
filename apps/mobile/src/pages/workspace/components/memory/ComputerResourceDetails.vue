<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import { cliAccountLabel } from '@/services/cliProfiles'
import type {
  RemoteMemory,
  RemoteResourceProcesses,
} from '@coder/protocol/computerMemory'
import { computerResourceLabels } from './computerResourceLabels'
import MemoryStatusIcon from './MemoryStatusIcon.vue'

const props = defineProps<{
  visible: boolean
  snapshot: RemoteMemory | null
  readProcesses?: () => Promise<RemoteResourceProcesses | null>
}>()
const emit = defineEmits<{ close: [] }>()
const processes = shallowRef<RemoteResourceProcesses | null>(null)
const loading = shallowRef(false)
const unavailable = shallowRef(false)
let refreshProcesses: (() => Promise<void>) | undefined
const sections = [
  { value: 'sessions', label: '会话', icon: 'clock' },
  { value: 'processes', label: '进程', icon: 'terminal' },
  { value: 'network', label: '网络', icon: 'network-traffic' },
] as const
const section = shallowRef<(typeof sections)[number]['value']>('sessions')
const activeSection = computed(() =>
  props.readProcesses ? section.value : 'network',
)
const scope = shallowRef<'host' | 'container'>('host')
const scopes = [
  { value: 'host', label: '服务器' },
  { value: 'container', label: '容器' },
] as const
const containerScope = computed(() => props.snapshot?.scope === 'container')
const selectedSnapshot = computed(() =>
  containerScope.value && scope.value === 'host'
    ? (props.snapshot?.host ?? null)
    : props.snapshot,
)
const resourceTitle = computed(() =>
  containerScope.value
    ? scope.value === 'host'
      ? '服务器资源'
      : '容器资源'
    : '电脑资源',
)
const needsProcesses = computed(
  () => props.visible && activeSection.value !== 'network',
)
const summary = computed(() => computerResourceLabels(selectedSnapshot.value))
const sessions = computed(() =>
  (processes.value?.sessions ?? [])
    .slice()
    .sort((a, b) => (b.memory?.rssBytes ?? -1) - (a.memory?.rssBytes ?? -1)),
)
const rankings = computed(() => {
  const data = processes.value

  if (!data) {
    return []
  }

  if (containerScope.value && scope.value === 'host') {
    return data.serverTop?.length
      ? [{ title: '系统进程', entries: data.serverTop }]
      : []
  }

  return [
    ...(data.coderTop?.length
      ? [{ title: 'CodeR 进程', entries: data.coderTop }]
      : []),
    { title: '系统进程', entries: data.hostTop },
  ]
})

/** 以便于比较的内存单位展示系统计数。
 * @param bytes 进程当前驻留内存字节数。
 */
function memorySize(bytes: number) {
  return bytes >= 1024 ** 3
    ? (bytes / 1024 ** 3).toFixed(2) + ' GiB'
    : (bytes / 1024 ** 2).toFixed(1) + ' MiB'
}

watch(
  () => props.visible,
  () => {
    section.value = 'sessions'
  },
)

watch(
  [needsProcesses, () => props.readProcesses],
  ([needed, read], _previous, onCleanup) => {
    processes.value = null

    unavailable.value = false

    loading.value = false

    if (!needed || !read) {
      return
    }
    const request = read
    let active = true

    /** 详情可见时读取进程占用，等当前请求完成后再刷新。 */
    async function refresh() {
      if (loading.value) {
        return
      }

      loading.value = true

      const result = await request().catch(() => null)

      if (active) {
        processes.value = result

        unavailable.value = !result

        loading.value = false
      }
    }

    onCleanup(() => {
      active = false

      refreshProcesses = undefined
    })

    refreshProcesses = refresh

    void refresh()
  },
  { immediate: true },
)

watch(
  () => props.snapshot?.updatedAt,
  (updatedAt) => {
    if (updatedAt !== undefined) {
      void refreshProcesses?.()
    }
  },
)
</script>

<template>
  <AppFormDialog
    :visible="visible"
    :title="resourceTitle"
    class="resource-dialog"
    :scroll-body="false"
    @close="emit('close')"
  >
    <view class="resource-details">
      <AppSegmentedControl
        v-if="containerScope"
        v-model="scope"
        :options="scopes"
        label="资源范围"
      />

      <text v-if="selectedSnapshot?.osName" class="resource-muted">{{
        selectedSnapshot.osName
      }}</text>

      <text
        v-if="containerScope && scope === 'host' && !selectedSnapshot"
        class="resource-muted"
        >暂时无法读取服务器资源</text
      >
      <view class="resource-summary" :class="'memory-' + summary.level">
        <MemoryStatusIcon :level="summary.level" />

        <text class="resource-total">{{ summary.usage }}</text>

        <text class="resource-muted resource-capacity">{{
          summary.capacity
        }}</text>
      </view>

      <AppSegmentedControl
        v-if="readProcesses"
        v-model="section"
        :options="sections"
        label="资源类别"
      />

      <view :key="activeSection" class="resource-scroll" tabindex="0">
        <view v-if="activeSection === 'sessions'" class="resource-section">
          <view v-if="sessions.length" class="resource-heading">
            <text>正在运行的会话</text>

            <text>内存</text>
          </view>

          <template v-if="sessions.length">
            <view
              v-for="session in sessions"
              :key="session.threadId"
              class="resource-row"
            >
              <view class="resource-process">
                <text class="resource-name" :title="session.title">{{
                  session.title
                }}</text>

                <text class="resource-muted">
                  {{ cliAccountLabel(session.provider) }}
                  {{
                    session.memory?.scope === 'shared'
                      ? ' · 共享 PID ' + session.memory.pid
                      : ''
                  }}
                </text>
              </view>

              <text v-if="session.memory" class="resource-value">{{
                memorySize(session.memory.rssBytes)
              }}</text>

              <text v-else class="resource-muted">暂无读数</text>
            </view>
          </template>

          <text v-else class="resource-empty">
            {{
              loading
                ? '正在读取'
                : unavailable
                  ? '暂时无法读取进程'
                  : '当前没有运行中的会话'
            }}
          </text>
        </view>

        <template v-else-if="activeSection === 'processes'">
          <view
            v-for="ranking in rankings"
            :key="ranking.title"
            class="resource-section"
          >
            <view class="resource-heading">
              <text>{{ ranking.title }}</text>

              <text>内存</text>
            </view>

            <view
              v-for="entry in ranking.entries"
              :key="entry.pid"
              class="resource-row"
            >
              <view class="resource-process">
                <text class="resource-name" :title="entry.name">{{
                  entry.name
                }}</text>

                <text class="resource-muted">PID {{ entry.pid }}</text>
              </view>

              <text class="resource-value">{{
                memorySize(entry.rssBytes)
              }}</text>
            </view>
          </view>

          <text v-if="!rankings.length" class="resource-empty">
            {{ loading ? '正在读取' : '暂时无法读取进程' }}
          </text>
        </template>

        <view v-else class="resource-section">
          <view v-if="summary.traffic" class="resource-network">
            <view class="resource-network-item">
              <text class="resource-muted">下行</text>

              <text class="resource-value resource-down"
                >↓ {{ summary.traffic.download }}</text
              >
            </view>

            <view class="resource-network-item">
              <text class="resource-muted">上行</text>

              <text class="resource-value resource-up"
                >↑ {{ summary.traffic.upload }}</text
              >
            </view>
          </view>

          <view class="resource-row">
            <text class="resource-muted">累计接收 / 发送</text>

            <text v-if="summary.networkTotals" class="resource-value"
              >{{ summary.networkTotals.received }} /
              {{ summary.networkTotals.sent }}</text
            >

            <text v-else class="resource-muted">暂无读数</text>
          </view>

          <view class="resource-row">
            <text class="resource-muted">内存带宽（读 / 写）</text>

            <text v-if="summary.bandwidth" class="resource-value"
              >{{ summary.bandwidth.read }} /
              {{ summary.bandwidth.write }}</text
            >

            <text v-else class="resource-muted">暂无读数</text>
          </view>
        </view>
      </view>
    </view>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.resource-dialog {
  --app-form-dialog-width: 600px;
  --app-form-dialog-height: 800px;
  --app-form-dialog-body-flex: 1;
}
.resource-details,
.resource-section,
.resource-process {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.resource-details {
  gap: 12px;
  width: 100%;
  min-height: 0;
  font-size: 13px;
  line-height: 1.45;
}
.resource-summary,
.resource-heading,
.resource-network {
  display: flex;
  align-items: center;
}
.resource-summary {
  flex-shrink: 0;
  gap: 8px;
}
.resource-scroll {
  flex: 1;
  min-height: 0;
  padding-inline-end: 12px;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  scrollbar-gutter: stable;
}
.resource-section + .resource-section {
  margin-top: 12px;
}
.resource-total {
  font-size: 22px;
  line-height: 1.15;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.resource-capacity {
  margin-left: auto;
}
.memory-normal .resource-total {
  color: var(--quota-full);
}
.memory-warning .resource-total {
  color: var(--toast-warning-text);
}
.memory-critical .resource-total {
  color: var(--toast-error-text);
}
.resource-heading {
  justify-content: space-between;
  margin-bottom: 4px;
  color: var(--neutral-bb);
  font-size: 12px;
}
.resource-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
}
.resource-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.resource-empty {
  padding: 14px 0;
}
.resource-muted,
.resource-empty {
  color: var(--neutral-bb);
}
.resource-muted {
  font-size: 12px;
}
.resource-value {
  flex-shrink: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.resource-network {
  gap: 16px;
  margin-bottom: 6px;
}
.resource-network-item {
  display: flex;
  align-items: center;
  gap: 5px;
}
.resource-down {
  color: var(--toast-success-text);
}
.resource-up {
  color: var(--control-accent);
}
</style>

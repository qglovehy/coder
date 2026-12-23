<script setup lang="ts">
import { ref, watch } from 'vue'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import AppPagination from '@/components/AppPagination.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import { useArchivedSessions } from '@/composables/useArchivedSessions'

const props = defineProps<{ connected: boolean }>()
const {
  query,
  result,
  supported,
  restoreSupported,
  loading,
  restoringId,
  error,
  load,
  restore,
} = useArchivedSessions(() => props.connected)
const listScroll = ref<InstanceType<typeof AppScrollView> | null>(null)

/** 显示会话最近活动时间，兼容缺少时间的旧会话。
 * @param seconds 会话元数据中的 Unix 秒数。
 */
function activityDate(seconds: number) {
  const date = new Date(seconds * 1000)

  return seconds > 0 && Number.isFinite(date.getTime())
    ? date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
    : ''
}

watch(
  () => result.value?.page,
  () => {
    void listScroll.value?.scrollTo(0)
  },
)
</script>

<template>
  <section class="archived-sessions" aria-label="归档会话">
    <view class="archive-heading">
      <text class="archive-title">归档会话</text>
    </view>

    <view class="archive-toolbar">
      <AppInput
        v-model="query"
        label="搜索归档会话"
        placeholder="搜索归档会话"
        :maxlength="200"
        :disabled="!connected || supported !== true || !!restoringId"
      />

      <button
        class="icon-button archive-refresh"
        hover-class="none"
        aria-label="刷新归档会话"
        data-tooltip="刷新"
        :disabled="!connected || loading || !!restoringId"
        @click="load()"
      >
        <AppIcon name="refresh" :size="17" />
      </button>
    </view>

    <text v-if="!connected" class="archive-status" role="status">
      连接电脑后管理归档会话
    </text>

    <template v-else>
      <text v-if="error" class="archive-error" role="alert">
        {{ error }}
      </text>

      <text v-if="supported && !restoreSupported" class="archive-status">
        更新电脑代理后可恢复会话
      </text>

      <AppScrollView ref="listScroll" class="archive-scroll" scroll-y>
        <view v-if="result?.threads.length" class="archive-list">
          <view
            v-for="thread in result.threads"
            :key="thread.id"
            class="archive-row"
          >
            <AppIcon class="archive-icon" name="archive" :size="17" />

            <view class="archive-info">
              <text class="archive-name">{{ conversationTitle(thread) }}</text>

              <view class="archive-meta">
                <text v-if="thread.projectName">{{ thread.projectName }}</text>

                <text v-if="thread.updatedAt">{{
                  activityDate(thread.updatedAt)
                }}</text>
              </view>
            </view>

            <button
              v-if="restoreSupported"
              class="icon-button archive-restore"
              hover-class="none"
              :aria-label="'恢复会话：' + conversationTitle(thread)"
              :aria-busy="restoringId === thread.id"
              :data-tooltip="restoringId === thread.id ? '恢复中…' : '恢复'"
              :disabled="loading || !!restoringId"
              @click="restore(thread)"
            >
              <AppIcon
                :class="{ 'archive-restoring': restoringId === thread.id }"
                :name="
                  restoringId === thread.id ? 'refresh' : 'archive-restore'
                "
                :size="18"
                svg
              />
            </button>
          </view>
        </view>

        <text
          v-if="loading && !result?.threads.length"
          class="archive-status"
          role="status"
        >
          正在读取归档会话…
        </text>

        <text
          v-else-if="!result?.threads.length && !error && !loading"
          class="archive-status"
          role="status"
        >
          {{
            supported === false
              ? '更新电脑代理后可查看归档会话'
              : query.trim()
                ? '没有匹配的归档会话'
                : '暂无归档会话'
          }}
        </text>
      </AppScrollView>

      <AppPagination
        v-if="result"
        :page="result.page"
        :page-count="result.pageCount"
        :disabled="loading || !!restoringId"
        @change="load"
      />
    </template>
  </section>
</template>

<style scoped lang="scss">
.archived-sessions {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  min-width: 0;
}
.archive-heading {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
}
.archive-toolbar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}
.archive-toolbar :deep(.app-input) {
  flex: 1;
  min-height: 36px;
  --app-input-radius: var(--radius-9);
}
.archive-title {
  color: var(--neutral-dd);
  font-size: 15px;
  font-weight: 650;
}
.archive-refresh {
  flex: 0 0 36px;
  height: 36px;
}
.archive-scroll {
  flex: 1;
  height: 0;
  min-width: 0;
}
.archive-list {
  border-block: 1px solid var(--neutral-38);
}
.archive-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-height: 58px;
  padding: 6px 4px;
}
.archive-row + .archive-row {
  border-top: 1px solid var(--neutral-38);
}
.archive-row:is(:hover, :focus-within) {
  background: var(--hover-08);
}
.archive-icon {
  opacity: 0.68;
}
.archive-info {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.archive-name {
  color: var(--neutral-dd);
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.archive-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  overflow-wrap: anywhere;
}
.archive-meta,
.archive-status {
  color: var(--neutral-aa);
  font-size: 12px;
}
.archive-error {
  color: var(--error);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.archive-restore {
  width: 36px;
  min-height: 36px;
}
.archive-restore:is(:disabled, [disabled]):not([aria-busy='true'])
  :deep(.app-icon) {
  opacity: 0.35;
}
@media (prefers-reduced-motion: no-preference) {
  .archive-restoring {
    animation: spin 900ms linear infinite;
  }
}
@media (max-width: 480px) {
  .archive-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .archive-icon {
    display: none;
  }
}
</style>

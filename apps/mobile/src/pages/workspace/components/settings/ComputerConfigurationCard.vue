<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'
import { message } from '@/services/message'

withDefaults(
  defineProps<{
    directory: string
    file: string
    connected: boolean
    loading: boolean
    opening: boolean
    desktopAvailable?: boolean
    uninstallAvailable?: boolean
    uninstalling?: boolean
    error: string
  }>(),
  { desktopAvailable: true },
)
const emit = defineEmits<{ open: []; retry: []; uninstall: [] }>()
const configurationFiles = [
  { name: 'agent.env', description: '连接口令、中转密钥、语音与邮件' },
  { name: 'remote.json', description: '公网中转地址与电脑标识' },
  { name: 'agent.*.env', description: '各 CLI 的程序路径和专用选项' },
]

/** 复制电脑目录，系统拒绝剪贴板访问时提供可重试反馈。
 * @param directory 代理返回的配置目录，仅作为文本复制。
 */
function copyDirectory(directory: string) {
  uni.setClipboardData({
    data: directory,
    success: () => message.success('配置路径已复制'),
    fail: () => message.error('复制失败，请长按路径复制或重试'),
  })
}
</script>

<template>
  <view
    class="computer-configuration workspace-surface workspace-card"
    role="region"
    aria-label="电脑配置"
  >
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="configuration-heading">
      <view class="configuration-icon">
        <AppIcon name="folder" :size="20" />
      </view>

      <view class="configuration-heading-copy">
        <text class="configuration-title">电脑配置</text>

        <text class="configuration-subtitle"
          >密钥与运行数据，统一保存在电脑</text
        >
      </view>
    </view>

    <view v-if="connected && directory" class="configuration-location">
      <view class="configuration-location-heading">
        <text class="configuration-caption">配置目录</text>

        <button
          hover-class="none"
          class="configuration-copy"
          aria-label="复制配置路径"
          data-tooltip="复制配置路径"
          @click="copyDirectory(directory)"
        >
          <AppIcon name="copy" :size="16" />

          <text>复制</text>
        </button>
      </view>

      <text selectable class="configuration-path">{{ directory }}</text>

      <text v-if="file" selectable class="configuration-current"
        >当前主配置：{{ file }}</text
      >
    </view>

    <view v-else class="configuration-empty" role="status">
      <text>{{
        loading
          ? '正在读取电脑配置位置…'
          : connected
            ? '暂未获取到配置位置'
            : '连接电脑后，可查看并打开配置目录'
      }}</text>

      <button
        v-if="connected && !loading"
        hover-class="none"
        class="configuration-link"
        @click="emit('retry')"
      >
        重新获取
      </button>
    </view>

    <view class="configuration-files">
      <view
        v-for="entry in configurationFiles"
        :key="entry.name"
        class="configuration-file"
      >
        <text class="configuration-filename">{{ entry.name }}</text>

        <text class="configuration-description">{{ entry.description }}</text>
      </view>
    </view>

    <text v-if="error" class="configuration-error" role="alert">{{
      error
    }}</text>

    <button
      v-if="desktopAvailable !== false"
      hover-class="none"
      class="secondary-button configuration-open"
      aria-label="在电脑打开配置目录"
      :disabled="!connected || !directory || loading || opening"
      @click="emit('open')"
    >
      <AppIcon :name="opening ? 'clock' : 'folder-open'" :size="18" />

      <text>{{ opening ? '正在电脑上打开…' : '在电脑打开配置目录' }}</text>
    </button>

    <text class="configuration-footnote"
      >修改后重启 PC Agent 生效。目录含私有凭据，请勿随源码分发。</text
    >

    <button
      v-if="uninstallAvailable"
      hover-class="none"
      class="secondary-button configuration-open configuration-uninstall"
      aria-label="卸载 CodeR"
      :aria-busy="uninstalling || false"
      :disabled="!connected || uninstalling"
      @click="emit('uninstall')"
    >
      <AppIcon :name="uninstalling ? 'clock' : 'trash'" :size="18" />

      <text>{{ uninstalling ? '正在打开卸载页面…' : '卸载 CodeR' }}</text>
    </button>
  </view>
</template>

<style scoped lang="scss">
.computer-configuration {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-14);
  background: var(--surface-dialog);
}
.configuration-heading,
.configuration-location-heading,
.configuration-file,
.configuration-copy,
.configuration-open {
  display: flex;
  align-items: center;
  gap: 8px;
}
.configuration-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-10);
  background: var(--surface-raised);
}
.configuration-heading-copy,
.configuration-location,
.configuration-files,
.configuration-empty {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 6px;
}
.configuration-title {
  color: var(--neutral-ee);
  font-size: 14px;
  font-weight: 600;
}
.configuration-subtitle,
.configuration-caption,
.configuration-description,
.configuration-current,
.configuration-footnote,
.configuration-empty {
  color: var(--neutral-99);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.configuration-location {
  padding: 10px 12px;
  border-radius: var(--radius-9);
  background: var(--surface-raised);
}
.configuration-location-heading {
  justify-content: space-between;
  flex-wrap: wrap;
}
.configuration-path,
.configuration-filename {
  font-family: var(--font-sans);
  color: var(--neutral-dd);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.configuration-current {
  font-size: 11px;
}
.configuration-copy {
  min-height: 32px;
  padding: 4px 6px;
  border-radius: var(--radius-6);
  color: var(--text-link);
  font-size: 12px;
  line-height: 20px;
}
.configuration-files {
  gap: 8px;
}
.configuration-file {
  align-items: flex-start;
  flex-wrap: wrap;
  column-gap: 12px;
  row-gap: 2px;
}
.configuration-filename {
  flex: 0 0 100px;
}
.configuration-description {
  flex: 1 1 120px;
}
.configuration-open {
  justify-content: center;
  flex-wrap: wrap;
  min-width: 0;
  min-height: 42px;
  padding: 10px 12px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-9);
  color: var(--neutral-ee);
  font-size: 13px;
  line-height: 20px;
  white-space: normal;
}
.configuration-open[disabled] {
  opacity: 0.5;
}
.configuration-uninstall {
  border-color: transparent;
  background: var(--danger-action-background);
  color: var(--text-error);
}
.configuration-error {
  padding: 8px 10px;
  border: 1px solid var(--border-error);
  border-radius: var(--radius-8);
  background: var(--surface-error);
  color: var(--text-error);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.configuration-link {
  align-self: flex-start;
  padding: 6px 0;
  color: var(--text-link);
  font-size: 12px;
}
</style>

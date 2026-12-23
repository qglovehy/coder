<script setup lang="ts">
import { ref } from 'vue'
import { usePreferencesStore } from '@/store/preferences'
import { pickAttachments } from '@/services/attachmentPicker'
import { showDialog } from '@/services/dialog'
import { message } from '@/services/message'

defineProps<{ connected: boolean }>()
const preferences = usePreferencesStore()
const busy = ref(false)
const restoring = ref(false)
const feedback = ref('')

/** 只通过当前 Docker 工作台同源请求发送连接口令和配置。
 * @param file 导入的 ZIP，下载时省略。
 */
async function transfer(file?: Blob) {
  const origin = new URL(preferences.agentUrl)

  if (
    origin.host !== window.location.host ||
    origin.pathname !== '/agent' ||
    origin.protocol !== (window.location.protocol === 'https:' ? 'wss:' : 'ws:')
  ) {
    throw new Error('请打开 Docker 版 CodeR 的网页进行备份或恢复')
  }

  const {
    themeMode,
    themeColor,
    userSettings,
    promptCategories,
    rightPanel,
    sidebarWidths,
    sidebarCollapsed,
    codexUsageWarningEnabled,
    cliProfiles,
    cliProvider,
  } = preferences
  const response = await fetch(
    file ? '/container/backup' : '/container/backup/export',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + preferences.agentToken,
        'Content-Type': file ? 'application/zip' : 'application/json',
      },
      body:
        file ??
        JSON.stringify({
          themeMode,
          themeColor,
          userSettings,
          promptCategories,
          rightPanel,
          sidebarWidths,
          sidebarCollapsed,
          codexUsageWarningEnabled,
          cliProfiles,
          cliProvider,
        }),
    },
  )

  if (!response.ok) {
    const value = await response.json().catch(() => ({}))

    throw new Error(value.error || '配置备份操作失败')
  }

  return response
}

/** 下载 ZIP，浏览器完成读取后释放临时链接。 */
async function download() {
  if (busy.value) {
    return
  }

  busy.value = true

  feedback.value = ''

  try {
    const response = await transfer()
    const url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')

    link.href = url

    link.download =
      'CodeR-config-' + new Date().toISOString().slice(0, 10) + '.zip'

    link.click()

    setTimeout(() => URL.revokeObjectURL(url), 1000)

    message.success('配置备份已下载')
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : '下载备份失败'
  } finally {
    busy.value = false
  }
}

/** 用户确认后才上传并重载配置。 */
async function restore() {
  if (busy.value) {
    return
  }

  busy.value = true

  feedback.value = ''

  try {
    const [selected] = await pickAttachments('file', {
      accept: '.zip',
      multiple: false,
    })

    if (!selected) {
      return
    }

    try {
      if (
        !selected.blob ||
        !new RegExp('\\.zip$', 'i').test(selected.name) ||
        !selected.size ||
        selected.size > 32 * 1024 ** 2
      ) {
        throw new Error('请选择 32 MB 以内的 CodeR 配置备份 ZIP')
      }

      const { confirm } = await showDialog({
        title: '恢复 CodeR 配置',
        content:
          '恢复将覆盖备份中对应的配置并重新启动 CodeR，请先结束正在运行的任务。',
        confirmText: '恢复',
      })

      if (confirm) {
        restoring.value = true

        const response = await transfer(selected.blob)
        const value = (await response.json()) as {
          token?: string
          preferences?: unknown
        }

        if (value.token) {
          sessionStorage.setItem(
            'coder-container-connection',
            JSON.stringify({
              token: value.token,
              preferences: value.preferences,
            }),
          )

          window.location.reload()

          return
        }

        message.success('配置已恢复')
      }
    } finally {
      selected.dispose()
    }
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : '恢复配置失败'
  } finally {
    restoring.value = false

    busy.value = false
  }
}
</script>

<template>
  <view class="docker-backup" role="region" aria-label="备份与恢复">
    <text>备份与恢复</text>

    <view class="docker-backup-actions">
      <button
        class="secondary-button"
        hover-class="none"
        :disabled="!connected || busy"
        @click="download"
      >
        下载配置备份
      </button>

      <button
        class="secondary-button"
        hover-class="none"
        :loading="restoring"
        :aria-busy="restoring"
        :disabled="!connected || busy"
        @click="restore"
      >
        {{ restoring ? '正在导入…' : '导入配置备份' }}
      </button>
    </view>

    <text class="docker-backup-note">备份含账号和密钥，请妥善保管。</text>

    <text v-if="restoring" class="docker-backup-note" role="status">
      正在恢复配置，完成后页面将自动刷新。
    </text>

    <text v-if="feedback" class="docker-backup-error" role="alert">{{
      feedback
    }}</text>
  </view>
</template>

<style scoped>
.docker-backup {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}
.docker-backup-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.docker-backup-note {
  color: var(--neutral-aa);
}
.docker-backup-error {
  color: var(--text-error);
}
</style>

<script setup lang="ts">
import { ref, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppIcon from '@/components/AppIcon.vue'
import { showDialog } from '@/services/dialog'
import { usePreferencesStore } from '@/store/preferences'

const props = defineProps<{ visible: boolean }>()
const emit = defineEmits<{ close: [] }>()
const preferences = usePreferencesStore()
const volumes = [
  {
    key: 'program',
    title: '程序卷',
    description: '已安装程序和旧版本程序卷',
  },
  {
    key: 'configuration',
    title: '配置卷',
    description: '账号、连接口令、代理配置、会话记录和附件',
  },
  {
    key: 'projects',
    title: '项目卷',
    description: '保存在 Docker 项目卷中的项目文件',
  },
] as const
type Volume = (typeof volumes)[number]['key']
const selected = ref<Volume[]>([])
const busy = ref(false)
const checking = ref(false)
const available = ref(false)
const pending = ref(false)
const statusUnavailable = ref(false)
const error = ref('')

/** 向当前 Docker 工作台发送请求，避免把口令发送给另一个地址。
 * @param choices 程序、配置、项目三个选择位，省略时只读取状态。
 * @param signal 弹窗关闭时取消等待中的请求。
 */
async function request(choices?: string, signal?: AbortSignal) {
  const origin = new URL(preferences.agentUrl)

  if (
    origin.host !== window.location.host ||
    origin.pathname !== '/agent' ||
    origin.protocol !== (window.location.protocol === 'https:' ? 'wss:' : 'ws:')
  ) {
    throw new Error('请打开目标服务器的 Docker 网页进行卸载')
  }

  const response = await fetch('/container/uninstall', {
    method: choices === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + preferences.agentToken,
      'Content-Type': 'text/plain',
    },
    body: choices,
    signal,
  })
  const value = await response.json().catch(() => ({}))

  if (
    response.status === 404 ||
    (response.ok &&
      !['idle', 'pending', 'failed', 'accepted'].includes(value.status))
  ) {
    throw new Error('请在服务器使用新版部署包重新运行安装脚本，以启用网页卸载')
  }

  if (!response.ok) {
    throw new Error(value.error || '无法访问服务器的卸载服务')
  }

  return value.status
}

/** 更新卸载状态，连接中断后保留服务器接收请求的回执。
 * @param signal 用于取消过期的状态读取。
 */
async function refresh(signal: AbortSignal) {
  try {
    const status = await request(undefined, signal)

    if (signal.aborted) {
      return
    }

    available.value = true

    pending.value = status === 'pending'

    statusUnavailable.value = false

    error.value =
      status === 'failed' ? '宿主机卸载失败，请检查服务器日志后重试' : ''
  } catch (reason) {
    if (signal.aborted) {
      return
    }

    if (pending.value) {
      statusUnavailable.value = true
    } else {
      available.value = false

      error.value =
        reason instanceof Error ? reason.message : '无法读取卸载状态'
    }
  } finally {
    if (!signal.aborted) {
      checking.value = false
    }
  }
}

watch(
  () => props.visible,
  (visible, _previous, onCleanup) => {
    if (!visible) {
      return
    }

    selected.value = []

    pending.value = false

    statusUnavailable.value = false

    available.value = false

    checking.value = true

    error.value = ''
    const controller = new AbortController()
    let polling = false

    void refresh(controller.signal)

    const timer = setInterval(async () => {
      if (pending.value && !polling) {
        polling = true

        await refresh(controller.signal)

        polling = false
      }
    }, 3000)

    onCleanup(() => {
      clearInterval(timer)

      controller.abort()
    })
  },
  { immediate: true },
)

/** 切换要随卸载清理的卷。
 * @param volume 对应卸载脚本参数的卷键。
 */
function toggle(volume: Volume) {
  selected.value = selected.value.includes(volume)
    ? selected.value.filter((key) => key !== volume)
    : [...selected.value, volume]
}

/** 确认选中的卷后向宿主机提交卸载请求。 */
async function uninstall() {
  if (!available.value || busy.value || pending.value) {
    return
  }

  busy.value = true
  const chosen = volumes.filter(({ key }) => selected.value.includes(key))
  const choices = volumes
    .map(({ key }) => (selected.value.includes(key) ? '1' : '0'))
    .join('')

  try {
    const { confirm } = await showDialog({
      title: '确认卸载 CodeR',
      content: chosen.length
        ? '将永久删除' +
          chosen.map(({ title }) => title).join('、') +
          '，并卸载 CodeR。'
        : '将卸载 CodeR，保留三个数据卷。',
      confirmText: '卸载',
      cancelText: '取消',
    })

    if (confirm && props.visible) {
      error.value = ''

      await request(choices)

      pending.value = true
    }
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '提交卸载请求失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppFormDialog
    :visible="visible"
    title="卸载 CodeR"
    :busy="busy"
    :escape-enabled="!busy"
    @close="emit('close')"
  >
    <view v-if="pending" class="docker-uninstall-receipt" role="status">
      <text class="docker-uninstall-receipt-title">卸载请求已接收</text>

      <text v-if="statusUnavailable"
        >网页已无法查询卸载状态，可以关闭此页面。最终结果请查看服务器卸载日志。</text
      >

      <text v-else>服务器正在后台处理卸载，可以关闭此页面。</text>
    </view>

    <template v-else>
      <view
        class="docker-uninstall-options"
        role="group"
        aria-label="随卸载清理的卷"
      >
        <button
          v-for="volume in volumes"
          :key="volume.key"
          class="docker-uninstall-option text-button"
          hover-class="none"
          role="checkbox"
          :aria-label="volume.title"
          :aria-checked="selected.includes(volume.key)"
          :disabled="busy"
          @click="toggle(volume.key)"
        >
          <view class="docker-uninstall-check" aria-hidden="true">
            <AppIcon
              v-if="selected.includes(volume.key)"
              name="check"
              :size="14"
            />
          </view>

          <view class="docker-uninstall-label">
            <text>{{ volume.title }}</text>

            <text class="docker-uninstall-note">{{ volume.description }}</text>
          </view>
        </button>
      </view>

      <view class="docker-uninstall-instructions">
        <text class="docker-uninstall-note"
          >卸载会移除容器和本部署未被占用的镜像。勾选的卷会永久删除，直接挂载的服务器项目目录会保留。</text
        >

        <text v-if="error" class="error-text" role="alert">{{ error }}</text>
      </view>
    </template>

    <template #footer>
      <button
        v-if="pending"
        class="primary-button"
        hover-class="none"
        @click="emit('close')"
      >
        完成
      </button>

      <button
        v-else
        class="primary-button"
        hover-class="none"
        :disabled="checking || !available || busy"
        @click="uninstall"
      >
        {{ checking ? '正在检查卸载服务…' : '卸载 CodeR' }}
      </button>
    </template>
  </AppFormDialog>
</template>

<style scoped>
.docker-uninstall-options,
.docker-uninstall-label,
.docker-uninstall-instructions,
.docker-uninstall-receipt {
  display: flex;
  flex-direction: column;
}
.docker-uninstall-options {
  gap: 4px;
}
.docker-uninstall-option {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  margin: 0;
  padding: 8px;
  border-radius: var(--radius-8);
  text-align: left;
}
.docker-uninstall-check {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border: 1px solid var(--neutral-66);
  border-radius: var(--radius-6);
  color: var(--control-accent);
}
.docker-uninstall-label {
  gap: 4px;
}
.docker-uninstall-note {
  color: var(--neutral-aa);
  font-size: 12px;
}
.docker-uninstall-instructions {
  margin-top: 16px;
  gap: 8px;
  font-size: 13px;
}
.docker-uninstall-receipt {
  gap: 8px;
}
.docker-uninstall-receipt-title {
  font-weight: 600;
}
</style>

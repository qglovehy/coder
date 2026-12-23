<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppInput from '@/components/AppInput.vue'
import { showDialog, showProgressDialog } from '@/services/dialog'
import { selectNativeDirectory } from '@/services/project'
import { transport } from '@/services/transport'

type MigrationProgress = {
  id: string
  target: string
  phase: 'scanning' | 'copying' | 'cancelling' | 'switching'
  copied?: number
  total?: number
  copiedBytes?: number
  bytes?: number
}
type MigrationResult = {
  id?: string
  status: 'completed' | 'failed' | 'cancelled'
  target: string
  message: string
  retained?: string
  deletion?: { id: string; status: 'completed' | 'failed'; message?: string }
}
type StorageStatus = {
  supported: boolean
  retainsBackup?: boolean
  canCancelMigration?: boolean
  current?: string
  free?: number
  total?: number
  low?: boolean
  migration?: MigrationProgress
  last?: MigrationResult
}
type Destination = {
  supported: boolean
  target: string
  free: number
}

const props = defineProps<{ connected: boolean }>()
const status = ref<StorageStatus>()
const parent = ref('')
const destination = ref<Destination>()
const error = ref('')
const phase = ref<
  '' | 'selecting' | 'checking' | 'confirming' | 'starting' | 'backup'
>('')
const migrating = ref('')
const migrationId = ref('')
const progress = ref<MigrationProgress>()
const cancellation = ref<'' | 'queued' | 'sending' | 'accepted'>('')
const cancelError = ref('')
const showFailureDetail = ref(false)
const backupDeletionId = ref('')
let closeProgress: (() => void) | undefined
let closeBackupProgress: (() => void) | undefined
let poll: ReturnType<typeof setTimeout> | undefined
let refreshing = false
let mounted = true

const failure = computed(() => {
  const last = status.value?.last

  if (last?.status !== 'failed') {
    return
  }

  return {
    hint: new RegExp('^移开原 \\.coder 目录失败.*(?:EPERM|EBUSY|EACCES)').test(
      last.message,
    )
      ? 'Windows 拒绝移动正在使用的目录。原资料仍在当前目录，可以重新发起迁移。'
      : last.message,
    detail: last.message,
  }
})

const progressBody = computed(() => {
  const doing = progress.value

  if (doing?.phase === 'cancelling' || cancellation.value === 'accepted') {
    return {
      label: '正在取消迁移…',
      detail: '正在停止复制并清理临时副本，原资料会保留。',
    }
  }

  if (cancellation.value === 'queued') {
    return {
      label: '正在等待取消…',
      detail: '电脑连接恢复后会提交取消请求。',
    }
  }

  if (!props.connected) {
    return {
      label: '等待电脑重新连接…',
      detail:
        doing?.phase === 'switching'
          ? '目录切换期间无法取消，请保持电脑开机和目标磁盘连接。'
          : '迁移在电脑上继续，请保持电脑开机和目标磁盘连接。',
    }
  }

  if (doing?.phase === 'copying' && doing.total) {
    return {
      label: '正在复制并校验文件',
      percent: Math.floor(((doing.copied ?? 0) / doing.total) * 100),
      detail: `${doing.copied ?? 0} / ${doing.total} 项 · ${formatSpace(doing.copiedBytes ?? 0)} / ${formatSpace(doing.bytes ?? 0)}`,
    }
  }

  return {
    label:
      doing?.phase === 'switching'
        ? '正在切换数据目录并重连…'
        : '正在扫描文件和检查磁盘空间…',
    detail:
      doing?.phase === 'switching'
        ? '目录切换开始后，无法取消迁移。'
        : '请保持电脑开机和目标磁盘连接。',
  }
})

const dialogProgress = computed(() => ({
  ...progressBody.value,
  detail: cancelError.value || progressBody.value.detail,
  cancel: status.value?.canCancelMigration
    ? {
        label: '取消本次迁移',
        disabled:
          Boolean(cancellation.value) ||
          ['switching', 'cancelling'].includes(progress.value?.phase ?? ''),
        action: cancelMigration,
      }
    : undefined,
}))

/** Stop this attempt online, or queue the request while its connection recovers. */
async function cancelMigration() {
  if (
    !migrating.value ||
    cancellation.value === 'sending' ||
    cancellation.value === 'accepted' ||
    progress.value?.phase === 'switching' ||
    progress.value?.phase === 'cancelling'
  ) {
    return
  }

  cancelError.value = ''

  if (!props.connected || !migrationId.value) {
    cancellation.value = 'queued'

    return
  }

  const id = migrationId.value

  cancellation.value = 'sending'

  try {
    await transport.request('knowledge.storageCancelMigration', { id })

    if (migrationId.value === id) {
      cancellation.value = 'accepted'
    }
  } catch (cause) {
    if (migrationId.value !== id) {
      return
    }

    cancellation.value = props.connected ? '' : 'queued'

    if (props.connected) {
      cancelError.value =
        cause instanceof Error ? cause.message : '无法取消迁移，请重试。'
    }
  }
}

/** Display free space without rounding a very small balance up to a gigabyte.
 * @param bytes 待显示的字节数。
 */
function formatSpace(bytes: number) {
  return bytes >= 1024 ** 3
    ? (bytes / 1024 ** 3).toFixed(1) + ' GB'
    : Math.floor(bytes / 1024 ** 2) + ' MB'
}

/** Offer deletion only for a completed move with an identified old copy.
 * @param last The matching result from the reconnected agent.
 */
async function reviewBackup(last: MigrationResult) {
  if (!last.id || !last.retained || phase.value) {
    return
  }

  phase.value = 'backup'

  error.value = ''

  try {
    const { confirm } = await showDialog({
      title: '迁移完成，是否删除原资料？',
      content: `CodeR 正在使用新目录。\n\n原资料路径\n${last.retained}\n\n确认后会先关闭电脑代理，再删除旧目录和其中的日志，最后自动重启代理。选择手动删除会保留原资料。`,
      cancelText: '手动删除',
      confirmText: '确认删除',
    })

    if (confirm) {
      closeBackupProgress = showProgressDialog('正在删除原资料', () => ({
        label: !props.connected
          ? '电脑正在清理旧目录，请等待自动重连…'
          : backupDeletionId.value
            ? '正在准备删除旧目录…'
            : '正在通知电脑代理…',
        detail: last.retained,
      }))

      const result = await transport.request<{
        restarting?: boolean
        deletionId?: string
      }>('knowledge.storageDeleteBackup', {
        id: last.id,
      })

      if (result.restarting && result.deletionId) {
        backupDeletionId.value = result.deletionId
      }

      await refresh()
    }
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : '删除原资料失败，请检查旧目录'
  } finally {
    if (!backupDeletionId.value) {
      finishBackupDeletion()
    }
  }
}

/** Close the cleanup progress once the reconnected agent has recorded its result. */
function finishBackupDeletion() {
  backupDeletionId.value = ''

  closeBackupProgress?.()

  closeBackupProgress = undefined

  phase.value = ''
}

/** Read connection-safe progress and settle only against the current attempt. */
async function refresh() {
  if (!props.connected || refreshing || !mounted) {
    return
  }

  refreshing = true

  try {
    const value = await transport.request<StorageStatus>(
      'knowledge.storageStatus',
    )

    if (!mounted) {
      return
    }

    status.value = value

    if (
      backupDeletionId.value &&
      value.last?.deletion?.id === backupDeletionId.value
    ) {
      finishBackupDeletion()
    }

    if (value.migration) {
      migrating.value = value.migration.target

      migrationId.value = value.migration.id

      progress.value = value.migration

      if (value.migration.phase === 'switching') {
        cancellation.value = ''

        cancelError.value = ''
      } else if (value.migration.phase === 'cancelling') {
        cancellation.value = 'accepted'

        cancelError.value = ''
      } else if (cancellation.value === 'queued') {
        void cancelMigration()
      }

      closeProgress ??= showProgressDialog(
        '正在迁移 CodeR 数据',
        () => dialogProgress.value,
      )
    } else if (
      migrating.value &&
      phase.value !== 'starting' &&
      migrationId.value
    ) {
      const last = value.last
      const matches =
        last?.target === migrating.value &&
        (!migrationId.value || last.id === migrationId.value)

      closeProgress?.()

      closeProgress = undefined

      migrating.value = ''

      migrationId.value = ''

      progress.value = undefined

      cancellation.value = ''

      cancelError.value = ''

      if (
        matches &&
        last?.status === 'completed' &&
        last.target === value.current
      ) {
        parent.value = ''

        void reviewBackup(last)
      } else if (!matches) {
        error.value = '未能确认本次迁移结果，请查看当前目录和电脑端状态。'
      }
    }
  } catch (cause) {
    if (!migrating.value && !backupDeletionId.value) {
      error.value =
        cause instanceof Error ? cause.message : '无法读取数据盘信息'
    }
  } finally {
    refreshing = false

    if (
      mounted &&
      props.connected &&
      (migrating.value || backupDeletionId.value) &&
      phase.value !== 'starting'
    ) {
      clearTimeout(poll)

      poll = setTimeout(() => void refresh(), 1000)
    }
  }
}

watch(
  () => props.connected,
  (connected) => {
    if (connected) {
      void refresh()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  mounted = false

  clearTimeout(poll)

  closeProgress?.()

  closeBackupProgress?.()
})

watch(
  parent,
  () => {
    destination.value = undefined
  },
  { flush: 'sync' },
)

watch(
  () => status.value?.last?.message,
  () => {
    showFailureDetail.value = false
  },
)

/** Select a real folder on the computer that hosts the private data. */
async function choose() {
  if (phase.value || migrating.value) {
    return
  }

  phase.value = 'selecting'

  error.value = ''

  try {
    const selected = await selectNativeDirectory()

    if (selected) {
      parent.value = selected.path

      await checkTarget()
    }
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : '无法打开电脑目录选择器'
  } finally {
    phase.value = ''
  }
}

/** Check capacity and location before asking the user to approve a move. */
async function checkTarget() {
  phase.value = 'checking'
  const value = parent.value.trim()
  const result = await transport.request<Destination>(
    'knowledge.storageTarget',
    { parent: value, quick: true },
  )

  if (!result.supported) {
    throw new Error('当前电脑入口暂不支持存储迁移。')
  }

  if (parent.value.trim() === value) {
    destination.value = result
  }

  return result
}

/** Confirm the verified target and wait for the agent to reconnect after copying. */
async function migrate() {
  if (
    phase.value ||
    migrating.value ||
    !parent.value.trim() ||
    !status.value?.retainsBackup
  ) {
    return
  }

  error.value = ''

  try {
    const selected = parent.value.trim()
    const target = destination.value || (await checkTarget())

    phase.value = 'confirming'
    const { confirm } = await showDialog({
      title: '迁移 CodeR 数据',
      content: `将 .coder 的资料和配置迁移到 ${target.target}。原目录和运行日志会留在原路径。\n\n复制和校验可能需要数分钟或更久。请保持电脑开机和目标磁盘连接。最后切换目录时，电脑代理和正在运行的网页服务会自动重启。`,
      confirmText: '开始迁移',
    })

    if (confirm) {
      phase.value = 'starting'

      migrating.value = target.target

      closeProgress = showProgressDialog(
        '正在迁移 CodeR 数据',
        () => dialogProgress.value,
      )

      const result = await transport.request<{ id: string }>(
        'knowledge.storageStartMigration',
        {
          parent: selected,
          target: target.target,
        },
      )

      migrationId.value = result.id
    }
  } catch (cause) {
    closeProgress?.()

    closeProgress = undefined

    migrating.value = ''

    cancellation.value = ''

    cancelError.value = ''

    error.value = cause instanceof Error ? cause.message : '无法准备迁移'
  } finally {
    phase.value = ''

    if (migrating.value) {
      void refresh()
    }
  }
}
</script>

<template>
  <view class="migration-settings" role="region" aria-label="存储迁移">
    <text class="migration-title">存储迁移</text>
    <text v-if="!connected && !migrating" class="migration-hint" role="status"
      >连接电脑后查看数据盘。</text
    >
    <text v-else-if="status?.supported === false" class="migration-hint"
      >当前电脑入口暂不支持存储迁移。</text
    >
    <template v-if="status?.supported">
      <view class="migration-current workspace-surface workspace-card">
        <view class="workspace-surface-layer" aria-hidden="true" />
        <text class="migration-label">当前 .coder 目录</text>
        <text class="migration-current-path migration-path" selectable>{{
          status.current
        }}</text>
        <text
          v-if="status.free !== undefined && status.total !== undefined"
          :class="status.low ? 'error-text' : 'migration-hint'"
          role="status"
        >
          {{ status.low ? '磁盘空间不足 · ' : '' }}可用
          {{ formatSpace(status.free) }} / {{ formatSpace(status.total) }}
        </text>
      </view>
      <view class="migration-field">
        <text class="migration-label">目标文件夹</text>
        <view class="migration-actions">
          <AppInput
            v-model="parent"
            label="目标文件夹"
            placeholder="选择目标文件夹"
            :disabled="Boolean(phase || migrating) || !connected"
          />
          <button
            class="secondary-button"
            hover-class="none"
            :disabled="Boolean(phase || migrating) || !connected"
            @click="choose"
          >
            选择目录
          </button>
        </view>
        <text v-if="phase === 'selecting'" class="migration-hint" role="status"
          >请在电脑上选择目标文件夹。</text
        >
        <text
          v-else-if="phase === 'checking'"
          class="migration-hint"
          role="status"
          >正在检查目标磁盘…</text
        >
        <text
          v-else-if="phase === 'starting'"
          class="migration-hint"
          role="status"
          >正在准备迁移…</text
        >
        <text
          v-else-if="destination"
          class="migration-hint migration-path"
          role="status"
          >迁移到 {{ destination.target }} · 可用
          {{ formatSpace(destination.free) }}</text
        >
        <text v-else class="migration-hint"
          >可选择磁盘根目录。移动硬盘请使用固定盘符。</text
        >
      </view>
      <view class="migration-footer">
        <text v-if="!status.retainsBackup" class="migration-hint" role="status">
          请更新电脑代理后再迁移，以便保留原资料。
        </text>
        <button
          class="primary-button migration-primary"
          hover-class="none"
          :disabled="
            Boolean(phase || migrating) ||
            !connected ||
            !parent.trim() ||
            !status.retainsBackup
          "
          @click="migrate"
        >
          迁移 .coder
        </button>
      </view>
      <view
        v-if="status.last && !migrating"
        class="migration-result"
        :class="{ 'is-failure': failure }"
      >
        <template v-if="failure">
          <text class="migration-label error-text" role="status"
            >上次迁移未完成</text
          >
          <text class="migration-hint migration-path">{{ failure.hint }}</text>
          <button
            v-if="failure.detail !== failure.hint"
            class="text-button migration-detail-toggle"
            hover-class="none"
            :aria-expanded="showFailureDetail"
            @click="showFailureDetail = !showFailureDetail"
          >
            {{ showFailureDetail ? '收起错误详情' : '查看错误详情' }}
          </button>
          <text
            v-if="showFailureDetail"
            class="migration-hint migration-path"
            selectable
            >{{ failure.detail }}</text
          >
        </template>
        <template v-else>
          <text class="migration-label migration-path" role="status">{{
            status.last.message
          }}</text>
          <text
            v-if="status.last.retained"
            class="migration-hint migration-path"
            selectable
            >{{ status.last.retained }}</text
          >
          <text
            v-if="status.last.deletion?.status === 'failed'"
            class="error-text migration-path"
            role="alert"
            >{{ status.last.deletion.message }}</text
          >
          <button
            v-if="status.last.id && status.last.retained"
            class="secondary-button"
            hover-class="none"
            :disabled="Boolean(phase || migrating) || !connected"
            @click="reviewBackup(status.last)"
          >
            处理原资料
          </button>
        </template>
      </view>
    </template>
    <text v-if="error" class="error-text migration-path" role="alert">{{
      error
    }}</text>
  </view>
</template>

<style scoped lang="scss">
.migration-settings {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  min-width: 0;
}

.migration-field,
.migration-current,
.migration-result {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: start;
  gap: 8px;
  min-width: 0;
}

.migration-current {
  padding: 14px 16px;
  border-radius: var(--radius-12);
  background: var(--surface-raised);
}

.migration-title {
  font-size: 20px;
  line-height: 26px;
  font-weight: 650;
}

.migration-label {
  font-size: 14px;
  font-weight: 650;
}

.migration-current-path {
  font-size: 15px;
}

.migration-hint,
.migration-detail-toggle {
  color: var(--neutral-bb);
  font-size: 13px;
  line-height: 20px;
}

.migration-actions {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
}

.migration-actions :deep(.app-input) {
  flex: 1;
  min-width: 0;
}

.migration-actions > button {
  flex-shrink: 0;
}

.migration-footer {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.migration-footer .migration-primary {
  margin: 0;
  padding: 0 18px;
  min-height: 38px;
}

.migration-footer .migration-primary:not(:disabled) {
  background: var(--neutral-e4);
  color: var(--surface-dialog);
}

.migration-result {
  padding: 12px 14px;
  border-inline-start: 2px solid var(--neutral-55);
  background: var(--surface-raised);
  border-radius: var(--radius-8);
}

.migration-result.is-failure {
  border-inline-start-color: var(--text-error);
}

.migration-detail-toggle {
  margin: 0;
  padding: 0;
  text-decoration: underline;
}

.migration-path {
  overflow-wrap: anywhere;
}
</style>

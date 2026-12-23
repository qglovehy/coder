import { computed, onScopeDispose, ref, watch } from 'vue'
import type {
  ActivityLogFile,
  ActivityLogList,
  ActivityLogPage,
} from '@coder/protocol/activityLogs'
import { transport } from '../services/transport'
import { activityLogError } from '../services/activityLog'
import { message } from '../services/message'

/** 按需读取日志目录和有界预览，不轮询、不预载完整文件。
 * @param visible 日志设置是否可见。
 * @param connected 当前电脑是否已连接。
 */
export function useActivityLogs(
  visible: () => boolean,
  connected: () => boolean,
) {
  const days = ref<string[]>([])
  const day = ref('')
  const files = ref<ActivityLogFile[]>([])
  const selected = ref('')
  const directory = ref('')
  const page = ref<ActivityLogPage | null>(null)
  const loading = ref(false)
  const reading = ref(false)
  const copying = ref(false)
  const hasMore = ref(false)
  const error = ref('')
  const storageError = ref('')
  const supported = computed(
    () => transport.activityLogsSupported?.value === true,
  )
  const enabled = computed(() => visible() && connected() && supported.value)
  let revision = 0
  let readRevision = 0

  /** 展示异常的可读原因。
   * @param cause 请求或剪贴板错误。
   */
  function report(cause: unknown) {
    error.value =
      cause instanceof Error ? cause.message : '日志读取失败，请重试'
  }

  /** 读取选中连接的最新日志；切换目标时隔离迟到响应。
   * @param id 当前日志文件标识。
   */
  async function selectFile(id: string) {
    const ticket = ++readRevision
    const context = revision

    selected.value = id

    page.value = null

    if (!enabled.value || !id) {
      return
    }

    reading.value = true

    error.value = ''

    try {
      const result = await transport.request<ActivityLogPage>('logs.read', {
        id,
      })

      if (ticket === readRevision && context === revision && enabled.value) {
        page.value = result
      }
    } catch (cause) {
      if (ticket === readRevision && context === revision) {
        report(cause)
      }
    } finally {
      if (ticket === readRevision && context === revision) {
        reading.value = false
      }
    }
  }

  /** 切换日期或分页加载连接列表，列表更新后保留仍存在的选中项。
   * @param target 日期，空串读取最新一天。
   * @param more 是否追加下一页。
   */
  async function refresh(target = day.value, more = false) {
    if (!enabled.value || (more && loading.value)) {
      return
    }
    const ticket = ++revision

    readRevision++

    loading.value = true

    reading.value = false

    error.value = ''

    if (target !== day.value) {
      files.value = []

      selected.value = ''

      page.value = null
    }

    try {
      const result = await transport.request<ActivityLogList>('logs.list', {
        ...(target ? { day: target } : {}),
        offset: more ? files.value.length : 0,
      })

      if (ticket !== revision || !enabled.value) {
        return
      }

      days.value = result.days

      day.value = result.day

      directory.value = result.directory

      files.value = more ? [...files.value, ...result.files] : result.files

      hasMore.value = result.hasMore

      storageError.value = result.error

      if (!more) {
        await selectFile(
          files.value.find((file) => file.id === selected.value)?.id ||
            files.value[0]?.id ||
            '',
        )
      }
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** 复制当前预览或完整文件路径，明确区分预览与磁盘完整日志。
   * @param path 是否复制路径。
   */
  async function copy(path = false) {
    const value = path ? page.value?.path || directory.value : page.value?.text

    if (!value || copying.value) {
      return
    }

    copying.value = true

    try {
      await new Promise<void>((resolve, reject) => {
        uni.setClipboardData({
          data: value,
          showToast: false,
          success: () => resolve(),
          fail: () => reject(new Error('日志复制失败，请重试')),
        })
      })

      message.success(path ? '日志路径已复制' : '当前日志预览已复制')
    } catch (cause) {
      report(cause)
    } finally {
      copying.value = false
    }
  }

  watch(
    enabled,
    (active) => {
      revision++

      readRevision++

      loading.value = false

      reading.value = false

      if (active) {
        void refresh('')
      } else {
        files.value = []

        days.value = []

        selected.value = ''

        directory.value = ''

        page.value = null
      }
    },
    { immediate: true, flush: 'sync' },
  )

  onScopeDispose(() => {
    revision++

    readRevision++
  })

  return {
    days,
    day,
    files,
    selected,
    directory,
    page,
    loading,
    reading,
    copying,
    hasMore,
    error,
    storageError,
    activityLogError,
    supported,
    refresh,
    selectFile,
    copy,
  }
}

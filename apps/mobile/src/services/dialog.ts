import { readonly, shallowRef } from 'vue'

type DialogProgress = {
  label: string
  detail?: string
  percent?: number
  cancel?: { label: string; disabled?: boolean; action: () => void }
}

export interface DialogOptions {
  title: string
  content: string
  confirmText?: string
  cancelText?: string
  showCancel?: boolean
  /** 标题、正文和按钮相对默认字号的像素偏移。 */
  fontSizeOffset?: number
}

interface DialogRequest extends DialogOptions {
  id: number
  progress?: () => DialogProgress
}

const current = shallowRef<DialogRequest | null>(null)
const queue: {
  request: DialogRequest
  resolve: (result: { confirm: boolean }) => void
}[] = []
let sequence = 0

export const dialogNotice = readonly(current)

/** 展示公共确认或提醒弹窗，并发请求依次展示，确认前不执行调用方操作。
 * @param options 标题、正文及确认和取消按钮配置。
 */
export function showDialog(options: DialogOptions) {
  return new Promise<{ confirm: boolean }>((resolve) => {
    const request = { ...options, id: ++sequence }

    queue.push({ request, resolve })

    if (!current.value) {
      current.value = request
    }
  })
}

/** Show blocking progress until the operation reports an outcome.
 * @param title Dialog heading.
 * @param progress Current operation, optional detail and measured percentage.
 */
export function showProgressDialog(
  title: string,
  progress: () => DialogProgress,
) {
  const request = { title, content: '', id: ++sequence, progress }

  queue.push({ request, resolve: () => {} })

  if (!current.value) {
    current.value = request
  }

  return () => {
    const index = queue.findIndex(({ request: item }) => item.id === request.id)

    if (index >= 0) {
      queue.splice(index, 1)

      current.value = queue[0]?.request ?? null
    }
  }
}

/** 结束当前弹窗，过期按钮事件不能关闭后续弹窗。
 * @param id 当前弹窗标识。
 * @param confirm 是否点击确认。
 */
export function resolveDialog(id: number, confirm: boolean) {
  if (current.value?.id !== id || current.value.progress) {
    return
  }
  const item = queue.shift()

  current.value = queue[0]?.request ?? null

  item?.resolve({ confirm })
}

/** 页面卸载时取消全部等待中的弹窗，释放调用方等待状态。 */
export function dismissDialogs() {
  const pending = queue.splice(0)

  current.value = null

  for (const item of pending) {
    item.resolve({ confirm: false })
  }
}

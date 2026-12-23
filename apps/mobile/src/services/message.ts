import { readonly, shallowRef } from 'vue'
import { recordActivity } from './activityLog'

export type MessageType = 'success' | 'error' | 'warning' | 'info'

export interface MessageNotice {
  id: number
  text: string
  type: MessageType
}

const current = shallowRef<MessageNotice | null>(null)
export const messageNotice = readonly(current)
const defaults: Record<MessageType, string> = {
  success: '操作已完成',
  error: '操作失败，请稍后重试',
  warning: '请检查输入内容后重试',
  info: '请查看当前操作状态',
}
let sequence = 0
let timer: ReturnType<typeof setTimeout> | undefined

/** 关闭提示并释放计时器，旧提示的关闭操作不会影响新提示。
 * @param id 要关闭的提示标识，省略时关闭当前提示。
 */
function close(id?: number) {
  if (id !== undefined && current.value?.id !== id) {
    return
  }

  clearTimeout(timer)

  timer = undefined

  current.value = null
}

/** 展示中文操作反馈，相同提示延长停留时间，新提示替换旧提示。
 * @param text 简短中文文案；空白或纯外文使用对应状态的中文默认文案。
 * @param type 成功、失败、警告或一般信息。
 */
function show(text: string, type: MessageType) {
  if (type === 'error' || type === 'warning') {
    recordActivity(
      'client.feedback',
      { type, message: text },
      type === 'error' ? 'error' : 'warn',
    )
  }

  const content = text.trim()
  const localized = new RegExp('[\\u3400-\\u9fff]').test(content) ? content : defaults[type]
  const label =
    localized.length > 200 ? localized.slice(0, 200) + '…' : localized
  const id =
    current.value?.text === label && current.value.type === type
      ? current.value.id
      : ++sequence

  clearTimeout(timer)

  current.value = { id, text: label, type }

  timer = setTimeout(() => close(id), type === 'error' ? 5000 : 3000)
}

export const message = {
  success: (text: string) => show(text, 'success'),
  error: (text: string) => show(text, 'error'),
  warning: (text: string) => show(text, 'warning'),
  info: (text: string) => show(text, 'info'),
  close,
}

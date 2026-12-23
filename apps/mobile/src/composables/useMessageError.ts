import { watch, type WatchSource } from 'vue'
import { message, messageNotice } from '../services/message'

/** 为新增的操作错误提供即时反馈，原位置继续保留具体详情。
 * @param source 现有错误状态，清空时关闭对应提示，未改变的错误不重复提示。
 * @param text 面向用户的简短中文说明，省略时使用已有的中文校验文案。
 */
export function useMessageError(source: WatchSource<string>, text?: string) {
  let noticeId: number | undefined

  watch(source, (error) => {
    if (error) {
      message.error(text || error)

      noticeId = messageNotice.value?.id
    } else if (noticeId !== undefined) {
      message.close(noticeId)

      noticeId = undefined
    }
  })
}

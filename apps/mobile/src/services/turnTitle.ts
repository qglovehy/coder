/** 创建浏览器标签完成提示，离开工作区时可恢复原始标题。 */
export function createTurnTitleNotifier() {
  let page: Document | undefined

  // #ifdef H5
  page = typeof document === 'undefined' ? undefined : document
  // #endif
  const originalTitle = page?.title || 'CodeR'
  const view = page?.defaultView
  const handled = new Set<string>()
  let notificationTitle = ''

  /** 清除提示，但不覆盖其他功能已经更新的页面标题。 */
  function reset() {
    if (page && notificationTitle && page.title === notificationTitle) {
      page.title = originalTitle
    }

    notificationTitle = ''
  }

  /** 返回浏览器标签时清除已读提示，切到后台时保留。 */
  function handleVisibility() {
    if (page?.visibilityState === 'visible') {
      reset()
    }
  }

  /** 在任意会话正常完成时更新标签标题，同一轮次只提示一次。
   * @param id 包含会话标识的任务轮次去重键。
   * @param name 完成任务的会话名称。
   */
  function notify(id: string, name: string) {
    if (!page || handled.has(id)) {
      return
    }

    handled.add(id)

    if (handled.size > 100) {
      handled.delete(handled.values().next().value!)
    }

    notificationTitle = `【会话已完成】${name.trim().slice(0, 200) || '未命名会话'} - ${originalTitle}`

    page.title = notificationTitle
  }

  /** 释放浏览器监听并恢复标题，避免页面卸载后残留提示。 */
  function dispose() {
    page?.removeEventListener('visibilitychange', handleVisibility)

    view?.removeEventListener('focus', reset)

    reset()

    page = undefined
  }

  page?.addEventListener('visibilitychange', handleVisibility)

  view?.addEventListener('focus', reset)

  return { notify, reset, dispose }
}
